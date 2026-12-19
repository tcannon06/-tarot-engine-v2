// Acceptance tests for read-only historical access, against a throwaway bare copy of the private
// archive (TAROT_LOG_ROOT). Checks counts against the raw ledgers and archive files independently.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ReadingService} from '../service/service.mjs';
import {mcpHandler} from '../service/mcp.mjs';

const ROOT=process.env.TAROT_LOG_ROOT;
const git=(dir,...a)=>execFileSync('git',['-C',dir,...a],{maxBuffer:1<<28}).toString().trim();
const raw=p=>JSON.parse(readFileSync(join(ROOT,p)));
test('historical access acceptance tests',{skip:!ROOT&&'private archive clone not configured',timeout:300000},async t=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-hist-')),bare=join(dir,'origin.git');execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
 const s=new ReadingService({dataDir:join(dir,'data'),remote:bare}).init();
 const mcp=mcpHandler(s,'x'.repeat(40));
 const call=async(name,args)=>{let out;const res={writeHead(){},end(b){out=JSON.parse(b)}};await mcp.serve({method:'POST'},res,JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}));const r=out.result;if(r.isError)throw new Error(r.content[0].text);return r.structuredContent};
 const refsBefore=git(bare,'show-ref'),mainBefore=git(bare,'rev-parse','main'),rowsBefore=s.db.prepare('SELECT count(*) n FROM v5_reading').get().n;
 const man=raw('data/reading-ledger-v2/manifest.json');
 const d17=man.segments.filter(x=>x.time.startsWith('2026-12-17'));
 try{
  await t.test('1: all December 17 readings retrievable with interpretations',async()=>{
   assert.ok(d17.length>=9,'the nine original Dec 17 sessions plus any later ones');
   for(const seg of d17){const r=await call('get_reading',{id:seg.batch});
    assert.equal(r.source,'archive');assert.equal(r.positions,105);
    assert.equal(r.spreads.flatMap(x=>x.positions).filter(p=>p.interpretation).length,105,seg.batch);
    const a=raw(raw(seg.path).archive.path);assert.equal(r.metrics.adjusted.sum,a.completed.body.metrics.adjusted.sum);}
  });
  await t.test('2: every RS13 Dec 8-17 in one query',async()=>{
   const r=await call('query_history',{mode:'spread_history',spread:'RS13',from:'2026-12-08',to:'2026-12-17',limit:500});
   assert.equal(r.nextCursor,null);
   const ids=new Set();for(const x of raw(man.baseline.scoring.path).rows)if(/^RS13/.test(x.spread)&&x.date>='2026-12-08'&&x.date<='2026-12-17')ids.add(x.id+'|'+x.spread);
   for(const seg of man.segments)for(const x of raw(seg.path).scores)if(/^RS13/.test(x.spread)&&x.date>='2026-12-08'&&x.date<='2026-12-17')ids.add(x.id+'|'+x.spread);
   assert.equal(r.occurrences,ids.size);assert.ok(r.items.every(o=>o.time&&o.positions.length&&o.stored));
   assert.match(r.proposedEquivalence.status,/proposed/);assert.ok(r.proposedEquivalence.rows.length>0);
  });
  await t.test('3: spread-by-date matrix reconciles with tracking and archives',async()=>{
   const r=await call('query_history',{mode:'spread_by_date',from:'2026-12-08',to:'2026-12-17'});
   assert.equal(r.days.length,10);assert.ok(r.days.every(d=>d.reconciles),'every day matches the stored tracking checkpoint');
   const agg={};for(const seg of d17)for(const sp of raw(raw(seg.path).archive.path).completed.body.records)for(const p of sp.positions)if(p.eligible&&p.adjusted){const a=agg[sp.spread]??={n:0,sum:0};a.n++;a.sum+=p.score}
   for(const c of r.cells.filter(c=>c.date==='2026-12-17'))assert.deepEqual([c.eligible,c.sum],[agg[c.spread].n,agg[c.spread].sum],c.spread);
  });
  await t.test('4: December 17 card records in bulk',async()=>{
   const r=await call('query_history',{mode:'card_records',from:'2026-12-17',to:'2026-12-17'}),F=Object.fromEntries(r.fields.map((f,i)=>[f,i]));
   const traceCards=d17.reduce((n,seg)=>n+raw(raw(seg.path).archive.path).completed.body.capture.trace.cardCount,0);
   const n=d17.length;assert.equal(r.count,105*n);assert.equal(traceCards,105*n);
   assert.equal(r.records.filter(x=>x[F.eligible]).length,89*n);assert.equal(r.records.filter(x=>x[F.adjusted]).length,83*n);
   const Q={mode:'monte_carlo',from:'2026-12-17',to:'2026-12-17',simulations:2000,seed:7};
   await assert.rejects(call('query_history',Q),/explicit permission\. Nothing was run/,'no new simulation without permission');
   const mc=await call('query_history',{...Q,authorization:'Yes, run it (synthetic test)'});assert.equal(mc.reused,false);assert.match(mc.saved.path,/^analysis\/experiments\//);
   const again=await call('query_history',Q);assert.equal(again.reused,true,'saved result reused without authorization');
   assert.deepEqual(again.result.tests,mc.tests);assert.equal(mc.data.cards,105*d17.length);
   const reg=JSON.parse(git(bare,'show','main:analysis/simulation-registry-v1.json'));const run=reg.runs.at(-1);
   assert.equal(run.authorization,'Yes, run it (synthetic test)');assert.equal(run.params.seed,7);assert.equal(run.params.simulations,2000);
  });
  await t.test('6: mirrors, supplementals and clarifiers through the same framework',async()=>{
   for(const [scope,min] of [['user_mirror',15],['supplemental',1],['clarifier',1]]){
    const l=await call('query_history',{mode:'list',scope,limit:500});assert.ok(l.total>=min,scope);
    const r=await call('query_history',{mode:'reading',id:l.items[0].id});assert.equal(r.scope,scope);assert.ok(r.spreads.length);
   }
   const mir=await call('query_history',{mode:'list',scope:'user_mirror',limit:500});assert.equal(mir.total,15);
   const cl=await call('get_reading',{id:'CL105-20261217-67c32b0aaafe'});assert.equal(cl.parent,raw('readings/2026-12-17/CL105-20261217-67c32b0aaafe.json').parent);assert.ok(cl.storedScores);
  });
  await t.test('5: history queries write nothing',async()=>{
   await call('query_history',{mode:'reconciliation'});
   assert.deepEqual(git(bare,'log','--format=%s',mainBefore+'..main').split('\n').filter(Boolean).map(x=>x.replace(/[0-9a-f]{12}$/,'')),['Authorized monte-carlo run '],'only the one authorized experiment was saved');
   assert.equal(s.db.prepare('SELECT count(*) n FROM v5_reading').get().n,rowsBefore,'no readings created');
   assert.equal(git(join(dir,'data','archive'),'status','--porcelain'),'','archive working copy unchanged');
  });
 }finally{rmSync(dir,{recursive:true,force:true})}
});
