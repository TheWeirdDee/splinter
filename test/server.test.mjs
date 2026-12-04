// HTTP surface tests: public input restrictions, error shapes, static routing and security headers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listCases } from '../engine/case.mjs';

const dataDir = mkdtempSync(join(tmpdir(), 'splinter-srv-'));
process.env.SPLINTER_DATA_DIR = dataDir;
process.env.SPLINTER_KIRO_BIN = '/nonexistent/kiro-cli';
process.env.SPLINTER_CREW_URL = 'http://127.0.0.1:9';
const { createApp, config } = await import('../server/index.mjs');
let server;
let base;
before(async () => {
  server = createApp();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); rmSync(dataDir, { recursive: true, force: true }); });

const post = (body, headers = { 'content-type': 'application/json' }) => fetch(`${base}/api/runs`, { method: 'POST', headers, body });

test('health and readiness never fake availability', async () => {
  assert.equal((await (await fetch(`${base}/api/health`)).json()).ok, true);
  const r = await (await fetch(`${base}/api/ready`)).json();
  assert.equal(r.kiro.installed, false);
  assert.equal(r.crew.reachable, false);
});

test('an account refusal seen in a real run pauses readiness, and a working run clears it', async () => {
  const { noteKiroOutcome } = await import('../server/index.mjs');
  noteKiroOutcome({ status: 'auth_unavailable', reason: 'ModelRegistryAccessDeniedError' });
  let r = await (await fetch(`${base}/api/ready`)).json();
  assert.equal(r.kiro.capable, false);
  assert.equal(r.kiro.account.ok, false);
  assert.equal(r.kiro.account.reason, 'ModelRegistryAccessDeniedError');
  assert.ok(Date.parse(r.kiro.account.retryAt) > Date.now());
  assert.equal(r.maxActive, config.maxActive);
  noteKiroOutcome({ status: 'observed' });
  r = await (await fetch(`${base}/api/ready`)).json();
  assert.equal(r.kiro.account.ok, true);
  assert.equal(r.kiro.account.retryAt, null);
});

test('start accepts only {caseId} as JSON', async () => {
  let r = await post('{"caseId":"x","cmd":"rm -rf /"}');
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error.code, 'INVALID_INPUT');
  r = await post('{"caseId":5}');
  assert.equal(r.status, 400);
  r = await post('[]');
  assert.equal(r.status, 400);
  r = await post('not json');
  assert.equal(r.status, 400);
  r = await post('{"caseId":"x"}', { 'content-type': 'text/plain' });
  assert.equal(r.status, 415);
  r = await post(JSON.stringify({ caseId: 'x'.repeat(5000) }));
  assert.equal(r.status, 413);
  r = await post('{"caseId":"does-not-exist"}');
  assert.equal(r.status, 404);
});

test('unknown and malformed run IDs return the same 404', async () => {
  for (const id of ['00000000-0000-4000-8000-000000000000', '..%2F..%2Fetc', 'abc']) {
    const r = await fetch(`${base}/api/runs/${id}`);
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error.code, 'NOT_FOUND');
  }
  const a = await fetch(`${base}/api/runs/00000000-0000-4000-8000-000000000000/artifact`);
  assert.equal(a.status, 404);
});

test('static pages carry security headers; traversal and unknown paths get the 404 page', async () => {
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  for (const p of ['/nope', '/../package.json', '/%2e%2e/package.json', '/_private.html']) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 404, p);
    assert.match(r.headers.get('content-type'), /text\/html/);
  }
  const inv = await fetch(`${base}/runs/00000000-0000-4000-8000-000000000000`);
  assert.equal(inv.status, 200); // the page loads and shows "Investigation not found" from the API
});

test('non-GET methods on pages are refused', async () => {
  const r = await fetch(`${base}/`, { method: 'DELETE' });
  assert.equal(r.status, 405);
});

test('local cases are selectable but missing runtime prevents starts',async()=>{
  const r=await fetch(`${base}/api/cases`);const body=await r.json();assert.ok(body.cases.length>=3);
  const start=await post(JSON.stringify({caseId:body.cases[0].id}));assert.equal(start.status,503);assert.equal((await start.json()).error.code,'NOT_READY');
});

test('cross-origin mutations are refused',async()=>{
  const r=await post('{"caseId":"basic-stdio"}',{'content-type':'application/json',origin:'https://untrusted.example'});assert.equal(r.status,403);
});

test('public mode refuses local history and controls',async()=>{
  config.mode='public';
  try{
    assert.equal((await fetch(`${base}/api/runs`)).status,403);
    assert.equal((await fetch(`${base}/api/runs/00000000-0000-4000-8000-000000000000/cancel`,{method:'POST'})).status,403);
    assert.equal((await fetch(`${base}/api/cases`)).status,200);
    const listed=(await (await fetch(`${base}/api/cases`)).json()).cases.map(c=>c.id).sort();
    assert.deepEqual(listed,listCases().filter(c=>c.hosted).map(c=>c.id).sort());
    assert.ok(!listed.includes('nested-schema'));
  }finally{config.mode='local';}
});

test('operator token protects local history',async()=>{
  config.adminToken='test-operator-token-long-enough';
  try{
    assert.equal((await fetch(`${base}/api/runs`)).status,401);
    const r=await fetch(`${base}/api/runs`,{headers:{authorization:`Bearer ${config.adminToken}`}});assert.equal(r.status,200);
  }finally{config.adminToken='';}
});

test('recorded evidence is served read-only from the committed files', async () => {
  const r = await fetch(`${base}/api/evidence`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.ok(Array.isArray(body.cases));
  for (const c of body.cases) {
    assert.match(c.kiroCli, /^kiro-cli \d/);
    assert.ok(c.pairs.length >= 3);
    assert.match(c.file, /^cases\/[a-z0-9-]+\/evidence\.json$/);
  }
  // The IDE record is attached only where a matching real IDE observation is committed; it is never the CLI relabelled.
  const ide = body.cases.find((c) => c.id === 'kiro-10830-output-oneof')?.ide;
  assert.ok(ide, 'kiro-10830 carries its Kiro IDE observation');
  assert.match(ide.ideVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(ide.pairs.length, 3);
  assert.match(ide.method, /pasted by hand/);
  assert.equal(body.cases.find((c) => c.id === 'basic-stdio')?.ide, null);
  assert.equal((await fetch(`${base}/api/evidence`, { method: 'POST' })).status === 200, false);
});

test('pages reference stylesheets and scripts with a content hash', async () => {
  const html = await (await fetch(`${base}/evidence`)).text();
  assert.match(html, /\/assets\/styles\.css\?v=[0-9a-f]{12}"/);
  assert.match(html, /\/assets\/investigate\.js\?v=[0-9a-f]{12}"/);
  const css = await fetch(`${base}/assets/styles.css?v=anything`);
  assert.equal(css.status, 200);
});
