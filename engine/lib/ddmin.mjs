// Failure-preserving reduction over typed removal units (delta debugging, Zeller & Hildebrandt 2002), followed by a
// single-removal neighbour check. The oracle is injected; it runs real paired probes in production and must return
// 'SAME_FAILURE' | 'DIFFERENT_OR_PASS' | 'UNRESOLVED'. Only SAME_FAILURE accepts a removal. Priority candidates
// (for example a validated Crew proposal) are tried first, in the order given, before the systematic search.

import { digest } from './canonical.mjs';

/**
 * @param {object} o
 * @param {string[]} o.units                     all removable units of the original candidate (sorted)
 * @param {(removed: string[]) => {valid: boolean, reason: string|null}} o.validate
 * @param {(removed: string[], purpose: string) => Promise<'SAME_FAILURE'|'DIFFERENT_OR_PASS'|'UNRESOLVED'>} o.oracle
 * @param {string[][]} [o.priority]              removal sets to try first (each a subset of units)
 * @param {number} o.maxTrials                   oracle invocations allowed for exploration
 * @param {(e: object) => void} [o.onEvent]
 * @param {() => boolean} [o.cancelled]
 */
export async function reduce({ units, validate, oracle, priority = [], maxTrials, onEvent = () => {}, cancelled = () => false }) {
  let removed = /** @type {string[]} */ ([]);
  let trials = 0;
  const seen = new Map(); // key -> verdict (exploration only)
  const key = (r) => [...r].sort().join('\u0000');
  const remaining = () => units.filter((u) => !removed.includes(u));

  /** @returns {Promise<'SAME_FAILURE'|'DIFFERENT_OR_PASS'|'UNRESOLVED'|'INVALID'|'BUDGET'|'CACHED_SAME'|'CANCELLED'>} */
  const trial = async (extra, purpose, source) => {
    const next = [...new Set([...removed, ...extra])].sort();
    if (next.length === removed.length) return 'INVALID';
    const v = validate(next);
    const current = validate(removed);
    if(v.valid && v.spec && current.spec && digest(v.spec)===digest(current.spec)) {
      onEvent({type:'candidate.rejected',removing:extra,reason:'removal makes no change to the current candidate',source});
      return 'INVALID';
    }
    if (!v.valid) {
      onEvent({ type: 'candidate.rejected', removing: extra, reason: v.reason, source });
      return 'INVALID';
    }
    const k = key(next);
    if (seen.has(k)) return seen.get(k);
    if (cancelled()) return 'CANCELLED';
    if (trials >= maxTrials) return 'BUDGET';
    trials += 1;
    onEvent({ type: 'experiment.started', trial: trials, removing: extra, removed: next, candidateDigest: v.spec ? digest(v.spec) : null, source, purpose });
    const verdict = await oracle(next, purpose);
    seen.set(k, verdict);
    const accepted = verdict === 'SAME_FAILURE';
    onEvent({ type: 'experiment.completed', trial: trials, removing: extra, removed: next, candidateDigest: v.spec ? digest(v.spec) : null, source, purpose, verdict, accepted });
    if (accepted) removed = next;
    return verdict;
  };

  let stop = null;
  for (const p of priority) {
    const r = await trial(p.filter((u) => units.includes(u)), 'explore', 'crew');
    if (r === 'BUDGET' || r === 'CANCELLED') { stop = r; break; }
  }

  // ddmin over the remaining units: try removing each chunk (complement of keeping it).
  let n = 2;
  while (!stop && remaining().length > 0) {
    const rem = remaining();
    const size = Math.ceil(rem.length / Math.min(n, rem.length));
    const chunks = [];
    for (let i = 0; i < rem.length; i += size) chunks.push(rem.slice(i, i + size));
    let progressed = false;
    for (const chunk of chunks) {
      const r = await trial(chunk, 'explore', 'ddmin');
      if (r === 'BUDGET' || r === 'CANCELLED') { stop = r; break; }
      if (r === 'SAME_FAILURE') { progressed = true; break; }
    }
    if (stop) break;
    if (progressed) n = Math.max(2, n - 1);
    else if (n < rem.length) n = Math.min(rem.length, n * 2);
    else break;
  }

  // Single-removal neighbours of the final candidate: each remaining unit removed alone must NOT keep the failure.
  const neighbours = [];
  let changed = true;
  while (!stop && changed) {
    changed = false;
    neighbours.length = 0;
    for (const u of remaining()) {
      const r = await trial([u], 'neighbour', 'neighbour');
      if (r === 'BUDGET' || r === 'CANCELLED') { stop = r; break; }
      if (r === 'SAME_FAILURE') { changed = true; break; }
      neighbours.push({ unit: u, verdict: r });
    }
  }
  const eligible = neighbours.filter((x) => x.verdict !== 'INVALID');
  const oneMinimal = !stop && eligible.every((x) => x.verdict === 'DIFFERENT_OR_PASS');
  return { removed, retained: remaining(), trials, stoppedBy: stop, neighbours, oneMinimal };
}
