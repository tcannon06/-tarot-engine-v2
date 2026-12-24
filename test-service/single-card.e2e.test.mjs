// SC01 standalone single-card draw: isolated throwaway remote seeded from the local archive clone,
// primary pipeline with the relabelled synthetic shim (no production randomness, nothing written back).
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReadingService} from '../service/service.mjs';
import {mcpHandler} from '../service/mcp.mjs';

const ROOT=process.env.TAROT_LOG_ROOT,HERE=dirname(fileURLToPath(import.meta.url));
const git=(d,...a)=>execFileSync('git',['-C',d,...a],{maxBuffer:1<<28}).toString().trim();
const F3=['shortMeaning','interpretation','alternatives'];
const body=(draw,extra={})=>({summary:`Synthetic summary for ${draw.readingId}.`,spreads:draw.spreads.map(s=>({spread:s.spread,summary:`Synthetic spread summary for ${s.spread}.`,
 positions:s.positions.map((p,j)=>({position:j+1,shortMeaning:`${p.card} ${p.orientation}: synthetic short meaning for this position.`,
  interpretation:`The ${p.card} (${p.orientation}) answers "${p.question}" with a synthetic test interpretation for position ${j+1}.`,
  alternatives:`Alternatively the ${p.card} could point to a different synthetic reading of position ${j+1}.`,...extra}))}))});

test('SC01 standalone single card: draw, completion, archive, history, clarifier, isolation from tracking',{skip:!ROOT&&'private archive clone not configured',timeout:400000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-sc01-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
 const shim=join(HERE,'fake_primary_python.py');chmodSync(shim,0o755);
 const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,python:shim}).init();
 const tracked=()=>git(bare,'ls-tree','-r','main','data/reading-ledger-v1','data/reading-ledger-v2','reports/tracking').split('\n').filter(l=>!/SC01-/.test(l)).join('\n');
 try{
  const t0=tracked();
  // Routing: open-ended single-card requests resolve to draw_single_card; yes/no stays on draw_yes_no.
  for(const q of ['single card','Draw a single card.','one card','SC01'])assert.equal(s.findSupplemental(q).drawWith?.tool,'draw_single_card',q);
  assert.equal(s.findSupplemental('yes/no').drawWith.tool,'draw_yes_no');
  await assert.rejects(s.drawSingleCard({request:'draw a card',question:''}),/exact question/);
  // Arbitrary question, no registration or approval; question kept exactly as submitted.
  const Q='  What is his predominant emotion — on a scale of 1–10?  ';
  const d=await s.drawSingleCard({request:'Draw one card: what is his predominant emotion?',question:Q,clientRequestId:'sc-1'});
  assert.equal(d.drawStatus,'new_draw');assert.match(d.draw.readingId,/^SC01-\d{8}-/);
  assert.equal(d.draw.spreads.length,1);assert.equal(d.draw.spreads[0].positions.length,1,'exactly one card');
  const card=d.draw.spreads[0].positions[0];assert.equal(card.question,Q,'exact question');assert.ok(['Upright','Reversed'].includes(card.orientation));
  assert.equal(d.completionSchema.readingType,'single_card');assert.deepEqual(d.completionSchema.positionFields,F3);assert.equal(d.completionSchema.determination,undefined);
  // Protected draw: one card from a fresh 78-card deck, recorded in the capture receipt.
  const rc=JSON.parse(git(bare,'show',`main:draw-v2/supplementary-captures/${d.id}/receipt.json`));
  const tr=rc.trace??rc;assert.equal(tr.results[0].remainingBefore,78);assert.equal(tr.results[0].cards.length,1);
  // Duplicate request id and unfinished-reading recovery never draw again.
  const dup=await s.drawSingleCard({request:'again',question:Q,clientRequestId:'sc-1'});assert.equal(dup.newCardsDrawn,false);assert.deepEqual(dup.draw,d.draw);
  const open=await s.drawSingleCard({request:'another card',question:'Different question?',clientRequestId:'sc-2'});
  assert.equal(open.drawStatus,'existing_reading_returned');assert.equal(open.id,d.id);assert.deepEqual(open.draw.spreads[0].positions[0].card,card.card);
  assert.equal((await s.openReadings()).open[0].id,d.id);
  // Completion without determination; a determination field is reported, nothing changes.
  const bad=body(d.draw,{determination:'yes'});const e=await s.complete(d.id,bad).catch(x=>x);assert.match(e.message,/determination/);assert.equal(s.reading(d.id).state,'captured');
  const c=await s.complete(d.id,body(d.draw));assert.equal(c.state,'archived');assert.equal(c.scores,null);
  assert.match(c.archivePath,/^readings\/\d{4}-\d{2}-\d{2}\/SC01-/);
  const a=JSON.parse(git(bare,'show','main:'+c.archivePath));
  assert.equal(a.readingType,'single_card');assert.equal(a.determination,undefined);
  assert.equal(a.spreads[0].positions[0].question,Q);assert.equal(a.spreads[0].positions[0].card,card.card);assert.equal(a.spreads[0].positions[0].orientation,card.orientation[0]);
  assert.equal(a.verification.status,'service_verified');assert.match(a.timestamp,/-0[78]:00$/,'Pacific time');
  // Retrieval: reading, presentation, history.
  assert.equal(s.reading(d.id).state,'archived');assert.ok((await s.presentation(d.id)).markdown.includes(card.card));
  const h=await s.history({mode:'single_card'});const row=h.readings.find(r=>r.id===a.id);
  assert.ok(row);assert.equal(row.question,Q);assert.equal(row.card,card.card);assert.equal(h.separateFromStandard11,true);
  // Clarifier: from the remaining 77 cards, original card and question preserved, combined interpretation required.
  const cl=await s.drawClarifier({request:'clarify that card',parentId:a.id,clientRequestId:'sc-cl'});
  const cp=cl.draw.spreads[0].positions[0];
  assert.equal(cl.completionSchema.readingType,'supplemental_clarifier');assert.ok(cl.completionSchema.positionFields.includes('combinedInterpretation'));
  assert.notEqual(cp.card,card.card,'clarifier excludes the original card');assert.equal(cp.originalCard,card.card);
  const crc=JSON.parse(git(bare,'show',`main:draw-v2/supplementary-captures/${cl.id}/receipt.json`));assert.equal((crc.trace??crc).results[0].remainingBefore,77);
  const e2=await s.complete(cl.id,body(cl.draw)).catch(x=>x);assert.match(e2.message,/combinedInterpretation missing/);
  const cr=await s.complete(cl.id,body(cl.draw,{combinedInterpretation:`Together the ${card.card} and the ${cp.card} give a synthetic combined answer.`}));assert.equal(cr.state,'archived');
  const ca=JSON.parse(git(bare,'show','main:'+cr.archivePath));assert.equal(JSON.stringify(ca).includes(a.id),true,'parent linkage');
  assert.equal(JSON.parse(git(bare,'show','main:'+c.archivePath)).spreads[0].positions[0].card,card.card,'original unchanged');
  // MCP exposes and routes the tool.
  assert.ok(mcpHandler(s,'x'.repeat(40)).toolNames.includes('draw_single_card'));
  // Nothing in scoring ledgers or tracking reports changed.
  assert.equal(tracked(),t0,'SC01 and its clarifier never touch Standard 11 scoring or tracking');
 }finally{rmSync(dir,{recursive:true,force:true})}
});
