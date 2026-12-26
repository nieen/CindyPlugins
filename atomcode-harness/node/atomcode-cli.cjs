'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function pathDirs() {
  const raw = process.env.PATH || process.env.Path || '';
  return raw.split(path.delimiter).filter(Boolean);
}

/**
 * Locate the AtomCode CLI on this computer.
 * Returns { command, shell, path } or null.
 */
function findAtomcode() {
  const candidates = [];
  if (process.env.ATOMCODE_PATH) candidates.push(process.env.ATOMCODE_PATH);
  if (process.env.ATOMCODE_CLI) candidates.push(process.env.ATOMCODE_CLI);

  const home = os.homedir();
  const names = process.platform === 'win32'
    ? ['atomcode.exe', 'atomcode.cmd', 'atomcode.bat']
    : ['atomcode'];

  const extraDirs = [];
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    extraDirs.push(
      path.join(local, 'AtomCode'),
      path.join(local, 'Programs', 'AtomCode'),
      path.join(home, '.atomcode', 'bin'),
      path.join(home, 'AppData', 'Roaming', 'npm'),
    );
  } else {
    extraDirs.push(
      path.join(home, '.atomcode', 'bin'),
      path.join(home, '.local', 'bin'),
      '/usr/local/bin',
      '/opt/homebrew/bin',
    );
  }
  for (const dir of extraDirs) {
    for (const name of names) candidates.push(path.join(dir, name));
  }
  for (const dir of pathDirs()) {
    for (const name of names) candidates.push(path.join(dir, name));
  }

  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const key = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!isFile(candidate)) continue;
    const ext = path.extname(candidate).toLowerCase();
    if (process.platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
      return { command: candidate, shell: true, path: candidate };
    }
    return { command: candidate, shell: false, path: candidate };
  }
  return null;
}

function spawnAtomcode(exe, args, options = {}) {
  const opts = Object.assign({ windowsHide: true }, options, {
    shell: Boolean(exe.shell),
  });
  return spawn(exe.command, args, opts);
}

/**
 * Run AtomCode with fixed arguments and collect stdout/stderr.
 */
function runAtomcodeJson(exe, args, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnAtomcode(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      reject(new Error(`AtomCode command timed out: ${args[0] || ''}`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 2 * 1024 * 1024) stdout = stdout.slice(-1024 * 1024);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 256 * 1024) stderr = stderr.slice(-128 * 1024);
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const message = stderr.trim().split(/\r?\n/).filter((line) => !/Console code pages before TUI setup|The TUI will request UTF-8|Legacy console paths|cmd\.exe \/c "chcp/.test(line)).join('\n');
        reject(new Error(message || `AtomCode exited with code ${code ?? signal}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

module.exports = { findAtomcode, spawnAtomcode, runAtomcodeJson };
