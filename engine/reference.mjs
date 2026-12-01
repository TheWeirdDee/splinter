// Run the reference client in a fresh Node process and return a typed observation.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * @param {{ specPath: string, target: string, obsPath?: string, timeoutMs?: number }} o
 * @returns {Promise<{ status: 'observed'|'failed'|'timeout', exposed: boolean, called: boolean, callResult: string|null,
 *   listed: string[]|null, clientVersion: string|null, stage: string|null, error: string|null, durationMs: number }>}
 */
export function runReference({ specPath, target, obsPath, timeoutMs = 45_000 }) {
  const started = Date.now();
  return new Promise((resolve) => {
    const args = [join(here, 'reference-client.mjs'), specPath, target, ...(obsPath ? [obsPath] : [])];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let out = '';
    child.stdout.on('data', (b) => { if (out.length < 1_000_000) out += b; });
    child.stderr.resume();
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      let r = null;
      try { r = JSON.parse(out.trim().split('\n').pop() ?? ''); } catch { /* handled below */ }
      if (!r) return resolve({ status: code === null ? 'timeout' : 'failed', exposed: false, called: false, callResult: null, listed: null, clientVersion: null, stage: null, error: `reference exited ${code} without a result`, durationMs });
      const ok = !r.error && r.stage === 'done';
      resolve({
        status: r.error === 'timeout' ? 'timeout' : ok ? 'observed' : 'failed',
        exposed: !!r.exposed,
        called: !!r.called && r.callResult === `splinter-probe:${target}:ok`,
        callResult: r.callResult ?? null,
        listed: r.listed ?? null,
        clientVersion: r.clientVersion ?? null,
        stage: r.stage ?? null,
        error: r.error ?? null,
        durationMs,
      });
    });
  });
}
