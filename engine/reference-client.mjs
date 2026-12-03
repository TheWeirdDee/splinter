#!/usr/bin/env node
// Reference client: the official MCP TypeScript SDK client (pinned in package-lock.json) connects to the probe server over
// stdio, lists tools, and calls the named target tool. It prints one JSON observation on stdout. It reports SDK-level
// acceptance (listTools resolved and returned the tool) separately from the call result.
//
//   node reference-client.mjs <spec.json> <targetTool> [obs.jsonl]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { redact } from './lib/privacy.mjs';
import { createRequire } from 'node:module';

const [specPath, target, obsPath] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// the SDK's export map hides package.json, so read the installed manifest from disk
let sdkRoot = dirname(require.resolve('@modelcontextprotocol/sdk/client/index.js'));
while (!sdkRoot.endsWith('sdk') && dirname(sdkRoot) !== sdkRoot) sdkRoot = dirname(sdkRoot);
const sdkVersion = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8')).version;
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const modern=spec.referenceEra==='modern';
const ModernClient = modern ? (await import('@modelcontextprotocol/client')).Client : null;
const ModernTransport = modern ? (await import('@modelcontextprotocol/client/stdio')).StdioClientTransport : null;
const modernVersion = modern ? JSON.parse(readFileSync(join(dirname(dirname(require.resolve('@modelcontextprotocol/client'))),'package.json'),'utf8')).version : null;
const out = { client: 'mcp-typescript-sdk', clientVersion: modern ? modernVersion : sdkVersion, sdkEra: modern ? 'modern' : 'legacy', target, stage: null, listed: null, exposed: false, called: false, callResult: null, error: null };
const client = modern ? new ModernClient({name:'splinter-reference',version:'0.1.0'}, {versionNegotiation:{mode:{pin:'2026-07-28'}}}) : new Client({ name: 'splinter-reference', version: '0.1.0' });
const transport = new (modern ? ModernTransport : StdioClientTransport)({
  command: process.execPath,
  args: [join(here, 'probe-server.mjs')],
  env: { ...process.env, SPLINTER_SPEC: specPath, ...(obsPath ? { SPLINTER_OBS: obsPath } : {}) },
  stderr: 'pipe',
});
const timer = setTimeout(() => {
  out.error = 'timeout';
  out.observations = obsPath && existsSync(obsPath) ? readFileSync(obsPath, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
out.protocolVersion = out.protocolVersion ?? out.observations.find(o=>o.direction==='out' && o.payload?.result?.protocolVersion)?.payload.result.protocolVersion ?? null;
console.log(JSON.stringify(redact(out)));
  process.exit(4);
}, 30_000);
try {
  out.stage = 'initialize';
  await client.connect(transport);
  if(modern) out.protocolVersion=client.getNegotiatedProtocolVersion();
  out.stage = 'tools/list';
  const tools = [];
  let cursor;
  const cursors = new Set();
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    tools.push(...page.tools);
    if (tools.length > 200) throw new Error('tool discovery exceeds 200 tools');
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error('repeated pagination cursor');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  out.listed = tools.map((t) => t.name);
  out.exposed = out.listed.includes(target);
  if (out.exposed) {
    out.stage = 'tools/call';
    const r = await client.callTool({ name: target, arguments: spec.callArguments?.[target] ?? {} });
    out.called = true;
    out.callResult = r.isError ? 'error' : spec.source ? 'upstream-call-ok' : (r.content?.[0]?.text ?? null);
  }
  out.stage = 'done';
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  clearTimeout(timer);
  await client.close().catch(() => {});
}
out.observations = obsPath && existsSync(obsPath) ? readFileSync(obsPath, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
out.protocolVersion = out.protocolVersion ?? out.observations.find(o=>o.direction==='out' && o.payload?.result?.protocolVersion)?.payload.result.protocolVersion ?? null;
console.log(JSON.stringify(redact(out)));
