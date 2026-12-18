// Manual (physical) readings: validation, cards committed before interpretation, stored-matrix scoring
// that reproduces the user's earlier physical RS13 score, comparison mode, and no effect on tracking.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ReadingService} from '../service/service.mjs';
import {lines} from './text.mjs';

const ROOT=process.env.TAROT_LOG_ROOT;
const git=(dir,...a)=>execFileSync('git',['-C',dir,...a],{maxBuffer:1<<28}).toString().trim();
const remote=()=>{const dir=mkdtempSync(join(tmpdir(),'tarot-m-')),bare=join(dir,'origin.git');execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);return {dir,bare}};
// The user's physical RS13 of Dec 17 (readings/2026-12-17/20261217-PHYSICAL-RS13-01.md): recorded +6/24 = +25%.
const report='Wheel rec. Death. King swords rev. King cups. 6 swords. 8 cups. 9 swords rev. 8 pentacles. Justice. Ace swords. Temperance rev. Knight of wands. 8 wands.';
const cards=[['Wheel of Fortune','reversed'],['Death','upright'],['King of Swords','reversed'],['King of Cups','upright'],['Six of Swords','upright'],['Eight of Cups','upright'],['Nine of Swords','reversed'],['Eight of Pentacles','upright'],['Justice','upright'],['Ace of Swords','upright'],['Temperance','reversed'],['Knight of Wands','upright'],['Eight of Wands','upright']].map(([card,orientation],i)=>({position:i+1,card,orientation}));

test('manual reading end to end',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async t=>{
 const {dir,bare}=remote();const s=new ReadingService({dataDir:join(dir,'data'),remote:bare}).init();
 const ledger0=git(bare,'show','main:data/reading-ledger-v2/manifest.json');
 try{
  await t.test('validation',async()=>{
   await assert.rejects(s.recordManual({request:'x',reportedText:report,spreads:[{spread:'RS13',cards:cards.slice(0,12)}]}),/exactly 13 cards/);
   await assert.rejects(s.recordManual({request:'x',reportedText:report,spreads:[{spread:'RS13',cards:cards.map((c,i)=>i===5?{...c,card:'Death'}:c)}]}),/appears twice/);
   await assert.rejects(s.recordManual({request:'x',reportedText:report,spreads:[{spread:'RS13',cards:cards.map((c,i)=>i===0?{...c,card:'Wheel'}:c)}]}),/not a Rider-Waite-Smith card/);
   await assert.rejects(s.recordManual({request:'x',reportedText:'',spreads:[{spread:'RS13',cards}]}),/verbatim/);
  });
  let id,readingId;
  await t.test('record, complete, score, archive',async()=>{
   const r=await s.recordManual({request:'Record my physical RS13',reportedText:report,spreads:[{spread:'RS13',cards:cards.map(c=>c.card==='Wheel of Fortune'?{...c,card:'The Wheel of Fortune'}:c)}],timeNote:'evening, exact time unknown'});
   id=r.id;readingId=r.draw.readingId;assert.equal(r.state,'captured');assert.equal(r.kind,'manual');
   assert.equal(r.draw.spreads[0].positions[0].card,'Wheel of Fortune');assert.equal(r.draw.spreads[0].positions[0].cardAsReported,'The Wheel of Fortune');
   assert.ok(git(bare,'ls-tree','-r','--name-only','main','draw-v2/manual-captures/'+id).includes('cards.json'),'cards committed before interpretation');
   const d=await s.draw({request:'automated draw while a manual reading is open'});assert.notEqual(d.id,id,'manual readings do not block automated draws');
   const c=await s.complete(id,lines(r.draw));
   assert.equal(c.state,'archived');assert.equal(c.scores.adjusted.sum,6);assert.equal(c.scores.adjusted.eligible,12);assert.equal(c.scores.adjusted.index,25,'matches the recorded physical score +6/24 = +25%');
   assert.match(c.archivePath,/^readings\/\d{4}-\d{2}-\d{2}\/MANUAL-RS13-/);
   assert.equal(git(bare,'show','main:data/reading-ledger-v2/manifest.json'),ledger0,'manual readings never enter computerized tracking');
  });
  await t.test('history and comparison',async()=>{
   const l=s.history({mode:'list',scope:'manual',limit:500});
   assert.ok(l.items.some(i=>i.id===readingId));assert.ok(l.items.some(i=>/PHYSICAL-RS13/.test(i.id)),'earlier physical records listed');
   const g=s.history({mode:'reading',id:readingId});assert.equal(g.scope,'manual');assert.equal(g.spreads[0].positions.length,13);
   const md=s.history({mode:'reading',id:'20261217-PHYSICAL-RS13-01'});assert.match(md.text,/Physical deck reading/);
   const cmp=s.history({mode:'manual_comparison',id:readingId});
   assert.equal(cmp.spreads[0].spread,'RS13-v2');assert.equal(cmp.spreads[0].manual.index,25);
  });
 }finally{rmSync(dir,{recursive:true,force:true})}
});
