// Standard 11 scoring bounds and distribution analysis (read-only). Phases:
//  2b. verify every exact-bound assignment (tools/s11_bounds.py) through the authoritative runtime scorer
//      (runtime.mjs register/intent/capture/complete in a throwaway database);
//  3.  seeded simulation: originals with the archived benchmark generator (Mulberry32 seed 14012026,
//      partial Fisher-Yates, fresh deck per spread, 50/50 orientation) - its first 10,000 batches must
//      reproduce the established +5.06 benchmark exactly - and clarifiers from each spread's remaining
//      cards with a second, independent stream (seed 20261227); scoring by the configuration matrix;
//  4.  historical comparison from the archive (sessions in the ledgers; clarifications from the
//      clarification index), with exact conditional clarifier bounds per clarified session.
// Nothing touches the protected randomizer, the ledgers or primary tracking.
// usage: node tools/s11_analysis.mjs <archive dir> <bounds.json> <out.json> [trials]
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as e from '../runtime.mjs';
import {History} from '../service/history.mjs';
import {ClarificationIndex,clarificationScores} from '../service/clarindex.mjs';
const HERE=dirname(fileURLToPath(import.meta.url));
const [ARCH,BOUNDS,OUT,TRIALS_ARG]=process.argv.slice(2);
const t0=performance.now(),timing={};const lap=(k,t)=>{timing[k]=Math.round(performance.now()-t)};
const CONFIG_PATH='draw-v2/engine/production/config/TRACK105-v1.json',BENCH_PATH='analysis/monte-carlo/2026-12-14-baseline-seed14012026.json';
const config=JSON.parse(readFileSync(join(ARCH,CONFIG_PATH))),bench=JSON.parse(readFileSync(join(ARCH,BENCH_PATH))),bounds=JSON.parse(readFileSync(BOUNDS));
const DECK=e.DECK,IDX=new Map(DECK.map((c,i)=>[c,i])),qkey=q=>JSON.stringify([q.question,q.target]);
const SP=config.spreads.map(s=>({spread:s.spread,pos:s.positions.map(q=>({...q,m:q.eligible?config.matrix[qkey(q)]:null}))}));
const THEMES=[...new Set(SP.flatMap(s=>s.pos.filter(q=>q.eligible).map(q=>q.theme)))];

// ---------- 2b. Engine verification of the exact-bound assignments ----------
let tv=performance.now();
const dir=mkdtempSync(join(tmpdir(),'s11-verify-')),db=e.open(join(dir,'v.sqlite'));
const bundle=structuredClone(config);bundle.dataset='bounds-verification';bundle.testing=true;
const h=e.register(db,bundle).configHash;let seq=0;
function engineScore(cardsBySpread){   // cardsBySpread[i] = Map(position -> [card, orientation]); missing positions get unused cards
 const id='BOUNDS-'+(++seq),now=new Date().toISOString();e.intent(db,id,h);
 const results=SP.map((s,i)=>{const used=new Set([...cardsBySpread[i].values()].map(x=>x[0]));const spare=DECK.filter(c=>!used.has(c));
  return {spread:s.spread,readingId:id+'-'+i,deckSession:id+'-deck-'+i,cards:s.pos.map(q=>cardsBySpread[i].get(q.position)??[spare.shift(),'U'])}});
 const trace={id,protocol:e.PROTOCOL,failed:false,start:now,end:now,cardCount:105,results};
 e.capture(db,id,{pythonCode:'bounds verification (no randomness)',executionOutput:JSON.stringify(trace),trace});
 e.complete(db,id,{summary:'verification',spreads:SP.map((s,i)=>({spread:s.spread,summary:'verification',positions:s.pos.map((q,k)=>({position:q.position,question:q.question,card:results[i].cards[k][0],orientation:results[i].cards[k][1],interpretation:'v',alternatives:'v'}))}))});
 return e.recover(db,id,'completed').body.metrics;
}
const near=(a,b)=>Math.abs(a-b)<1e-9,verification=[];
for(const view of ['adjusted','full'])for(const kind of ['original','combined'])for(const sense of ['max','min']){
 const b=bounds.views[view][kind][sense],copies=kind==='combined'?2:1,sets=[...Array(copies)].map(()=>SP.map(()=>new Map()));
 b.assignment.forEach((sp,i)=>{const seen={};for(const x of sp.cards){const k=seen[x.position]=(seen[x.position]??-1)+1;sets[k][i].set(x.position,[x.card,x.orientation])}});
 const ms=sets.map(engineScore).map(m=>m[view]),avg=k=>ms.reduce((a,m)=>a+m[k],0)/ms.length;
 const ok=near(avg('index'),b.index)&&near(avg('equalSpreadWeighted'),b.equalSpread)&&near(avg('themeBalanced'),b.themeBalanced)&&ms.every(m=>m.eligible===b.n&&m.missing===0);
 verification.push({view,kind,sense,engineIndex:avg('index'),engineEqualSpread:avg('equalSpreadWeighted'),engineThemeBalanced:avg('themeBalanced'),optimiser:{index:b.index,equalSpread:b.equalSpread,themeBalanced:b.themeBalanced},match:ok});
}
db.close();rmSync(dir,{recursive:true,force:true});lap('engineVerificationMs',tv);
if(!verification.every(v=>v.match))throw new Error('Engine verification failed: '+JSON.stringify(verification.filter(v=>!v.match)));

