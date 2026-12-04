import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, appendFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../server/store.mjs';
import { runProcess } from '../engine/lib/process.mjs';
import { boundedJson, redact } from '../engine/lib/privacy.mjs';
import { runInvestigation } from '../engine/investigation.mjs';
import { makePredicate } from '../engine/lib/predicate.mjs';
import { enumerateUnits, applyRemovals } from '../engine/lib/units.mjs';
import { buildExport, scanFiles } from '../engine/export.mjs';
import { listCases, SpecSchema } from '../engine/case.mjs';
import vm from 'node:vm';
import {createServer} from 'node:http';
import {dispatchCrewTask} from '../engine/crew.mjs';
import {evaluatePair} from '../engine/lib/predicate.mjs';

const spec={tools:[{name:'C',inputSchema:{type:'object',properties:{}}},{name:'T',inputSchema:{type:'object',properties:{}}}]};
const kase={id:'test-local',version:1,title:'Test case',provenance:{kind:'controlled_fault'},transport:'stdio',spec,target:'T',control:'C',predicate:makePredicate({tool:'T',control:'C'}),roles:{target:'T',control:'C'},units:[],budget:{verifyRepetitions:3,exploreRepetitions:1,maxTrials:1,perProbeMs:10000}};
const runners={reference:async()=>({status:'observed',exposed:true,called:true,listed:['T']}),kiro:async()=>({status:'observed',listRequested:true,controlCalled:true,targetCalled:false,calls:['C']}),crew:async()=>({ok:false,error:'offline'}),exporter:async()=>({status:'blocked',reason:'secret scan'})};

