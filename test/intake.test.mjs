import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runProcess } from '../engine/lib/process.mjs';
import { runReference } from '../engine/reference.mjs';
import { loadCase } from '../engine/case.mjs';

test('local import previews without executing, discovers a real upstream, and forwards approved calls',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'splinter-intake-'));
  const source=join(dir,'upstream.json'),obs=join(dir,'observed.jsonl'),config=join(dir,'mcp.json');
  const server=fileURLToPath(new URL('../engine/probe-server.mjs',import.meta.url));
  const importer=fileURLToPath(new URL('../scripts/import-case.mjs',import.meta.url));
  writeFileSync(source,JSON.stringify({tools:[{name:'C',inputSchema:{type:'object',properties:{}}},{name:'T',inputSchema:{type:'object',properties:{}}}]}));
  writeFileSync(config,JSON.stringify({mcpServers:{selected:{command:process.execPath,args:[server],cwd:dir,env:{SPLINTER_SPEC:'${SPLINTER_TEST_SPEC}',SPLINTER_OBS:'${SPLINTER_TEST_OBS}'}}}}));
  const args=[importer,'--config',config,'--server','selected','--id','import-test','--target','T','--control','C','--output',join(dir,'cases')];
  const env={...process.env,SPLINTER_TEST_SPEC:source,SPLINTER_TEST_OBS:obs};
  try{
    const preview=await runProcess(process.execPath,args,{env,timeoutMs:60000});assert.equal(preview.code,0,preview.stderr);assert.equal(existsSync(obs),false);
    const imported=await runProcess(process.execPath,[...args,'--approve-startup','--approve-calls'],{env,timeoutMs:60000});assert.equal(imported.code,0,imported.stderr);
    const kase=loadCase(join(dir,'cases','import-test'));assert.equal(kase.hosted,false);assert.equal(kase.provenance.kind,'user_supplied');
    const before=readFileSync(obs,'utf8');assert.ok(!before.includes('tools/call'));
    process.env.SPLINTER_TEST_SPEC=source;process.env.SPLINTER_TEST_OBS=obs;
    const result=await runReference({specPath:join(kase.dir,'spec.json'),target:'T',timeoutMs:60000});assert.equal(result.status,'observed',result.error);assert.equal(result.called,true);
    assert.ok(readFileSync(obs,'utf8').includes('tools/call'));
  }finally{delete process.env.SPLINTER_TEST_SPEC;delete process.env.SPLINTER_TEST_OBS;rmSync(dir,{recursive:true,force:true});}
});