// ---------- 3. Simulation ----------
const mulberry=seed=>{let a=seed>>>0;return ()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296}};
const order=[];for(const k of Object.keys(JSON.parse(readFileSync(join(ARCH,bench.sourceMatrix.path))).entries)){const c=JSON.parse(k)[2];if(!order.includes(c))order.push(c)}
if(order.join('|')!==DECK.map(c=>c.toLowerCase()).join('|'))throw new Error('Benchmark card order differs from engine deck');
const KEYS=[];for(const kind of ['original','clarifier','combined'])for(const view of ['adjusted','full'])for(const m of ['index','equalSpread','themeBalanced'])KEYS.push(`${kind}.${view}.${m}`);
for(const kind of ['original','clarifier','combined']){for(const s of SP)KEYS.push(`${kind}.spread.${s.spread}`);for(const t of THEMES)KEYS.push(`${kind}.theme.${t}`)}
function simulate(B){
 const r1=mulberry(bench.seed),r2=mulberry(20261227),data=Object.fromEntries(KEYS.map(k=>[k,new Float64Array(B)]));
 const vw={adjusted:q=>q.eligible&&q.adjusted,full:q=>q.eligible};
 for(let b=0;b<B;b++){
  const acc={};const add=(k,v)=>{(acc[k]??=[0,0])[0]+=v;acc[k][1]++};
  for(const s of SP){const deck=DECK.map((_,i)=>i),n=s.pos.length,o=[],c=[];
   for(let i=0;i<n;i++){const j=i+Math.floor(r1()*(78-i));[deck[i],deck[j]]=[deck[j],deck[i]];o.push([deck[i],r1()<0.5?0:1])}
   for(let i=0;i<n;i++){const k=n+i,j=k+Math.floor(r2()*(78-k));[deck[k],deck[j]]=[deck[j],deck[k]];c.push([deck[k],r2()<0.5?0:1])}
   s.pos.forEach((q,i)=>{if(!q.eligible)return;const so=q.m[2*o[i][0]+o[i][1]],sc=q.m[2*c[i][0]+c[i][1]];
    for(const view of ['adjusted','full'])if(vw[view](q))for(const [kind,v] of [['original',so],['clarifier',sc],['combined',(so+sc)/2]]){
     add(`${kind}.${view}`,v);add(`${kind}.${view}.s.${s.spread}`,v);add(`${kind}.${view}.t.${q.theme}`,v)}});
  }
  for(const kind of ['original','clarifier','combined'])for(const view of ['adjusted','full']){
   const idx=k=>50*acc[k][0]/acc[k][1],sp=SP.filter(s=>acc[`${kind}.${view}.s.${s.spread}`]).map(s=>idx(`${kind}.${view}.s.${s.spread}`)),th=THEMES.filter(t=>acc[`${kind}.${view}.t.${t}`]).map(t=>idx(`${kind}.${view}.t.${t}`));
   data[`${kind}.${view}.index`][b]=idx(`${kind}.${view}`);data[`${kind}.${view}.equalSpread`][b]=sp.reduce((a,x)=>a+x,0)/sp.length;data[`${kind}.${view}.themeBalanced`][b]=th.reduce((a,x)=>a+x,0)/th.length;
   if(view==='adjusted'){for(const s of SP)if(acc[`${kind}.adjusted.s.${s.spread}`])data[`${kind}.spread.${s.spread}`][b]=idx(`${kind}.adjusted.s.${s.spread}`);for(const t of THEMES)data[`${kind}.theme.${t}`][b]=idx(`${kind}.adjusted.t.${t}`)}
  }
 }
 return data;
}
const PCT=[0.001,0.01,0.05,0.25,0.5,0.75,0.95,0.99,0.999];
function stats(arr){const a=Float64Array.from(arr).sort(),n=a.length,mean=a.reduce((s,x)=>s+x,0)/n,v=a.reduce((s,x)=>s+(x-mean)**2,0)/(n-1);
 const q=p=>{const h=(n-1)*p,l=Math.floor(h);return a[l]+(a[Math.min(n-1,l+1)]-a[l])*(h-l)};
 const ci=p=>{const z=1.96*Math.sqrt(n*p*(1-p));return [a[Math.max(0,Math.floor(n*p-z))],a[Math.min(n-1,Math.ceil(n*p+z))]]};   // order-statistic 95% interval
 return {n,min:a[0],max:a[n-1],mean,median:q(0.5),sd:Math.sqrt(v),variance:v,seMean:Math.sqrt(v/n),percentiles:Object.fromEntries(PCT.map(p=>[String(p*100),q(p)])),percentileCI95:Object.fromEntries(PCT.map(p=>[String(p*100),ci(p)]))}}
