// Completion workflow across all reading types (synthetic only): explicit schema in every draw,
// named fields, all problems reported at once without state change, idempotent retries, clear
// existing-vs-new draw status, open-reading recovery, and service-recorded proposal text.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {lines} from './text.mjs';
import {ReadingService} from '../service/service.mjs';
const noTiming=({timingMs,...x})=>x;   // timing differs per request by design
const ROOT=process.env.TAROT_LOG_ROOT,git=(d,...a)=>execFileSync('git',['-C',d,...a],{maxBuffer:1<<28}).toString().trim();
const F3=['shortMeaning','interpretation','alternatives'];
// Named-field form of the synthetic text, optionally adding combinedInterpretation.
const named=(draw,withCombined=false)=>{const b=lines(draw);return {...b,spreads:b.spreads.map((s,i)=>({spread:s.spread,summary:s.summary,positions:s.lines.map((l,j)=>({position:j+1,...Object.fromEntries(F3.map((f,k)=>[f,l[k]])),
 ...(withCombined?{combinedInterpretation:`Together the original ${draw.spreads[i].positions[j].originalCard} and the clarifier ${draw.spreads[i].positions[j].card} answer position ${j+1} of ${s.spread} with ${['more','less','slower','partial','clearer'][(i+j)%5]} movement.`}:{})}))}))}};

