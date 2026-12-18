// Cross-spread convergence (CSC) reporting on top of the archived, approved analysis/csc-v1.1.mjs.
// The archived module supplies the 31 question groups, spread versions and the raw counts; it runs
// unchanged and its totals must equal this module's pair enumeration (checked on every run).
// Added here: favorable/unfavorable/neutral agreement, contradictions, analytic expectations,
// exact (Poisson-binomial) p-values, per-day trends, per-session incremental cache, and on-request
// permutation tests with adaptive simulation counts. Results are persisted append-only.
import {createHash} from 'node:crypto';
import {blob} from './core.mjs';

export const CSC_PATH='analysis/csc-v1.1.mjs';
export const CSC_BLOB='5dd892ccd16d7953cf39c8fbcb3454daedb5785d';
export const EXTENSION='csc-reporting-v1';
export const RESULTS_DIR='analysis/csc/results/';
export const RESULTS_INDEX='analysis/csc/results-index.json';
const sha=s=>createHash('sha256').update(s).digest('hex');
const sign=v=>v>0?'+':v<0?'-':'0';
const suitOf=c=>/Wands$|Cups$|Swords$|Pentacles$/.exec(c)?.[0]??'Major';

// Load the archived module from its pinned bytes (no network, no other imports).
export async function loadMethod(raw){
 if(!raw||blob(raw)!==CSC_BLOB)throw new Error('analysis/csc-v1.1.mjs is missing or changed; CSC methodology must be re-approved before use');
 return import('data:text/javascript;base64,'+Buffer.from(raw).toString('base64'));
}

// Row tuple expected by csc-v1.1 report(): [session, readingId, day, time, origin, spread, position, card, question, orientation, theme, eligible, score].
export const tuple=r=>[r.batch,r.readingId,r.date,r.time,r.origin,r.spread,r.position,r.card,r.question,r.orientation,r.theme,r.eligible,r.score];

// Same inclusion and pair rules as csc-v1.1 report().
function sessionsOf(rows,versions){
 const historical={RS13:[1,3,4,5,6,7,9,10,11,12,13],RS18:Array.from({length:18},(_,i)=>i+1),FS06:[1,2,3,4,5,6]},sessions=new Map;
 for(const x of rows){const family=x[5].split('-')[0];
  if(versions[family]!==x[5]&&!(x[5]===family+'-historical-pre-apology'&&historical[family]?.includes(x[6])))continue;
  let s=sessions.get(x[0]);if(!s)sessions.set(x[0],s={id:x[0],day:x[2],m:new Map});s.m.set(family+':'+x[6],x)}
 return sessions;
}
function pairsOf(s,groups){
 const out=[];
 for(const [type,gs] of [['direct',groups.slice(0,17)],['thematic',groups.slice(17)]]){const seen=new Set;
  gs.forEach((g,gi)=>{const ks=g.split(' ');
   for(let i=0;i<ks.length;i++)for(let j=i+1;j<ks.length;j++){const a=s.m.get(ks[i]),b=s.m.get(ks[j]),key=[ks[i],ks[j]].sort().join('|');
    if(!a||!b||a[1]===b[1]||ks[i].split(':')[0]===ks[j].split(':')[0]||seen.has(key))continue;seen.add(key);
    out.push({type,group:type==='direct'?gi+1:gi+18,ka:ks[i],kb:ks[j],a,b})}});
 }
 return out;
}
// Per-session contribution; cached by session content hash (incremental: only new/changed sessions are recomputed).
function sessionStats(s,groups){
 const pairs=pairsOf(s,groups).map(({type,group,ka,kb,a,b})=>({type,group,ka,kb,card:a[7]===b[7],orientation:a[9]===b[9],exact:a[7]===b[7]&&a[9]===b[9],suit:suitOf(a[7])===suitOf(b[7]),
  sa:a[12]==null?null:sign(a[12]),sb:b[12]==null?null:sign(b[12])}));
 return {id:s.id,day:s.day,pairs};
}

const BASE={card:1/78,orientation:.5,exact:1/156,suit:(22**2+4*14**2)/78**2};
// Exact upper/lower tail of a Poisson-binomial count, two-sided as min(1, 2*min tail).
function poissonBinomial(ps,k){
 let d=new Float64Array(ps.length+2);d[0]=1;
 ps.forEach((p,n)=>{for(let i=n+1;i>=1;i--)d[i]=d[i]*(1-p)+d[i-1]*p;d[0]*=(1-p)});
 let lo=0,hi=0;for(let i=0;i<=ps.length;i++){if(i<=k)lo+=d[i];if(i>=k)hi+=d[i]}
 return {upper:Math.min(1,hi),lower:Math.min(1,lo),twoSided:Math.min(1,2*Math.min(hi,lo))};
}
const r4=x=>x==null?null:Math.round(x*1e4)/1e4;