let ts=performance.now();const sim10=simulate(10000);lap('simulation10kMs',ts);
// Benchmark reproduction: first 10,000 original batches must give the archived means exactly.
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
const repro={adjustedIndexMean:mean(sim10['original.adjusted.index']),archived:bench.results.weighted[0],themeBalancedMean:mean(sim10['original.adjusted.themeBalanced']),archivedThemeBalanced:bench.results.balanced[0],
 themes:Object.fromEntries(THEMES.map(t=>[t,[mean(sim10[`original.theme.${t}`]),bench.results[t][0]]]))};
repro.exact=near(repro.adjustedIndexMean,repro.archived)&&near(repro.themeBalancedMean,repro.archivedThemeBalanced)&&Object.values(repro.themes).every(([a,b])=>near(a,b));
if(!repro.exact)throw new Error('Benchmark not reproduced: '+JSON.stringify(repro));
const B=Number(TRIALS_ARG||100000);ts=performance.now();const sim=simulate(B);lap('simulationMainMs',ts);
// Convergence: 10,000 vs full run (the first 10,000 batches are identical).
const conv=Object.fromEntries(['original','clarifier','combined'].map(k=>{const a=stats(sim10[`${k}.adjusted.index`]),b=stats(sim[`${k}.adjusted.index`]);
 return [k,{mean10k:a.mean,meanFull:b.mean,meanShift:b.mean-a.mean,seMean10k:a.seMean,seMeanFull:b.seMean,percentileShift:Object.fromEntries(Object.keys(a.percentiles).map(p=>[p,b.percentiles[p]-a.percentiles[p]]))}]}));
const simStats=Object.fromEntries(KEYS.map(k=>[k,stats(sim[k])]));
// Exact simulated frequency of every attainable adjusted index value (compact; lets percentiles be read later without re-simulating).
const histogram=Object.fromEntries(['original','clarifier','combined'].map(k=>{const h={};for(const v of sim[`${k}.adjusted.index`]){const key=v.toFixed(6);h[key]=(h[key]??0)+1}return [k,Object.fromEntries(Object.entries(h).sort((a,b)=>a[0]-b[0]))]}));

// ---------- 4. Historical ----------
let th=performance.now();
const repo={git:a=>execFileSync('git',['-C',ARCH,...a],{maxBuffer:1<<28}).toString().trim(),read:p=>existsSync(join(ARCH,p))?readFileSync(join(ARCH,p)):null,head(){return this.git(['rev-parse','HEAD'])},dir:ARCH};
const hist=new History(repo).index();
const std=new Set(SP.map(s=>s.spread)),sessions=[],incompatible=[];
for(const s of hist.sessions.values()){if(s.scope!=='matt_primary')continue;
 const adj=s.rows.filter(r=>r.eligible&&r.adjusted),miss=adj.filter(r=>r.score==null).length,spreads=new Set(s.rows.map(r=>r.spread)),mv=[...new Set(s.rows.map(r=>r.matrixVersion).filter(Boolean))];
 const rec={id:s.id,date:s.date,time:s.time,timePrecision:s.timePrecision,archive:s.archive,positions:s.rows.length,adjustedN:adj.length,missingScores:miss,matrixVersions:mv,
  index:adj.length&&!miss?50*adj.reduce((a,r)=>a+r.score,0)/adj.length:null};
 const ok=s.rows.length===105&&adj.length===83&&!miss&&[...spreads].every(x=>std.has(x))&&spreads.size===11;
 (ok?sessions:incompatible).push(ok?rec:{...rec,reason:s.rows.length!==105?`${s.rows.length} positions (not the 105-card Standard 11)`:miss?`${miss} missing scores`:'different spread set'});}