test('completion workflow: schemas, all-at-once validation, idempotency, recovery, proposals',{skip:!ROOT&&'private archive clone not configured',timeout:300000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-interp-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);git(bare,'branch','service-qa','main');
 try{
  const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true}).init();
  // Standard 11
  const d=await s.draw({request:'standard',clientRequestId:'i-1'});
  assert.equal(d.drawStatus,'new_draw');assert.equal(d.newCardsDrawn,true);
  assert.equal(d.completionSchema.readingType,'standard');assert.equal(d.completionSchema.spreads.length,11);assert.deepEqual(d.completionSchema.positionFields,F3);
  assert.equal(d.completionSchema.totalPositions,105);
  const again=await s.draw({request:'standard again'});
  assert.equal(again.drawStatus,'existing_reading_returned');assert.equal(again.newCardsDrawn,false);assert.equal(again.id,d.id);assert.deepEqual(again.draw,d.draw);
  const good=named(d.draw),bad=structuredClone(good);
  delete bad.spreads[0].positions[0].interpretation;bad.spreads[2].positions[1].alternatives='';bad.spreads[4].positions.pop();bad.spreads[5].positions[0].combinedInterpretation='x';
  const err=await s.complete(d.id,bad).catch(e=>e);
  assert.match(err.message,/4 problems/);for(const t of ['position 1: interpretation missing','position 2: alternatives missing','expected','unexpected field(s) combinedInterpretation'])assert.ok(err.message.includes(t),t);
  assert.equal(s.reading(d.id).state,'captured','rejection changes nothing');assert.deepEqual(s.reading(d.id).draw,d.draw);
  assert.equal((await s.openReadings()).open.length,1);
  const c=await s.complete(d.id,good);assert.equal(c.state,'archived');
  assert.deepEqual(noTiming(await s.complete(d.id,good)),noTiming(c),'retry is idempotent');assert.deepEqual(noTiming(await s.complete(d.id,lines(d.draw))),noTiming(c),'positional arrays are the same submission');
  // Standard 11 clarifier: three fields; a fourth is reported for every position at once
  const cl=await s.drawClarifier({request:'clarify',parentId:d.id});
  assert.equal(cl.completionSchema.readingType,'standard_clarifier');assert.equal(cl.completionSchema.totalPositions,105);
  const e2=await s.complete(cl.id,named(cl.draw,true)).catch(e=>e);assert.match(e2.message,/105 problems/);
  await s.complete(cl.id,named(cl.draw));
  // Supplemental via service-recorded proposal
  const pr=s.proposeSupplemental({spread:'QA06-synthetic-v1',title:'Synthetic test',positions:[1,2,3].map(i=>({position:i,question:`Synthetic question ${i}?`})),assumption:'Synthetic assumption'});
  assert.match(pr.proposalText,/^QA06-synthetic-v1 — Synthetic test\n1\. Synthetic question 1\?/);assert.match(pr.proposalText,/Assumption: Synthetic assumption/);
  assert.equal(s.proposeSupplemental({spread:'QA06-synthetic-v1',title:'Synthetic test',positions:[1,2,3].map(i=>({position:i,question:`Synthetic question ${i}?`})),assumption:'Synthetic assumption'}).proposalId,pr.proposalId);
  await assert.rejects(s.approveSupplemental({proposalId:'P-unknown',approvalMessage:'yes'}),/Unknown proposalId/);
  await s.approveSupplemental({proposalId:pr.proposalId,approvalMessage:'I approve QA06 exactly as presented.'});
  const cat=JSON.parse(git(bare,'show','service-qa:definitions/supplemental-spread-index-v1.json')).spreads.find(x=>x.spread==='QA06-synthetic-v1');
  assert.equal(cat.questionApprovalEvidence.proposalMessage,pr.proposalText,'exact proposal text preserved');assert.equal(cat.questionApprovalEvidence.proposalId,pr.proposalId);assert.equal(cat.assumption,'Synthetic assumption');
  const sp=await s.drawSupplemental({request:'QA06',spreads:['QA06-synthetic-v1']});
  assert.equal(sp.completionSchema.readingType,'supplemental');assert.deepEqual(sp.completionSchema.spreads,[{spread:'QA06-synthetic-v1',positions:3}]);
  await s.complete(sp.id,named(sp.draw));
  // Supplemental clarifier: combinedInterpretation required, all missing ones reported together
  const sc=await s.drawClarifier({request:'clarify QA06',parentId:sp.draw.readingId});
  assert.equal(sc.completionSchema.readingType,'supplemental_clarifier');assert.ok(sc.completionSchema.positionFields.includes('combinedInterpretation'));
  const e3=await s.complete(sc.id,named(sc.draw)).catch(e=>e);assert.match(e3.message,/3 problems/);assert.match(e3.message,/combinedInterpretation missing/);
  const r3=await s.complete(sc.id,named(sc.draw,true));assert.equal(r3.state,'archived');
  assert.equal((await s.openReadings()).open.length,0);
  // YN01 free-question yes/no: no approval, one card, determination required and validated
  assert.equal(s.findSupplemental('yes/no').drawWith.tool,'draw_yes_no');
  await assert.rejects(s.drawYesNo({request:'yes or no?',question:''}),/exact question/);
  const yn=await s.drawYesNo({request:'Synthetic: ask the cards yes or no',question:'Synthetic test question?',clientRequestId:'yn-1'});
  assert.equal(yn.completionSchema.readingType,'yes_no');assert.equal(yn.draw.spreads[0].positions.length,1);assert.equal(yn.draw.spreads[0].positions[0].question,'Synthetic test question?');
  assert.match(yn.draw.readingId,/^YN01-\d{8}-/);
  assert.equal((await s.drawYesNo({request:'again',question:'Synthetic test question?',clientRequestId:'yn-1'})).newCardsDrawn,false,'same request id never draws twice');
  const yb=named(yn.draw);const e4=await s.complete(yn.id,yb).catch(e=>e);assert.match(e4.message,/determination missing/);
  yb.spreads[0].positions[0].determination='maybe';assert.match((await s.complete(yn.id,yb).catch(e=>e)).message,/yes, no or inconclusive/);
  yb.spreads[0].positions[0].determination='Inconclusive';const yr=await s.complete(yn.id,yb);assert.equal(yr.state,'archived');assert.equal(yr.scores,null);
  const ya=JSON.parse(git(bare,'show',`service-qa:qa/service-v5/${yn.id}/archive.json`));assert.equal(ya.determination,'inconclusive');assert.equal(ya.readingType,'yes_no');assert.equal(ya.spreads[0].positions[0].question,'Synthetic test question?');
  // Same question, new request ids: each runs its own protected draw; a retried id never draws again.
  const rdir=join(dir,'data','receipts'),count=()=>execFileSync('ls',[rdir]).toString().split('\n').filter(f=>f.endsWith('.receipt.json')).length;
  const n0=count(),y1=await s.drawYesNo({request:'same question',question:'Synthetic repeated question?',clientRequestId:'rep-1'});await s.complete(y1.id,{...named(y1.draw),spreads:named(y1.draw).spreads.map(x=>({...x,positions:x.positions.map(p=>({...p,determination:'yes'}))}))});
  const y2=await s.drawYesNo({request:'same question',question:'Synthetic repeated question?',clientRequestId:'rep-2'});
  assert.notEqual(y1.id,y2.id);assert.equal(count(),n0+2,'two independent captures');assert.ok(y1.timingMs.stages.randomize>=0&&y2.timingMs.stages.randomize>=0,'both ran the draw');
  assert.equal(y2.drawStatus,'new_draw');
  const retry=await s.drawYesNo({request:'same question',question:'Synthetic repeated question?',clientRequestId:'rep-2'});
  assert.equal(retry.id,y2.id);assert.equal(retry.newCardsDrawn,false);assert.deepEqual(retry.draw,y2.draw);assert.equal(count(),n0+2,'retry did not draw');assert.equal(retry.timingMs?.stages?.randomize,undefined);
  for(const t of [y1.timingMs,y2.timingMs])assert.ok(t.totalServer>=0&&t.github.requests>=0&&/server only/.test(t.note));
  const h=await s.history({mode:'yes_no'});
  assert.deepEqual(h.readings.filter(r=>r.id.startsWith('YN01-5fa3')||r.id.startsWith('YN01-a884')).map(r=>[r.card,r.determination]),[['Two of Cups',null],['Ace of Swords','yes']],'historical values as recorded; no inferred determination');
 }finally{rmSync(dir,{recursive:true,force:true})}
});
