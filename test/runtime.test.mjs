import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as e from './runtime.mjs';
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),"tarot-v2-")),db=e.open(join(dir,"db.sqlite"));
 const q={position:1,question:"Synthetic question",target:"Synthetic target",theme:"T",eligible:true,adjusted:true};
 const bundle={version:"fixture",matrixVersion:"fixture",productionApproved:false,dataset:"fixture",spreads:[{spread:"S",positions:[q]}],matrix:{[JSON.stringify([q.question,q.target])]:Array.from({length:78},()=>[1,-1]).flat()}};
 const h=e.register(db,bundle).configHash;
 const trace={id:"b",protocol:e.PROTOCOL,start:"2026-01-01T12:00:00-08:00",end:"2026-01-01T12:00:01-08:00",failed:false,cardCount:1,results:[{spread:"S",readingId:"r",deckSession:"d",cards:[["Fool","U"]]}]};
 const payload={trace,pythonCode:"synthetic fixture",executionOutput:JSON.stringify(trace)};
 const sub={summary:"Synthetic",spreads:[{spread:"S",summary:"Synthetic",positions:[{position:1,question:q.question,card:"Fool",orientation:"U",interpretation:"Synthetic",alternatives:"Synthetic alternative"}]}]};
 return {db,h,payload,sub,close(){db.close();rmSync(dir,{recursive:true,force:true})}};
}
test("capture, transaction, retry, readback, report, correction",()=>{const f=fixture();try{
 const {db,h,payload,sub}=f;const i=e.intent(db,"b",h);assert.deepEqual(e.intent(db,"b",h),i);
 assert.deepEqual(e.capture(db,"b",payload),e.capture(db,"b",payload));
 const a=e.complete(db,"b",sub);assert.equal(a.metrics.adjusted.index,50);assert.deepEqual(e.complete(db,"b",sub),a);
 assert.equal(e.report(db,"fixture",h).equalDay.positionWeighted,50);
 assert.throws(()=>e.complete(db,"b",{...sub,summary:"changed"}));
 e.correction(db,"correction","b","Synthetic invalidation");assert.equal(e.report(db,"fixture",h).sessions.length,0);assert.deepEqual(e.verify(db,"b"),a);
 }finally{f.close()}});
test("bad narrative does not remove capture or partially complete",()=>{const f=fixture();try{e.intent(f.db,"b",f.h);e.capture(f.db,"b",f.payload);f.sub.spreads[0].positions[0].orientation="R";assert.throws(()=>e.complete(f.db,"b",f.sub));assert.equal(e.status(f.db,"b").state,"captured");assert.equal(f.db.prepare("SELECT count(*) AS n FROM v2_scores").get().n,0)}finally{f.close()}});
test("clarifier uses original remaining deck, separate from primary",()=>{const f=fixture();try{e.intent(f.db,"b",f.h);e.capture(f.db,"b",f.payload);const i=e.clarifierIntent(f.db,"c","b","S",1,"Synthetic clarification");assert.equal(i.remaining.length,77);assert(!i.remaining.includes("Fool"));assert.throws(()=>e.clarifierIntent(f.db,"c2","b","S",1,"Another"));const trace={id:"c",parent:"b",spread:"S",position:1,deckSession:"d",protocol:e.PROTOCOL,failed:false,start:"2026-01-01T12:01:00-08:00",end:"2026-01-01T12:01:01-08:00",card:"Magician",orientation:"R"};
 e.clarifierCapture(f.db,"c",{trace,executionOutput:JSON.stringify(trace),pythonCode:"synthetic"});e.clarifierComplete(f.db,"c","Synthetic","Synthetic alternative","Synthetic");assert.equal(e.clarifierIntent(f.db,"c2","b","S",1,"Another").remaining.length,76);assert.equal(f.db.prepare("SELECT count(*) AS n FROM v2_scores").get().n,0);
 }finally{f.close()}});