const ci=clarificationScores(new ClarificationIndex(repo),{detail:'full'});
const clar=ci.rows.filter(r=>r.comparable),clarIncompat=ci.rows.filter(r=>!r.comparable).map(r=>({id:r.clarificationId,reason:r.issues.join('; ')||'not comparable'}));
lap('historicalMs',th);
const pctile=(arr,x)=>{let c=0;for(const v of arr)if(v<=x)c++;return 100*c/arr.length};
const empirical=(vals,x)=>100*vals.filter(v=>v<=x).length/vals.length;
const bm=config.benchmark.positionWeighted;
function category(kind,list){   // list: [{id,at,value,...}]
 const vals=list.map(x=>x.value),simArr=sim[`${kind}.adjusted.index`];
 const enrich=x=>({...x,empiricalPercentile:empirical(vals,x.value),simulationPercentile:pctile(simArr,x.value),vsBenchmark:x.value-bm,positionInAttainableRange:(x.value+100)/200});
 const sorted=[...list].sort((a,b)=>a.value-b.value),hi=sorted.at(-1),lo=sorted[0];
 return {n:list.length,max:hi&&enrich(hi),min:lo&&enrich(lo),mean:vals.reduce((a,x)=>a+x,0)/vals.length,
  empiricalPercentiles:list.length?stats(vals).percentiles:null,
  lowest10:sorted.slice(0,10).map(enrich),highest10:sorted.slice(-10).reverse().map(enrich),
  simulationExceedingHistoricalMax:hi?100*simArr.filter(v=>v>hi.value).length/simArr.length:null,simulationBelowHistoricalMin:lo?100*simArr.filter(v=>v<lo.value).length/simArr.length:null};
}
const historical={
 original:category('original',sessions.map(s=>({id:s.id,at:s.time&&String(s.time).includes('T')?s.time:null,date:s.date,timePrecision:s.timePrecision,archive:s.archive,value:s.index}))),
 clarifier:category('clarifier',clar.map(r=>({id:r.clarificationId,at:r.clarifiedAt,parent:r.parentId,value:r.adjusted.clarifier}))),
 combined:category('combined',clar.map(r=>({id:r.clarificationId,at:r.clarifiedAt,parent:r.parentId,value:r.adjusted.combined}))),
 incompatibleSessions:incompatible,incompatibleClarifications:clarIncompat,
 note:'Original: every ledger session with the full 105-card Standard 11 and all 83 adjusted scores present (scores as stored; earlier sessions keep their original ledger scores). Clarifier/combined: ranking-compatible clarifications from the clarification index. Nothing missing is filled in.'};
// Conditional clarifier bounds: each clarified session's real remaining decks (its original cards removed).
const condIn=[];for(const r of clar){const p=r.source.parentPath&&JSON.parse(readFileSync(join(ARCH,r.source.parentPath)));const recs=p?.completed?.body?.records;
 if(recs?.length===11)condIn.push({parent:r.parentId,clarification:r.clarificationId,spreads:recs.map(x=>x.positions.map(y=>y.card))})}
writeFileSync(join(dirname(OUT),'cond-in.json'),JSON.stringify(condIn));
lap('totalMs',t0);
writeFileSync(OUT,JSON.stringify({verification,benchmarkReproduction:repro,convergence:conv,trials:B,simStats,histogram,historical,condIn:condIn.length,timing,peakRssMB:Math.round(process.resourceUsage().maxRSS/1024)}));
console.log(JSON.stringify({verified:verification.length,allMatch:verification.every(v=>v.match),repro:repro.exact,trials:B,timing,peakRssMB:Math.round(process.resourceUsage().maxRSS/1024),sessions:sessions.length,incompatible:incompatible.length,clar:clar.length,condIn:condIn.length}));
