// Catalog recovery, COMM28 dated bundle with label heatmap, supplemental clarifiers and spread
// versioning. Synthetic randomness only, against a throwaway bare copy of the private archive.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {lines} from './text.mjs';
import {ReadingService} from '../service/service.mjs';

const noTiming=({timingMs,...x})=>x;   // timing differs per request by design
const ROOT=process.env.TAROT_LOG_ROOT,HERE=dirname(fileURLToPath(import.meta.url));
const git=(dir,...a)=>execFileSync('git',['-C',dir,...a],{maxBuffer:1<<28}).toString().trim();
function remote(){const dir=mkdtempSync(join(tmpdir(),'tarot-cat-')),bare=join(dir,'origin.git');execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);git(bare,'branch','service-qa','main');return {dir,bare}}
const NOW=()=>new Date('2026-12-20T18:30:00Z');   // 10:30 Pacific, Dec 20
const labelsFor=draw=>draw.spreads.map(s=>s.positions.map((p,i)=>((i+s.spread.length)%5)-2));
const withLabels=(draw,body)=>({...body,spreads:body.spreads.map((x,i)=>({...x,labels:labelsFor(draw)[i]}))});
const combined=(draw,body)=>({...body,spreads:body.spreads.map((x,i)=>({...x,lines:x.lines.map((l,j)=>{const p=draw.spreads[i].positions[j];
 return [...l,`Taken together, ${p.originalCard} then ${p.card} answer position ${i+1}.${j+1} with a ${['firmer','softer','delayed','qualified','clearer'][(i+j)%5]} sense of the original.`]})}))});

