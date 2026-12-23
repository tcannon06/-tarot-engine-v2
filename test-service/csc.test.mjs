// CSC reporting against the real archive (read-only copy): agrees with archived csc-v1.1 counts,
// analytic expectations and p-values, cache reuse, append-only persistence, permutation reuse.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ReadingService} from '../service/service.mjs';
import * as csc from '../service/csc.mjs';

const ROOT=process.env.TAROT_LOG_ROOT,git=(d,...a)=>execFileSync('git',['-C',d,...a],{maxBuffer:1<<28}).toString().trim();
test('CSC: archived engine counts, analytic expectations, caching, persistence',{skip:!ROOT&&'private archive clone not configured',timeout:300000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-csc-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);git(bare,'branch','service-qa','main');
 try{
  const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true}).init();
  let n0=0;try{n0=JSON.parse(git(bare,'show','service-qa:'+csc.RESULTS_INDEX)).entries.length}catch{}   // results the live service already saved
  const t0=Date.now(),a=await s.history({mode:'csc'}),t1=Date.now();
  assert.equal(a.methodology.groups,31);assert.equal(a.methodology.engineBlob,csc.CSC_BLOB);
  console.log('sessions',a.sessions,'scoredGroups',a.methodology.scoredGroups,'ms',t1-t0,JSON.stringify(a.totals.direct.agree),JSON.stringify(a.totals.thematic.contradictions));
  for(const t of ['direct','thematic']){const x=a.totals[t];assert.ok(x.pairs>0&&x.scoredPairs>0);
   assert.equal(x.agree.observed,x.favorable.observed+x.unfavorable.observed+x.neutral.observed);
   for(const k of ['card','orientation','exact','suit','agree','contradictions'])assert.ok(x[k].expected>0&&x[k].pAssumingIndependence.twoSided>=0&&x[k].pAssumingIndependence.twoSided<=1,k)}
  assert.equal(a.thisRequest.cacheHit,false);assert.match(a.significance,/PRELIMINARY/);
  const idx=()=>JSON.parse(git(bare,'show','service-qa:'+csc.RESULTS_INDEX));
  assert.equal(idx().entries.length,n0+1);assert.equal(idx().entries.at(-1).status,'current');
  const b=await s.history({mode:'csc'});assert.equal(b.cached,true);assert.deepEqual(b.thisRequest,{sessionsRecomputed:0,sessionsReused:a.sessionsInDataset,cacheHit:true});assert.equal(idx().entries.length,n0+1,'no duplicate save for an unchanged dataset');
  const d=await s.history({mode:'csc',view:'days'});assert.ok(Object.keys(d.days).length>=10);
  const g=await s.history({mode:'csc',view:'groups'});assert.equal(Object.keys(g.groups).length,31);
  // Date range: only that day's sessions, its own cached/persisted analytic entry.
  const day='2026-12-12',r1=await s.history({mode:'csc',from:day,to:day});
  assert.equal(r1.sessionsInRange,new Set(s.cscEngine.stats.filter(x=>x.day===day).map(x=>x.id)).size);assert.ok(r1.sessionsInRange<a.sessionsInDataset&&r1.sessionsInRange>0);
  assert.deepEqual(Object.keys((await s.history({mode:'csc',view:'days',from:day,to:day})).days),[day]);
  assert.ok(r1.totals.direct.pairs<a.totals.direct.pairs);assert.equal(idx().entries.filter(e=>e.range?.from===day).length,0,'date-range calculations are not stored');
  await assert.rejects(s.history({mode:'csc',scope:'user_mirror'}),/matt_primary/);
  const g1=(await s.history({mode:'csc',view:'groups'})).groups,anyG=Object.values(g1).find(x=>x.agree.pAssumingIndependence);assert.ok('bh' in anyG.agree.pAssumingIndependence&&'bonferroni' in anyG.agree.pAssumingIndependence);
  const one=Object.keys(d.days)[0],sess=await s.history({mode:'list',from:one,to:one});
  const v=await s.history({mode:'csc',view:'session',id:sess.items?.[0]?.id??sess.sessions?.[0]?.id});assert.ok(v.direct.pairs>=0);
  await assert.rejects(s.history({mode:'csc',significance:'permutation',seed:7,simulations:1000}),/explicit permission/);
  const p=await s.history({mode:'csc',significance:'permutation',seed:7,simulations:1000,authorization:'yes (synthetic test)'});assert.equal(p.authorization,'yes (synthetic test)');
  assert.equal(p.seed,7);assert.ok(p.simulations>=1000);assert.equal(p.saved.reused,false);assert.equal(p.validated,true);assert.match(p.methodology.test,/spread-block/);
  assert.ok(Object.values(p.groupP).every(x=>'bh' in x&&'bonferroni' in x));
  const p2=await s.history({mode:'csc',significance:'permutation',seed:7,simulations:1000});
  assert.equal(p2.reused,true);assert.deepEqual(p2.p,p.p,'cached permutation reused, not rerun');
  assert.equal(idx().entries.length,n0+2);   // full-dataset analytic + one authorized permutation; range views are not stored
  // A changed dataset marks earlier entries historical; earlier files are untouched.
  const first=git(bare,'show','service-qa:'+idx().entries[n0].path);
  csc.persist(s.repo,{...a,datasetFingerprint:'f'.repeat(64)},{kind:'analytic',savedAt:'2026-12-19T10:00:00-08:00'});
  const e=idx().entries;assert.deepEqual(e.slice(n0).map(x=>x.status),['historical','historical','current']);assert.ok(e.slice(0,n0).every(x=>x.status==='historical'));
  assert.equal(git(bare,'show','service-qa:'+e[n0].path),first);
  assert.equal(git(bare,'rev-parse','main'),git(ROOT,'rev-parse','HEAD'),'main untouched');
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('CSC incremental: adding one session recomputes only that session; aggregates equal a full rebuild',{skip:!ROOT&&'private archive clone not configured',timeout:300000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-csc-inc-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);git(bare,'branch','service-qa','main');
 try{
  const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true}).init();
  const h=await (async()=>{await s.history({mode:'csc'});return s})();
  const all=[...h.cscEngine.sessions.keys()],last=h.cscEngine.stats.at(-1).id;
  const allRows=h.cscRowsForTest();
  const method=await csc.loadMethod(h.repo.read(csc.CSC_PATH)),inc=new csc.CSC();
  const before=inc.analyze(allRows.filter(r=>r.batch!==last),method);
  assert.equal(before.thisRequest.sessionsRecomputed,all.length-1);
  const after=inc.analyze(allRows,method);
  assert.deepEqual(after.thisRequest,{sessionsRecomputed:1,sessionsReused:all.length-1,cacheHit:false});
  const fresh=new csc.CSC().analyze(allRows,method);
  for(const k of ['totals','days','groups','datasetFingerprint'])assert.deepEqual(after[k],fresh[k],k);
  assert.notEqual(before.datasetFingerprint,after.datasetFingerprint);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