export class CSC{
 constructor(){this.cache=new Map();this.result=null}
 // rows: primary (Matt-only) history rows. Returns the full analytic report; reuses everything when nothing changed.
 analyze(rows,method){
  const T=rows.map(tuple),fp=sha(JSON.stringify(T.map(x=>[x[0],x[1],x[2],x[5],x[6],x[7],x[9],x[12]]).sort((a,b)=>a.join('|')<b.join('|')?-1:1))+CSC_BLOB+EXTENSION);
  if(this.result?.datasetFingerprint===fp)return {...this.result,cached:true};
  const sessions=sessionsOf(T,method.versions),stats=[];let recomputed=0;
  for(const s of sessions.values()){const h=sha(JSON.stringify([...s.m.values()]));let c=this.cache.get(s.id);
   if(!c||c.h!==h){c={h,v:sessionStats(s,method.groups)};this.cache.set(s.id,c);recomputed++}stats.push(c.v)}
  // Consistency with the archived engine (same pairs and raw counts, every day).
  const ref=method.report(T,method.groups,method.versions),check={},z=()=>({pairs:0,card:0,orientation:0,exact:0,suit:0,scored:0,direction:0});
  for(const st of stats){check[st.day]??={direct:z(),thematic:z()}}
  for(const st of stats)for(const p of st.pairs){const t=((check[st.day]??={})[p.type]??={pairs:0,card:0,orientation:0,exact:0,suit:0,scored:0,direction:0});
   t.pairs++;t.card+=p.card;t.orientation+=p.orientation;t.exact+=p.exact;t.suit+=p.suit;if(p.sa&&p.sb){t.scored++;t.direction+=p.sa===p.sb}}
  if(JSON.stringify(Object.entries(check).sort())!==JSON.stringify(Object.entries(ref.days).sort()))throw new Error('CSC extension disagrees with archived csc-v1.1 counts; nothing reported');
  // Marginal sign distribution per question key (all sessions, same inclusion rules).
  const marg=new Map;for(const s of sessions.values())for(const [k,x] of s.m)if(x[12]!=null){const m=marg.get(k)??{'+':0,'-':0,'0':0,n:0};m[sign(x[12])]++;m.n++;marg.set(k,m)}
  const P=(k,s)=>{const m=marg.get(k);return m.n?m[s]/m.n:0};
  const blank=()=>({pairs:0,card:0,orientation:0,exact:0,suit:0,scored:0,agree:0,favorable:0,unfavorable:0,neutral:0,contradictions:0,
   _e:{card:[],orientation:[],exact:[],suit:[],agree:[],favorable:[],unfavorable:[],neutral:[],contradictions:[]}});
  const total={direct:blank(),thematic:blank()},days={},groups={};
  const add=(t,p)=>{t.pairs++;for(const k of ['card','orientation','exact','suit']){t[k]+=p[k];t._e[k].push(BASE[k])}
   if(p.sa&&p.sb){t.scored++;const pa=s=>P(p.ka,s),pb=s=>P(p.kb,s);
    t.agree+=p.sa===p.sb;t.favorable+=p.sa==='+'&&p.sb==='+';t.unfavorable+=p.sa==='-'&&p.sb==='-';t.neutral+=p.sa==='0'&&p.sb==='0';t.contradictions+=p.sa!=='0'&&p.sb!=='0'&&p.sa!==p.sb;
    t._e.favorable.push(pa('+')*pb('+'));t._e.unfavorable.push(pa('-')*pb('-'));t._e.neutral.push(pa('0')*pb('0'));
    t._e.agree.push(pa('+')*pb('+')+pa('-')*pb('-')+pa('0')*pb('0'));t._e.contradictions.push(pa('+')*pb('-')+pa('-')*pb('+'))}};
  for(const st of stats)for(const p of st.pairs){add(total[p.type],p);add((days[st.day]??={direct:blank(),thematic:blank()})[p.type],p);add(groups[p.group]??=Object.assign(blank(),{type:p.type}),p)}
  const finish=(t,withP)=>{const out={pairs:t.pairs,scoredPairs:t.scored};
   for(const k of ['card','orientation','exact','suit','agree','favorable','unfavorable','neutral','contradictions']){const ps=t._e[k],exp=ps.reduce((a,b)=>a+b,0);
    out[k]={observed:t[k],expected:r4(exp),rate:r4(t[k]/(['card','orientation','exact','suit'].includes(k)?t.pairs:t.scored||NaN)||0),
     ...(withP&&ps.length?{p:Object.fromEntries(Object.entries(poissonBinomial(ps,t[k])).map(([a,b])=>[a,r4(b)]))}:{})}}
   return out};
  const scoredGroups=Object.entries(groups).filter(([,g])=>g.scored>0).length;
  this.result={schema:'csc-report-v1',methodology:{engine:CSC_PATH,engineBlob:CSC_BLOB,extension:EXTENSION,groups:method.groups.length,directGroups:17,thematicGroups:14,scoredGroups,
    expected:'card/orientation/exact/suit: exact marginal benchmarks from csc-v1.1; direction (favorable/unfavorable/neutral/agree/contradictions): analytic, from each question key\'s observed score-sign distribution (plug-in), pairs assumed independent',
    pValues:'exact Poisson-binomial tails of the observed count under those expectations (no simulation)',limitations:ref.limitations},
   datasetFingerprint:fp,sessions:sessions.size,excludedSpreadVersions:ref.excluded,matrixVersions:[...new Set(rows.map(r=>r.matrixVersion).filter(Boolean))],
   totals:{direct:finish(total.direct,true),thematic:finish(total.thematic,true)},
   days:Object.fromEntries(Object.entries(days).sort().map(([d,v])=>[d,{direct:finish(v.direct,false),thematic:finish(v.thematic,false)}])),
   groups:Object.fromEntries(Object.entries(groups).sort((a,b)=>a[0]-b[0]).map(([g,v])=>[g,{type:v.type,members:method.groups[g-1],...finish(v,true)}])),
   incremental:{sessionsRecomputed:recomputed,sessionsReused:sessions.size-recomputed}};
  this.stats=stats;this.marg=marg;this.sessions=sessions;
  return this.result;
 }
 // One session's convergence (used in the completion result of a new Standard 11).
 session(id){const st=this.stats?.find(s=>s.id===id);if(!st)return null;
  const c={direct:{pairs:0,agree:0,contradictions:0,scored:0,exact:0},thematic:{pairs:0,agree:0,contradictions:0,scored:0,exact:0}};
  for(const p of st.pairs){const t=c[p.type];t.pairs++;t.exact+=p.exact;if(p.sa&&p.sb){t.scored++;t.agree+=p.sa===p.sb;t.contradictions+=p.sa!=='0'&&p.sb!=='0'&&p.sa!==p.sb}}
  return {session:id,day:st.day,...c,contradictionPairs:st.pairs.filter(p=>p.sa&&p.sb&&p.sa!=='0'&&p.sb!=='0'&&p.sa!==p.sb).map(p=>[p.ka,p.kb])}}
 // Permutation test (on request): each question key's values are shuffled across sessions independently,
 // keeping every marginal and breaking within-session dependence. Adaptive: 1,000 -> 10,000 -> 100,000
 // while a p-value's 99% interval straddles 0.05 or 0.01.
 permutation({seed=20261218,maxSimulations=100000}={}){
  if(!this.result)throw new Error('Run the analytic report first');
  const sd=Math.floor(Number(seed))>>>0;let a=sd;const rnd=()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296};
  const ids=[...this.sessions.keys()],keyVals=new Map;
  for(const [sid,s] of this.sessions)for(const [k,x] of s.m){(keyVals.get(k)??keyVals.set(k,[]).get(k)).push({sid,card:x[7],o:x[9],sg:x[12]==null?null:sign(x[12])})}
  const structure=this.stats.flatMap(st=>st.pairs.map(p=>({type:p.type,sid:st.id,ka:p.ka,kb:p.kb})));
  const stat=assign=>{const o={direct:{exact:0,agree:0,contradictions:0},thematic:{exact:0,agree:0,contradictions:0}};
   for(const p of structure){const x=assign.get(p.ka)?.get(p.sid),y=assign.get(p.kb)?.get(p.sid);if(!x||!y)continue;const t=o[p.type];
    t.exact+=x.card===y.card&&x.o===y.o;if(x.sg&&y.sg){t.agree+=x.sg===y.sg;t.contradictions+=x.sg!=='0'&&y.sg!=='0'&&x.sg!==y.sg}}return o};
  const observed=stat(new Map([...keyVals].map(([k,v])=>[k,new Map(v.map(z=>[z.sid,z]))])));
  const metrics=['exact','agree','contradictions'].flatMap(m=>['direct','thematic'].map(t=>[t,m]));
  const ge=Object.fromEntries(metrics.map(([t,m])=>[t+'.'+m,0])),le={...ge};let n=0;
  const run=k=>{for(let i=0;i<k;i++){const assign=new Map;
   for(const [key,v] of keyVals){const sids=v.map(z=>z.sid),vals=v.slice();for(let j=vals.length-1;j>0;j--){const r=Math.floor(rnd()*(j+1));[vals[j],vals[r]]=[vals[r],vals[j]]}
    assign.set(key,new Map(sids.map((sid,j)=>[sid,vals[j]])))}
   const o=stat(assign);for(const [t,m] of metrics){ge[t+'.'+m]+=o[t][m]>=observed[t][m];le[t+'.'+m]+=o[t][m]<=observed[t][m]}}n+=k};
  const pv=()=>Object.fromEntries(metrics.map(([t,m])=>{const g=(ge[t+'.'+m]+1)/(n+1),l=(le[t+'.'+m]+1)/(n+1);return [t+'.'+m,{upper:r4(g),lower:r4(l),twoSided:r4(Math.min(1,2*Math.min(g,l)))}]}));
  const unsettled=()=>Object.values(pv()).some(p=>{const half=2.576*Math.sqrt(p.twoSided*(1-p.twoSided)/n);return [0.05,0.01].some(c=>Math.abs(p.twoSided-c)<half)});
  const steps=[1000];run(1000);
  while(n<maxSimulations&&unsettled()){const k=Math.min(n*9,maxSimulations-n);run(k);steps.push(n)}
  return {schema:'csc-permutation-v1',datasetFingerprint:this.result.datasetFingerprint,methodology:{...this.result.methodology,test:'within-key permutation across sessions; adaptive counts '+steps.join(' -> ')},
   seed:sd,simulations:n,observed,p:pv(),analytic:{direct:this.result.totals.direct,thematic:this.result.totals.thematic}};
 }
}

