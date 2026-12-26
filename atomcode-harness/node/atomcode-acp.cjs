'use strict';

const readline = require('node:readline');
const { findAtomcode, spawnAtomcode } = require('./atomcode-cli.cjs');

if (process.argv.includes('--cindy-remote-workspace') || process.argv.includes('--cindy-host-tools-only')) {
  console.error('AtomCode engine does not support remote workspace or host-tools-only tasks.');
  process.exit(1);
}

const exe = findAtomcode();
if (!exe) {
  console.error('AtomCode CLI was not found. Install AtomCode or add atomcode to PATH.');
  process.exit(1);
}

const child = spawnAtomcode(exe, ['acp', '--no-telemetry'], {
  cwd: process.cwd(),
  stdio: ['pipe', 'pipe', 'pipe'],
});

// AtomCode runs modes as build / accept_edits / bypass / plan.
// Cindy expects the permission profile ids default / acceptEdits / auto / plan.
const MODE_TO_HOST = {
  build: 'default',
  accept_edits: 'acceptEdits',
  bypass: 'auto',
  plan: 'plan',
};
const MODE_TO_AGENT = {
  default: 'build',
  ask: 'build',
  acceptEdits: 'accept_edits',
  auto: 'bypass',
  plan: 'plan',
};

const pendingMethods = new Map();
const pendingServerRequests = new Map();
const IDLE_EXIT_MS = 2000;
let idleTimer = null;
let idleEligible = false;
let idleExiting = false;
let exitStarted = false;
let idleForceTimer = null;

function clearIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function flushAndExit(code) {
  if (exitStarted) return;
  exitStarted = true;
  clearIdleTimer();
  if (idleForceTimer) {
    clearTimeout(idleForceTimer);
    idleForceTimer = null;
  }
  try {
    process.stdout.write('', () => process.exit(code));
  } catch {
    process.exit(code);
  }
}

function beginIdleExit() {
  if (idleExiting) return;
  idleExiting = true;
  clearIdleTimer();
  try { child.stdin.end(); } catch {}
  idleForceTimer = setTimeout(() => {
    idleForceTimer = null;
    if (exitStarted) return;
    try { child.kill(); } catch {}
    setTimeout(() => flushAndExit(0), 100);
  }, 1500);
}

function scheduleIdleExitIfIdle() {
  if (idleExiting || !idleEligible) return;
  if (pendingMethods.size > 0 || pendingServerRequests.size > 0) return;
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (idleExiting || pendingMethods.size > 0 || pendingServerRequests.size > 0) return;
    beginIdleExit();
  }, IDLE_EXIT_MS);
}

function cleanText(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 1200);
}

function extractErrorText(data) {
  if (data === undefined || data === null) return '';
  if (typeof data === 'string') return cleanText(data, 1200);
  if (typeof data === 'number' || typeof data === 'boolean') return String(data);
  if (typeof data === 'object') {
    if (typeof data.message === 'string' && data.message.trim()) return cleanText(data.message, 1200);
    if (typeof data.error === 'string' && data.error.trim()) return cleanText(data.error, 1200);
    if (data.error && typeof data.error === 'object') {
      const nested = extractErrorText(data.error);
      if (nested) return nested;
    }
    if (typeof data.detail === 'string' && data.detail.trim()) return cleanText(data.detail, 1200);
    try { return cleanText(JSON.stringify(data), 1200); } catch { return ''; }
  }
  return '';
}

function attachActionRequired(error, userMessage, userMessages) {
  const base = error.data && typeof error.data === 'object' && !Array.isArray(error.data)
    ? error.data
    : { upstream: error.data };
  const meta = base._meta && typeof base._meta === 'object' && !Array.isArray(base._meta) ? base._meta : {};
  const existing = meta.cindy && typeof meta.cindy === 'object' && !Array.isArray(meta.cindy) ? meta.cindy : {};
  const cindy = {
    ...existing,
    kind: 'action-required',
    userMessage: cleanText(userMessage, 300),
  };
  if (userMessages && typeof userMessages === 'object') {
    const clean = {};
    for (const [lang, text] of Object.entries(userMessages).slice(0, 16)) {
      const value = cleanText(text, 300);
      if (value) clean[lang] = value;
    }
    if (Object.keys(clean).length) cindy.userMessages = clean;
  }
  error.data = {
    ...base,
    _meta: {
      ...meta,
      cindy,
    },
  };
}

