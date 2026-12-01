// File-backed run store (single host, single writer). Each run is a directory:
//   run.json        current snapshot (atomic replace)
//   events.jsonl    append-only event log; seq strictly increasing; every event is written before it is broadcast
//   artifact.zip    the exact bytes that were verified (only if export verification passed)
import { mkdirSync, writeFileSync, renameSync, readFileSync, appendFileSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const TERMINAL = new Set(['completed_reproduced', 'completed_no_divergence', 'inconclusive', 'cancelled', 'failed']);

export class RunStore {
  constructor(dir) {
    this.dir = join(dir, 'runs');
    mkdirSync(this.dir, { recursive: true });
    this.listeners = new Map(); // runId -> Set<fn>
    this.cache = new Map();
  }

  isId(id) { return typeof id === 'string' && ID.test(id); }
  path(id, f) { return join(this.dir, id, f); }

  create(fields) {
    const id = randomUUID();
    mkdirSync(join(this.dir, id));
    const run = { id, state: 'queued', seq: 0, createdAt: new Date().toISOString(), updatedAt: null, finishedAt: null, ...fields };
    this.save(run);
    writeFileSync(this.path(id, 'events.jsonl'), '');
    return run;
  }

  save(run) {
    run.updatedAt = new Date().toISOString();
    const tmp = this.path(run.id, `run.json.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(run));
    renameSync(tmp, this.path(run.id, 'run.json'));
    this.cache.set(run.id, run);
  }

  get(id) {
    if (!this.isId(id)) return null;
    if (this.cache.has(id)) return this.cache.get(id);
    const p = this.path(id, 'run.json');
    if (!existsSync(p)) return null;
    const run = JSON.parse(readFileSync(p, 'utf8'));
    this.cache.set(id, run);
    return run;
  }

  /** Persist then broadcast. Returns the stored event. */
  append(run, type, data = {}) {
    run.seq += 1;
    const ev = { seq: run.seq, type, at: new Date().toISOString(), data };
    appendFileSync(this.path(run.id, 'events.jsonl'), `${JSON.stringify(ev)}\n`);
    this.save(run);
    for (const fn of this.listeners.get(run.id) ?? []) fn(ev);
    return ev;
  }

  events(id, after = 0) {
    const p = this.path(id, 'events.jsonl');
    if (!existsSync(p)) return [];
    return readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.seq > after);
  }

  subscribe(id, fn) {
    if (!this.listeners.has(id)) this.listeners.set(id, new Set());
    this.listeners.get(id).add(fn);
    return () => this.listeners.get(id)?.delete(fn);
  }

  saveArtifact(id, buf) { writeFileSync(this.path(id, 'artifact.zip'), buf); }
  artifact(id) { const p = this.path(id, 'artifact.zip'); return existsSync(p) ? readFileSync(p) : null; }

  all() {
    return readdirSync(this.dir).filter((d) => this.isId(d)).map((d) => this.get(d)).filter(Boolean);
  }

  /** After a restart nothing is still executing: mark interrupted runs failed (never silently complete). */
  reconcile() {
    for (const run of this.all()) {
      if (!TERMINAL.has(run.state)) {
        run.state = 'failed';
        run.message = 'The server restarted while this investigation was running. Its evidence up to that point is kept; start a new run.';
        run.finishedAt = new Date().toISOString();
        this.append(run, 'run.completed', { state: run.state, message: run.message, reason: 'WORKER_LOST' });
      }
    }
  }

  /** Delete runs older than maxAgeMs (evidence retention). */
  prune(maxAgeMs) {
    const cutoff = Date.now() - maxAgeMs;
    for (const d of readdirSync(this.dir)) {
      if (!this.isId(d)) continue;
      const p = join(this.dir, d);
      if (statSync(p).mtimeMs < cutoff && TERMINAL.has(this.get(d)?.state)) {
        rmSync(p, { recursive: true, force: true });
        this.cache.delete(d);
      }
    }
  }
}
