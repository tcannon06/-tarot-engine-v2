// Batch draws (draw_single_cards, draw_clarifiers), batch completion (complete_readings) and the
// completion "presentation" profile. Primary pipeline with the relabelled synthetic shim on a
// throwaway remote seeded from the local archive clone; nothing is written back.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,chmodSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReadingService} from '../service/service.mjs';
import {lines} from './text.mjs';

const ROOT=process.env.TAROT_LOG_ROOT,HERE=dirname(fileURLToPath(import.meta.url));
const git=(d,...a)=>execFileSync('git',['-C',d,...a],{maxBuffer:1<<28}).toString().trim();
const body=(d,extra={})=>({summary:`Synthetic summary for ${d.draw.readingId}.`,spreads:d.draw.spreads.map(s=>({spread:s.spread,summary:`Synthetic spread summary for ${s.spread}.`,
 positions:s.positions.map((p,j)=>({position:j+1,shortMeaning:`${p.card} ${p.orientation}: synthetic short meaning ${j+1}.`,
  interpretation:`The ${p.card} answers "${p.question}" in a synthetic test interpretation for ${d.draw.readingId} position ${j+1}.`,
  alternatives:`Alternatively the ${p.card} may suggest another synthetic reading of ${d.draw.readingId} position ${j+1}.`,
  ...(typeof extra==='function'?extra(p):extra)}))}))});