function rewriteAgentError(message, method) {
  if (!message || typeof message !== 'object' || !message.error || typeof message.error !== 'object') return;
  const error = message.error;
  const detail = extractErrorText(error.data);
  const original = typeof error.message === 'string' ? cleanText(error.message, 1200) : '';
  const generic = !original || /^(internal( server)? error|unknown error|request failed|error)$/i.test(original);

  if (detail) {
    if (generic) {
      error.message = detail;
    } else if (!original.includes(detail) && !detail.includes(original)) {
      error.message = cleanText(original + ': ' + detail, 1200);
    }
  }

  if (error.code !== -32603 || (method !== 'session/prompt' && method !== 'session/new')) return;
  const context = (detail || original || '');
  if (!context) return;

  if (/model is not enabled for codingplan|\[auth_error\/403\][^]*codingplan/i.test(context)) {
    const planMatch = context.match(/codingplan\s+['"]([^'"]+)['"]/i);
    const plan = planMatch ? cleanText(planMatch[1], 60) : '';
    const zh = plan
      ? `当前 AtomCode 套餐「${plan}」未包含该模型（HTTP 403）。请切换到套餐支持的模型，或升级套餐后重试。`
      : '当前 AtomCode 套餐未包含该模型（HTTP 403）。请切换到其他可用模型，或升级套餐后重试。';
    const en = plan
      ? `The current AtomCode plan "${plan}" does not include this model (HTTP 403). Switch to a supported model or upgrade your plan and try again.`
      : 'Your current AtomCode plan does not include this model (HTTP 403). Switch to another available model or upgrade your plan and try again.';
    attachActionRequired(error, zh, { en });
    return;
  }

  if (/\[auth_error\/(401|403)\]|authentication|unauthorized|not signed in|login required/i.test(context)) {
    attachActionRequired(
      error,
      'AtomCode 登录无效或没有权限使用当前功能。请在终端运行 atomcode login 重新登录，或检查账号套餐后重试。',
      { en: 'AtomCode sign-in is invalid or lacks permission. Run atomcode login in a terminal to sign in again, or check your account plan and retry.' },
    );
    return;
  }

  if (/usage[ _-]?limit|quota|rate[ _-]?limit|too many requests|\b429\b|额度|余额不足/i.test(context)) {
    attachActionRequired(
      error,
      'AtomCode 账号额度不足或达到限流限制。请等待额度重置、升级套餐或切换模型后重试。',
      { en: 'AtomCode quota is exhausted or rate-limited. Wait for the quota to reset, upgrade your plan, or switch models and retry.' },
    );
  }
}

function modeToHost(value) {
  return Object.prototype.hasOwnProperty.call(MODE_TO_HOST, value) ? MODE_TO_HOST[value] : value;
}

function modeToAgent(value) {
  return Object.prototype.hasOwnProperty.call(MODE_TO_AGENT, value) ? MODE_TO_AGENT[value] : value;
}

function mapConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return configOptions;
  return configOptions.map((option) => {
    if (!option || typeof option !== 'object') return option;
    if (option.id !== 'mode' && option.category !== 'mode') return option;
    const mapped = { ...option, currentValue: modeToHost(option.currentValue) };
    if (Array.isArray(option.options)) {
      mapped.options = option.options.map((item) => (
        item && typeof item === 'object' ? { ...item, value: modeToHost(item.value) } : item
      ));
    }
    return mapped;
  });
}

