import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as e from '../runtime.mjs';
import {readingPresentation} from '../reporting.mjs';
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

test("105 synthetic positions preserve full narratives, 89 full and 83 adjusted",()=>{
 const dir=mkdtempSync(join(tmpdir(),"tarot-v2-")),db=e.open(join(dir,"db.sqlite"));
 try{
 const counts=[13,18,6,6,6,9,7,12,10,8,10],matrix={};let ordinal=0;
 const spreads=counts.map((n,k)=>({spread:"S"+k,positions:Array.from({length:n},(_,p)=>{
 const idx=ordinal++,q={position:p+1,question:"Synthetic question "+idx,target:idx<89?"Synthetic target "+idx:null,theme:idx<89?"T"+(idx%8):null,eligible:idx<89,adjusted:idx<83};if(q.eligible)matrix[JSON.stringify([q.question,q.target])]=Array.from({length:156},(_,i)=>(i+idx)%5-2);return q})}));
 const b={version:"synthetic-105",matrixVersion:"synthetic",productionApproved:false,dataset:"synthetic",standard105:true,spreads,matrix};
 const h=e.register(db,b).configHash;e.intent(db,"batch",h);
 const trace={id:"batch",protocol:e.PROTOCOL,start:"2026-01-01T23:59:00-08:00",end:"2026-01-02T00:00:00-08:00",failed:false,cardCount:105,results:spreads.map((s,k)=>({spread:s.spread,readingId:"R"+k,deckSession:"D"+k,cards:s.positions.map((_,i)=>[e.DECK[(i+k)%78],i%2?"R":"U"])}))};
 e.capture(db,"batch",{trace,executionOutput:JSON.stringify(trace),pythonCode:"synthetic fixture"});
 const sub={summary:"Synthetic overall",spreads:spreads.map((s,k)=>({spread:s.spread,summary:"Synthetic spread",positions:s.positions.map((q,i)=>({position:q.position,question:q.question,card:trace.results[k].cards[i][0],orientation:trace.results[k].cards[i][1],interpretation:"Synthetic detailed interpretation",alternatives:"Synthetic alternatives"}))}))};
 const r=e.complete(db,"batch",sub);assert.equal(r.cards,105);assert.equal(r.metrics.full.eligible,89);assert.equal(r.metrics.adjusted.eligible,83);assert.equal(e.recover(db,"batch","completed").body.records.length,11);assert.deepEqual(e.verify(db,"batch"),r);assert.equal(e.report(db,"synthetic",h).daily[0].date,"2026-01-01");
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
});

function completeSynthetic(db,b,id){
 const h=e.register(db,b).configHash;e.intent(db,id,h);
 const trace={id,protocol:e.PROTOCOL,start:"2026-01-01T12:00:00-08:00",end:"2026-01-01T12:00:01-08:00",failed:false,cardCount:b.spreads.reduce((n,s)=>n+s.positions.length,0),results:b.spreads.map((s,k)=>({spread:s.spread,readingId:id+"R"+k,deckSession:id+"D"+k,cards:s.positions.map((_,i)=>[e.DECK[(i+k)%78],"U"])}))};
 e.capture(db,id,{trace,executionOutput:JSON.stringify(trace),pythonCode:"synthetic fixture"});
 const sub={summary:"Synthetic overall",spreads:b.spreads.map((s,k)=>({spread:s.spread,summary:"Synthetic spread",positions:s.positions.map((q,i)=>({position:q.position,question:q.question,card:trace.results[k].cards[i][0],orientation:"U",interpretation:"Synthetic interpretation",alternatives:"Synthetic alternative"}))}))};
 return {h,receipt:e.complete(db,id,sub),archive:e.recover(db,id,"completed").body};
}
test("mirror proxy and strict remain independent and pinned benchmark is separate",()=>{
 const dir=mkdtempSync(join(tmpdir(),"tarot-v2-")),db=e.open(join(dir,"db.sqlite"));
 try{
 const ps=[0,1,2].map((i)=>({position:i+1,question:"Synthetic mirror "+i,originalQuestion:"Synthetic original "+i,target:"Synthetic target "+i,theme:"T",eligible:true,adjusted:i!==2,comparisonEligible:i===0}));
 const matrix=Object.fromEntries(ps.map((p,i)=>[JSON.stringify([p.question,p.target]),Array(156).fill(i===0?2:-1)]));
 const b={version:"mirror-test",matrixVersion:"synthetic",productionApproved:false,dataset:"mirror-fixture",mirror:true,spreads:[{spread:"S",positions:ps}],matrix,benchmark:{version:"synthetic",sourceHash:"fixture",positionWeighted:7,themeBalanced:8}};
 const r=completeSynthetic(db,b,"mirror");
 assert.equal(r.receipt.metrics.adjusted.eligible,2);assert.equal(r.receipt.metrics.strict.eligible,1);assert.equal(r.receipt.metrics.strict.index,100);assert.equal(r.receipt.metrics.adjusted.index,25);
 assert.equal(e.report(db,"mirror-fixture",r.h,"strict").sessions[0].index,100);
 assert.equal(e.report(db,"mirror-fixture",r.h).benchmark.positionWeighted,7);
 assert.equal(e.report(db,"other",r.h).sessions.length,0);
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
});
test("paired 14-day forecast preserves four decks and date alignment",()=>{
 const dir=mkdtempSync(join(tmpdir(),"tarot-v2-")),db=e.open(join(dir,"db.sqlite"));
 try{
 const names=["Initiation-W1","Initiation-W2","Receptiveness-W1","Receptiveness-W2"];
 const spreads=names.map((spread,k)=>({spread,positions:Array.from({length:7},(_,i)=>({position:i+1,question:"Synthetic "+spread+" "+i,target:"Synthetic",theme:"T",eligible:false,adjusted:false,date:new Date(Date.UTC(2026,0,1+(k%2)*7+i)).toISOString().slice(0,10)}))}));
 const b={version:"paired-test",matrixVersion:"none",productionApproved:false,dataset:"communication-fixture",paired14:true,spreads,matrix:{}};
 const bad=structuredClone(b);bad.spreads[3].positions[0].date="2026-02-01";assert.throws(()=>e.register(db,bad));
 const r=completeSynthetic(db,b,"pair");assert.equal(r.receipt.cards,28);assert.equal(new Set(r.archive.records.map(s=>s.deckSession)).size,4);
 const p=readingPresentation(r.archive);assert.equal(p.communication.length,14);assert.equal(p.communication[0].date,"2026-01-01");assert.equal(p.communication[13].date,"2026-01-14");assert.equal(p.communication[0].initiative.score,null);assert.match(p.markdown,/Receptiveness/);
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
});
