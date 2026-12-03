import { spawn } from 'node:child_process';

// Each POSIX subprocess owns a process group, including its MCP children.
export function runProcess(command, args, { timeoutMs = 180000, cancelled = () => false, maxOutput = 1000000, ...options } = {}) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', truncated = false, timedOut = false, settled = false;
    const child = spawn(command, args, { ...options, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = () => {
      if (!child.pid) return;
      try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {}
    };
    const collect = (which, chunk) => {
      const s = chunk.toString();
      if (which === 'out') { truncated ||= stdout.length + s.length > maxOutput; stdout = (stdout + s).slice(0, maxOutput); }
      else { truncated ||= stderr.length + s.length > 32000; stderr = (stderr + s).slice(0, 32000); }
    };
    child.stdout.on('data', (b) => collect('out', b));
    child.stderr.on('data', (b) => collect('err', b));
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const poll = setInterval(() => { if (cancelled()) kill(); }, 100);
    const finish = (code, error = null) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearInterval(poll); kill();
      resolve({ code, exitCode: code, stdout, stderr, out: stdout, err: stderr, timedOut, truncated, error });
    };
    child.on('error', (e) => finish(127, e.code ?? 'SPAWN_ERROR'));
    child.on('close', (code) => finish(code ?? -1));
  });
}
