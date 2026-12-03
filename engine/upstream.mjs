import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Only imported local cases may create upstream connections. Public mode rejects them.
export async function connectUpstream(source) {
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LANG: 'C.UTF-8' };
  for (const [name, reference] of Object.entries(source.envRefs ?? {})) {
    if (!process.env[reference]) throw new Error(`Missing environment reference ${reference}`);
    env[name] = process.env[reference];
  }
  const transport = source.url
    ? new StreamableHTTPClientTransport(new URL(source.url))
    : new StdioClientTransport({ command: source.command, args: source.args ?? [], cwd: source.cwd, env, stderr: 'pipe' });
  const client = new Client({ name: 'splinter-upstream-bridge', version: '0.1.0' });
  try { await client.connect(transport); } catch (error) { await transport.close().catch(()=>{}); throw error; }
  return client;
}

export async function discover(client) {
  const tools = []; let cursor; const visited = new Set();
  do {
    const page = await client.listTools(cursor ? {cursor} : {});
    tools.push(...page.tools);
    if (tools.length > 200) throw new Error('Too many tools');
    cursor = page.nextCursor;
    if (cursor && visited.has(cursor)) throw new Error('Repeated discovery cursor');
    if (cursor) visited.add(cursor);
  } while (cursor);
  return tools;
}
