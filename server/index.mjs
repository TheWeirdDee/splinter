// Splinter HTTP server: static site + investigation API. Node built-ins only.
// Public users can start ONE thing: an approved, hosted case by ID. Commands, configs, credentials and destinations are
// all server-side. Every response that could carry private data is no-store.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import { RunStore, TERMINAL } from './store.mjs';
import { listCases } from '../engine/case.mjs';
import { runInvestigation } from '../engine/investigation.mjs';
import { runReference } from '../engine/reference.mjs';
import { runKiro } from '../engine/kiro.mjs';
import { dispatchCrewTask, crewHealth, crewConfig } from '../engine/crew.mjs';
import { buildExport, verifyExport } from '../engine/export.mjs';

const pexec = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(root, 'web');
const env = process.env;
export const config = {
  port: Number(env.PORT || 8080),
  host: env.HOST || '0.0.0.0',
  dataDir: env.SPLINTER_DATA_DIR || join(root, '.data'),
  publicUrl: (env.SPLINTER_PUBLIC_URL || '').replace(/\/$/, ''),
  maxActive: Number(env.SPLINTER_MAX_ACTIVE || 1),
  startsPerHour: Number(env.SPLINTER_STARTS_PER_HOUR || 6),
  retentionDays: Number(env.SPLINTER_RETENTION_DAYS || 14),
  trustProxy: env.SPLINTER_TRUST_PROXY === '1',
  kiroBin: env.SPLINTER_KIRO_BIN || 'kiro-cli',
  kiroModel: env.SPLINTER_KIRO_MODEL || undefined,
};

const store = new RunStore(config.dataDir);
const active = new Map(); // runId -> { cancelled: boolean }
const starts = new Map(); // ip -> timestamps
const idempotency = new Map(); // key -> { runId, at }
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// ---------- helpers ----------
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};
const fail = (res, status, code, message, retryable = false, headers = {}) => json(res, status, { error: { code, message, retryable } }, headers);
const clientIp = (req) => (config.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '') || req.socket.remoteAddress || 'unknown';

async function readBody(req, limit = 2048) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const publicCase = (c) => ({
  id: c.id, version: c.version, title: c.title, summary: c.summary, provenance: c.provenance, transport: c.transport,
  target: c.target, control: c.control, tools: c.spec.tools.length, units: c.units.length, budget: c.budget, predicateHash: c.predicateHash,
});
const hostedCases = () => listCases().filter((c) => c.hosted);

const publicRun = (run) => ({
  id: run.id, caseId: run.caseId, state: run.state, message: run.message ?? null, seq: run.seq, createdAt: run.createdAt,
  finishedAt: run.finishedAt, result: run.result ?? null, artifact: run.artifact ?? null,
});

// ---------- readiness (cached; never exposes account details) ----------
let readyCache = { at: 0, value: null };
async function readiness() {
  if (Date.now() - readyCache.at < 60_000 && readyCache.value) return readyCache.value;
  const out = { kiro: { installed: false, version: null }, crew: { reachable: false }, cases: hostedCases().length, busy: active.size >= config.maxActive };
  try {
    const { stdout } = await pexec(config.kiroBin, ['--version'], { timeout: 10_000 });
    out.kiro = { installed: true, version: stdout.trim().split(/\s+/).pop() ?? null };
  } catch { /* not installed */ }
  out.crew = { reachable: (await crewHealth()).reachable };
  readyCache = { at: Date.now(), value: out };
  return out;
}

// ---------- running an investigation ----------
function environmentInfo(extra) {
  return { os: `${os.type()} ${os.release()} ${os.arch()}`, node: process.version, ...extra };
}

