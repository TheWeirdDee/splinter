// Splinter HTTP server: static site + investigation API. Node built-ins only.
// Public users can start ONE thing: an approved, hosted case by ID. Commands, configs, credentials and destinations are
// all server-side. Every response that could carry private data is no-store.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import { timingSafeEqual, createHash } from 'node:crypto';
import { redact } from '../engine/lib/privacy.mjs';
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
// Content hash of the stylesheets and scripts: asset links carry it so a deploy is never masked by a day-long cache.
const ASSET_VERSION = (() => { const h = createHash('sha256'); for (const n of readdirSync(join(WEB, 'assets')).filter((n) => /\.(css|js)$/.test(n)).sort()) h.update(n).update(readFileSync(join(WEB, 'assets', n))); return h.digest('hex').slice(0, 12); })();
const env = process.env;
const positive = (name, fallback, max) => {
  const n = Number(env[name] ?? fallback);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`Invalid ${name}`);
  return n;
};
export const config = {
  port: positive('PORT', 8080, 65535),
  host: env.HOST || '127.0.0.1',
  mode: env.SPLINTER_MODE || 'local',
  adminToken: env.SPLINTER_ADMIN_TOKEN || '',
  maxRunMs: positive('SPLINTER_MAX_RUN_MS', 1800000, 7200000),
  dataDir: env.SPLINTER_DATA_DIR || join(root, '.data'),
  publicUrl: (env.SPLINTER_PUBLIC_URL || '').replace(/\/$/, ''),
  maxActive: positive('SPLINTER_MAX_ACTIVE', 1, 8),
  startsPerHour: positive('SPLINTER_STARTS_PER_HOUR', 6, 1000),
  retentionDays: positive('SPLINTER_RETENTION_DAYS', 14, 365),
  trustProxy: env.SPLINTER_TRUST_PROXY === '1',
  kiroBin: env.SPLINTER_KIRO_BIN || 'kiro-cli',
  kiroModel: env.SPLINTER_KIRO_MODEL || undefined,
  alertWebhook: env.SPLINTER_ALERT_WEBHOOK || '',
};

