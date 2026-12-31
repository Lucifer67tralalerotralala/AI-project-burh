// Command execution for Studio Desk's "Full access" mode: no sandbox, no approval prompts.
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');

const MAX_KEEP = 200000; // characters of each stream kept in memory (tail)
const EXIT_GRACE_MS = 400; // after the shell exits, wait this long for buffered output, then stop waiting on the pipes
// Unbuffered, UTF-8 output so Python/Node scripts stream and never stall on a full pipe buffer.
const cmdEnv = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', NO_COLOR: '1', FORCE_COLOR: '0' };

function shellSpec(command, shell) {
  if (process.platform === 'win32') {
    if (shell === 'powershell') {
      return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], verbatim: false };
    }
    if (shell === 'bash') return { file: 'bash', args: ['-c', command], verbatim: false };
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], verbatim: true };
  }
  const bash = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  return { file: shell === 'sh' ? '/bin/sh' : bash, args: ['-c', command], verbatim: false };
}

function killTree(child) {
  if (!child || child.killed || !child.pid) return;
  try {
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
    else process.kill(-child.pid, 'SIGKILL');
  } catch { try { child.kill('SIGKILL'); } catch {} }
}

function runCommand({ command, cwd, shell, timeoutMs = 120000, signal, onOutput }) {
  return new Promise((resolve) => {
    const spec = shellSpec(command, shell);
    let child;
    try {
      child = spawn(spec.file, spec.args, {
        cwd, env: cmdEnv, windowsHide: true, windowsVerbatimArguments: spec.verbatim,
        detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      return resolve({ exitCode: null, stdout: '', stderr: String(e.message || e), timedOut: false, cancelled: false });
    }
    let stdout = '', stderr = '', timedOut = false, cancelled = false, settled = false, truncated = false;
    const keep = (cur, chunk) => { const next = cur + chunk; if (next.length > MAX_KEEP) { truncated = true; return next.slice(-MAX_KEEP); } return next; };
    const progress = () => { if (onOutput) { try { onOutput(stdout + (stderr ? `\n[stderr]\n${stderr}` : '')); } catch {} } };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout = keep(stdout, d); progress(); });
    child.stderr.on('data', (d) => { stderr = keep(stderr, d); progress(); });
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const onAbort = () => { cancelled = true; killTree(child); };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    const finish = (exitCode, extraErr) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (extraErr) stderr = keep(stderr, extraErr);
      resolve({ exitCode, stdout, stderr, timedOut, cancelled, truncated });
    };
    child.on('error', (e) => finish(null, String(e.message || e)));
    // 'close' only fires once every pipe is closed. If the command left a child process running (a server, `start x`,
    // `cmd &`), that child keeps the pipes open and 'close' never comes, so the tool looked stuck until the timeout.
    // 'exit' means the command itself is done: give buffered output a moment to drain, then finish regardless.
    child.on('exit', (code) => setTimeout(() => {
      try { child.stdout.destroy(); child.stderr.destroy(); } catch {}
      finish(code);
    }, EXIT_GRACE_MS));
    child.on('close', (code) => finish(code));
  });
}

// Start a long-running process (dev server, watcher, GUI app) and return immediately.
function spawnBackground({ command, cwd, shell }) {
  const spec = shellSpec(command, shell);
  const child = spawn(spec.file, spec.args, { cwd, env: process.env, windowsHide: true, windowsVerbatimArguments: spec.verbatim, detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return { pid: child.pid };
}

module.exports = { runCommand, spawnBackground };
