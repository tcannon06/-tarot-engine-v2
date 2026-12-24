// End-to-end synthetic regression for the reading service over real HTTP and a real Git remote.
// Needs TAROT_LOG_ROOT (local private clone) only to seed a THROWAWAY bare remote in a temp dir with
// the pinned definition files and current ledger; nothing is written back to it or printed.
// No production randomness: draws use the pinned runner's deterministic synthetic mode.
import test from 'node:test';
import {lines} from './text.mjs';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,readdirSync,rmSync,chmodSync,existsSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT=process.env.TAROT_LOG_ROOT,HERE=dirname(fileURLToPath(import.meta.url)),SERVICE=join(HERE,'..','service');
const TOKEN='t'.repeat(40);
const git=(dir,...a)=>execFileSync('git',['-C',dir,...a],{maxBuffer:1<<28}).toString().trim();
function remote(){
 const dir=mkdtempSync(join(tmpdir(),'tarot-e2e-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
 git(bare,'branch','service-qa','main');
 return {dir,bare};
}
async function start(env){
 const child=spawn(process.execPath,[join(SERVICE,'server.mjs')],{env:{...process.env,PORT:'0',...env,TAROT_API_TOKEN:TOKEN},stdio:['ignore','pipe','pipe']});
 let err='';child.stderr.on('data',d=>err+=d);
 await new Promise((res,rej)=>{
  child.stdout.on('data',d=>{if(String(d).includes('listening'))res(true)});
  child.on('exit',c=>rej(new Error('server exited '+c+' '+err.slice(-400))));
 });
 return child;
}
// server.mjs listens on PORT; use fixed per-test ports for simplicity.
let nextPort=19000+Math.floor(Math.random()*500);
async function boot(env){const port=nextPort++;const child=await start({...env,PORT:String(port)});return {child,base:'http://127.0.0.1:'+port}}
async function call(base,method,path,body,token=TOKEN){
 const r=await fetch(base+path,{method,headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 return {status:r.status,body:await r.json()};
}
const stop=c=>new Promise(r=>{if(c.exitCode!==null)return r();c.on('exit',r);c.kill()});
const exited=c=>new Promise(r=>{if(c.exitCode!==null)return r(c.exitCode);c.on('exit',r)});

test('synthetic service end to end',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async t=>{
 const {dir,bare}=remote(),data=join(dir,'data');
 const env={TAROT_DATA_DIR:data,TAROT_ARCHIVE_REMOTE:bare,TAROT_MODE:'synthetic'};
 const {child,base}=await boot(env);
 try{
  await t.test('rejects missing or wrong token; health is open',async()=>{
   assert.equal((await call(base,'GET','/v3/status',null,'wrong')).status,401);
   assert.equal((await fetch(base+'/health')).status,200);
  });
  let first;
  await t.test('draw returns 105 verified cards bound to exact questions',async()=>{
   const r=await call(base,'POST','/v3/readings',{request:'Synthetic Standard 11 please',clientRequestId:'e2e-1'});
   assert.equal(r.status,200,JSON.stringify(r.body));first=r.body;
   assert.equal(first.state,'captured');assert.equal(first.draw.spreads.length,11);
   assert.equal(first.draw.spreads.reduce((n,s)=>n+s.positions.length,0),105);
   assert.ok(first.draw.spreads.every(s=>s.positions.every(p=>p.question&&p.questionOverview&&p.card&&['Upright','Reversed'].includes(p.orientation))));
   const qa=git(bare,'ls-tree','-r','--name-only','service-qa','qa/service-v5/'+first.id);
   assert.deepEqual(qa.split('\n').sort(),['receipt.json','registration.json','reservation.json'].map(f=>'qa/service-v5/'+first.id+'/'+f));
   assert.equal(git(bare,'rev-parse','main'),git(ROOT,'rev-parse','HEAD'),'synthetic mode never touches main');
  });
  await t.test('repeating the draw never redraws',async()=>{
   const again=await call(base,'POST','/v3/readings',{request:'another try'});
   assert.equal(again.body.id,first.id);assert.equal(again.body.existing,true);assert.deepEqual(again.body.draw,first.draw);
   const same=await call(base,'POST','/v3/readings',{request:'x',clientRequestId:'e2e-1'});
   assert.equal(same.body.id,first.id);
   assert.equal(readdirSync(join(data,'receipts')).filter(f=>f.endsWith('.reserved')).length,1);
  });
  await t.test('invalid interpretation is rejected without side effects',async()=>{
   const bad=lines(first.draw);bad.spreads[3].lines.pop();
   const r=await call(base,'POST','/v3/readings/'+first.id+'/complete',bad);
   assert.equal(r.status,400);assert.equal((await call(base,'GET','/v3/readings/'+first.id)).body.state,'captured');
  });
  let result;
  await t.test('complete scores, archives and is idempotent',async()=>{
   const r=await call(base,'POST','/v3/readings/'+first.id+'/complete',lines(first.draw));
   assert.equal(r.status,200,JSON.stringify(r.body));result=r.body;
   assert.equal(result.state,'archived');assert.equal(result.scores.adjusted.eligible,83);
   assert.equal(Object.keys(result.scores.spreads).length,11);
   assert.ok(git(bare,'ls-tree','-r','--name-only','service-qa').includes('qa/service-v5/'+first.id+'/archive.json'));
   const again=await call(base,'POST','/v3/readings/'+first.id+'/complete',lines(first.draw));
   const {timingMs:_a,...againBody}=again.body,{timingMs:_b,...firstBody}=result;assert.deepEqual(againBody,firstBody);   // timing differs per request by design
   const changed=lines(first.draw,{summary:'different summary'});
   assert.equal((await call(base,'POST','/v3/readings/'+first.id+'/complete',changed)).status,409);
   const p=await call(base,'GET','/v3/readings/'+first.id+'/presentation');
   assert.ok(p.body.markdown.includes('Complete 11-set scores'));
  });
  await t.test('a new draw after completion creates a new reading',async()=>{
   const r=await call(base,'POST','/v3/readings',{request:'next reading'});
   assert.notEqual(r.body.id,first.id);assert.equal(r.body.state,'captured');
  });
 }finally{await stop(child);rmSync(dir,{recursive:true,force:true})}
});

test('crash recovery never redraws',{skip:!ROOT&&'private archive clone not configured',timeout:240000},async t=>{
 for(const stage of ['after_register','after_reserve','after_draw','after_score']){
  await t.test(stage,async()=>{
   const {dir,bare}=remote(),data=join(dir,'data');
   const env={TAROT_DATA_DIR:data,TAROT_ARCHIVE_REMOTE:bare,TAROT_MODE:'synthetic'};
   let {child,base}=await boot({...env,TAROT_TEST_CRASH_AT:stage});
   try{
    let id;
    if(stage==='after_score'){
     const d=(await call(base,'POST','/v3/readings',{request:'crash test'})).body;id=d.id;
     await call(base,'POST','/v3/readings/'+id+'/complete',lines(d.draw)).catch(()=>null);
    }else await call(base,'POST','/v3/readings',{request:'crash test'}).catch(()=>null);
    assert.equal(await exited(child),86,'server crashed at '+stage);
    ({child,base}=await boot(env));
    const st=(await call(base,'GET','/v3/status')).body;
    const r=(await call(base,'POST','/v3/readings',{request:'after restart'})).body;
    const ids=readdirSync(join(data,'receipts')).filter(f=>f.endsWith('.reserved'));
    assert.equal(ids.length,stage==='after_score'?2:1,'one draw per reading, none repeated');
    if(stage==='after_score'){
     assert.notEqual(r.id,id);  // first reading was archived on restart, so a new draw is allowed
     assert.equal((await call(base,'GET','/v3/readings/'+id)).body.state,'archived');
    }else{
     assert.equal(r.state,'captured',JSON.stringify(r));assert.ok(r.existing||st.outstanding.length===1);
     const receipt=JSON.parse(readFileSync(join(data,'receipts',r.id+'.receipt.json')));
     assert.equal(git(bare,'show','service-qa:qa/service-v5/'+r.id+'/receipt.json'),JSON.stringify(receipt));
    }
   }finally{await stop(child);rmSync(dir,{recursive:true,force:true})}
  });
 }
 await t.test('draw started but receipt lost: blocked, never redrawn',async()=>{
  const {dir,bare}=remote(),data=join(dir,'data');
  const env={TAROT_DATA_DIR:data,TAROT_ARCHIVE_REMOTE:bare,TAROT_MODE:'synthetic'};
  let {child,base}=await boot({...env,TAROT_TEST_CRASH_AT:'after_draw'});
  try{
   await call(base,'POST','/v3/readings',{request:'lost receipt'}).catch(()=>null);await exited(child);
   const f=readdirSync(join(data,'receipts')).find(x=>x.endsWith('.receipt.json'));rmSync(join(data,'receipts',f));
   ({child,base}=await boot(env));
   const r=await call(base,'POST','/v3/readings',{request:'again'});
   assert.equal(r.status,409);assert.match(r.body.error,/interrupted/);
   assert.equal((await call(base,'POST','/v3/readings',{request:'again'})).status,409);
   assert.equal(readdirSync(join(data,'receipts')).filter(x=>x.endsWith('.reserved')).length,1);
  }finally{await stop(child);rmSync(dir,{recursive:true,force:true})}
 });
});

test('primary pipeline appends ledger and registry (relabelled synthetic draw)',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async()=>{
 const {dir,bare}=remote(),data=join(dir,'data'),shim=join(HERE,'fake_primary_python.py');chmodSync(shim,0o755);
 const {ReadingService}=await import('../service/service.mjs');
 const s=new ReadingService({dataDir:data,remote:bare,python:shim}).init();
 try{
  const before=JSON.parse(git(bare,'show','main:data/reading-ledger-v2/manifest.json'));
  const cp0=JSON.parse(git(bare,'show','main:reports/latest-cumulative.json'));
  const d=await s.draw({request:'Primary pipeline test'});
  assert.equal(d.state,'captured');
  const reg=JSON.parse(git(bare,'show','main:draw-v2/request-authorizations.json'));
  const entry=Object.values(reg.requests).find(v=>v.id===d.id);assert.equal(entry.state,'captured');
  const blocked=await (async()=>{const t=new ReadingService({dataDir:join(dir,'other'),remote:bare,python:shim}).init();try{await t.draw({request:'second service instance'});return false}catch(e){return /outstanding/.test(e.message)}})();
  assert.ok(blocked,'archive registry blocks a second outstanding reading');
  const r=await s.complete(d.id,lines(d.draw));
  assert.equal(r.state,'archived',JSON.stringify(r).slice(0,300));
  const after=JSON.parse(git(bare,'show','main:data/reading-ledger-v2/manifest.json'));
  assert.equal(after.counts.score,before.counts.score+105);assert.equal(after.segments.at(-1).batch,d.id);
  const cp=JSON.parse(git(bare,'show','main:reports/latest-cumulative.json'));
  assert.notEqual(cp.path,cp0.path);assert.equal(r.tracking.cumulative.rows,JSON.parse(git(bare,'show','main:'+cp0.path)).total.rows+105);
  const reg2=JSON.parse(git(bare,'show','main:draw-v2/request-authorizations.json'));
  assert.equal(Object.values(reg2.requests).find(v=>v.id===d.id).state,'completed');
  const tr=s.tracking({days:3});assert.equal(tr.latestSession.n,83);
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('MCP endpoint: secret path, tool flow, no redraw',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async()=>{
 const {dir,bare}=remote(),data=join(dir,'data'),secret='s3cr3t/+='+'x'.repeat(40);
 const {child,base}=await boot({TAROT_DATA_DIR:data,TAROT_ARCHIVE_REMOTE:bare,TAROT_MODE:'synthetic',TAROT_MCP_SECRET:secret});
 const url=base+'/mcp/'+encodeURIComponent(secret);
 let n=0;const rpc=async(method,params,u=url)=>{const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:++n,method,params})});return {status:r.status,body:r.status===200?await r.json():null}};
 try{
  assert.equal((await rpc('initialize',{},base+'/mcp/wrong-secret-'+'y'.repeat(40))).status,404);
  assert.equal((await fetch(base+'/mcp')).status,404);
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'t',version:'1'}});
  assert.equal(init.body.result.protocolVersion,'2025-06-18');assert.match(init.body.result.instructions,/Never draw/);
  const note=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})});
  assert.equal(note.status,202);
  const tools=(await rpc('tools/list')).body.result.tools.map(t=>t.name);
  assert.deepEqual(tools,['draw_reading','complete_reading','complete_readings','draw_single_cards','draw_clarifiers','find_supplemental','propose_supplemental','approve_supplemental','draw_yes_no','draw_single_card','get_open_readings','draw_supplemental','draw_clarifier','revise_interpretation','record_manual_reading','query_history','get_reading','get_presentation','get_tracking','get_status']);
  const d=(await rpc('tools/call',{name:'draw_reading',arguments:{request:'MCP synthetic reading'}})).body.result;
  assert.equal(d.isError,false);const draw=d.structuredContent;assert.equal(draw.state,'captured');
  const again=(await rpc('tools/call',{name:'draw_reading',arguments:{request:'again'}})).body.result.structuredContent;
  assert.equal(again.id,draw.id);assert.equal(again.existing,true);
  const bad=(await rpc('tools/call',{name:'complete_reading',arguments:{id:draw.id,summary:'x',spreads:[]}})).body.result;
  assert.equal(bad.isError,true);
  const c=(await rpc('tools/call',{name:'complete_reading',arguments:{id:draw.id,...lines(draw.draw)}})).body.result;
  assert.equal(c.isError,false,c.content[0].text);assert.equal(c.structuredContent.state,'archived');
  const st=(await rpc('tools/call',{name:'get_status',arguments:{}})).body.result.structuredContent;
  assert.equal(st.outstanding.length,0);
  assert.equal(readdirSync(join(data,'receipts')).filter(f=>f.endsWith('.reserved')).length,1);
 }finally{await stop(child);rmSync(dir,{recursive:true,force:true})}
});
