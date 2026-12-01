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
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const [specPath, target, obsPath] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// the SDK's export map hides package.json, so read the installed manifest from disk
let sdkRoot = dirname(require.resolve('@modelcontextprotocol/sdk/client/index.js'));
while (!sdkRoot.endsWith('sdk') && dirname(sdkRoot) !== sdkRoot) sdkRoot = dirname(sdkRoot);
const sdkVersion = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8')).version;
const out = { client: 'mcp-typescript-sdk', clientVersion: sdkVersion, target, stage: null, listed: null, exposed: false, called: false, callResult: null, error: null };
const client = new Client({ name: 'splinter-reference', version: '0.1.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(here, 'probe-server.mjs')],
  env: { ...process.env, SPLINTER_SPEC: specPath, ...(obsPath ? { SPLINTER_OBS: obsPath } : {}) },
  stderr: 'pipe',
});
const timer = setTimeout(() => {
  out.error = 'timeout';
  console.log(JSON.stringify(out));
  process.exit(4);
}, 30_000);
try {
  out.stage = 'initialize';
  await client.connect(transport);
  out.stage = 'tools/list';
  const { tools } = await client.listTools();
  out.listed = tools.map((t) => t.name);
  out.exposed = out.listed.includes(target);
  if (out.exposed) {
    out.stage = 'tools/call';
    const r = await client.callTool({ name: target, arguments: {} });
    out.called = true;
    out.callResult = r.isError ? 'error' : (r.content?.[0]?.text ?? null);
  }
  out.stage = 'done';
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  clearTimeout(timer);
  await client.close().catch(() => {});
}
console.log(JSON.stringify(out));