test('catalog: archived spreads discoverable; COMM28 bundle; recovered spreads confirm once',{skip:!ROOT&&'private archive clone not configured',timeout:120000},async()=>{
 const {dir,bare}=remote(),s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true,now:NOW}).init();
 try{
  for(const q of ['COMM28','comm28','two week communication spread','CM28','Draw the two-week communication spread']){
   const r=s.findSupplemental(q);assert.equal(r.state,'resolved',q);assert.equal(r.bundle.id,'COMM28');assert.equal(r.bundle.cardCount,28);
   assert.deepEqual(r.bundle.spreads.map(x=>x.positions.length),[7,7,7,7]);
  }
  const b=s.findSupplemental('COMM28').bundle;
  assert.equal(b.spreads[0].positions[0].question,'2026-12-20 | How receptive would he be to receiving additional communication from me on this date, assuming continued silence until then?');
  assert.equal(b.spreads[1].positions[6].question.slice(0,10),'2027-01-02');
  assert.ok(b.spreads[2].positions[0].question.endsWith('What is the symbolic likelihood of him independently taking a step toward reestablishing some form of communication with me on this date?'));
  assert.equal(s.findSupplemental('HHC10').definition.spread,'HHC10-custom-v1');
  // Historical definitions resolve without new approval (catalog.historicalPolicy); changed questions still need a new version.
  const ab=s.findSupplemental('AB08');assert.equal(ab.state,'resolved');assert.equal(ab.definition.cardCount,8);assert.equal(ab.definition.historical,true);
  for(const id of ['TEXT05','REPAIR10','SA06','HURT05','LV06','PA05'])assert.notEqual(s.findSupplemental(id).state,'archive_lookup_required',id);
  assert.equal(s.findSupplemental('TIME01').state,'ambiguous');
  const cs=s.findSupplemental('CS06');assert.equal(cs.state,'resolved');assert.equal(cs.definition.positions[0].question,'How does he perceive my silence?');assert.equal(cs.definition.cardCount,6);
  assert.equal(s.findSupplemental('Continued Silence').state==='archive_lookup_required',false);
  const da=s.findSupplemental('DA03');assert.equal(da.definition.spreadQuestion,'Does he want to hear this from me?');assert.equal(da.definition.cardCount,3);
  const bt=s.findSupplemental('APOLOGY28');assert.equal(bt.state,'batch');assert.ok(bt.batch.components.some(x=>x.spread==='PA10'));
  assert.equal(s.findSupplemental('MULTI143').state,'not_a_spread');
  const pos=ab.definition.positions;
  await assert.rejects(s.approveSupplemental({spread:'AB08',positions:pos.map((p,i)=>i?p:{...p,question:p.question+' (edited)'}),proposalMessage:'x',approvalMessage:'yes'}),/new version|Explicit|approval/i);
  const c6=await s.drawSupplemental({request:'CS06',spreads:['CS06']});assert.equal(c6.draw.spreads[0].positions.length,6);await s.complete(c6.id,lines(c6.draw));
  const d3=await s.drawSupplemental({request:'DA03',spreads:['DA03']});assert.equal(d3.draw.spreads[0].spreadQuestion,'Does he want to hear this from me?');await s.complete(d3.id,lines(d3.draw));
  const d=await s.drawSupplemental({request:'AB08 again',spreads:['AB08']});assert.equal(d.draw.spreads[0].positions.length,8);
  await s.complete(d.id,lines(d.draw));
  assert.equal(git(bare,'rev-parse','main'),git(ROOT,'rev-parse','HEAD'),'synthetic never touches main');
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('COMM28: one 28-card request, four independent decks, labels, daily/weekly heatmap; then a clarifier',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async()=>{
 const {dir,bare}=remote(),s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true,now:NOW}).init();
 try{
  const d=await s.drawSupplemental({request:'Draw the two week communication spread',spreads:['COMM28']});
  assert.match(d.draw.readingId,/^SUP-COMM28-20261220-/);assert.equal(d.draw.spreads.length,4);
  assert.deepEqual(d.draw.spreads.map(x=>x.spread),['Receptiveness-W1-template-v1','Receptiveness-W2-template-v1','Initiation-W1-template-v1','Initiation-W2-template-v1']);
  for(const sp of d.draw.spreads)assert.equal(new Set(sp.positions.map(p=>p.card)).size,7);
  assert.equal(d.draw.spreads[3].positions[6].question.slice(0,10),'2027-01-02');
  const st=await s.draw({request:'daily standard while COMM28 is open'});
  assert.equal(st.kind,'standard');assert.notEqual(st.id,d.id);assert.ok(!st.existing,'Standard 11 is not blocked by an open supplemental');
  const again=await s.drawSupplemental({request:'another',spreads:['HHC10']});assert.equal(again.id,d.id);assert.equal(again.existing,true);
  assert.equal((await s.draw({request:'second standard'})).id,st.id,'still one open Standard 11');
  await assert.rejects(s.complete(d.id,lines(d.draw)),/labels/);
  const c=await s.complete(d.id,withLabels(d.draw,lines(d.draw)));
  assert.equal(c.state,'archived');assert.equal(c.heatmap.days.length,14);assert.equal(c.heatmap.weeks.length,2);
  const day=c.heatmap.days[0],L=labelsFor(d.draw);
  assert.equal(day.date,'2026-12-20');assert.equal(day.receptiveness.score,L[0][0]);assert.equal(day.initiation.score,L[2][0]);assert.equal(day.combined,L[0][0]+L[2][0]);
  const w1=L[0].reduce((a,b)=>a+b,0)/7;assert.equal(c.heatmap.weeks[0].receptivenessAverage,Math.round(w1*100)/100);
  assert.match(c.heatmap.markdown,/\| 2026-12-20 \|/);assert.match(s.presentation(d.id).markdown,/Two-week heatmap/);
  assert.ok(git(bare,'ls-tree','-r','--name-only','service-qa','qa/service-v5/'+d.id).includes('heatmap.json'));
  const a=JSON.parse(git(bare,'show',`service-qa:qa/service-v5/${d.id}/archive.json`));
  assert.equal(a.spreads[0].positions[0].label,{'-2':'Very low','-1':'Low','0':'Mixed','1':'Favorable','2':'High'}[String(L[0][0])]);
  assert.deepEqual(noTiming(await s.complete(d.id,withLabels(d.draw,lines(d.draw)))),noTiming(c),'idempotent');

  // Clarifier of the supplemental reading, by its SUP reading id.
  const cl=await s.drawClarifier({request:'clarify the two week spread',parentId:d.draw.readingId});
  assert.equal(cl.kind,'clarifier');assert.match(cl.draw.readingId,/^CL28-COMM28-20261220-/);
  cl.draw.spreads.forEach((sp,i)=>{const orig=d.draw.spreads[i].positions.map(p=>p.card);
   sp.positions.forEach((p,j)=>{assert.equal(p.originalCard,d.draw.spreads[i].positions[j].card);assert.equal(p.question,d.draw.spreads[i].positions[j].question);assert.ok(!orig.includes(p.card),'clarifier reused an original card')})});
  await assert.rejects(s.complete(cl.id,lines(cl.draw)),/combinedInterpretation/);
  const r=await s.complete(cl.id,combined(cl.draw,lines(cl.draw)));assert.equal(r.state,'archived');assert.equal(r.scores,null);
  const ca=JSON.parse(git(bare,'show',`service-qa:qa/service-v5/${cl.id}/archive.json`));
  assert.equal(ca.schema,'supplemental-clarifier-batch-v1');assert.equal(ca.parentReadingId,d.draw.readingId);assert.equal(ca.parent,d.id);
  assert.ok(ca.spreads[0].positions[0].combinedInterpretation);
  assert.equal(git(bare,'show',`service-qa:qa/service-v5/${d.id}/archive.json`),JSON.stringify(a,null,2),'original unchanged');
  const cl2=await s.drawClarifier({request:'again',parentId:d.id});
  cl2.draw.spreads.forEach((sp,i)=>{const used=[...d.draw.spreads[i].positions,...cl.draw.spreads[i].positions].map(p=>p.card);sp.positions.forEach(p=>assert.ok(!used.includes(p.card),'second clarifier reused a card'))});
  await s.complete(cl2.id,combined(cl2.draw,lines(cl2.draw)));
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('versioning: revised definition gets a new id linked to the old one; old one untouched',{skip:!ROOT&&'private archive clone not configured',timeout:120000},async()=>{
 const {dir,bare}=remote(),s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true,now:NOW}).init();
 try{
  const v1=s.findSupplemental('HHC10-custom-v1').definition,q=v1.positions.map((p,i)=>i===0?{...p,question:'Does he hope I will reach out to him soon?'}:p);
  await assert.rejects(s.approveSupplemental({spread:'HHC10-custom-v1',positions:q,proposalMessage:'revised',approvalMessage:'yes'}),/new version/);
  await assert.rejects(s.approveSupplemental({spread:'HHC10-custom-v1',supersedes:'HHC10-custom-v1',positions:q,proposalMessage:'revised',approvalMessage:'yes'}),/supersedes|new spread id/);
  const ok=await s.approveSupplemental({spread:'HHC10-custom-v2',supersedes:'HHC10-custom-v1',positions:q,proposalMessage:'1. Does he hope I will reach out to him soon? ...',approvalMessage:'Approved'});
  assert.equal(ok.supersedes,'HHC10-custom-v1');
  const f=s.findSupplemental('HHC10');assert.equal(f.definition.spread,'HHC10-custom-v2');assert.equal(f.definition.supersedes,'HHC10-custom-v1');
  assert.deepEqual(f.definition.versions.map(v=>[v.spread,v.current]),[['HHC10-custom-v1',false],['HHC10-custom-v2',true]]);
  const old=s.findSupplemental('HHC10-custom-v1').definition;assert.deepEqual(old.positions,v1.positions);assert.equal(old.approval,'resolved');
  await assert.rejects(s.approveSupplemental({spread:'HHC10-custom-v3',supersedes:'HHC10-custom-v1',positions:q,proposalMessage:'x',approvalMessage:'y'}),/already has a newer version/);
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('primary pipeline: clarifiers of the real archived HHC10 (service) and COMM28 (protected) readings',{skip:!ROOT&&'private archive clone not configured',timeout:240000},async()=>{
 const {dir,bare}=remote(),shim=join(HERE,'fake_primary_python.py');chmodSync(shim,0o755);
 const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,python:shim,now:NOW}).init();
 try{
  const ledger0=git(bare,'show','main:data/reading-ledger-v2/manifest.json');
  for(const parent of ['SUP-HHC10-20261217-9fec6e378eb7','SUP-COMM28-20261217-e3a647f60273']){
   const raw=git(bare,'show','main:readings/2026-12-17/'+parent+'.json'),p=JSON.parse(raw);
   const cl=await s.drawClarifier({request:'clarify '+parent,parentId:parent});
   assert.equal(cl.draw.spreads.length,p.spreads.length);
   cl.draw.spreads.forEach((sp,i)=>sp.positions.forEach((x,j)=>{const o=p.spreads[i].positions[j];assert.equal(x.originalCard,o.card);assert.equal(x.question,o.question);assert.ok(!p.spreads[i].positions.some(y=>y.card===x.card))}));
   const reg=JSON.parse(git(bare,'show','main:draw-v2/request-authorizations.json')),e=Object.values(reg.requests).find(v=>v.id===cl.id);
   assert.equal(e.parent,p.transportId);assert.equal(e.mode,'clarifier');
   const r=await s.complete(cl.id,combined(cl.draw,lines(cl.draw)));assert.equal(r.state,'archived');assert.match(r.archivePath,/^readings\/\d{4}-\d{2}-\d{2}\/CL\d+-/);
   assert.equal(git(bare,'show','main:readings/2026-12-17/'+parent+'.json'),raw,'original never changed');
  }
  assert.equal(git(bare,'show','main:data/reading-ledger-v2/manifest.json'),ledger0,'never touches the primary ledger');
 }finally{rmSync(dir,{recursive:true,force:true})}
});