test('blocked export is never a verified-package terminal state',async()=>{
  const result=await runInvestigation({kase,runners,emit(){}});
  assert.equal(result.state,'completed_candidate');assert.equal(result.artifact.status,'blocked');
  assert.ok(result.trace.every(t=>t.specDigest && t.spec && t.target.exposure==='unknown'));
});
test('different observed protocol revisions cannot certify a differential failure',()=>{
  const result=evaluatePair(kase.predicate,{status:'observed',exposed:true,called:true,protocolVersion:'2026-07-28'},{status:'observed',listRequested:true,controlCalled:true,targetCalled:false,protocolVersion:'2025-11-25'});
  assert.equal(result.verdict,'UNRESOLVED');
});
test('Crew cancellation revokes the created gateway task',async()=>{
  let cancelled=false,revoked=false;
  const server=createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.method==='POST'){cancelled=true;res.end(JSON.stringify({id:'owned-test-job'}));}else if(req.method==='DELETE'){revoked=req.url==='/api/spawn/owned-test-job';res.end('{}');}else res.end('{}');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{const result=await dispatchCrewTask({task:'test-only',cfg:{url:`http://127.0.0.1:${server.address().port}`,timeoutMs:10000,secret:'',agent:'test-reducer'},cancelled:()=>cancelled});assert.equal(result.revoked,true);assert.equal(revoked,true);}finally{await new Promise(r=>server.close(r));}
});
test('cancellation before baseline schedules no subprocesses',async()=>{
  let called=false;
  const result=await runInvestigation({kase,runners:{...runners,reference:async()=>{called=true;}},emit(){},cancelled:()=>true});
  assert.equal(result.state,'cancelled');assert.equal(called,false);
});
test('missing binaries and cancellation settle process promises',async()=>{
  const absent=await runProcess('splinter-no-such-executable-42',[],{timeoutMs:1000});assert.equal(absent.code,127);
  let cancel=false;setTimeout(()=>{cancel=true;},100);
  const child=await runProcess(process.execPath,['-e','setInterval(()=>{},1000)'],{timeoutMs:5000,cancelled:()=>cancel});
  assert.notEqual(child.code,0);assert.equal(child.timedOut,false);
});
test('storage repairs a torn final event and uses one finish event on restart',()=>{
  const dir=mkdtempSync(join(tmpdir(),'splinter-store-test-'));
  try{
    const store=new RunStore(dir),run=store.create({caseId:'x'});
    store.append(run,'run.created',{});appendFileSync(store.path(run.id,'events.jsonl'),'{{torn');
    assert.equal(store.events(run.id).length,1);store.reconcile();
    const events=store.events(run.id);assert.equal(events.at(-1).type,'run.finished');assert.equal(events.at(-1).previousHash,events[0].hash);
    assert.equal(store.get(run.id).state,'failed');assert.ok(store.delete(run.id));assert.equal(store.get(run.id),null);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('encoded secrets and secrets in lockfiles block exports',()=>{
  const env={CUSTOM_API_KEY:'test-sensitive-value-123'};
  for(const text of [env.CUSTOM_API_KEY,Buffer.from(env.CUSTOM_API_KEY).toString('base64'),encodeURIComponent(env.CUSTOM_API_KEY)]){
    assert.ok(scanFiles([{name:'package-lock.json',data:Buffer.from(text)}],env).length);
    assert.equal(redact({value:text},env).value,'[REDACTED]');
  }
  assert.throws(()=>boundedJson('['.repeat(50)+'0'+']'.repeat(50)));
  assert.throws(()=>boundedJson('"'+'a'.repeat(100)+'"',20));
});
test('nested schema deletions preserve unrelated data and required consistency',()=>{
  const original=structuredClone(spec);original.tools[1].inputSchema.properties={opts:{type:'object',properties:{keep:{type:'string'},drop:{type:'number'}},required:['drop']}};
  const units=enumerateUnits(original,kase.roles);const removal=units.find(u=>u.endsWith('/properties/opts/properties/drop'));assert.ok(removal);
  const result=applyRemovals(original,[removal],kase.roles);assert.ok(result.valid);
  assert.equal(result.spec.tools[1].inputSchema.properties.opts.properties.drop,undefined);
  assert.deepEqual(result.spec.tools[1].inputSchema.properties.opts.required,[]);
  assert.ok(original.tools[1].inputSchema.properties.opts.properties.drop);
});
test('export packages preserve model and include execution helpers',()=>{
  const reduction={toolsBefore:2,toolsAfter:2,before:{units:0,bytes:100},after:{units:0,bytes:100},oneMinimal:true};
  const art=buildExport({kase,reducedSpec:spec,reduction,baseline:[],verification:[],trace:[],environment:{os:'Linux',node:'v22',kiroModel:'explicit-test-model'},runId:'test',createdAt:'2026-12-02'});
  const environment=JSON.parse(art.files.find(f=>f.name==='environment.json').data);assert.equal(environment.kiroModel,'explicit-test-model');
  for(const file of ['engine/lib/process.mjs','engine/lib/privacy.mjs','engine/upstream.mjs'])assert.ok(art.files.some(f=>f.name===file));
  assert.match(art.files.find(f=>f.name==='reproduce.mjs').data.toString(),/model: environment.kiroModel/);
});
test('only cases backed by recorded real-run evidence are hosted',()=>{
  const cases=listCases();assert.ok(cases.length>=3);
  const hosted=cases.filter(c=>c.hosted);assert.ok(hosted.length>=3);
  for(const c of hosted){assert.ok(existsSync(join(c.dir,'evidence.json')),`${c.id} is hosted without evidence`);assert.equal(c.spec.source,undefined);}
  assert.equal(SpecSchema.safeParse({tools:[{name:'x'},{name:'y'}]}).success,false);
});
test('opening a new run resets sequence filters and stale rendered results',async()=>{
  const elements=new Map();
  const element=id=>{if(!elements.has(id))elements.set(id,{textContent:'',classList:{add(){},remove(){},toggle(){}},replaceChildren(){this.textContent='';},append(){},setAttribute(){},addEventListener(){},after(){},dataset:{}});return elements.get(id);};
  let requested='';
  const sandbox={document:{getElementById:element,createElement:()=>element(Math.random()),createTextNode:s=>s},location:{pathname:'/investigate'},history:{pushState(){}},window:{addEventListener(){}},AbortController,TextDecoder,setTimeout,clearTimeout,fetch:async path=>{requested=path;return {ok:true,body:{getReader:()=>({read:()=>new Promise(()=>{})})}};},console,Set,Map};
  const source=readFileSync(new URL('../web/assets/investigate.js',import.meta.url),'utf8').replace('  init();','  globalThis.audit={open,handle};');
  vm.runInNewContext(source,sandbox);
  sandbox.audit.open('first',false);sandbox.audit.handle({seq:99,type:'run.created',data:{tools:3,units:2}});
  element('before').textContent='stale';
  sandbox.audit.open('second',false);
  assert.match(requested,/second\/events\?after=0$/);assert.equal(element('before').textContent,'');
});
