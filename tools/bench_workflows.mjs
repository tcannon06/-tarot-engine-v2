// Workflow benchmark: counts the MCP calls ChatGPT must make, git operations (GitHub round trips vs
// local), server processing time and response size for common workflows. Primary-mode code paths
// against a throwaway copy of the archive, simulated GitHub delay (tools/slowgit), synthetic
// randomness only (fake_primary_python shim). Nothing is written to the real archive.
// Server time here = time inside the service, including its own GitHub round trips; it excludes
// ChatGPT<->server transport and the AI's interpretation time.
// usage: TAROT_LOG_ROOT=... node tools/bench_workflows.mjs [label]
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const HERE=dirname(fileURLToPath(import.meta.url));
process.env.PATH=join(HERE,'slowgit')+':'+process.env.PATH;
const {ReadingService}=await import('../service/service.mjs');
const {lines}=await import('../test-service/text.mjs');
const ROOT=process.env.TAROT_LOG_ROOT,dir=mkdtempSync(join(tmpdir(),'tarot-wf-')),bare=join(dir,'origin.git');
execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
const shim=join(HERE,'../test-service/fake_primary_python.py');chmodSync(shim,0o755);
const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,python:shim}).init();
// Count git commands by type.
const NET=new Set(['fetch','ls-remote','push']);let ops={github:0,local:0};
const g=s.repo.git.bind(s.repo);s.repo.git=(args,o)=>{ops[NET.has(args[0])?'github':'local']++;return g(args,o)};
const batch=typeof s.drawSingleCards==='function';
const F=(p,extra={})=>({position:1,shortMeaning:`${p.card}: synthetic short meaning.`,interpretation:`Synthetic interpretation of ${p.card} for this exact question.`,alternatives:`A different synthetic reading of ${p.card}.`,...extra});
const body=(d,extra)=>({summary:'Synthetic summary.',spreads:d.draw.spreads.map(sp=>({spread:sp.spread,summary:'Synthetic spread summary.',positions:sp.positions.map((p,j)=>({...F(p,typeof extra==='function'?extra(p):extra),position:j+1}))}))});
const combined=p=>({combinedInterpretation:`Together ${p.originalCard} and ${p.card} give a synthetic combined answer.`});
const results=[];
async function scenario(name,fn){
 ops={github:0,local:0};let calls=0,bytes=0,ms=0,failures=0;
 const call=async(f)=>{calls++;const t=performance.now();try{const r=await f();ms+=performance.now()-t;bytes+=Buffer.byteLength(JSON.stringify(r));return r}catch(e){ms+=performance.now()-t;failures++;throw e}};
 await fn(call);results.push({scenario:name,mcpCalls:calls,githubOps:ops.github,localGitOps:ops.local,serverMs:Math.round(ms),responseKB:Math.round(bytes/1024*10)/10,validationFailures:failures});
}
const Q=i=>`Synthetic benchmark question ${i}?`;
try{
 let parents=[];
 await scenario('1 single card (SC01)',async call=>{
  const d=await call(()=>s.drawSingleCard({request:'one card',question:Q(0),clientRequestId:'b1'}));await call(()=>s.complete(d.id,body(d)));parents.push(d.draw.readingId);
 });
 await scenario('5 independent single cards',async call=>{
  if(batch){const r=await call(()=>s.drawSingleCards({request:'five cards',questions:[1,2,3,4,5].map(i=>({question:Q(i)})),clientRequestId:'b5'}));
   await call(()=>s.completeReadings({readings:r.readings.map(d=>({id:d.id,...body(d)}))}));parents.push(r.readings[0].draw.readingId);}
  else for(const i of [1,2,3,4,5]){const d=await call(()=>s.drawSingleCard({request:'five cards',question:Q(i),clientRequestId:'b5-'+i}));await call(()=>s.complete(d.id,body(d)));if(i===1)parents.push(d.draw.readingId)}
 });
 await scenario('2 clarifiers of 2 readings',async call=>{
  if(batch){const r=await call(()=>s.drawClarifiers({request:'clarify both',parentIds:parents.slice(0,2),clientRequestId:'bc'}));
   await call(()=>s.completeReadings({readings:r.readings.map(d=>({id:d.id,...body(d,combined)}))}));}
  else for(const [i,p] of parents.slice(0,2).entries()){const d=await call(()=>s.drawClarifier({request:'clarify',parentId:p,clientRequestId:'bc-'+i}));await call(()=>s.complete(d.id,body(d,combined)))}
 });
 let std;
 await scenario('Standard 11 (draw, complete, presentation)',async call=>{
  std=await call(()=>s.draw({request:'Standard 11',clientRequestId:'bs'}));
  if(batch)await call(()=>s.complete(std.id,lines(std.draw),{profile:'presentation'}));
  else{await call(()=>s.complete(std.id,lines(std.draw)));await call(()=>s.presentation(std.id));}
 });
 await scenario('Standard 11 clarifier (draw, complete, presentation)',async call=>{
  const cl=await call(()=>s.drawClarifier({request:'clarifiers',parentId:std.id,clientRequestId:'bsc'}));
  if(batch)await call(()=>s.complete(cl.id,lines(cl.draw),{profile:'presentation'}));
  else{await call(()=>s.complete(cl.id,lines(cl.draw)));await call(()=>s.presentation(cl.id));}
 });
 await scenario('Daily and historical reporting (tracking, list)',async call=>{
  await call(()=>s.tracking({days:7}));await call(()=>s.history({mode:'list'}));
 });
}finally{rmSync(dir,{recursive:true,force:true})}
console.log(JSON.stringify({label:process.argv[2]??'',batchApi:batch,results},null,1));
