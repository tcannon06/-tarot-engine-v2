import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {DECK,PROTOCOL} from '../runtime.mjs';

test("Standard 11: complete 105-position HTTP transaction and durable restart verification",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"tarot-standard-http-")),database=join(dir,"db.sqlite");
 const probe=createServer();probe.listen(0,"127.0.0.1");await once(probe,"listening");const port=probe.address().port;await new Promise(r=>probe.close(r));
 const token="fixture-secret-not-a-real-token-1234567890",base="http://127.0.0.1:"+port,headers={authorization:"Bearer "+token,"content-type":"application/json"};
 let child;
 const stop=async()=>{if(child&&child.exitCode===null&&child.signalCode===null){const exited=once(child,"exit");child.kill();await exited}};
 const start=async()=>{child=spawn(process.execPath,["server.mjs"],{env:{...process.env,PORT:String(port),TAROT_BIND:"127.0.0.1",TAROT_API_TOKEN:token,TAROT_DB_PATH:database},stdio:"ignore"});for(let i=0;i<80;i++){try{if((await fetch(base+"/v2/health",{headers})).ok)return}catch{}await new Promise(r=>setTimeout(r,100))}throw Error("server did not start")};
 const post=async(path,body,expected=200)=>{const r=await fetch(base+path,{method:"POST",headers,body:JSON.stringify(body)});const b=await r.json();assert.equal(r.status,expected,JSON.stringify(b));return b};
 try{
 await start();assert.equal((await fetch(base+"/v2/health")).status,401);
 const counts=[13,18,6,6,6,9,7,12,10,8,10],matrix={};let k=0;
 const spreads=counts.map((n,s)=>({spread:"Fixture-"+s,positions:Array.from({length:n},(_,p)=>{const x=k++,q={position:p+1,question:"Synthetic exact question "+x,target:"Synthetic target "+x,theme:"T"+x%8,eligible:x<89,adjusted:x<83};if(q.eligible)matrix[JSON.stringify([q.question,q.target])]=Array(156).fill(1);return q})}));
 const bundle={version:"synthetic-11-transport",matrixVersion:"fixture",productionApproved:false,dataset:"synthetic-transport",standard105:true,spreads,matrix};
 const h=(await post("/v2/config",{bundle})).configHash,id="FIXTURE-TRACK105";
 const intent=await post("/v2/intent",{id,configHash:h});assert.deepEqual(await post("/v2/intent",{id,configHash:h}),intent);
 const trace={id,start:"2026-01-01T12:00:00-08:00",end:"2026-01-01T12:00:01-08:00",protocol:PROTOCOL,failed:false,cardCount:105,results:spreads.map((s,k)=>({spread:s.spread,readingId:"fixture-reading-"+k,deckSession:"fixture-deck-"+k,cards:s.positions.map((_,p)=>[DECK[(p+k)%78],p%2?"R":"U"])}))};
 const payload={trace,executionOutput:JSON.stringify(trace),pythonCode:"deterministic synthetic fixture; no random draw"};
 const capture=await post("/v2/capture",{id,payload});assert.deepEqual(await post("/v2/capture",{id,payload}),capture);
 const submission={summary:"Synthetic overall narrative",spreads:spreads.map((s,k)=>({spread:s.spread,summary:"Synthetic spread summary",positions:s.positions.map((q,p)=>({position:q.position,question:q.question,card:trace.results[k].cards[p][0],orientation:trace.results[k].cards[p][1],interpretation:"Synthetic complete interpretation "+k+" "+p,alternatives:"Synthetic alternative "+k+" "+p}))}))};
 const bad=structuredClone(submission);bad.spreads[10].positions[9].question="Changed";
 await post("/v2/complete",{id,submission:bad},400);assert.equal((await post("/v2/status",{id})).state,"captured");
 const receipt=await post("/v2/complete",{id,submission});assert.equal(receipt.cards,105);assert.equal(receipt.metrics.full.eligible,89);assert.equal(receipt.metrics.adjusted.eligible,83);assert.equal(receipt.metrics.adjusted.sum,83);assert.equal(receipt.metrics.adjusted.index,50);
 await stop();await start();
 assert.deepEqual(await post("/v2/verify",{id}),receipt);
 assert.deepEqual(await post("/v2/complete",{id,submission}),receipt);
 await post("/v2/complete",{id,submission:{...submission,summary:"changed"}},400);
 const recovered=await post("/v2/recover",{id,kind:"completed"});assert.equal(recovered.hash,receipt.sha256);assert.deepEqual(recovered.body.submission,submission);assert.equal(recovered.body.records.length,11);
 const report=await post("/v2/report/range",{dataset:"synthetic-transport",configHash:h,view:"adjusted",options:{from:"2026-01-01",to:"2026-01-01"}});
 assert.equal(report.total.sessions,1);assert.equal(report.total.eligible,83);assert.equal(report.total.index,50);assert.equal(report.days[0].wave.length,1);
 const presentation=await post("/v2/presentation",{id});assert.equal(presentation.sections.length,11);assert.equal(presentation.sections.reduce((n,s)=>n+s.rows.length,0),105);assert.match(presentation.markdown,/Synthetic exact question 104/);assert.match(presentation.markdown,/Synthetic alternative 10 9/);
 console.log("SYNTHETIC STANDARD 11 VERIFIED: 11 decks; 105 positions; 89 full; 83 adjusted; 1 committed session; exact archive recovered after restart; duplicate replay rejected or idempotent; report and full presentation verified.");
 }finally{await stop();rmSync(dir,{recursive:true,force:true})}
});
