'use strict';

const readline = require('node:readline');
const { findAtomcode, runAtomcodeJson } = require('./atomcode-cli.cjs');

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function parseJsonOutput(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('Empty output');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('Invalid JSON output');
  }
}

function cleanMessage(error, fallback) {
  const raw = String(error && error.message ? error.message : error || fallback || '')
    .replace(/\s+/g, ' ')
    .trim();
  return raw ? raw.slice(0, 180) : fallback;
}

// ACP only accepts these thought levels for reasoning_effort; off has no Cindy equivalent.
const MODEL_EFFORTS = ['high', 'max'];

function normalizeModels(payload) {
  const list = Array.isArray(payload && payload.models) ? payload.models : [];
  const seen = new Set();
  const models = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || id.length > 256 || seen.has(id)) continue;
    seen.add(id);
    const name = (typeof item.model === 'string' && item.model.trim()) || id;
    const model = {
      id,
      name: name.slice(0, 200),
      efforts: MODEL_EFFORTS.slice(),
      defaultEffort: 'high',
    };
    if (typeof item.account === 'string' && item.account.trim()) {
      model.group = item.account.trim().slice(0, 200);
    }
    models.push(model);
    if (models.length >= 200) break;
  }
  return models;
}

async function readStatus(exe) {
  const result = await runAtomcodeJson(exe, ['status', '--json', '--no-telemetry'], 10000);
  return parseJsonOutput(result.stdout);
}

async function readModels(exe) {
  try {
    const result = await runAtomcodeJson(exe, ['model', 'list', '--json', '--no-telemetry'], 10000);
    return normalizeModels(parseJsonOutput(result.stdout));
  } catch {
    return [];
  }
}

let usageCache = null;
const USAGE_CACHE_TTL_MS = 60 * 1000;

function parseResetMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

function buildUsageSnapshot(status) {
  const plan = status && status.codingplan && typeof status.codingplan === 'object' ? status.codingplan : null;
  if (!plan) return null;
  const rawWindows = Array.isArray(plan.usage_windows)
    ? plan.usage_windows
    : (plan.usage_window ? [plan.usage_window] : []);
  const windows = [];
  for (const item of rawWindows) {
    if (!item || typeof item !== 'object') continue;
    const used = Number(item.used_percent);
    if (!Number.isFinite(used)) continue;
    const remaining = Math.max(0, Math.min(100, Number((100 - used).toFixed(2))));
    const hours = Number(item.window_hours);
    const parts = [];
    if (typeof plan.plan === 'string' && plan.plan.trim()) parts.push(plan.plan.trim());
    if (Number.isFinite(hours) && hours > 0) parts.push(hours + 'h');
    const label = parts.length ? parts.join(' · ') : 'CodingPlan';
    const window = {
      label: label.slice(0, 120),
      remainingPercent: remaining,
    };
    if (Number.isFinite(hours) && hours > 0) window.windowMinutes = Math.round(hours * 60);
    const resetsAt = parseResetMs(item.resets_at);
    if (resetsAt) window.resetsAt = resetsAt;
    windows.push(window);
  }
  if (!windows.length) return null;
  return { updatedAt: Date.now(), windows };
}

async function harnessStatus() {
  const exe = findAtomcode();
  if (!exe) {
    return {
      available: false,
      reason: 'not-installed',
      message: '未检测到 AtomCode CLI，请先安装 AtomCode 并确认 atomcode 在 PATH 中。',
      models: [],
    };
  }
  let status;
  try {
    status = await readStatus(exe);
  } catch (error) {
    return {
      available: false,
      reason: 'status-failed',
      message: 'AtomCode 状态检查失败：' + cleanMessage(error, '无法运行 atomcode status'),
      models: [],
    };
  }
  const version = typeof status.version === 'string' ? status.version.slice(0, 64) : undefined;
  if (status.authenticated !== true) {
    return {
      available: false,
      reason: 'not-authenticated',
      message: '请先在终端运行 atomcode login 登录 AtomCode 账号。',
      version,
      models: [],
    };
  }
  const models = await readModels(exe);
  return {
    available: true,
    version,
    models,
    plan: status.codingplan && typeof status.codingplan.plan === 'string' ? status.codingplan.plan : undefined,
  };
}

async function harnessUsage() {
  if (usageCache && Date.now() - usageCache.at < USAGE_CACHE_TTL_MS) {
    return usageCache.value;
  }
  const exe = findAtomcode();
  if (!exe) return null;
  let status;
  try {
    status = await readStatus(exe);
  } catch {
    return null;
  }
  if (status.authenticated !== true) return null;
  const value = buildUsageSnapshot(status);
  usageCache = { at: Date.now(), value };
  return value;
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  try {
    if (request.method === 'harness/status') {
      reply({ jsonrpc: '2.0', id: request.id, result: await harnessStatus() });
      return;
    }
    if (request.method === 'usage') {
      reply({ jsonrpc: '2.0', id: request.id, result: await harnessUsage() });
      return;
    }
  } catch (error) {
    reply({
      jsonrpc: '2.0',
      id: request.id,
      error: { code: -32603, message: cleanMessage(error, 'AtomCode worker failed') },
    });
    return;
  }
  reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
});
