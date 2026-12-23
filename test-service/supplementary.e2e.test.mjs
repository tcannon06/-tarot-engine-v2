// End-to-end synthetic regression for supplemental and clarifier readings through the service,
// against a throwaway bare copy of the private archive. No production randomness.
import test from 'node:test';
import {lines} from './text.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readdirSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReadingService} from '../service/service.mjs';

const noTiming=({timingMs,...x})=>x;   // timing differs per request by design
const ROOT=process.env.TAROT_LOG_ROOT,HERE=dirname(fileURLToPath(import.meta.url));
const git=(dir,...a)=>execFileSync('git',['-C',dir,...a],{maxBuffer:1<<28}).toString().trim();
function remote(){const dir=mkdtempSync(join(tmpdir(),'tarot-sup-')),bare=join(dir,'origin.git');execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);git(bare,'branch','service-qa','main');return {dir,bare}}
const markers=d=>readdirSync(join(d,'receipts')).filter(f=>f.endsWith('.reserved')).length;
const cardsBy=draw=>Object.fromEntries(draw.spreads.map(s=>[s.spread,s.positions.map(p=>p.card)]));

test('supplemental flow: approval gate, draw, open-reading rule, archive',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async()=>{
 const {dir,bare}=remote(),data=join(dir,'data');const s=new ReadingService({dataDir:data,remote:bare,synthetic:true}).init();
 try{
  assert.equal(s.findSupplemental('CR08-20261217').state,'resolved');
  await assert.rejects(s.drawSupplemental({request:'unapproved please',spreads:['QA99-never-approved-v1']}),/Unknown supplemental spread|explicit approval/);   // IMY07 was approved by the user on 2026-12-18, so the gate is tested with an id that never was
  assert.equal(readdirSync(data).includes('receipts')?markers(data):0,0,'no draw without approval');
  const q=[{position:1,question:'Synthetic test question one?'},{position:2,question:'Synthetic test question two?'},{position:3,question:'Synthetic test question three?'}];
  await assert.rejects(s.approveSupplemental({spread:'SYNTH03-custom-v1',positions:q,proposalMessage:'',approvalMessage:'yes'}),/exact proposal/);
  const ok=await s.approveSupplemental({spread:'SYNTH03-custom-v1',positions:q,proposalMessage:'1. Synthetic test question one? 2. ... 3. ...',approvalMessage:'Yes, approved exactly as shown.'});
  assert.equal(ok.state,'approved');assert.equal(s.findSupplemental('SYNTH03-custom-v1').state,'resolved');
  const d=await s.drawSupplemental({request:'Do CR08 and the synthetic three',spreads:['CR08-20261217','SYNTH03-custom-v1']});
  assert.equal(d.state,'captured');assert.equal(d.kind,'supplemental');assert.equal(d.draw.spreads.length,2);
  assert.deepEqual(d.draw.spreads.map(x=>x.positions.length),[8,3]);
  const again=await s.drawSupplemental({request:'again',spreads:['CR08-20261217']});
  assert.equal(again.id,d.id);assert.equal(again.existing,true);
  const std=await s.draw({request:'standard while supplemental open'});assert.notEqual(std.id,d.id,'Standard 11 is not blocked by an open supplemental');assert.equal(std.kind,'standard');
  await assert.rejects(s.complete(d.id,{summary:'x',spreads:[]}),/Interpretation rejected/);
  const c=await s.complete(d.id,lines(d.draw));
  assert.equal(c.state,'archived');assert.equal(c.scores,null);
  assert.ok(git(bare,'ls-tree','-r','--name-only','service-qa','qa/service-v5/'+d.id).includes('archive.json'));
  assert.deepEqual(noTiming(await s.complete(d.id,lines(d.draw))),noTiming(c),'idempotent');
  assert.match(s.presentation(d.id).markdown,/CR08-20261217/);
  assert.equal(markers(data),2);   // the supplemental and the Standard 11 drawn while it was open
  assert.equal(git(bare,'rev-parse','main'),git(ROOT,'rev-parse','HEAD'),'synthetic never touches main');
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('clarifier flow: remaining-deck draws, stored-score reuse, second round excludes prior cards',{skip:!ROOT&&'private archive clone not configured',timeout:240000},async()=>{
 const {dir,bare}=remote(),data=join(dir,'data');const s=new ReadingService({dataDir:data,remote:bare,synthetic:true}).init();
 try{
  const p=await s.draw({request:'parent'});await s.complete(p.id,lines(p.draw));
  await assert.rejects(s.drawClarifier({request:'clarify',parentId:'D2-'+'0'.repeat(32)}),/not found|Parent/);
  const c1=await s.drawClarifier({request:'clarify all',parentId:p.id});
  assert.equal(c1.kind,'clarifier');assert.equal(c1.draw.spreads.reduce((n,x)=>n+x.positions.length,0),105);
  const pc=cardsBy(p.draw),k1=cardsBy(c1.draw);
  for(const sp of Object.keys(pc))assert.ok(k1[sp].every(x=>!pc[sp].includes(x)),'clarifier card reused from parent deck '+sp);
  assert.ok(c1.draw.spreads[0].positions[0].originalCard);
  const r1=await s.complete(c1.id,lines(c1.draw));
  assert.equal(r1.state,'archived');assert.equal(r1.scores.adjusted.total.n,83);assert.equal(r1.scores.full.total.n,89);
  const c2=await s.drawClarifier({request:'clarify again',parentId:p.id});const k2=cardsBy(c2.draw);
  for(const sp of Object.keys(pc))assert.ok(k2[sp].every(x=>!pc[sp].includes(x)&&!k1[sp].includes(x)),'second clarifier reused a card in '+sp);
  await s.complete(c2.id,lines(c2.draw));
  assert.equal(markers(data),3);
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('primary pipeline: supplemental and clarifier registry, archive paths, no ledger writes',{skip:!ROOT&&'private archive clone not configured',timeout:240000},async()=>{
 const {dir,bare}=remote(),data=join(dir,'data'),shim=join(HERE,'fake_primary_python.py');chmodSync(shim,0o755);
 const s=new ReadingService({dataDir:data,remote:bare,python:shim}).init();
 try{
  const ledger0=git(bare,'show','main:data/reading-ledger-v2/manifest.json');
  const d=await s.drawSupplemental({request:'CR08 please',spreads:['CR08-20261217']});
  let reg=JSON.parse(git(bare,'show','main:draw-v2/request-authorizations.json')),e=Object.values(reg.requests).find(v=>v.id===d.id);
  assert.equal(e.state,'captured');assert.equal(e.transport,'service-supplementary-v5');
  assert.ok(git(bare,'ls-tree','-r','--name-only','main','draw-v2/supplementary-captures/'+d.id).includes('receipt.json'));
  const c=await s.complete(d.id,lines(d.draw));assert.equal(c.state,'archived');
  reg=JSON.parse(git(bare,'show','main:draw-v2/request-authorizations.json'));e=Object.values(reg.requests).find(v=>v.id===d.id);
  assert.equal(e.state,'completed');assert.equal(e.archivePath,c.archivePath);assert.match(c.archivePath,/^readings\/\d{4}-\d{2}-\d{2}\/SUP-CR08-/);
  // Clarifier of the most recent real Standard 11 parent in the archive copy.
  const parent=Object.values(reg.requests).filter(v=>v.transport==='service-direct-v5'&&['completed','archived'].includes(v.state)).at(-1);
  const cl=await s.drawClarifier({request:'clarifiers please',parentId:parent.id});
  const r=await s.complete(cl.id,lines(cl.draw));
  assert.equal(r.state,'archived');assert.equal(r.scores.full.total.n,89);
  assert.ok(git(bare,'ls-tree','-r','--name-only','main','reports/supplementary').includes(r.readingId+'-scores-v1.json'));
  assert.equal(git(bare,'show','main:data/reading-ledger-v2/manifest.json'),ledger0,'supplemental/clarifier never touch the primary ledger');
 }finally{rmSync(dir,{recursive:true,force:true})}
});
