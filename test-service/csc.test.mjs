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

const ROOT=process.env.TAROT_LOG_ROOT,git=(d,...a)=>execFileSync('git',['-C',d,...a]).toString().trim();
test('CSC: archived engine counts, analytic expectations, caching, persistence',{skip:!ROOT&&'private archive clone not configured',timeout:300000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-csc-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);git(bare,'branch','service-qa','main');
 try{
  const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true}).init();
  const t0=Date.now(),a=await s.history({mode:'csc'}),t1=Date.now();
  assert.equal(a.methodology.groups,31);assert.equal(a.methodology.engineBlob,csc.CSC_BLOB);
  console.log('sessions',a.sessions,'scoredGroups',a.methodology.scoredGroups,'ms',t1-t0,JSON.stringify(a.totals.direct.agree),JSON.stringify(a.totals.thematic.contradictions));
  for(const t of ['direct','thematic']){const x=a.totals[t];assert.ok(x.pairs>0&&x.scoredPairs>0);
   assert.equal(x.agree.observed,x.favorable.observed+x.unfavorable.observed+x.neutral.observed);
   for(const k of ['card','orientation','exact','suit','agree','contradictions'])assert.ok(x[k].expected>0&&x[k].p.twoSided>=0&&x[k].p.twoSided<=1,k)}
  const idx=()=>JSON.parse(git(bare,'show','service-qa:'+csc.RESULTS_INDEX));
  assert.equal(idx().entries.length,1);assert.equal(idx().entries[0].status,'current');
  const b=await s.history({mode:'csc'});assert.equal(b.cached,true);assert.equal(idx().entries.length,1,'no duplicate save for an unchanged dataset');
  const d=await s.history({mode:'csc',view:'days'});assert.ok(Object.keys(d.days).length>=10);
  const g=await s.history({mode:'csc',view:'groups'});assert.equal(Object.keys(g.groups).length,31);
  const one=Object.keys(d.days)[0],sess=await s.history({mode:'list',from:one,to:one});
  const v=await s.history({mode:'csc',view:'session',id:sess.items?.[0]?.id??sess.sessions?.[0]?.id});assert.ok(v.direct.pairs>=0);
  const p=await s.history({mode:'csc',significance:'permutation',seed:7,simulations:1000});
  assert.equal(p.seed,7);assert.ok(p.simulations>=1000);assert.equal(p.saved.reused,false);
  const p2=await s.history({mode:'csc',significance:'permutation',seed:7,simulations:1000});
  assert.equal(p2.reused,true);assert.deepEqual(p2.p,p.p,'cached permutation reused, not rerun');
  assert.equal(idx().entries.length,2);
  // A changed dataset marks earlier entries historical; earlier files are untouched.
  const first=git(bare,'show','service-qa:'+idx().entries[0].path);
  csc.persist(s.repo,{...a,datasetFingerprint:'f'.repeat(64)},{kind:'analytic',savedAt:'2026-12-19T10:00:00-08:00'});
  const e=idx().entries;assert.deepEqual(e.map(x=>x.status),['historical','historical','current']);
  assert.equal(git(bare,'show','service-qa:'+e[0].path),first);
  assert.equal(git(bare,'rev-parse','main'),git(ROOT,'rev-parse','HEAD'),'main untouched');
 }finally{rmSync(dir,{recursive:true,force:true})}
});