test('batches: independent decks and records, one logical request, resume, partial completion, presentation profile',{skip:!ROOT&&'private archive clone not configured',timeout:600000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-batch-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
 const shim=join(HERE,'fake_primary_python.py');chmodSync(shim,0o755);
 const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,python:shim}).init();
 const tracked=()=>git(bare,'ls-tree','-r','main','data/reading-ledger-v1','data/reading-ledger-v2');
 const receipts=()=>git(bare,'ls-tree','-r','--name-only','main','draw-v2/supplementary-captures').split('\n').filter(f=>f.endsWith('/receipt.json')).length;   // protected captures in the archive
 const receipt=id=>{const r=JSON.parse(git(bare,'show',`main:draw-v2/supplementary-captures/${id}/receipt.json`));return (r.trace??r).results};
 const registry=()=>JSON.parse(git(bare,'show','main:draw-v2/request-authorizations.json')).requests;
 try{
  const t0=tracked();
  // 1. Three independent single-card questions (two open-ended, one yes/no) in one call.
  const Q=['What is his predominant emotion?','  Draw a time card.  ','Will he call this week?'];
  const n0=receipts();
  const b=await s.drawSingleCards({request:'three cards please',questions:[{question:Q[0]},Q[1],{question:Q[2],type:'yes_no'}],clientRequestId:'batch-1'});
  assert.equal(b.drawStatus,'new_draw');assert.equal(b.newCardsDrawn,3);assert.equal(b.readings.length,3);assert.equal(receipts(),n0+3,'three independent protected draws');
  assert.deepEqual(b.readings.map(r=>r.draw.spreads[0].positions[0].question),[Q[0],Q[1],Q[2]],'exact wording');
  assert.match(b.readings[0].draw.readingId,/^SC01-/);assert.match(b.readings[1].draw.readingId,/^SC01-/);assert.match(b.readings[2].draw.readingId,/^YN01-/);
  assert.equal(new Set(b.readings.map(r=>r.id)).size,3);
  for(const r of b.readings){const t=receipt(r.id);assert.equal(t.length,1);assert.equal(t[0].remainingBefore,78,'fresh deck each');assert.equal(t[0].cards.length,1)}
  assert.deepEqual(b.readings.map(r=>r.completionSchema.readingType),['single_card','single_card','yes_no']);
  assert.ok(b.readings.every(r=>registry()[Object.keys(registry()).find(k=>registry()[k].id===r.id)].batch==='batch-1'),'registry links the batch');
  // Repeating the call returns the same readings, draws nothing.
  const again=await s.drawSingleCards({request:'three cards please',questions:[Q[0],Q[1],{question:Q[2],type:'yes_no'}],clientRequestId:'batch-1'});
  assert.equal(again.newCardsDrawn,0);assert.equal(receipts(),n0+3);assert.deepEqual(again.readings.map(r=>r.draw),b.readings.map(r=>r.draw));
  // Another request while the batch is unfinished is blocked (single draw and a different batch).
  const blocked=await s.drawSingleCard({request:'one more',question:'Something else?',clientRequestId:'other-1'});
  assert.equal(blocked.drawStatus,'existing_reading_returned');assert.equal(receipts(),n0+3);
  const blocked2=await s.drawSingleCards({request:'more',questions:['Another?'],clientRequestId:'batch-x'});
  assert.equal(blocked2.drawStatus,'existing_reading_returned');assert.match(blocked2.note,/batch was not started/);
  // 2. Batch completion: one bad entry is rejected with its problems; the others archive.
  const bodies=b.readings.map(r=>({id:r.id,...body(r,r.completionSchema.readingType==='yes_no'?{determination:'yes'}:{})}));
  const bad=structuredClone(bodies);delete bad[1].spreads[0].positions[0].interpretation;
  const c1=await s.completeReadings({readings:bad});
  assert.equal(c1.completed,2);assert.equal(c1.rejected,1);assert.equal(c1.errors[0].id,b.readings[1].id);assert.match(c1.errors[0].error,/interpretation missing/);
  assert.equal(s.reading(b.readings[1].id).state,'captured');assert.deepEqual(s.reading(b.readings[1].id).draw,b.readings[1].draw,'cards unchanged');
  const c2=await s.completeReadings({readings:[bodies[1]]});assert.equal(c2.completed,1);
  assert.ok(b.readings.every(r=>s.reading(r.id).state==='archived'));
  // 3. Resume a partial batch: item 1 fails validation after item 0 is captured; repeating with the same id draws only what is missing.
  const n1=receipts();
  const p=await s.drawSingleCards({request:'two cards',questions:['First synthetic question?',''],clientRequestId:'batch-2'});
  assert.equal(p.drawStatus,'partial');assert.equal(p.readings.length,1);assert.equal(p.failedItem,1);assert.equal(receipts(),n1+1);
  const p2=await s.drawSingleCards({request:'two cards',questions:['First synthetic question?','Second synthetic question?'],clientRequestId:'batch-2'});
  assert.equal(p2.drawStatus,'resumed');assert.equal(p2.newCardsDrawn,1);assert.equal(receipts(),n1+2);assert.deepEqual(p2.readings[0].draw,p.readings[0].draw,'captured card kept');
  await s.completeReadings({readings:p2.readings.map(r=>({id:r.id,...body(r)}))});
  // 4. Two clarifiers of two readings in one call: neither blocks the other; each from its own parent's remaining 77 cards.
  const parents=[b.readings[0],b.readings[2]];
  const cl=await s.drawClarifiers({request:'clarify both',parentIds:parents.map(r=>r.draw.readingId),clientRequestId:'batch-cl'});
  assert.equal(cl.drawStatus,'new_draw');assert.equal(cl.readings.length,2);
  cl.readings.forEach((r,i)=>{const pp=parents[i].draw.spreads[0].positions[0],cp=r.draw.spreads[0].positions[0];
   assert.equal(cp.originalCard,pp.card);assert.notEqual(cp.card,pp.card);assert.equal(receipt(r.id)[0].remainingBefore,77);
   assert.equal(r.completionSchema.readingType,'supplemental_clarifier')});
  await assert.rejects(s.drawClarifiers({request:'x',parentIds:['A','A']}),/once per batch/);
  const cc=await s.completeReadings({readings:cl.readings.map(r=>({id:r.id,...body(r,x=>({combinedInterpretation:`Together ${x.originalCard} and ${x.card} answer it.`}))}))});
  assert.equal(cc.completed,2);
  for(const r of cc.results){const a=JSON.parse(git(bare,'show','main:'+r.archivePath));assert.ok(JSON.stringify(a).includes(parents[cc.results.indexOf(r)].draw.readingId),'parent link')}
  assert.equal(tracked(),t0,'batches never touch Standard 11 scoring');
  // 5. Standard 11 with the presentation profile: presentation and stored daily history in the completion response.
  const d=await s.draw({request:'Standard 11',clientRequestId:'std-1'});
  const r=await s.complete(d.id,lines(d.draw),{profile:'presentation'});
  assert.equal(r.state,'archived');assert.ok(r.presentation.markdown.includes('Complete 11-set scores'));
  assert.ok(Object.keys(r.historicalDaily).length>5);assert.ok(r.tracking.daily&&r.benchmark!==undefined);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
