import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {PROTOCOL} from '../runtime.mjs';
test("authenticated HTTP full transaction with synthetic payload",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"tarot-http-"));
 const probe=createServer();probe.listen(0,"127.0.0.1");await once(probe,"listening");const port=probe.address().port;await new Promise(r=>probe.close(r));
 const token="fixture-secret-not-a-real-token-1234567890";
 const child=spawn(process.execPath,["server.mjs"],{env:{...process.env,PORT:String(port),TAROT_BIND:"127.0.0.1",TAROT_API_TOKEN:token,TAROT_DB_PATH:join(dir,"db.sqlite")},stdio:"ignore"});
 const base="http://127.0.0.1:"+port,headers={authorization:"Bearer "+token,"content-type":"application/json"};
 const post=async(path,body)=>{const r=await fetch(base+path,{method:"POST",headers,body:JSON.stringify(body)});const b=await r.json();assert.equal(r.status,200,JSON.stringify(b));return b};
 try{
 let health;for(let i=0;i<40;i++){try{health=await fetch(base+"/v2/health",{headers});break}catch{await new Promise(r=>setTimeout(r,100))}}
 assert.equal(health?.status,200);assert.equal((await fetch(base+"/v2/health")).status,401);
 const q={position:1,question:"Synthetic",target:"Synthetic",eligible:true,adjusted:true,theme:"T"};
 const b={version:"synthetic",matrixVersion:"synthetic",productionApproved:false,dataset:"fixture",spreads:[{spread:"S",positions:[q]}],matrix:{[JSON.stringify([q.question,q.target])]:Array(156).fill(1)}};
 const h=(await post("/v2/config",{bundle:b})).configHash;await post("/v2/intent",{id:"batch",configHash:h});
 const t={id:"batch",start:"2026-01-01T12:00:00-08:00",end:"2026-01-01T12:00:01-08:00",protocol:PROTOCOL,failed:false,cardCount:1,results:[{spread:"S",readingId:"R",deckSession:"D",cards:[["Fool","U"]]}]};
 await post("/v2/capture",{id:"batch",payload:{trace:t,executionOutput:JSON.stringify(t),pythonCode:"synthetic"}});
 const submission={summary:"Synthetic",spreads:[{spread:"S",summary:"Synthetic",positions:[{position:1,question:"Synthetic",card:"Fool",orientation:"U",interpretation:"Synthetic",alternatives:"Synthetic"}]}]};
 const complete=await post("/v2/complete",{id:"batch",submission});
 assert.equal(complete.cards,1);assert.deepEqual(await post("/v2/verify",{id:"batch"}),complete);
 assert.equal((await post("/v2/report",{dataset:"fixture",configHash:h})).sessions.length,1);
 assert.equal((await post("/v2/recover",{id:"batch",kind:"completed"})).hash,complete.sha256);
 }finally{child.kill();if(child.exitCode===null)await once(child,"exit");rmSync(dir,{recursive:true,force:true})}
});