// Append-only persistence: a new result file per (fingerprint, kind, seed, count); the index marks
// earlier entries "historical" when the dataset or methodology changes. Result files are never rewritten.
export function persist(repo,result,{kind,savedAt}){
 const fp=result.datasetFingerprint,name=`${savedAt.slice(0,10)}-${kind}-${fp.slice(0,12)}${result.seed!==undefined?'-seed'+result.seed+'-n'+result.simulations:''}.json`;
 return repo.transact(r=>{
  const idx=r.exists(RESULTS_INDEX)?JSON.parse(r.read(RESULTS_INDEX)):{schema:'csc-results-index-v1',entries:[]};
  if(idx.entries.some(e=>e.path===RESULTS_DIR+name))return {files:null,result:{path:RESULTS_DIR+name,reused:true}};
  const body=JSON.stringify({...result,savedAt},null,2)+'\n';
  idx.entries=idx.entries.map(e=>e.status==='current'&&(e.datasetFingerprint!==fp||e.engineBlob!==CSC_BLOB||e.extension!==EXTENSION)?{...e,status:'historical'}:e);
  idx.entries.push({path:RESULTS_DIR+name,kind,datasetFingerprint:fp,engineBlob:CSC_BLOB,extension:EXTENSION,sessions:result.sessions??null,
   matrixVersions:result.matrixVersions??null,seed:result.seed??null,simulations:result.simulations??null,savedAt,blob:blob(body),status:'current'});
  return {files:{[RESULTS_DIR+name]:body,[RESULTS_INDEX]:JSON.stringify(idx,null,2)+'\n'},message:`CSC ${kind} result ${fp.slice(0,12)}`,result:{path:RESULTS_DIR+name,reused:false}};
 }).result;
}
// Cached persisted result for this fingerprint (and seed for permutation), if any.
export function cached(repo,{fp,kind,seed}){
 if(!repo.exists(RESULTS_INDEX))return null;
 const e=JSON.parse(repo.read(RESULTS_INDEX)).entries.filter(e=>e.kind===kind&&e.datasetFingerprint===fp&&e.engineBlob===CSC_BLOB&&e.extension===EXTENSION&&(seed===undefined||e.seed===seed)).at(-1);
 if(!e)return null;const raw=repo.read(e.path);return raw&&blob(raw)===e.blob?{...JSON.parse(raw),cachedFrom:e.path}:null;
}