if (!['local', 'public'].includes(config.mode)) throw new Error('SPLINTER_MODE must be local or public');
if(config.publicUrl && (!/^https?:\/\//.test(config.publicUrl) || new URL(config.publicUrl).origin!==config.publicUrl)) throw new Error('SPLINTER_PUBLIC_URL must be an HTTP(S) origin');
if (config.mode === 'local' && !['127.0.0.1', 'localhost', '::1'].includes(config.host) && config.adminToken.length < 24) throw new Error('Non-loopback local mode requires SPLINTER_ADMIN_TOKEN of at least 24 characters');
const store = new RunStore(config.dataDir);
const active = new Map(); // runId -> { cancelled: boolean }
const starts = new Map(); // ip -> timestamps
const idempotency = new Map(); // key -> { runId, at }
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
let retentionTimer;

export async function shutdown() {
  clearInterval(retentionTimer);
  for (const ctl of active.values()) ctl.cancelled = true;
  const until=Date.now()+2500;
  while(active.size && Date.now()<until) await new Promise(r=>setTimeout(r,50));
}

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
const hostedCases = () => listCases(env.SPLINTER_CASES_DIR).filter((c) => config.mode === 'local' || c.hosted);

// Recorded real-run evidence committed with the source (cases/<id>/evidence.json, evidence/crew-check.json).
// Read-only and identical in every mode; an evidence file is shown only while it still matches its case.
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
function recordedEvidence() {
  const cases = listCases().flatMap((c) => {
    const e = readJson(join(c.dir, 'evidence.json'));
    if (!e || e.fixture !== false || e.specDigest !== c.specDigest || e.predicateHash !== c.predicateHash) return [];
    // A real Kiro IDE observation of the same spec, recorded by scripts/record-ide-evidence.mjs, if there is one.
    const ide = readJson(join(root, 'evidence', `kiro-ide-${c.id}.json`));
    const ideRecord = ide && ide.fixture === false && ide.specDigest === c.specDigest && ide.predicateHash === c.predicateHash
      ? { ideVersion: ide.ideVersion, os: ide.os, kiroClient: ide.kiroClient, verdict: ide.verdict, method: ide.method, recordedAt: ide.recordedAt,
          pairs: ide.pairs.map((p) => ({ rep: p.rep, referenceCalled: p.referenceCalled, kiroCalls: p.kiroCalls })), file: `evidence/kiro-ide-${c.id}.json` }
      : null;
    const issue = c.provenance.notes.match(/https:\/\/github\.com\/kirodotdev\/Kiro\/issues\/\d+/)?.[0] ?? null;
    return [{
      id: c.id, title: c.title, summary: c.summary, provenance: c.provenance.kind, reportedOn: c.provenance.reportedOn ?? null, issue, target: c.target, control: c.control,
      state: e.state, message: e.message, finishedAt: e.finishedAt, kiroCli: e.kiroCli, kiroClient: e.kiroClient, model: e.model,
      protocolVersion: e.protocolVersion, referenceSdk: e.referenceSdk, runId: e.runId, runSha256: e.runSha256,
      pairs: e.pairs.map((p) => ({ rep: p.rep, verdict: p.verdict, referenceCalled: p.referenceCalled, kiroCalls: p.kiroCalls })),
      file: `cases/${c.id}/evidence.json`, ide: ideRecord,
    }];
  });
  const k = readJson(join(root, 'evidence', 'crew-check.json'));
  const crew = k?.ok && k.proposal?.ok ? {
    taskId: k.taskId, agent: k.agent, outcome: k.outcome, credits: k.credits, recordedAt: k.recordedAt, caseId: k.caseId,
    remove: k.proposal.proposal.remove, rationale: k.proposal.proposal.rationale, file: 'evidence/crew-check.json',
  } : null;
  return { cases, crew, source: 'https://github.com/TheWeirdDee/splinter' };
}

const publicRun = (run) => ({
  id: run.id, caseId: run.caseId, state: run.state, message: run.message ?? null, seq: run.seq, createdAt: run.createdAt,
  finishedAt: run.finishedAt, case: run.case ?? null, parentRunId: run.parentRunId ?? null, environment: run.environment ?? null, result: run.result ?? null, artifact: run.artifact ?? null,
});

// ---------- readiness (cached; never exposes account details) ----------
// whoami only reads the stored sign-in; it keeps passing after the account loses model access. Real runs are the
// ground truth, so an account refusal seen in a run marks the account as failing until a later run gets through.
const ACCOUNT_HOLD_MS = 5 * 60_000;
let readyCache = { at: 0, value: null };
let kiroAccount = { ok: true, since: null, reason: null };
export function noteKiroOutcome(r) {
  if (r?.status === 'auth_unavailable') {
    const first = kiroAccount.ok;
    kiroAccount = { ok: false, since: new Date().toISOString(), reason: String(r.reason ?? 'account error').slice(0, 120) };
    readyCache = { at: 0, value: null };
    if (first) {
      console.error(JSON.stringify({ level: 'error', msg: 'kiro account refused', reason: kiroAccount.reason }));
      if (config.alertWebhook) {
        const text = `Splinter: Kiro refused the hosted account (${kiroAccount.reason}). Sign the server in again: railway ssh, then splinter-kiro-login.`;
        fetch(config.alertWebhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
      }
    }
  } else if (r?.status === 'observed' && !kiroAccount.ok) {
    console.log(JSON.stringify({ level: 'info', msg: 'kiro account working again' }));
    kiroAccount = { ok: true, since: null, reason: null };
  }
  return r;
}
const accountHeld = () => !kiroAccount.ok && Date.now() - Date.parse(kiroAccount.since) < ACCOUNT_HOLD_MS;
let lastPassingReady = null;
async function readiness() {
  // Which approved cases are running right now (case IDs only), so a visitor can tell whether Run joins their case.
  const live = () => ({ maxActive: config.maxActive, busy: active.size >= config.maxActive, running: [...active.keys()].map((id) => store.get(id)?.caseId).filter(Boolean) });
  const account = () => ({ account: { ...kiroAccount, retryAt: kiroAccount.ok ? null : new Date(Date.parse(kiroAccount.since) + ACCOUNT_HOLD_MS).toISOString() } });
  if (accountHeld()) {
    const base = lastPassingReady ?? { kiro: { installed: true, version: null, authenticated: true, capable: true }, platformSupported: process.platform !== 'win32', mode: config.mode, retentionDays: config.retentionDays, crew: { reachable: false, dashboard: null }, cases: hostedCases().length };
    return { ...base, kiro: { ...base.kiro, capable: false, ...account() }, ...live() };
  }
  if (Date.now() - readyCache.at < 15000 && readyCache.value) return { ...readyCache.value, kiro: { ...readyCache.value.kiro, ...account() }, ...live() };
  // While a run is using Kiro, reuse the last passing preflight instead of starting a second kiro-cli process: two
  // processes refreshing the same sign-in at once can get the session revoked.
  if (active.size > 0 && lastPassingReady) return { ...lastPassingReady, kiro: { ...lastPassingReady.kiro, ...account() }, ...live() };
  const out = { kiro: { installed: false, version: null }, crew: { reachable: false }, cases: hostedCases().length, ...live() };
  try {
    const { stdout } = await pexec(config.kiroBin, ['--version'], { timeout: 10_000 });
    out.kiro = { installed: true, version: stdout.trim().split(/\s+/).pop() ?? null };
  } catch { /* not installed */ }
  out.mode = config.mode; out.retentionDays = config.retentionDays;
  out.kiro.authenticated = false; out.kiro.capable = false;
  if (out.kiro.installed && process.platform !== 'win32') {
    // One retry: right after a run, a token refresh can make a single whoami slow or fail.
    for (let attempt = 0; attempt < 2 && !out.kiro.authenticated; attempt++) {
      try { await pexec(config.kiroBin, ['whoami'], { timeout: 20000 }); out.kiro.authenticated = true; } catch {}
    }
    try { const {stdout} = await pexec(config.kiroBin, ['chat', '--help'], {timeout:10000}); out.kiro.capable = ['--no-interactive', '--output-format', '--agent', '--require-mcp-startup'].every(f => stdout.includes(f)); } catch {}
  }
  out.platformSupported = process.platform !== 'win32';
  // The dashboard link is a loopback address of the operator's own gateway, so only a local server reveals it.
  out.crew = { reachable: (await crewHealth()).reachable, dashboard: config.mode === 'local' ? crewConfig().url : null };
  // Cache only a passing preflight, so a transient failure never locks visitors out for the cache window.
  const passing = out.platformSupported && out.kiro.installed && out.kiro.authenticated && out.kiro.capable;
  readyCache = passing ? { at: Date.now(), value: out } : { at: 0, value: null };
  if (passing) lastPassingReady = out;
  out.kiro = { ...out.kiro, ...account() };
  return out;
}

// ---------- running an investigation ----------
function environmentInfo(extra) {
  return { os: `${os.type()} ${os.release()} ${os.arch()}`, node: process.version, ...extra };
}

async function execute(run, kase) {
  const ctl = { cancelled: false, paused: false };
  const deadline = Date.now() + config.maxRunMs;
  const isCancelled = () => ctl.cancelled || Date.now() >= deadline;
  active.set(run.id, ctl);
  run.state = 'baseline';
  store.append(run, 'run.state_changed', { state: run.state });
  let kiroCli = null;
  try { kiroCli = (await pexec(config.kiroBin, ['--version'], { timeout: 10_000 })).stdout.trim(); } catch { /* recorded as null */ }
  // Every outcome, including "no divergence", records which client build was actually examined.
  run.environment = { ...(run.environment ?? {}), harness: 'cli-v3-sentinel', kiroCli };
  store.save(run);
  try {
    const result = await runInvestigation({
      kase,
      cancelled: isCancelled,
      checkpoint: async () => { while (ctl.paused && !isCancelled()) await new Promise(r => setTimeout(r, 100)); },
      emit: (type, data) => {
        if (type === 'stage' && data.stage && run.state !== data.stage) {
          run.state = data.stage;
          store.append(run, 'run.state_changed', { state: run.state });
        }
        store.append(run, type, redact(data));
      },
      runners: {
        reference: runReference,
        kiro: async (o) => noteKiroOutcome(await runKiro({ ...o, kiroBin: config.kiroBin, model: config.kiroModel })),
        crew: ({ task, cancelled }) => dispatchCrewTask({ task, cancelled, cfg: crewConfig() }).catch((e) => ({ ok: false, taskId: null, outcome: null, result: '', credits: null, elapsed: null, error: `Crew unreachable: ${String(e?.message ?? e).slice(0, 160)}` })),
        exporter: async (x) => {
          const kiroClient = x.verification.at(-1)?.target?.clientInfo;
          const art = buildExport({
            ...x, runId: run.id, createdAt: new Date().toISOString(),
            environment: environmentInfo({ kiroModel: config.kiroModel ?? null, harness: "cli-v3-sentinel", kiroCli, kiroClient: kiroClient ? `${kiroClient.name} ${kiroClient.version}` : null, referenceSdk: x.verification.at(-1)?.reference?.clientVersion ?? null }),
          });
          const v = await verifyExport(art.zip, { repetitions: kase.budget.verifyRepetitions, cancelled: isCancelled });
          if (v.status === 'verified') store.saveArtifact(run.id, art.zip);
          return { status: v.status, reason: v.reason, sha256: art.sha256, name: art.name, manifest: art.manifest };
        },
      },
    });
    run.state = isCancelled() ? "cancelled" : result.state;
    run.message = isCancelled() ? "Investigation cancelled or time budget exhausted." : result.message;
    if (!isCancelled() && (result.baselineReasons ?? []).some((x) => /auth_unavailable/.test(String(x)))) {
      run.message = 'Kiro refused the account this server runs under, so this run says nothing about the case. The operator needs to sign the server in again.';
    }
    run.result = redact({
      probeCount: result.probeCount,
      trace: result.trace,
      reduction: result.reduction ?? null,
      reducedSpec: result.reducedSpec ?? null,
      originalSpec: kase.spec,
      baselineReasons: result.baselineReasons ?? null,
    });
    const lastTarget = [...(result.trace ?? [])].reverse().find((t) => t.target?.clientInfo)?.target;
    const lastReference = [...(result.trace ?? [])].reverse().find((t) => t.reference?.clientVersion)?.reference;
    run.environment = { ...run.environment, kiroClient: lastTarget ? `${lastTarget.clientInfo.name} ${lastTarget.clientInfo.version}` : null, protocolVersion: lastTarget?.protocolVersion ?? null, referenceSdk: lastReference?.clientVersion ?? null };
    run.artifact = result.artifact ? { status: result.artifact.status, reason: result.artifact.reason, sha256: result.artifact.sha256, name: result.artifact.name, manifest: result.artifact.manifest } : null;
  } catch (e) {
    run.state = 'failed';
    run.message = 'Splinter hit an internal error. The evidence gathered so far is kept.';
    store.append(run, 'run.warning', { code: 'INTERNAL_ERROR', detail: 'Internal runner error; review local operator diagnostics.' });
  } finally {
    active.delete(run.id);
    run.finishedAt = new Date().toISOString();
    store.append(run, 'run.finished', { state: run.state, message: run.message });
  }
}

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}` && origin !== config.publicUrl) return fail(res, 403, 'ORIGIN_DENIED', 'Cross-origin access is refused.');
  if (config.mode === 'local' && config.adminToken) {
    const supplied = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    const a = Buffer.from(supplied), b = Buffer.from(config.adminToken);
    if (a.length !== b.length || !timingSafeEqual(a,b)) return fail(res, 401, 'UNAUTHORIZED', 'Local API token required.');
  }
  if (config.mode==='local' && !config.adminToken && !['localhost','127.0.0.1','[::1]'].includes(new URL(`http://${req.headers.host}`).hostname)) return fail(res,403,'HOST_DENIED','Local Host required.');
  const canManage = config.mode === 'local';
  if (p === '/api/runs' && req.method === 'GET') {
    if (!canManage) return fail(res, 403, 'FORBIDDEN', 'History is local only.');
    return json(res, 200, { runs: store.all().sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,100).map(r => ({...publicRun(r), result:undefined, artifact:undefined})) });
  }
  const action = p.match(/^\/api\/runs\/([^/]+)\/(cancel|pause|resume|rerun)$/);
  if (action && req.method === 'POST') {
    if (!canManage) return fail(res, 403, 'FORBIDDEN', 'Run controls are local only.');
    const prior = store.get(action[1]);
    if (!prior) return fail(res, 404, 'NOT_FOUND', 'Investigation not found.');
    const ctl = active.get(prior.id);
    if (action[2] === 'rerun') {
      if (!TERMINAL.has(prior.state)) return fail(res,409,'RUN_ACTIVE','Finish the original run first.');
      if (active.size >= config.maxActive) return fail(res,429,'QUEUE_FULL','Runner is busy.',true);
      const kase = hostedCases().find(c => c.id === prior.caseId);
      if (!kase || kase.specDigest !== prior.specDigest || kase.predicateHash !== prior.predicateHash) return fail(res,409,'CASE_CHANGED','Original case changed; choose a new investigation explicitly.');
      const ready = await readiness();
      if (!ready.kiro.authenticated || !ready.kiro.capable) return fail(res,503,'NOT_READY','Kiro preflight did not pass.');
      const run = store.create({caseId:kase.id,case:publicCase(kase),caseVersion:kase.version,predicateHash:kase.predicateHash,specDigest:kase.specDigest,parentRunId:prior.id,environment:environmentInfo({kiroModel:config.kiroModel??null})});
      store.append(run,'run.created',{caseId:kase.id,tools:kase.spec.tools.length,units:kase.units.length}); execute(run,kase);
      return json(res,202,{run:publicRun(run)});
    }
    if (!ctl) return fail(res,409,'RUN_FINISHED','This run is no longer active.');
    if (action[2] === 'cancel') ctl.cancelled = true;
    else ctl.paused = action[2] === 'pause';
    store.append(prior, 'run.control', { action: action[2], note: 'Pause takes effect before the next paired probe.' });
    return json(res,202,{action:action[2]});
  }
  const deletion = p.match(/^\/api\/runs\/([^/]+)$/);
  if (deletion && req.method === 'DELETE') {
    if (!canManage) return fail(res,403,'FORBIDDEN','Deletion is local only.');
    if (active.has(deletion[1])) return fail(res,409,'RUN_ACTIVE','Cancel the run before deleting it.');
    if (!store.delete(deletion[1])) return fail(res,404,'NOT_FOUND','Investigation not found.');
    return json(res,200,{deleted:true});
  }
  const now = Date.now();
  for (const [k,v] of idempotency) if (now-v.at > 3600000) idempotency.delete(k);
  for (const [k,v] of starts) { const recent=v.filter(t=>now-t<3600000); if (recent.length) starts.set(k,recent); else starts.delete(k); }

  if (p === '/api/health' && req.method === 'GET') return json(res, 200, { ok: true, version: pkg.version });
  if (p === '/api/ready' && req.method === 'GET') return json(res, 200, await readiness());
  if (p === '/api/cases' && req.method === 'GET') return json(res, 200, { cases: hostedCases().map(publicCase) });
  if (p === '/api/evidence' && req.method === 'GET') return json(res, 200, recordedEvidence());

  if (p === '/api/runs' && req.method === 'POST') {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return fail(res, 415, 'INVALID_INPUT', 'Send JSON.');
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return e.status === 413 ? fail(res, 413, 'INPUT_TOO_LARGE', 'Request too large.') : fail(res, 400, 'INVALID_INPUT', 'Body must be JSON.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'caseId') || typeof body.caseId !== 'string') {
      return fail(res, 400, 'INVALID_INPUT', 'Only {"caseId": "<approved case>"} is accepted.');
    }
    const kase = hostedCases().find((c) => c.id === body.caseId);
    if (!kase) return fail(res, 404, 'NOT_FOUND', 'No approved case with that ID.');
    const rawKey=String(req.headers['idempotency-key']??'');
    if(rawKey.length>100)return fail(res,400,'INVALID_INPUT','Idempotency key too long.');
    const key = rawKey ? `${clientIp(req)}:${rawKey}` : '';
    if (idempotency.has(key) && idempotency.get(key).caseId !== kase.id) return fail(res,409,'IDEMPOTENCY_CONFLICT','This key belongs to another case.');
    if (key && key.length <= 200 && idempotency.has(key)) {
      const prior = store.get(idempotency.get(key).runId);
      if (prior) return json(res, 200, { run: publicRun(prior), reused: true });
    }
    // A run of this case already in progress is shared rather than duplicated (double clicks, several judges).
    const running = [...active.keys()].map((id) => store.get(id)).find((r) => r && r.caseId === kase.id);
    if (running) return json(res, 200, { run: publicRun(running), reused: true });
    if (active.size >= config.maxActive) {
      const other = [...active.keys()].map((id) => store.get(id)).find(Boolean);
      const title = other ? hostedCases().find((c) => c.id === other.caseId)?.title : null;
      return fail(res, 429, 'QUEUE_FULL', `${title ? `Another case is running: ${title}.` : 'Another investigation is running.'} One investigation runs at a time; try again in a minute or two.`, true, { 'retry-after': '60' });
    }
    const ip = clientIp(req);
    const recent = (starts.get(ip) ?? []).filter((t) => Date.now() - t < 3_600_000);
    if (recent.length >= config.startsPerHour) return fail(res, 429, 'RATE_LIMITED', 'Too many investigations from this address. Try again later.', true, { 'retry-after': '600' });
    const ready = await readiness();
    if (!ready.platformSupported || !ready.kiro.installed || !ready.kiro.authenticated || !ready.kiro.capable) return fail(res,503,'NOT_READY','Kiro platform, authentication or harness preflight did not pass.',true);
    if (starts.size > 10000 || idempotency.size > 10000) return fail(res,429,'RATE_LIMITED','Request capacity reached.',true);
    if (active.size >= config.maxActive) return fail(res,429,'QUEUE_FULL','Runner became busy during preflight.',true);
    starts.set(ip, [...recent, Date.now()]);
    const run = store.create({ case: publicCase(kase), environment: environmentInfo({ kiroModel: config.kiroModel ?? null }), caseId: kase.id, caseVersion: kase.version, predicateHash: kase.predicateHash, specDigest: kase.specDigest });
    if (key && key.length <= 200) idempotency.set(key, { runId: run.id, caseId: kase.id, at: Date.now() });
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
  const after = Math.max(0, Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0) || 0);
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
const ROUTES = { '/': 'index.html', '/investigate': 'investigate.html', '/evidence': 'investigate.html', '/docs': 'docs.html' };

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
  let content=readFileSync(target);
  // /evidence is the judge-facing page: same workspace file, its own title, canonical, social URL and indexing.
  if(url.pathname==='/evidence' && status===200) content=Buffer.from(content.toString('utf8')
    .replace(/<title>[^<]*<\/title>/,'<title>Recorded evidence: Splinter on real Kiro CLI</title>')
    .replace('<meta name="robots" content="noindex">','<meta name="robots" content="index, follow">\n<link rel="canonical" href="/evidence">')
    .replace('<meta property="og:url" content="/investigate">','<meta property="og:url" content="/evidence">'));
  if(ext==='.html') content=Buffer.from(content.toString('utf8')
    .replace(/(href|src)="(\/assets\/[^"?]+\.(?:css|js))"/g, (_, attr, path) => `${attr}="${path}?v=${ASSET_VERSION}"`)
    .replace(/<link rel="canonical" href="([^"]+)">/g,(_,path)=>config.publicUrl ? `<link rel="canonical" href="${config.publicUrl}${path}">` : '')
    // Social previews need an absolute image URL; without a public origin the relative one is kept.
    .replace(/<meta (property="og:image"|property="og:url"|name="twitter:image") content="(\/[^"]*)">/g,(_,attr,path)=>`<meta ${attr} content="${config.publicUrl}${path}">`));
  res.end(content);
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
      console.error(JSON.stringify({ level: 'error', msg: 'request failed', path: url.pathname, err: 'REQUEST_FAILED' }));
    }
  });
}

export function initializeStore() {
  store.reconcile(); store.prune(config.retentionDays * 86400000);
  clearInterval(retentionTimer);
  retentionTimer=setInterval(()=>store.prune(config.retentionDays*86400000),3600000);retentionTimer.unref();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  store.reconcile();
  store.prune(config.retentionDays * 86_400_000);
  setInterval(() => store.prune(config.retentionDays * 86_400_000), 3_600_000).unref();
  createApp().listen(config.port, config.host, () => {
    const cg = (f) => { try { return readFileSync(f, 'utf8').trim(); } catch { return null; } };
    // Container limits decide how many kiro-cli processes the host can carry; logged so an operator can size SPLINTER_MAX_ACTIVE.
    const limits = { memMax: cg('/sys/fs/cgroup/memory.max'), cpuMax: cg('/sys/fs/cgroup/cpu.max'), cpus: os.availableParallelism(), totalMemMb: Math.round(os.totalmem() / 1048576) };
    console.log(JSON.stringify({ level: 'info', msg: 'splinter listening', port: config.port, cases: hostedCases().map((c) => c.id), limits }));
  });
}
