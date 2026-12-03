import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCases } from '../engine/case.mjs';
const failures=[];
const cases=listCases().filter(c=>c.hosted);
if(cases.length<3) failures.push('At least 3 independently verified hosted scenarios required');
if(!cases.some(c=>c.provenance.kind==='observed_current'||c.provenance.kind==='observed_historical')) failures.push('Independently sourced real failure required');
for(const c of cases){
  const p=join(c.dir,'proof.json');
  if(!existsSync(p)){failures.push(`${c.id}: missing proof.json`);continue;}
  const proof=JSON.parse(readFileSync(p,'utf8'));
  if(proof.specDigest!==c.specDigest||proof.predicateHash!==c.predicateHash||proof.artifactStatus!=='verified'||!proof.crewTaskId||!proof.kiroVersion||!proof.artifactSha256||proof.fixture===true)failures.push(`${c.id}: incomplete or stale real-run evidence`);
}
for(const p of ['app.json','.kiro/agents/splinter-reducer.json','SECURITY.md','.github/workflows/ci.yml']) if(!existsSync(p))failures.push(`Missing ${p}`);
if(failures.length){for(const f of failures)console.error(`BLOCKED: ${f}`);process.exit(1);}
console.log('Documentary release prerequisites present; independently review native installation, browser/accessibility and hosted isolation evidence before publication.');
