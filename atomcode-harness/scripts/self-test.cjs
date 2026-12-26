'use strict';

/*
 * AtomCode plugin self-test.
 * Usage: node scripts/self-test.cjs [--model <id>] [--verbose] [--keep]
 * Exit code 0 = all checks passed, 1 = failed.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const WORKER = path.join(ROOT, 'node', 'worker.cjs');
const ACP_ENTRY = path.join(ROOT, 'node', 'atomcode-acp.cjs');
const { findAtomcode } = require(path.join(ROOT, 'node', 'atomcode-cli.cjs'));

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const keep = args.includes('--keep');
const modelArgIndex = args.indexOf('--model');
const requestedModel = modelArgIndex >= 0 ? args[modelArgIndex + 1] : '';

const checks = [];
function pass(name, detail) {
  checks.push({ ok: true, name, detail });
  console.log('PASS  ' + name + (detail ? ' - ' + detail : ''));
}
function fail(name, detail) {
  checks.push({ ok: false, name, detail });
  console.log('FAIL  ' + name + (detail ? ' - ' + detail : ''));
}
function info(detail) {
  if (verbose) console.log('INFO  ' + detail);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve({ exited: true, code: child.exitCode });
      return;
    }
    const timer = setTimeout(() => resolve({ exited: false, code: child.exitCode }), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ exited: true, code });
    });
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1000);
    }
  } catch {}
}

function requestLines(child) {
  let buffer = '';
  const waiters = new Map();
  const notifications = [];
  const serverRequests = [];
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { info('non-JSON line: ' + line.slice(0, 160)); continue; }
      if (message.id !== undefined && message.method) {
        serverRequests.push(message);
        continue;
      }
      if (message.id !== undefined && waiters.has(message.id)) {
        const waiter = waiters.get(message.id);
        waiters.delete(message.id);
        waiter.resolve(message);
        continue;
      }
      if (message.method) notifications.push(message);
    }
  });
  return {
    notifications,
    serverRequests,
    request(method, params, timeoutMs = 60000) {
      return new Promise((resolve, reject) => {
        const id = requestLines.nextId++;
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error('timeout waiting for ' + method));
        }, timeoutMs);
        waiters.set(id, {
          resolve(message) {
            clearTimeout(timer);
            resolve(message);
          },
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    respond(id, result) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
    },
  };
}
requestLines.nextId = 1;

async function runWorkerCheck() {
  const child = spawn(process.execPath, [WORKER], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const rpc = requestLines(child);
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  try {
    const statusResp = await rpc.request('harness/status', {}, 30000);
    if (statusResp.error) throw new Error('harness/status error: ' + statusResp.error.message);
    const status = statusResp.result || {};
    info('worker harness/status = ' + JSON.stringify(status));

    if (status.available === true) {
      pass('worker status available', 'version ' + (status.version || 'unknown') + ', models ' + (status.models || []).length);
    } else {
      fail('worker status available', (status.reason || 'unavailable') + ': ' + (status.message || ''));
      return null;
    }
    if (Array.isArray(status.models) && status.models.length > 0) {
      const ids = status.models.map((m) => m.id);
      pass('worker models', ids.join(', '));
      for (const model of status.models) {
        if (!Array.isArray(model.efforts) || !model.efforts.length) {
          fail('model efforts', model.id + ' has no efforts');
        }
      }
      if (status.models.every((m) => Array.isArray(m.efforts) && m.efforts.length)) pass('model efforts', 'published');
    } else {
      fail('worker models', 'no models returned');
    }

    const usageResp = await rpc.request('usage', { harnessId: 'atomcode' }, 30000);
    if (usageResp.error) throw new Error('usage error: ' + usageResp.error.message);
    const usage = usageResp.result;
    if (usage && Array.isArray(usage.windows) && usage.windows.length) {
      const windows = usage.windows.map((w) => w.label + ': ' + w.remainingPercent + '%').join('; ');
      pass('worker usage', windows);
    } else if (usage === null) {
      info('worker usage returned null (no quota window reported)');
    } else {
      fail('worker usage', 'unexpected snapshot ' + JSON.stringify(usage));
    }
    return status;
  } catch (error) {
    fail('worker check', error.message + (stderr ? ' | ' + stderr.slice(0, 200) : ''));
    return null;
  } finally {
    try { child.stdin.end(); } catch {}
    await sleep(200);
    if (child.exitCode === null) killTree(child);
  }
}

function extractAgentText(notifications) {
  let text = '';
  for (const message of notifications) {
    if (message.method !== 'session/update') continue;
    const update = message.params && message.params.update;
    if (!update || update.sessionUpdate !== 'agent_message_chunk') continue;
    const content = update.content;
    if (content && content.type === 'text' && typeof content.text === 'string') text += content.text;
  }
  return text;
}

function extractToolCalls(notifications) {
  const map = new Map();
  const events = [];
  for (const message of notifications) {
    if (message.method !== 'session/update') continue;
    const update = message.params && message.params.update;
    if (!update) continue;
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') continue;
    const id = update.toolCallId || update.tool_call_id || ('call-' + events.length);
    const previous = map.get(id) || { id };
    const merged = {
      ...previous,
      ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined && value !== null)),
      id,
    };
    map.set(id, merged);
    events.push(update.sessionUpdate);
  }
  return { calls: Array.from(map.values()), events };
}

function choosePermissionOption(params) {
  const options = (params && Array.isArray(params.options)) ? params.options : [];
  const preferred = options.find((o) => o && (o.kind === 'allow_once' || o.kind === 'allow_always'));
  const option = preferred || options[0];
  return option && option.optionId ? option.optionId : 'allow';
}

async function runAcpCheck() {
  const exe = findAtomcode();
  if (!exe) {
    fail('AtomCode CLI found', 'not found in default locations or PATH');
    return;
  }
  pass('AtomCode CLI found', exe.path);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomcode-self-test-'));
  const nonce = crypto.randomBytes(5).toString('hex').toUpperCase();
  const dialogueMarker = 'ATOMCODE_DIALOGUE_OK_' + nonce;
  const fileMarker = 'ATOMCODE_SELF_TEST_OK_' + nonce;
  const commandMarker = 'ATOMCODE_TOOL_OK_' + nonce;
  info('test markers: dialogue=' + dialogueMarker + ', file=' + fileMarker + ', command=' + commandMarker);
  const child = spawn(process.execPath, [ACP_ENTRY], {
    cwd: tempDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const rpc = requestLines(child);
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  child.on('error', (error) => info('ACP entry error: ' + error.message));
  const sessionState = { sessionId: null };
  let resumedChild = null;
  let permissionHandled = 0;

  // Reply to agent permission requests if the selected mode does not auto-approve.
  const permissionTimer = setInterval(() => {
    while (rpc.serverRequests.length) {
      const request = rpc.serverRequests.shift();
      if (request.method === 'session/request_permission') {
        permissionHandled++;
        rpc.respond(request.id, {
          outcome: {
            outcome: 'selected',
            optionId: choosePermissionOption(request.params),
          },
        });
      } else {
        rpc.respond(request.id, {});
      }
    }
  }, 50);

  try {
    const init = await rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'atomcode-plugin-self-test', version: '1.0.0' },
    }, 30000).catch((error) => ({ error: { message: error.message } }));
    if (init.error) {
      fail('ACP initialize', init.error.message);
      return;
    }
    const agentInfo = init.result && init.result.agentInfo || {};
    pass('ACP initialize', (agentInfo.name || 'agent') + ' ' + (agentInfo.version || ''));

    const sessionResp = await rpc.request('session/new', { cwd: tempDir, mcpServers: [] }, 30000);
    if (sessionResp.error) {
      fail('ACP session/new', sessionResp.error.message);
      return;
    }
    const session = sessionResp.result || {};
    const sessionId = session.sessionId;
    if (!sessionId) {
      fail('ACP session/new', 'missing sessionId');
      return;
    }
    sessionState.sessionId = sessionId;
    pass('ACP session/new', sessionId);

    const modes = session.modes && Array.isArray(session.modes.availableModes)
      ? session.modes.availableModes.map((m) => m.id)
      : [];
    const expectedModes = ['default', 'acceptEdits', 'auto', 'plan'];
    if (expectedModes.every((mode) => modes.includes(mode)) && session.modes.currentModeId === 'default') {
      pass('Cindy mode mapping', modes.join(', '));
    } else {
      fail('Cindy mode mapping', 'got ' + JSON.stringify(session.modes));
    }

    const configOptions = Array.isArray(session.configOptions) ? session.configOptions : [];
    const modeConfig = configOptions.find((option) => option.id === 'mode');
    const modelConfig = configOptions.find((option) => option.category === 'model' || option.id === 'model');
    const effortConfig = configOptions.find((option) => option.category === 'thought_level' || option.id === 'reasoning_effort');

    if (modeConfig && Array.isArray(modeConfig.options)
      && expectedModes.every((mode) => modeConfig.options.some((o) => o.value === mode))) {
      pass('mode config options', modeConfig.options.map((o) => o.value).join(', '));
    } else {
      fail('mode config options', 'mode configuration missing or not mapped');
    }

    const modelOptions = modelConfig && Array.isArray(modelConfig.options) ? modelConfig.options.map((o) => o.value) : [];
    const model = requestedModel || (modelConfig && modelConfig.currentValue) || modelOptions[0];
    if (!model) {
      fail('model configuration', 'no model available');
      return;
    }
    if (modelOptions.length && !modelOptions.includes(model)) {
      fail('model selection', 'unknown model ' + model + '; available: ' + modelOptions.join(', '));
      return;
    }
    if (requestedModel) {
      const setModel = await rpc.request('session/set_config_option', { sessionId, configId: 'model', value: model }, 30000);
      if (setModel.error) {
        fail('model selection', setModel.error.message);
        return;
      }
      pass('model switch', requestedModel);
    } else {
      pass('model selected', model);
    }

    const effortOptions = effortConfig && Array.isArray(effortConfig.options) ? effortConfig.options.map((o) => o.value) : [];
    const effort = effortOptions.includes('high') ? 'high' : (effortOptions.find((v) => v !== 'off') || '');
    if (effort) {
      const setEffort = await rpc.request('session/set_config_option', {
        sessionId,
        configId: effortConfig.id || 'reasoning_effort',
        value: effort,
      }, 30000);
      if (setEffort.error) {
        fail('effort selection', setEffort.error.message);
        return;
      }
      pass('effort selection', effort);
    } else {
      info('no usable effort level advertised');
    }

    const setMode = await rpc.request('session/set_config_option', { sessionId, configId: 'mode', value: 'auto' }, 30000);
    if (setMode.error) {
      fail('mode switch auto', setMode.error.message);
      return;
    }
    const activeMode = ((setMode.result && setMode.result.configOptions) || [])
      .find((option) => option.id === 'mode');
    if (activeMode && activeMode.currentValue === 'auto') {
      pass('mode switch auto', 'mapped to AtomCode auto-approve mode');
    } else {
      fail('mode switch auto', 'unexpected mode value ' + JSON.stringify(activeMode && activeMode.currentValue));
    }

    const startNotificationCount = rpc.notifications.length;
    const promptText = [
      '这是一次 AtomCode 引擎端到端自测，请直接在当前工作目录完成以下动作：',
      '1. 调用文件写入工具创建文件 atomcode-self-test.txt，内容严格为一行（只包含这串随机标记）：' + fileMarker,
      '2. 调用命令执行工具运行：node -e "console.log(\'' + commandMarker + '\')"',
      '3. 读取刚写入的文件确认内容，然后用一句话正常回复；回复中必须原样包含以下三个随机标记：' + dialogueMarker + '、' + fileMarker + '、' + commandMarker + '，并列出你实际调用过的工具名称。',
      '只操作当前工作目录，不要修改其他位置。',
    ].join('\n');
    const promptResp = await rpc.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: promptText }],
    }, 180000);
    if (promptResp.error) {
      fail('ACP dialogue and tool call', promptResp.error.message);
      return;
    }
    const stopReason = promptResp.result && promptResp.result.stopReason;
    if (stopReason !== 'end_turn' && stopReason !== 'stopReason') {
      info('prompt stopReason = ' + JSON.stringify(stopReason));
    }

    const newNotifications = rpc.notifications.slice(startNotificationCount);
    const reply = extractAgentText(newNotifications);
    info('assistant reply: ' + reply.slice(0, 600));
    if (reply.includes(dialogueMarker) && reply.includes(fileMarker) && reply.includes(commandMarker)) {
      pass('dialogue round trip', 'assistant replied with all random markers');
    } else {
      fail('dialogue round trip', 'reply missing random marker(s): ' + reply.slice(0, 200));
    }

    const tools = extractToolCalls(newNotifications);
    info('tool calls: ' + JSON.stringify(tools.calls).slice(0, 1200));
    if (tools.calls.length > 0) {
      pass('tool call notifications', tools.calls.length + ' tool call(s): '
        + tools.calls.map((c) => c.title || c.kind || c.id).slice(0, 8).join(', '));
    } else {
      fail('tool call notifications', 'no tool_call/tool_call_update updates received');
    }

    const filePath = path.join(tempDir, 'atomcode-self-test.txt');
    const fileExists = fs.existsSync(filePath);
    const content = fileExists ? fs.readFileSync(filePath, 'utf8') : '';
    if (fileExists && content.trim() === fileMarker) {
      pass('file write tool', 'atomcode-self-test.txt = ' + fileMarker);
    } else {
      fail('file write tool', fileExists ? 'unexpected content: ' + JSON.stringify(content) : 'file not created');
    }

    const replyHasToolMarker = reply.includes(commandMarker);
    const commandTool = tools.calls.find((call) => {
      if (call.kind === 'execute') return true;
      const title = String(call.title || '').toLowerCase();
      return /command|shell|bash|terminal|exec/.test(title);
    });
    const commandPayload = commandTool ? JSON.stringify(commandTool) : '';
    if (commandTool && commandPayload.includes(commandMarker) && replyHasToolMarker) {
      pass('command tool', 'random command marker executed: ' + commandMarker);
    } else if (replyHasToolMarker) {
      info('random command marker present in reply; could not classify command tool call');
      pass('command tool', 'random command marker present in assistant reply');
    } else {
      fail('command tool', 'reply missing random command marker ' + commandMarker);
    }

    if (permissionHandled) info('handled ' + permissionHandled + ' permission request(s)');

    // Idle close should be cancelled by a new turn within the 2s window.
    const stillOpenMarker = 'ATOMCODE_STILL_OPEN_' + nonce;
    await sleep(300);
    if (child.exitCode === null) {
      const beforeSecond = rpc.notifications.length;
      const secondResp = await rpc.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: '请只回复 ' + stillOpenMarker + '，不要使用工具。' }],
      }, 120000);
      const secondReply = extractAgentText(rpc.notifications.slice(beforeSecond));
      if (!secondResp.error && secondReply.includes(stillOpenMarker)) {
        pass('idle close cancelled by next turn', 'follow-up turn started during idle window');
      } else {
        fail('idle close cancelled by next turn', secondResp.error ? secondResp.error.message : 'reply missing ' + stillOpenMarker);
      }
    } else {
      fail('idle close cancelled by next turn', 'engine exited before 2s idle window could be tested');
    }

    const idleStartedAt = Date.now();
    await sleep(900);
    if (child.exitCode === null) {
      pass('idle exit quiet period', 'engine still running 0.9s after turn');
    } else {
      fail('idle exit quiet period', 'engine exited too early (before 2s)');
    }
    const idleExit = await waitForExit(child, 6000);
    const idleElapsed = Date.now() - idleStartedAt;
    if (idleExit.exited && idleExit.code === 0 && idleElapsed >= 1500 && idleElapsed <= 6000) {
      pass('idle auto close after 2s', 'exited cleanly after ' + idleElapsed + 'ms');
    } else {
      fail('idle auto close after 2s', JSON.stringify({ ...idleExit, elapsedMs: idleElapsed }));
    }

    // A fresh entry process should resume the same saved session and context.
    if (idleExit.exited) {
      resumedChild = spawn(process.execPath, [ACP_ENTRY], {
        cwd: tempDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const resumedRpc = requestLines(resumedChild);
      let resumedStderr = '';
      resumedChild.stderr.on('data', (chunk) => { resumedStderr += chunk.toString('utf8'); });
      const resumedInit = await resumedRpc.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'atomcode-plugin-self-test', version: '1.0.0' },
      }, 30000);
      if (resumedInit.error) {
        fail('session resume after idle exit', 'initialize failed: ' + resumedInit.error.message);
      } else {
        const loadResp = await resumedRpc.request('session/load', {
          sessionId,
          cwd: tempDir,
          mcpServers: [],
        }, 30000);
        if (loadResp.error) {
          fail('session resume after idle exit', loadResp.error.message || JSON.stringify(loadResp.error));
        } else {
          const beforeRecall = resumedRpc.notifications.length;
          const recallResp = await resumedRpc.request('session/prompt', {
            sessionId,
            prompt: [{ type: 'text', text: '我在本会话第一条消息里要求写入的随机文件标记是什么？只回复该标记，不要使用工具。' }],
          }, 120000);
          const recallReply = extractAgentText(resumedRpc.notifications.slice(beforeRecall));
          if (!recallResp.error && recallReply.includes(fileMarker)) {
            pass('session context persists after restart', fileMarker);
          } else {
            fail('session context persists after restart', recallResp.error ? recallResp.error.message : 'reply missing ' + fileMarker + ': ' + recallReply.slice(0, 160));
          }
        }
      }
      // Second process should also idle-exit cleanly; end stdin to let it close promptly.
      if (resumedChild.exitCode === null) {
        try { resumedChild.stdin.end(); } catch {}
        const resumedExit = await waitForExit(resumedChild, 4000);
        if (!resumedExit.exited) killTree(resumedChild);
      }
      if (resumedStderr) info('resumed stderr: ' + resumedStderr.slice(0, 200));
    }
  } catch (error) {
    fail('ACP end-to-end', error.message + (stderr ? ' | ' + stderr.slice(0, 200) : ''));
  } finally {
    clearInterval(permissionTimer);
    if (resumedChild && resumedChild.exitCode === null) {
      try { resumedChild.stdin.end(); } catch {}
      await sleep(300);
      if (resumedChild.exitCode === null) killTree(resumedChild);
    }
    if (child.exitCode === null) {
      try { child.stdin.end(); } catch {}
      await sleep(300);
      if (child.exitCode === null) killTree(child);
    }
    if (!keep) {
      try { fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error) {
        info('failed to remove temp dir: ' + error.message);
      }
    } else {
      console.log('INFO  kept temp dir: ' + tempDir);
    }
  }
}

(async () => {
  console.log('AtomCode plugin self-test');
  console.log('Plugin: ' + ROOT);
  const status = await runWorkerCheck();
  await runAcpCheck();
  const failed = checks.filter((check) => !check.ok);
  console.log('');
  if (failed.length) {
    console.log('RESULT: FAILED (' + failed.length + ' failed, ' + (checks.length - failed.length) + ' passed)');
    process.exitCode = 1;
  } else {
    console.log('RESULT: PASSED (' + checks.length + ' checks)');
    if (status && status.version) console.log('AtomCode version: ' + status.version);
    process.exitCode = 0;
  }
})().catch((error) => {
  console.error('FATAL ' + (error && error.stack ? error.stack : String(error)));
  process.exitCode = 1;
});