function mapSessionResult(result) {
  if (!result || typeof result !== 'object') return result;
  if (result.modes && typeof result.modes === 'object') {
    const modes = result.modes;
    result.modes = {
      ...modes,
      currentModeId: modeToHost(modes.currentModeId),
      availableModes: Array.isArray(modes.availableModes)
        ? modes.availableModes.map((mode) => (
          mode && typeof mode === 'object' ? { ...mode, id: modeToHost(mode.id) } : mode
        ))
        : modes.availableModes,
    };
  }
  if (Array.isArray(result.configOptions)) {
    result.configOptions = mapConfigOptions(result.configOptions);
  }
  return result;
}

function transformFromAgent(message, method) {
  if (!message || typeof message !== 'object') return message;
  if (message.error) {
    rewriteAgentError(message, method);
  } else if (message.method === 'session/update' && message.params && typeof message.params === 'object') {
    const update = message.params.update;
    if (update && typeof update === 'object') {
      if (update.sessionUpdate === 'current_mode_update') {
        update.currentModeId = modeToHost(update.currentModeId);
      } else if (update.sessionUpdate === 'config_option_update') {
        update.configOptions = mapConfigOptions(update.configOptions);
      }
    }
  } else if (message.result && typeof message.result === 'object' && !Array.isArray(message.result)) {
    if (message.result.modes || Array.isArray(message.result.configOptions)) {
      mapSessionResult(message.result);
    }
  }
  return message;
}

function transformFromHost(message) {
  if (!message || typeof message !== 'object') return message;
  const params = message.params;
  if (!params || typeof params !== 'object') return message;
  if (message.method === 'session/set_config_option') {
    if ((params.configId === 'mode' || params.category === 'mode') && typeof params.value === 'string') {
      params.value = modeToAgent(params.value);
    }
  } else if (message.method === 'session/set_mode' && typeof params.modeId === 'string') {
    params.modeId = modeToAgent(params.modeId);
  }
  return message;
}

function writeLine(stream, line) {
  if (line === null || line === undefined) return;
  stream.write(line + '\n');
}

// Agent -> Cindy
readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stdout.write(line + '\n');
    return;
  }
  const method = message && message.id !== undefined ? pendingMethods.get(message.id) : undefined;
  if (message && message.id !== undefined && typeof message.method === 'string') {
    pendingServerRequests.set(message.id, message.method);
    clearIdleTimer();
  }
  transformFromAgent(message, method);
  const isResponse = Boolean(message && message.id !== undefined && (message.result !== undefined || message.error !== undefined));
  if (isResponse) {
    pendingMethods.delete(message.id);
    if (method === 'session/prompt') idleEligible = true;
  }
  writeLine(process.stdout, JSON.stringify(message));
  if (isResponse) scheduleIdleExitIfIdle();
});

// Cindy -> Agent
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) return;
  if (idleExiting) return;
  clearIdleTimer();
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    writeLine(child.stdin, line);
    return;
  }
  if (message && message.id !== undefined && typeof message.method === 'string') {
    pendingMethods.set(message.id, message.method);
  } else if (message && message.id !== undefined && pendingServerRequests.has(message.id)) {
    pendingServerRequests.delete(message.id);
  }
  transformFromHost(message);
  writeLine(child.stdin, JSON.stringify(message));
  if (idleEligible && pendingMethods.size === 0 && pendingServerRequests.size === 0) {
    scheduleIdleExitIfIdle();
  }
}).on('close', () => {
  try { child.stdin.end(); } catch {}
});

child.stderr.on('data', (chunk) => {
  process.stderr.write(chunk);
});

child.on('error', (error) => {
  console.error('Failed to start AtomCode CLI: ' + String(error && error.message ? error.message : error));
  process.exit(1);
});

child.on('close', (code) => {
  if (idleExiting) {
    flushAndExit(0);
    return;
  }
  flushAndExit(code ?? 1);
});

function stopChild() {
  try { child.kill(); } catch {}
}
process.on('SIGTERM', () => { stopChild(); process.exit(0); });
process.on('SIGINT', () => { stopChild(); process.exit(0); });
process.on('exit', stopChild);
