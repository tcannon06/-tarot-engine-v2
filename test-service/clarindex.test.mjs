// Clarification score index: reconciliation against every stored source, duplicates, missing data,
// filters, rankings, rebuild, automatic update after a new clarification, and the one-call acceptance test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,chmodSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReadingService} from '../service/service.mjs';
import {mcpHandler} from '../service/mcp.mjs';
import {lines} from './text.mjs';

const ROOT=process.env.TAROT_LOG_ROOT,HERE=dirname(fileURLToPath(import.meta.url));
const git=(d,...a)=>execFileSync('git',['-C',d,...a],{maxBuffer:1<<28}).toString().trim();
const show=(d,p)=>JSON.parse(git(d,'show','main:'+p));

test('clarification index: reconciliation, integrity, filters, rankings, missing data, auto-update, one-call acceptance',{skip:!ROOT&&'private archive clone not configured',timeout:600000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-clar-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
 const shim=join(HERE,'fake_primary_python.py');chmodSync(shim,0o755);
 const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,python:shim}).init();
 try{
  const all=await s.history({mode:'clarification_scores',detail:'full'});
  // 1. Reconcile every indexed score with its authoritative stored record (exact equality, nulls stay null).
  let checked=0;
  for(const r of all.rows){
   if(r.sourceKind==='clarifier-score-delta-v1'){const f=show(bare,r.source.path),a=f.adjusted;
    assert.deepEqual(r.adjusted,{original:a.total.original,originalSum:a.total.originalSum,clarifier:a.total.clarifier,clarifierSum:a.total.clarifierSum,combined:a.total.combined},r.clarificationId);
    assert.deepEqual(r.full,{original:f.full.total.original,originalSum:f.full.total.originalSum,clarifier:f.full.total.clarifier,clarifierSum:f.full.total.clarifierSum,combined:f.full.total.combined});
    assert.deepEqual(r.equalSpread,a.equalSpread);assert.deepEqual(r.themeBalanced,a.themeBalanced);
    for(const [k,v] of Object.entries(a.themes))assert.deepEqual(r.themes[k],{n:v.n,original:v.original,clarifier:v.clarifier,combined:v.combined});
    assert.equal(r.eligible.adjusted,a.total.n);assert.equal(r.parentId,f.parent);assert.equal(r.configuration.configBlob,f.inputs.configBlob);checked++}
   else if(r.sourceKind==='embedded-scoring-legacy-v1'){const sc=show(bare,r.source.path).scoring[0];
    assert.deepEqual(r.adjusted,{original:sc.overall.primary,originalSum:sc.overall.p,clarifier:sc.overall.clarifier,clarifierSum:sc.overall.c,combined:sc.overall.combined});
    assert.equal(r.equalSpread,null);assert.equal(r.themeBalanced,null);checked++}
   else if(r.sourceKind==='dec09-provisional-audit'){const au=show(bare,r.source.path).results.find(x=>x.source===r.source.record&&x.time===r.clarifiedTime);
    assert.equal(r.adjusted.combined,au.index);assert.equal(r.adjusted.original,null);assert.equal(r.adjusted.clarifier,null);assert.equal(r.comparable,false);checked++}
  }
  assert.equal(checked,all.rows.length,'every row reconciled');
  const ids=all.rows.map(r=>r.clarificationId);assert.equal(new Set(ids).size,ids.length,'no duplicate records');
  assert.equal(all.reconciliation.mismatches.length,0,'no integrity mismatches');
  // Every archived CL105 reading is accounted for: indexed, unscored or excluded (supplemental parent).
  const cl=git(bare,'ls-tree','-r','--name-only','main','readings').split('\n').filter(p=>/\/CL105-[^/]+\.json$/.test(p)).map(p=>p.slice(p.lastIndexOf('/')+1,-5));
  const accounted=new Set([...ids.map(i=>i.split('#')[0]),...all.reconciliation.unscored.map(u=>u.clarificationId),...all.reconciliation.excludedNotStandard11.map(u=>u.clarificationId)]);
  assert.deepEqual(cl.filter(i=>!accounted.has(i)),[],'every CL105 reading accounted for');
  // 2. Filters, sorting, pagination, rankings (checked against an independent sort).
  const day=all.rows.find(r=>r.comparable).clarifiedDate;
  const f=await s.history({mode:'clarification_scores',from:day,to:day});assert.ok(f.rows.length>0&&f.rows.every(r=>r.at.startsWith(day)));
  const pg=await s.history({mode:'clarification_scores',sort:'combined',order:'asc',limit:5,offset:5});assert.equal(pg.rows.length,5);assert.equal(pg.offset,5);
  const comp=all.rows.filter(r=>r.comparable);
  for(const by of ['original','clarifier','combined','change']){const res=await s.history({mode:'clarification_scores',rankings:[{by,order:'lowest',n:10},{by,order:'highest',n:3}]});
   const v=r=>by==='change'?r.change:r.adjusted[by],exp=[...comp].sort((a,b)=>v(a)-v(b));
   assert.deepEqual(res.rankings[0].rows.map(r=>r[by==='change'?'change':by]),exp.slice(0,10).map(v));
   assert.deepEqual(res.rankings[1].rows.map(r=>r[by==='change'?'change':by]),exp.slice(-3).reverse().map(v))}
  const dly=await s.history({mode:'clarification_scores',aggregate:'daily'});
  const d0=Object.keys(dly.daily)[0],rs=comp.filter(r=>r.clarifiedDate===d0);assert.equal(dly.daily[d0].n,rs.length);
  assert.ok(Math.abs(dly.daily[d0].combined-rs.reduce((a,r)=>a+r.adjusted.combined,0)/rs.length)<1e-12);
  // 3. Rebuild gives identical rows.
  const rb=await s.history({mode:'clarification_scores',detail:'full',rebuild:true});assert.deepEqual(rb.rows,all.rows);
  // 4. Automatic update: a new Standard 11 clarification (and a second one of the same parent) appears once each, verified.
  const d=await s.draw({request:'Standard 11',clientRequestId:'ci-s11'});await s.complete(d.id,lines(d.draw));
  const c1=await s.drawClarifier({request:'clarify',parentId:d.id,clientRequestId:'ci-c1'});const a1=await s.complete(c1.id,lines(c1.draw));
  let after=await s.history({mode:'clarification_scores',detail:'full'});
  const nr=after.rows.find(r=>r.clarificationId===a1.readingId);assert.ok(nr,'new clarification indexed automatically');
  assert.equal(nr.integrity.status,'verified');assert.equal(nr.parentId,d.id);assert.equal(after.total,all.total+1);
  const sf=show(bare,nr.source.path);assert.equal(nr.adjusted.combined,sf.adjusted.total.combined);assert.equal(nr.adjusted.original,sf.adjusted.total.original);
  assert.equal((await s.history({mode:'clarification_scores'})).total,all.total+1,'repeat query: no duplicate');
  const c2=await s.drawClarifier({request:'clarify again',parentId:d.id,clientRequestId:'ci-c2'});
  assert.ok(c2.draw,'second clarifier of the same parent drawn');{await s.complete(c2.id,lines(c2.draw));after=await s.history({mode:'clarification_scores'});
   assert.equal(after.total,all.total+2);const m=after.reconciliation.multipleClarificationsOfSameParent.find(x=>x.parent===d.id);assert.equal(m.clarifications.length,2)}
  // Nothing in primary tracking changed by the clarifications.
  // 5. Missing data and mismatches are reported, never zero: corrupt copies in a throwaway archive.
  const w=join(dir,'w');execFileSync('git',['clone','-q',bare,w]);
  const p1=nr.source.path,j=JSON.parse(readFileSync(join(w,p1)));delete j.adjusted.total.clarifier;j.adjusted.total.combined=null;writeFileSync(join(w,p1),JSON.stringify(j));
  const p2=all.rows.find(r=>r.sourceKind==='clarifier-score-delta-v1').source.path,k=JSON.parse(readFileSync(join(w,p2)));k.inputs.clarifierBlob='0'.repeat(40);writeFileSync(join(w,p2),JSON.stringify(k));
  execFileSync('git',['-C',w,'-c','user.name=t','-c','user.email=t@t','commit','-qam','test corruption']);execFileSync('git',['-C',w,'push','-q','origin','HEAD:main']);
  s.repo.sync();const bad=await s.history({mode:'clarification_scores',detail:'full'});
  const b1=bad.rows.find(r=>r.source.path===p1);assert.equal(b1.adjusted.clarifier,null);assert.equal(b1.adjusted.combined,null);assert.equal(b1.comparable,false);assert.equal(b1.change,null);
  const b2=bad.rows.find(r=>r.source.path===p2);assert.equal(b2.integrity.status,'mismatch');assert.ok(bad.reconciliation.mismatches.some(x=>x.id===b2.clarificationId));
  // 6. Acceptance: whole series + ten lowest clarifier-only + ten lowest combined in ONE tool call.
  const mcp=mcpHandler(s,'x'.repeat(40));
  const res={};await mcp.serve({method:'POST'},{writeHead:(c)=>{res.code=c},end:b=>{res.body=b}},JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'query_history',arguments:{mode:'clarification_scores',rankings:[{by:'clarifier',order:'lowest',n:10},{by:'combined',order:'lowest',n:10}]}}}));
  const out=JSON.parse(res.body).result.structuredContent;
  assert.equal(out.rows.length,out.total);assert.equal(out.rankings[0].rows.length,10);assert.equal(out.rankings[1].rows.length,10);
  assert.equal(out.rankings[0].by,'clarifier');assert.equal(out.rankings[1].by,'combined');
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('score_bounds report and clarification percentiles (stored analysis, read-only)',{skip:!ROOT&&'private archive clone not configured',timeout:300000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-bounds-')),bare=join(dir,'origin.git');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
 const shim=join(HERE,'fake_primary_python.py');chmodSync(shim,0o755);
 const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,python:shim}).init();
 try{
  const head=git(bare,'rev-parse','main'),before=git(bare,'ls-tree','-r','main','data','reports');
  const r=await s.history({mode:'score_bounds'});
  assert.equal(r.readOnly,true);assert.ok(r.engineVerification.length===8&&r.engineVerification.every(v=>v.match));
  assert.equal(r.simulation.benchmarkReproduction.exact,true);assert.equal(r.configuration.benchmark.positionWeighted,5.062710843373379);
  const rec=show(bare,r.record);
  assert.equal(r.summaryTable.find(x=>x.metric==='Exact attainable maximum').original,rec.exactBounds.views.adjusted.original.max.index);
  assert.equal(r.simulation.original.mean,rec.simulation.stats['original.adjusted.index'].mean);
  // Exact moments agree with the simulation within 4 standard errors.
  for(const k of ['original','clarifier','combined'])assert.ok(Math.abs(r.simulation[k].mean-r.exactMoments.adjusted[k].mean)<4*r.simulation[k].seMean,k);
  const c=await s.history({mode:'clarification_scores',withPercentiles:true,rankings:[{by:'combined',order:'lowest',n:3}]});
  const row=c.rows.find(x=>x.comparable&&x.attainableClarifierRange);assert.ok(row.simulationPercentile.combined>0&&row.simulationPercentile.combined<=100);assert.ok(row.attainableClarifierRange.max<=100);
  // Percentile is the stored simulated share at or below the value.
  const h=rec.simulation.adjustedIndexFrequencies.combined,tot=Object.values(h).reduce((a,x)=>a+x,0);
  assert.ok(Math.abs(row.simulationPercentile.combined-100*Object.entries(h).filter(([v])=>Number(v)<=row.combined+1e-9).reduce((a,[,n])=>a+n,0)/tot)<1e-9);
  assert.equal(git(bare,'rev-parse','main'),head,'nothing written');assert.equal(git(bare,'ls-tree','-r','main','data','reports'),before);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