async function execute(run, kase) {
  const ctl = { cancelled: false };
  active.set(run.id, ctl);
  run.state = 'baseline';
  store.append(run, 'run.state_changed', { state: run.state });
  let kiroCli = null;
  try { kiroCli = (await pexec(config.kiroBin, ['--version'], { timeout: 10_000 })).stdout.trim(); } catch { /* recorded as null */ }
  try {
    const result = await runInvestigation({
      kase,
      cancelled: () => ctl.cancelled,
      emit: (type, data) => {
        if (type === 'stage' && data.stage && run.state !== data.stage) {
          run.state = data.stage;
          store.append(run, 'run.state_changed', { state: run.state });
        }
        store.append(run, type, data);
      },
      runners: {
        reference: runReference,
        kiro: (o) => runKiro({ ...o, kiroBin: config.kiroBin, model: config.kiroModel }),
        crew: ({ task, cancelled }) => dispatchCrewTask({ task, cancelled, cfg: crewConfig() }).catch((e) => ({ ok: false, taskId: null, outcome: null, result: '', credits: null, elapsed: null, error: `Crew unreachable: ${String(e?.message ?? e).slice(0, 160)}` })),
        exporter: async (x) => {
          const kiroClient = x.verification.at(-1)?.target?.clientInfo;
          const art = buildExport({
            ...x, runId: run.id, createdAt: new Date().toISOString(),
            environment: environmentInfo({ kiroCli, kiroClient: kiroClient ? `${kiroClient.name} ${kiroClient.version}` : null, referenceSdk: x.verification.at(-1)?.reference?.clientVersion ?? null }),
          });
          const v = await verifyExport(art.zip, { repetitions: kase.budget.verifyRepetitions });
          if (v.status === 'verified') store.saveArtifact(run.id, art.zip);
          return { status: v.status, reason: v.reason, sha256: art.sha256, name: art.name, manifest: art.manifest };
        },
      },
    });
    run.state = result.state;
    run.message = result.message;
    run.result = {
      probeCount: result.probeCount,
      trace: result.trace,
      reduction: result.reduction ?? null,
      reducedSpec: result.reducedSpec ?? null,
      originalSpec: kase.spec,
      baselineReasons: result.baselineReasons ?? null,
    };
    run.artifact = result.artifact ? { status: result.artifact.status, reason: result.artifact.reason, sha256: result.artifact.sha256, name: result.artifact.name, manifest: result.artifact.manifest } : null;
  } catch (e) {
    run.state = 'failed';
    run.message = 'Splinter hit an internal error. The evidence gathered so far is kept.';
    store.append(run, 'run.warning', { code: 'INTERNAL_ERROR', detail: String(e?.message ?? e).slice(0, 200) });
  } finally {
    active.delete(run.id);
    run.finishedAt = new Date().toISOString();
    store.append(run, 'run.finished', { state: run.state, message: run.message });
  }
}

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health' && req.method === 'GET') return json(res, 200, { ok: true, version: pkg.version });
  if (p === '/api/ready' && req.method === 'GET') return json(res, 200, await readiness());
  if (p === '/api/cases' && req.method === 'GET') return json(res, 200, { cases: hostedCases().map(publicCase) });

  if (p === '/api/runs' && req.method === 'POST') {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return fail(res, 415, 'INVALID_INPUT', 'Send JSON.');
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return e.status === 413 ? fail(res, 413, 'INPUT_TOO_LARGE', 'Request too large.') : fail(res, 400, 'INVALID_INPUT', 'Body must be JSON.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'caseId') || typeof body.caseId !== 'string') {
      return fail(res, 400, 'INVALID_INPUT', 'Only {"caseId": "<approved case>"} is accepted.');
    }
    const kase = hostedCases().find((c) => c.id === body.caseId);
    if (!kase) return fail(res, 404, 'NOT_FOUND', 'No approved case with that ID.');
    const key = String(req.headers['idempotency-key'] ?? '');
    if (key && key.length <= 100 && idempotency.has(key)) {
      const prior = store.get(idempotency.get(key).runId);
      if (prior) return json(res, 200, { run: publicRun(prior), reused: true });
    }
    // A run of this case already in progress is shared rather than duplicated (double clicks, several judges).
    const running = [...active.keys()].map((id) => store.get(id)).find((r) => r && r.caseId === kase.id);
    if (running) return json(res, 200, { run: publicRun(running), reused: true });
    if (active.size >= config.maxActive) return fail(res, 429, 'QUEUE_FULL', 'Runner is busy. Retry when a slot is available.', true, { 'retry-after': '60' });
    const ip = clientIp(req);
    const recent = (starts.get(ip) ?? []).filter((t) => Date.now() - t < 3_600_000);
    if (recent.length >= config.startsPerHour) return fail(res, 429, 'RATE_LIMITED', 'Too many investigations from this address. Try again later.', true, { 'retry-after': '600' });
    starts.set(ip, [...recent, Date.now()]);
    const run = store.create({ caseId: kase.id, caseVersion: kase.version, predicateHash: kase.predicateHash, specDigest: kase.specDigest });
    if (key && key.length <= 100) idempotency.set(key, { runId: run.id, at: Date.now() });
    store.append(run, 'run.created', { caseId: kase.id, predicateHash: kase.predicateHash, units: kase.units.length, tools: kase.spec.tools.length });
    execute(run, kase); // runs in the background; state is persisted as it goes
    return json(res, 202, { run: publicRun(run), reused: false });
  }

  const m = p.match(/^\/api\/runs\/([^/]+)(\/events|\/artifact|\/issue)?$/);
  if (m && req.method === 'GET') {
    const run = store.get(m[1]);
    if (!run) return fail(res, 404, 'NOT_FOUND', 'Investigation not found.');
    if (!m[2]) return json(res, 200, { run: publicRun(run), active: active.has(run.id) });
    if (m[2] === '/events') return sse(req, res, run, url);
    if (m[2] === '/artifact' || m[2] === '/issue') {
      if (run.artifact?.status !== 'verified') return fail(res, 404, 'NOT_FOUND', 'No verified package is available for this investigation.');
      const zip = store.artifact(run.id);
      if (!zip) return fail(res, 410, 'EXPIRED', 'This package has expired. Run the investigation again.');
      if (m[2] === '/artifact') {
        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${run.artifact.name}"`, 'cache-control': 'no-store', 'x-content-sha256': run.artifact.sha256, 'content-length': zip.length });
        return res.end(zip);
      }
      const { readZip } = await import('../engine/lib/zip.mjs');
      const issue = readZip(zip).find((e) => e.name === 'issue.md');
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(issue?.data ?? '');
    }
  }
  return fail(res, 404, 'NOT_FOUND', 'Not found.');
}

