const HARNESS_ID = 'atomcode';
const MODES = ['default', 'acceptEdits', 'auto', 'plan'];
let publishing = null;

function sanitizeModels(models) {
  if (!Array.isArray(models)) return [];
  const result = [];
  const seen = new Set();
  for (const model of models) {
    if (!model || typeof model !== 'object') continue;
    if (typeof model.id !== 'string' || !model.id || model.id.length > 256) continue;
    if (typeof model.name !== 'string' || !model.name.trim()) continue;
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    const entry = {
      id: model.id,
      name: model.name.trim().slice(0, 200),
    };
    if (typeof model.description === 'string' && model.description.trim()) {
      entry.description = model.description.trim().slice(0, 200);
    }
    if (typeof model.group === 'string' && model.group.trim()) {
      entry.group = model.group.trim().slice(0, 200);
    }
    if (Array.isArray(model.efforts)) {
      const efforts = model.efforts.filter((value) => (
        ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value)
      ));
      if (efforts.length) {
        entry.efforts = efforts;
        if (typeof model.defaultEffort === 'string' && efforts.includes(model.defaultEffort)) {
          entry.defaultEffort = model.defaultEffort;
        }
      }
    }
    result.push(entry);
    if (result.length >= 200) break;
  }
  return result;
}

function buildEntry(status) {
  const entry = {
    id: HARNESS_ID,
    available: Boolean(status.available),
    reportsUsage: true,
  };
  if (typeof status.version === 'string' && status.version.trim()) {
    entry.version = status.version.trim().slice(0, 64);
  }
  if (status.available) {
    entry.modes = MODES.slice();
    entry.defaultMode = 'default';
    entry.models = sanitizeModels(status.models);
  } else {
    if (typeof status.reason === 'string' && /^[a-z0-9-]+$/.test(status.reason)) {
      entry.reason = status.reason;
    }
    entry.message = String(status.message || 'AtomCode 当前不可用').slice(0, 200);
  }
  return entry;
}

async function publishHarness() {
  if (publishing) return publishing;
  publishing = (async () => {
    try {
      const response = await cindy.node.request({
        method: 'harness/status',
        params: {},
        timeoutMs: 25000,
      });
      if (!response.ok) return;
      const entry = buildEntry(response.result || {});
      await fetch('/harnesses', {
        method: 'PUT',
        body: JSON.stringify({ harnesses: [entry] }),
      });
    } catch {
      // Older hosts without /harnesses or a temporarily stopped worker; stay silent.
    }
  })().finally(() => {
    publishing = null;
  });
  return publishing;
}

cindy.onHostMessage(async function (msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'harnesses-refresh-requested') {
    await publishHarness();
  }
});

publishHarness();
