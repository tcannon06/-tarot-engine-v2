// Interpretation quality gate and revision records, against a throwaway bare copy of the archive.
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
const remote=()=>{const dir=mkdtempSync(join(tmpdir(),'tarot-q-')),bare=join(dir,'origin.git');execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);git(bare,'branch','service-qa','main');return {dir,bare}};
const templated=draw=>({summary:'Overall.',spreads:draw.spreads.map(s=>({spread:s.spread,summary:'S',lines:s.positions.map(p=>['m',`For "${p.question}", ${p.card} suggests development. This adds a distinct layer to the answer rather than a guarantee of contact.`,'Alternatively, the card may describe a temporary internal response rather than outward behavior.'])}))});
const asLines=r=>({spreads:r.spreads.map(s=>({spread:s.spread,positions:s.positions.map(p=>({...p,orientation:p.orientation==='R'||p.orientation==='Reversed'?'Reversed':'Upright'}))}))});

test('templated interpretations are refused without drawing; good text archives',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async()=>{
 const {dir,bare}=remote();const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true}).init();
 try{
  const d=await s.draw({request:'quality test'});
  await assert.rejects(s.complete(d.id,templated(d.draw)),e=>e.status===400&&/quality check failed/.test(e.message)&&/same alternatives text/.test(e.message));
  assert.equal(s.reading(d.id).state,'captured','nothing scored or archived');
  const r=await s.complete(d.id,lines(d.draw));assert.equal(r.state,'archived');
  // Revision of the archived reading
  const orig=git(bare,'show','service-qa:qa/service-v5/'+d.id+'/archive.json');
  await assert.rejects(s.reviseInterpretation({id:d.id,reason:'',...lines(d.draw)}),/reason/);
  await assert.rejects(s.reviseInterpretation({id:d.id,reason:'Rewrite as a test of the gate',...templated(d.draw)}),/quality check failed/);
  const better=lines(d.draw,{summary:'Rewritten overall summary for the revision test.'});
  const v=await s.reviseInterpretation({id:d.id,reason:'Rewrite each position individually',...better});
  assert.equal(v.revision,1);assert.match(v.path,new RegExp('^interpretation-revisions/'+d.id+'/revision-01.json$'));
  const again=await s.reviseInterpretation({id:d.id,reason:'Rewrite each position individually',...better});assert.equal(again.existing,true);
  assert.equal(git(bare,'show','service-qa:qa/service-v5/'+d.id+'/archive.json'),orig,'original archive unchanged');
  const view=s.reading(d.id);assert.equal(view.revisions.length,1);assert.equal(view.latestRevision.summary,better.summary);
  assert.deepEqual(view.result.scores,r.scores,'scores unaffected');
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('revision of the real archived clarifier keeps the original intact',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async()=>{
 const {dir,bare}=remote();const s=new ReadingService({dataDir:join(dir,'data'),remote:bare}).init();
 try{
  const id='CL105-20261217-1b8d77f7d4ed',path='readings/2026-12-17/'+id+'.json';
  const before=git(bare,'show','main:'+path),a=JSON.parse(before);
  const draw={spreads:a.spreads.map(sp=>({spread:sp.spread,positions:sp.positions.map(p=>({question:p.question,card:p.card,orientation:p.orientation==='R'?'Reversed':'Upright'}))}))};
  const prior=git(bare,'ls-tree','--name-only','main','interpretation-revisions/'+id+'/').split('\n').filter(Boolean).length;
  const v=await s.reviseInterpretation({id,reason:'Original interpretations were templated',...lines(draw)});
  assert.equal(v.revision,prior+1);
  assert.equal(git(bare,'show','main:'+path),before,'original clarifier archive unchanged');
  const rec=JSON.parse(git(bare,'show','main:'+v.path));
  assert.equal(rec.archiveBlob.length,40);assert.equal(rec.spreads[0].positions[0].originalCard,a.spreads[0].positions[0].originalCard);
  const g=s.reading(id);assert.equal(g.revisions.length,prior+1);assert.ok(g.latestRevision);
  assert.equal(git(bare,'show','main:data/reading-ledger-v2/manifest.json'),git(ROOT,'show','HEAD:data/reading-ledger-v2/manifest.json'),'tracking untouched');
 }finally{rmSync(dir,{recursive:true,force:true})}
});
