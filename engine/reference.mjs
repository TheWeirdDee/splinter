// Run the reference client in a fresh Node process and return a typed observation.
import { runProcess } from './lib/process.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * @param {{ specPath: string, target: string, obsPath?: string, timeoutMs?: number }} o
 * @returns {Promise<{ status: 'observed'|'failed'|'timeout', exposed: boolean, called: boolean, callResult: string|null,
 *   listed: string[]|null, clientVersion: string|null, stage: string|null, error: string|null, durationMs: number }>}
 */
export async function runReference({ specPath, target, obsPath, timeoutMs = 45_000, cancelled = () => false }) {
  const started = Date.now();
  const args = [join(here, 'reference-client.mjs'), specPath, target, ...(obsPath ? [obsPath] : [])];
  const { code, stdout: out, stderr, timedOut } = await runProcess(process.execPath, args, { timeoutMs, cancelled });
      const durationMs = Date.now() - started;
      let r = null;
      try { r = JSON.parse(out.trim().split('\n').pop() ?? ''); } catch { /* handled below */ }
      if (!r) return ({ status: timedOut ? 'timeout' : 'failed', exposed: false, called: false, callResult: null, listed: null, clientVersion: null, stage: null, error: `reference exited ${code} without a result`, durationMs });
      const ok = !r.error && r.stage === 'done';
      // The probe's success reply: its fixed text, or the structured result the case declares for a tool with an outputSchema.
      let structured = null;
      try { const v = JSON.parse(readFileSync(specPath, 'utf8')).structuredResults?.[target]; if (v) structured = JSON.stringify(v); } catch { /* unreadable spec: fixed text only */ }
      const expected = new Set([`splinter-probe:${target}:ok`, 'upstream-call-ok', ...(structured ? [structured] : [])]);
      return ({
        status: r.error === 'timeout' ? 'timeout' : ok ? 'observed' : 'failed',
        exposed: !!r.exposed,
        called: !!r.called && expected.has(r.callResult),
        callResult: r.callResult ?? null,
        listed: r.listed ?? null,
        clientVersion: r.clientVersion ?? null,
        stage: r.stage ?? null,
        error: r.error ?? null, sdkEra: r.sdkEra ?? 'legacy', observations: r.observations ?? [], protocolVersion: r.protocolVersion ?? null, stderr,
        durationMs,
      });
}
