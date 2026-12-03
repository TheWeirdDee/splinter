// Review first without approval flags. Only the explicit second invocation launches the chosen server.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { boundedJson, redact } from '../engine/lib/privacy.mjs';
import { connectUpstream, discover } from '../engine/upstream.mjs';
import { loadCase } from '../engine/case.mjs';

const args = process.argv.slice(2);
const value = (name) => { const i=args.indexOf(name); return i<0?null:args[i+1]; };
const required = (name) => { const v=value(name); if(!v || v.startsWith('--')) throw new Error(`Required ${name}`); return v; };
const config = boundedJson(readFileSync(required('--config'),'utf8'));
const name=required('--server'), id=required('--id'), target=required('--target'), control=required('--control');
if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(id) || target===control) throw new Error('Invalid id or target/control');
const entry=config.mcpServers?.[name];
if (!entry || typeof entry!=='object') throw new Error('Select exactly one configured MCP server');
if(Object.keys(entry).some(k=>!['command','args','cwd','env','url','transport','disabled'].includes(k))) throw new Error('Unsupported server configuration fields; nothing was started');
if(entry.disabled===true)throw new Error('Selected server is disabled');
if (!!entry.command === !!entry.url) throw new Error('Specify one stdio command or Streamable HTTP URL');
if (entry.command && (typeof entry.command!=='string' || !(entry.args??[]).every(x=>typeof x==='string'))) throw new Error('Invalid command/argv');
if (entry.url && !['http:','https:'].includes(new URL(entry.url).protocol)) throw new Error('Unsupported URL');
if(entry.url){const url=new URL(entry.url);if(url.username||url.password||[...url.searchParams.keys()].some(k=>/token|key|secret|password/i.test(k)))throw new Error('Inline URL credentials are refused');}
const envRefs={};
for (const [key,v] of Object.entries(entry.env??{})) {
  const m=typeof v==='string' && v.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/);
  if (!m) throw new Error(`Environment ${key} must use an environment reference; literal values are refused`);
  envRefs[key]=m[1];
}
const source={...(entry.url?{url:entry.url}:{command:entry.command,args:entry.args??[],cwd:resolve(entry.cwd??process.cwd())}),envRefs,safeCalls:[control,target]};
if (JSON.stringify(redact(source))!==JSON.stringify(source)) throw new Error('Configuration contains a secret-shaped value; use environment references');
const callArguments=Object.create(null);
for(const [tool,flag] of [[target,'--target-args'],[control,'--control-args']]) callArguments[tool]=value(flag)?boundedJson(readFileSync(value(flag),'utf8'),16384):{};
console.log(JSON.stringify({review:{source,callArguments,target,control},warning:'Starting an MCP server can execute code; approved tool calls may have side effects. Export will remain dependency-bound.'},null,2));
if(!args.includes('--approve-startup') || !args.includes('--approve-calls')) {
  console.log('Review the command, destination and call arguments. Repeat with --approve-startup --approve-calls only if authorised. No server was started.');
  process.exit(0);
}
const destination=resolve(value('--output')??join('.data','cases'),id);
const client=await connectUpstream(source);
let tools;
try { tools=await discover(client); } finally { await client.close(); }
if(!tools.some(t=>t.name===target)||!tools.some(t=>t.name===control)) throw new Error('Target or control absent from actual discovery');
const def={id,version:1,title:`Local investigation: ${name}`,summary:'Imported live tool definitions through an explicitly approved upstream bridge. Client non-call remains unverified.',provenance:{kind:'user_supplied',observedAt:null,notes:'User-owned integration; discovery observed during import. No differential failure claimed. The stdio bridge changes the execution boundary.'},transport:'stdio',specFile:'spec.json',target,control,budget:{maxTrials:20,exploreRepetitions:1,verifyRepetitions:3,perProbeMs:180000},hosted:false};
mkdirSync(destination,{recursive:true});
writeFileSync(join(destination,'spec.json'),JSON.stringify({referenceEra:process.argv.includes("--legacy-reference")?"legacy":"modern",tools,source,callArguments},null,2));
writeFileSync(join(destination,'case.json'),JSON.stringify(def,null,2));
loadCase(destination);
console.log(`Saved local case. Start with SPLINTER_CASES_DIR pointing to ${resolve(destination,'..')}. No tool calls were made during import.`);