function sse(req, res, run, url) {
  const after = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0) || 0;
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const send = (ev) => res.write(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  let last = after;
  for (const ev of store.events(run.id, after)) { send(ev); last = ev.seq; }
  const current = store.get(run.id);
  if (TERMINAL.has(current.state) && !active.has(run.id)) { res.write('event: end\ndata: {}\n\n'); return res.end(); }
  const unsub = store.subscribe(run.id, (ev) => {
    if (ev.seq <= last) return;
    last = ev.seq;
    send(ev);
    if (ev.type === 'run.finished') { res.write('event: end\ndata: {}\n\n'); cleanup(); res.end(); }
  });
  const hb = setInterval(() => res.write(': heartbeat\n\n'), 15_000);
  const cleanup = () => { clearInterval(hb); unsub(); };
  req.on('close', cleanup);
}

// ---------- static ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json', '.mp4': 'video/mp4', '.webm': 'video/webm' };
const SECURITY = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
const ROUTES = { '/': 'index.html', '/investigate': 'investigate.html', '/docs': 'docs.html' };

function serveStatic(req, res, url) {
  let file = ROUTES[url.pathname];
  let status = 200;
  if (!file && /^\/runs\/[0-9a-f-]{36}$/.test(url.pathname)) file = 'investigate.html';
  if (!file) file = url.pathname.slice(1);
  const full = normalize(join(WEB, file));
  if (!full.startsWith(WEB + sep) || !existsSync(full) || !statSync(full).isFile() || file.startsWith('_')) {
    status = 404;
    file = '404.html';
  }
  const target = status === 404 ? join(WEB, '404.html') : full;
  const ext = extname(target);
  const immutable = /\/assets\//.test(url.pathname) && ext !== '.html';
  res.writeHead(status, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-cache' : immutable ? 'public, max-age=86400' : 'public, max-age=3600', ...SECURITY });
  if (req.method === 'HEAD') return res.end();
  res.end(readFileSync(target));
}

export function createApp() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'INVALID_INPUT', 'Method not allowed.');
      return serveStatic(req, res, url);
    } catch (e) {
      if (!res.headersSent) fail(res, 500, 'INTERNAL_ERROR', 'Something went wrong. Try again.');
      else res.end();
      console.error(JSON.stringify({ level: 'error', msg: 'request failed', path: url.pathname, err: String(e?.message ?? e).slice(0, 300) }));
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  store.reconcile();
  store.prune(config.retentionDays * 86_400_000);
  setInterval(() => store.prune(config.retentionDays * 86_400_000), 3_600_000).unref();
  createApp().listen(config.port, config.host, () => {
    console.log(JSON.stringify({ level: 'info', msg: 'splinter listening', port: config.port, cases: hostedCases().map((c) => c.id) }));
  });
}
