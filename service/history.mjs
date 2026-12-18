// Read-only historical access over the private archive working copy. Never draws, scores, writes
// or rescoring: every number comes from the stored ledgers (v1 baseline + v2 append-only segments),
// the archived readings, and the stored clarifier score files. The in-memory index is rebuilt only
// when the archive commit changes; it is a cache of tarot-log, not a second store.
import {createHash} from 'node:crypto';
import {DECK} from '../runtime.mjs';

const SPREAD_FAMILY=s=>(String(s).match(/^[A-Za-z]+\d+/)??[String(s)])[0].toUpperCase();
const ORIENT={U:'U',R:'R',Upright:'U',Reversed:'R',upright:'U',reversed:'R'};
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
// Time precision labels kept verbatim; these are the ones safe to place on an exact-time axis.
const EXACT=new Set(['recorded_execution','recorded','reported_minute','archive_reported','machine_offset_aware']);
// Spelling variants found in early records; originals are kept, this only identifies the same card.
const CANON=c=>{const t=String(c).replace(/^The /,'');return t==='Judgement'?'Judgment':t};
const err=(status,m)=>Object.assign(new Error(m),{status});
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const idx=(n,s)=>n?50*s/n:null;

export class History{
 constructor(repo){this.repo=repo;this.cache=null}
 head(){return this.repo.head()}
 index(){
  const head=this.head();
  if(this.cache?.head===head)return this.cache;
  const t0=Date.now(),read=p=>{const b=this.repo.read(p);return b?JSON.parse(b):null};
  const sessions=new Map(),rows=[],problems=[];
  // v1 baseline (Dec 6-12): scoring rows + master rows for time precision.
  const man=read('data/reading-ledger-v2/manifest.json');
  const v1=read(man.baseline.scoring.path),master=new Map();
  for(const line of this.repo.read(man.baseline.master.path).toString().split('\n'))if(line.trim()){const m=JSON.parse(line);master.set(m.id,m)}
  const add=(r,ledger,extra)=>{
   const m=ledger==='v1'?master.get(r.id):extra.master.get(r.id);
   const precision=m?.time_precision??(ISO.test(String(r.time))?'recorded_execution':'unknown_exact');
   // Dec 6-7 originals carry no batch: each original reading is its own session.
   const batch=r.batch??r.id;
   const row={batch,readingId:r.id,ledger,date:String(r.date).slice(0,10),time:r.time,timeExact:ISO.test(String(r.time))&&EXACT.has(precision),timePrecision:precision,
    spread:r.spread,family:SPREAD_FAMILY(r.spread),position:r.position,question:r.question,card:CANON(r.card),...(CANON(r.card)!==r.card?{cardAsRecorded:r.card}:{}),orientation:ORIENT[r.orientation]??r.orientation,
    theme:r.theme??null,eligible:!!r.eligible,adjusted:!!r.adjusted,score:Number.isInteger(r.score)?r.score:null,status:r.status,
    matrixVersion:r.matrixVersion??null,origin:r.origin};
   rows.push(row);
   let s=sessions.get(batch);
   if(!s){s={id:batch,scope:'matt_primary',ledger,date:row.date,time:r.time,timeExact:row.timeExact,timePrecision:precision,timeNote:ISO.test(String(r.time))?null:String(r.time),
    archive:extra.archive??(String(r.origin).startsWith('readings/')?String(r.origin).split('#')[0].split(':')[0]:null),archiveBlob:extra.archiveBlob??null,rows:[]};sessions.set(batch,s)}
   s.rows.push(row);
  };
  for(const r of v1.rows)add(r,'v1',{});
  v1.rows.length===man.baseline.scoring.rows||problems.push({kind:'v1_row_count',expected:man.baseline.scoring.rows,found:v1.rows.length});
  for(const seg of man.segments){
   const raw=this.repo.read(seg.path);
   if(!raw||blob(raw)!==seg.blob){problems.push({kind:'segment_blob_mismatch',path:seg.path});continue}
   const body=JSON.parse(raw),mm=new Map(body.master.map(m=>[m.id,m]));
   for(const r of body.scores)add(r,'v2',{master:mm,archive:body.archive.path,archiveBlob:body.archive.blob});
  }
  for(const s of sessions.values()){const d=[...new Set(s.rows.map(r=>r.date))];s.dates=d;s.spreads=[...new Set(s.rows.map(r=>r.spread))]}
  // Other archived readings: mirrors, supplementals, clarifiers (never part of primary tracking).
  const others=new Map(),all=this.repo.git(['ls-files','readings']).split('\n'),files=all.filter(f=>f.endsWith('.json'));
  const registry=read('draw-v2/request-authorizations.json')?.requests??{};
  const byPath=new Map(Object.values(registry).filter(v=>v.archivePath).map(v=>[v.archivePath,v]));
  for(const f of files){
   const name=f.split('/').pop().replace(/\.json$/,'');
   if(/-scoring-v\d+$/.test(name))continue;  // score sidecar files, not readings
   const scope=/^MANUAL-|^HAND-|PHYSICAL/.test(name)?'manual':/MIRROR105/.test(name)?'user_mirror':/^CL\d+|-CL\d+/.test(name)?'clarifier':/^SUPP?\d*-|^SUP\d+/.test(name)?'supplemental':null;
   if(!scope)continue;
   others.set(name,{id:name,scope,path:f,date:f.split('/')[1],registry:byPath.get(f)??null});
  }
  // Earlier physical readings kept as markdown records (listed and returned as text).
  for(const f of all.filter(f=>f.endsWith('.md')&&/PHYSICAL/.test(f))){const name=f.split('/').pop().replace(/\.md$/,'');if(!others.has(name))others.set(name,{id:name,scope:'manual',path:f,date:f.split('/')[1],markdown:true,registry:null})}
  // Integrity findings and notes recorded in the archive (flags only; never alter data).
  const flags=new Map(),flag=(id,f)=>{if(!flags.has(id))flags.set(id,[]);flags.get(id).push(f)};
  const findings=read('corrections/2026-12-17/integrity-findings-v1.json');
  for(const it of findings?.items??[]){
   const f={id:it.id,status:it.status,finding:it.finding,record:'corrections/2026-12-17/integrity-findings-v1.json'};
   for(const sid of [...(it.sessions??[]),...(it.session?[it.session]:[]),...Object.values(it.evidenceMatches??{}).flat()])flag(sid,f);
  }
  const change=read('corrections/2026-12-17/apology-changeover-note-v2.json');
  if(change)flag(change.session,{id:'apology-changeover',status:change.wordingInvestigation.wordingStatus,finding:change.wordingInvestigation.finding,record:'corrections/2026-12-17/apology-changeover-note-v2.json'});
  for(const r of rows)if(r.matrixVersion===null&&r.ledger==='v1')r.scoringVersion='unknown at row level (ledger version: '+v1.version+'; origin: '+r.status+')';
  this.cache={head,builtMs:Date.now()-t0,flags,manifest:man,sessions,rows,others,problems,registry,checkpoint:read(read('reports/latest-cumulative.json').path)};
  return this.cache;
 }

 // Later interpretation rewrites stored beside an archive (never replacing it).
 revisions(readingId,{text=false}={}){
  const files=this.repo.git(['ls-files','interpretation-revisions/'+readingId+'/']).split('\n').filter(Boolean).sort();
  return files.map(f=>{const r=JSON.parse(this.repo.read(f));return {revision:r.revision,path:f,createdAt:r.createdAt,reason:r.reason,...(text?{summary:r.summary,spreads:r.spreads}:{})}});
 }
 // ---- archive reading lookup (get_reading fallback) ---------------------------------------
 archivedReading(id,{details=true}={}){
  const x=this.index(),s=x.sessions.get(id);
  if(s){
   const archive=s.archive?this.#archiveRecords(s.archive):null;
   const spreads=this.#group(s.rows).map(g=>({spread:g.spread,version:g.spread,family:g.family,
    positions:g.rows.map(r=>({position:r.position,question:r.question,card:r.card,...(r.cardAsRecorded?{cardAsRecorded:r.cardAsRecorded}:{}),orientation:r.orientation,score:r.score,eligible:r.eligible,adjusted:r.adjusted,theme:r.theme,
     ...(details?this.#interp(archive,g.spread,r):{})})),...this.#metric(g.rows)}));
   return {id,source:'archive',scope:s.scope,ledger:s.ledger,integrityFlags:x.flags.get(id)??[],date:s.date,time:s.time,timePrecision:s.timePrecision,timeExact:s.timeExact,timeNote:s.timeNote,
    archivePath:s.archive,positions:s.rows.length,spreads,metrics:{adjusted:this.#metric(s.rows,true),full:this.#metric(s.rows,false)},matrixVersions:[...new Set(s.rows.map(r=>r.matrixVersion))],
    ...(archive?{summary:archive.summary??null}:{interpretationNote:'No structured archive file for this session; cards and scores come from the stored ledger.'}),
    revisions:this.revisions(id),...(details&&this.revisions(id).length?{latestRevision:this.revisions(id,{text:true}).at(-1)}:{})};
  }
  const o=[...x.others.values()].find(v=>v.id===id||v.registry?.id===id||v.registry?.readingId===id);
  if(!o)return null;
  if(o.markdown)return {id:o.id,source:'archive',scope:o.scope,path:o.path,date:o.date,format:'markdown record (earlier physical reading; not structured)',text:this.repo.read(o.path).toString('utf8'),revisions:[]};
  const a=JSON.parse(this.repo.read(o.path));
  const scorePath=`reports/supplementary/${o.id}-scores-v1.json`,scores=o.scope==='clarifier'&&this.repo.exists(scorePath)?JSON.parse(this.repo.read(scorePath)):null;
  const oid=o.id.match(/MIRROR105-[0-9a-f]{12}/)?.[0];
  return {id:o.id,source:'archive',scope:o.scope,path:o.path,integrityFlags:x.flags.get(o.id)??(oid?x.flags.get(oid):null)??[],date:o.date,time:a.timestamp??a.time??null,parent:a.parent??null,transportId:a.transportId??o.registry?.id??null,
   spreads:this.#otherSpreads(a).map(sp=>({spread:sp.spread,summary:sp.summary??null,positions:(sp.positions??[]).map(p=>({position:p.position,question:p.question,card:p.card,orientation:ORIENT[p.orientation]??p.orientation,
    ...(p.score!==undefined?{score:p.score}:{}),...(p.originalCard?{originalCard:p.originalCard,originalOrientation:p.originalOrientation}:{}),
    ...(details?{shortMeaning:p.shortMeaning??null,interpretation:p.interpretation??null,alternatives:p.alternatives??null}:{})}))})),
   revisions:this.revisions(o.id),...(details&&this.revisions(o.id).length?{latestRevision:this.revisions(o.id,{text:true}).at(-1)}:{}),
   summary:a.summary??null,storedScores:scores?{adjusted:scores.adjusted.total,full:scores.full.total}:(a.scoring??null),...(!scores&&!a.scoring?{scoresStatus:'missing (no stored scores; not zero)'}:{})};
 }
 // Spread/position layout of non-ledger archives (supplemental, clarifier, mirror, manual, hand).
 #otherSpreads(a){
  if(Array.isArray(a.spreads))return a.spreads;
  if(Array.isArray(a.records))return a.records;
  if(Array.isArray(a.rows))return [{spread:String(a.definition??'').split('#')[1]??a.readingId,summary:a.summary??null,positions:a.rows}];
  return [];
 }
 // Manual reading vs the same day's computerized readings of the same spread versions (stored scores only).
 manualComparison({id}){
  const r=this.archivedReading(id,{details:false});
  if(!r||r.scope!=='manual')throw err(404,'No manual reading with id '+id);
  if(r.format)return {id,note:'This earlier physical record is unstructured markdown; its text is returned by mode reading.',path:r.path};
  const x=this.index();
  return {id,date:r.date,time:r.time??null,note:'Descriptive comparison of stored scores; manual readings stay outside computerized tracking.',
   spreads:r.spreads.map(sp=>{
    const mp=sp.positions.filter(p=>p.score!==undefined&&p.score!==null),rows=x.rows.filter(z=>z.spread===sp.spread&&z.date===r.date);
    const occ=this.#group(rows).map(g=>({session:g.rows[0].batch,time:g.rows[0].time,timeExact:g.rows[0].timeExact,...this.#metric(g.rows,true),positions:g.rows.map(z=>[z.position,z.card,z.orientation,z.score])}))
     .sort((a,b)=>String(a.time).localeCompare(String(b.time)));
    const scored=occ.filter(o=>o.index!==null),mean=scored.length?scored.reduce((a,o)=>a+o.index,0)/scored.length:null;
    const elig=sp.positions.filter(p=>p.score!==null&&p.score!==undefined&&p.adjusted!==false),sum=elig.reduce((a,p)=>a+p.score,0);
    const manualIndex=elig.length?50*sum/elig.length:null,latest=scored.at(-1);
    return {spread:sp.spread,manual:{eligible:elig.length,sum,index:manualIndex,positions:sp.positions.map(p=>[p.position,p.card,p.orientation,p.score??null])},
     automatedSameDay:{sessions:occ.length,meanIndex:mean,occurrences:occ},
     differenceFromMean:manualIndex!==null&&mean!==null?manualIndex-mean:null,
     positionChangesVsLatest:latest?sp.positions.map((p,i)=>({position:p.position,manual:p.score??null,latestAutomated:latest.positions[i]?.[3]??null})).filter(c=>c.manual!==c.latestAutomated):null,
     latestAutomatedSession:latest?.session??null};
   })};
 }
 #archiveRecords(path){
  const raw=this.repo.read(path);if(!raw)return null;
  const a=JSON.parse(raw),recs=a.completed?.body?.records??a.records??a.spreads??a.readings??a.sections?.map(x=>({spread:x.spread,positions:x.rows}))??null;
  if(!Array.isArray(recs))return null;
  const map=new Map();
  for(const sp of recs){
   if(sp.card!==undefined&&sp.position!==undefined){map.set(sp.spread+'#'+Number(sp.position),sp);continue}  // flat record layout
   for(const p of sp.positions??sp.cards??[])map.set(sp.spread+'#'+Number(p.position),p);
  }
  return {map,summary:a.completed?.body?.submission?.summary??a.summary??null};
 }
 #interp(archive,spread,r){
  const p=archive?.map.get(spread+'#'+r.position);
  if(!p)return {interpretation:null};
  const card=CANON(p.card??p.answer),ori=ORIENT[p.orientation]??p.orientation;
  if(card!==r.card||(ori&&ori!==r.orientation))return {interpretation:null,archiveCardMismatch:{archiveCard:card,archiveOrientation:ori}};
  return {questionOverview:p.questionOverview??null,shortMeaning:p.shortMeaning??null,interpretation:p.interpretation??p.meaning??null,alternatives:p.alternatives??p.alternative??null};
 }
 #group(rows){const m=new Map();for(const r of rows){const k=r.readingId+'|'+r.spread;if(!m.has(k))m.set(k,{spread:r.spread,family:r.family,readingId:r.readingId,rows:[]});m.get(k).rows.push(r)}return [...m.values()]}
 // Stored scores only. Missing eligible scores keep the index null (never zero).
 #metric(rows,adjusted=true){
  const sel=rows.filter(r=>r.eligible&&(!adjusted||r.adjusted)),known=sel.filter(r=>r.score!==null),sum=known.reduce((a,r)=>a+r.score,0);
  return {eligible:sel.length,scored:known.length,missing:sel.length-known.length,sum,index:sel.length&&known.length===sel.length?idx(sel.length,sum):null};
 }

 // ---- list --------------------------------------------------------------------------------
 list({from,to,scope='matt_primary',spread,limit=100,cursor=0}={}){
  const x=this.index(),fam=spread?SPREAD_FAMILY(spread):null,inRange=d=>(!from||d>=from)&&(!to||d<=to);
  let items;
  if(scope==='matt_primary')items=[...x.sessions.values()].filter(s=>s.dates.some(inRange)&&(!spread||s.spreads.some(v=>v===spread||SPREAD_FAMILY(v)===fam)))
   .map(s=>({id:s.id,scope:s.scope,...(x.flags.has(s.id)?{integrityFlags:x.flags.get(s.id).map(f=>f.id)}:{}),date:s.date,time:s.time,timePrecision:s.timePrecision,timeExact:s.timeExact,positions:s.rows.length,spreads:s.spreads,ledger:s.ledger,archivePath:s.archive,
    matrixVersions:[...new Set(s.rows.map(r=>r.matrixVersion))],adjusted:this.#metric(s.rows,true)}));
  else items=[...x.others.values()].filter(o=>o.scope===scope&&inRange(o.date)).map(o=>({id:o.id,scope:o.scope,date:o.date,path:o.path,transportId:o.registry?.id??null}));
  items.sort((a,b)=>String(a.time??a.date).localeCompare(String(b.time??b.date)));
  const start=Number(cursor)||0,page=items.slice(start,start+Math.min(500,limit));
  return {scope,total:items.length,items:page,nextCursor:start+page.length<items.length?start+page.length:null,archiveCommit:x.head};
 }

 // ---- spread history and spread-by-date ---------------------------------------------------
 spreadHistory({spread,from,to,view='adjusted',details=false,limit,cursor=0}={}){
  if(!spread)throw err(400,'spread required (family such as RS13, or an exact version such as RS13-v2)');
  const x=this.index(),fam=SPREAD_FAMILY(spread),exact=spread.toUpperCase()!==fam,adjusted=view!=='full';
  const sel=x.rows.filter(r=>(exact?r.spread===spread:r.family===fam)&&(!from||r.date>=from)&&(!to||r.date<=to));
  const occ=this.#group(sel).map(g=>{
   const s=x.sessions.get(g.rows[0].batch),archive=details&&s.archive?this.#archiveRecords(s.archive):null;
   return {session:s.id,readingId:g.readingId,date:g.rows[0].date,time:g.rows[0].time,timePrecision:g.rows[0].timePrecision,timeExact:g.rows[0].timeExact,
    spread:g.spread,family:g.family,matrixVersions:[...new Set(g.rows.map(r=>r.matrixVersion))],scoringStatus:[...new Set(g.rows.map(r=>r.status))],
    stored:this.#metric(g.rows,adjusted),archivePath:s.archive,...(x.flags.has(s.id)?{integrityFlags:x.flags.get(s.id).map(f=>f.id)}:{}),...(g.rows[0].scoringVersion?{scoringVersion:g.rows[0].scoringVersion}:{}),
    positions:details?g.rows.map(r=>({position:r.position,question:r.question,card:r.card,...(r.cardAsRecorded?{cardAsRecorded:r.cardAsRecorded}:{}),orientation:r.orientation,score:r.score,eligible:r.eligible,adjusted:r.adjusted,theme:r.theme,
     ...this.#interp(archive,g.spread,r)})):g.rows.map(r=>[r.position,r.card,r.orientation,r.score])};
  }).sort((a,b)=>String(a.time).localeCompare(String(b.time)));
  const versions=[...new Set(occ.map(o=>o.spread))];
  // Questions once per version (compact mode); flag occurrences whose positions do not form one full spread.
  const questions=Object.fromEntries(versions.map(v=>{const q=new Map();for(const r of sel)if(r.spread===v&&!q.has(r.position))q.set(r.position,{question:r.question,eligible:r.eligible,adjusted:r.adjusted,theme:r.theme});return [v,Object.fromEntries([...q].sort((a,b)=>a[0]-b[0]))]}));
  for(const o of occ){const n=Object.keys(questions[o.spread]).length,k=o.positions.length;if(k!==n)o.note=`Stored with ${k} of ${n} positions under this version label; recorded as found, not corrected.`}
  const start=Number(cursor)||0,size=Math.min(details?50:500,Number(limit)||(details?20:200)),page=occ.slice(start,start+size);
  return {spread,family:fam,view,versions,occurrences:occ.length,returned:page.length,nextCursor:start+page.length<occ.length?start+page.length:null,
   positionFormat:details?'objects with interpretations':'[position, card, orientation (U/R), stored score]',questions,
   versionNote:versions.length>1?'Multiple question versions: compare within a version. Cross-version position links are only proposals (see proposedEquivalence) and are not applied.':null,
   proposedEquivalence:this.proposedEquivalence(fam),items:page,archiveCommit:x.head};
 }
 spreadByDate({from,to,view='adjusted'}={}){
  const x=this.index(),adjusted=view!=='full',cells=new Map();
  for(const r of x.rows){
   if((from&&r.date<from)||(to&&r.date>to))continue;
   const k=r.date+'|'+r.spread;if(!cells.has(k))cells.set(k,{date:r.date,spread:r.spread,family:r.family,rows:[],sessions:new Set(),mv:new Set()});
   const c=cells.get(k);c.rows.push(r);c.sessions.add(r.batch);c.mv.add(r.matrixVersion);
  }
  const out=[...cells.values()].map(c=>({date:c.date,spread:c.spread,family:c.family,sessions:c.sessions.size,positions:c.rows.length,...this.#metric(c.rows,adjusted),matrixVersions:[...c.mv]}))
   .sort((a,b)=>a.date.localeCompare(b.date)||a.spread.localeCompare(b.spread));
  // Reconcile day totals with the stored tracking checkpoint (Matt-only, pooled).
  const days=[...new Set(out.map(c=>c.date))].map(d=>{
   const rs=x.rows.filter(r=>r.date===d),m=this.#metric(rs,true),cp=x.checkpoint.daily[d]??null;
   return {date:d,sessions:new Set(rs.map(r=>r.batch)).size,approximateTimeSessions:[...new Set(rs.filter(r=>!r.timeExact).map(r=>r.batch))].length,
    adjusted:m,tracking:cp?{rows:cp.rows,n:cp.n,sum:cp.sum,index:cp.index}:null,reconciles:cp?cp.n===m.eligible&&cp.sum===m.sum&&cp.rows===rs.length:null};
  });
  return {view,rule:'Index = 50 x sum of stored position scores / eligible positions, pooled across all sessions of the day (not an average of percentages). Missing scores keep the index null. Cells are per exact spread version.',
   cells:out,days,archiveCommit:x.head};
 }
 // Proposed (not approved) cross-version links from the historical question registry; display only.
 proposedEquivalence(fam){
  const review=JSON.parse(this.repo.read('corrections/2026-12-17/question-equivalence-review-v1.json')??'null');
  if(review)return {status:review.status,record:'corrections/2026-12-17/question-equivalence-review-v1.json',rows:review.rows.filter(r=>r.spread===fam)};
  const reg=JSON.parse(this.repo.read('definitions/question-registry-historical-v1.json')??'{"spreads":[]}');
  return reg.spreads.filter(s=>SPREAD_FAMILY(s.id)===fam).map(s=>({version:s.id,status:'proposed, not approved',registryStatus:reg.status,
   positions:s.positions.map(p=>({position:p.position,question:p.question,marking:p.context,proposedEquivalent:/equivalent/i.test(p.context??'')}))}));
 }

 // ---- card records (columnar) -------------------------------------------------------------
 cardRecords({from,to,scope='matt_primary',spread}={}){
  const x=this.index(),fam=spread?SPREAD_FAMILY(spread):null,exact=spread&&spread.toUpperCase()!==fam;
  const fields=['session','deck','date','time','timeExact','spread','position','card','cardAsRecorded','orientation','eligible','adjusted','score','ledger'];
  const data=[];
  if(scope==='matt_primary'){
   for(const r of x.rows){if((from&&r.date<from)||(to&&r.date>to))continue;if(spread&&(exact?r.spread!==spread:r.family!==fam))continue;
    data.push([r.batch,r.readingId,r.date,r.time,r.timeExact,r.spread,r.position,r.card,r.cardAsRecorded??r.card,r.orientation,r.eligible,r.adjusted,r.score,r.ledger])}
  }else for(const o of x.others.values()){
   if(o.scope!==scope||(from&&o.date<from)||(to&&o.date>to))continue;
   const a=JSON.parse(this.repo.read(o.path));
   for(const sp of a.spreads??a.records??[]){if(spread&&(exact?sp.spread!==spread:SPREAD_FAMILY(sp.spread)!==fam))continue;
    for(const p of sp.positions??[])data.push([o.id,sp.deckSession??sp.readingId??(o.id+'|'+sp.spread),o.date,a.timestamp??a.time??null,false,sp.spread,p.position,CANON(p.card),p.card,ORIENT[p.orientation]??p.orientation,null,null,p.score??null,'archive'])}
  }
  return {scope,fields,count:data.length,records:data,cardNameNote:'card = standard RWS name (approved standardization, corrections/2026-12-17/card-name-standardization-v1.json); cardAsRecorded = spelling in the original record.',randomization:'Each deck = one spread instance (field "deck"): drawn without replacement from a fresh 78-card RWS deck, orientations independent 50/50. Clarifier decks continue their parent deck.',archiveCommit:x.head};
 }

 // ---- Monte Carlo (on demand; nothing is written) -----------------------------------------
 // Null model, same as the archived audits: every deck is a fresh 78-card RWS deck, cards drawn
 // uniformly without replacement, orientations independent 50/50, decks independent. Conditioned on
 // the actual deck sizes in the selection. Reproducible from the returned seed and algorithm.
 monteCarlo({from,to,scope='matt_primary',spread,simulations=20000,seed=20261217}={}){
  if(scope==='clarifier')throw err(400,'Clarifier decks continue their parent deck, so they are not independent fresh decks; use card_records for descriptive counts.');
  const sims=Math.floor(Number(simulations)),sd=Math.floor(Number(seed))>>>0;
  if(!(sims>=100&&sims<=100000))throw err(400,'simulations must be 100..100000');
  const recs=this.cardRecords({from,to,scope,spread});
  const F=Object.fromEntries(recs.fields.map((f,i)=>[f,i])),decks=new Map();
  for(const r of recs.records){const k=r[F.deck];if(!decks.has(k))decks.set(k,[]);decks.get(k).push(r)}
  const index=new Map(DECK.map((c,i)=>[c,i])),sizes=[],excluded=[];
  const obs=new Float64Array(78);let obsRev=0,total=0;
  for(const [k,rs] of decks){
   const cards=rs.map(r=>r[F.card]);
   if(cards.some(c=>!index.has(c))||new Set(cards).size!==cards.length||cards.length>78){excluded.push({deck:k,reason:cards.some(c=>!index.has(c))?'unknown card name':'repeated card within one deck'});continue}
   sizes.push(cards.length);total+=cards.length;
   for(const r of rs){obs[index.get(r[F.card])]++;if(r[F.orientation]==='R')obsRev++}
  }
  if(!total)throw err(400,'No card records in this selection');
  if(total*sims>1.5e8)throw err(400,`Selection has ${total} cards; ${total}x${sims} draws exceeds the per-request limit (150 million). Narrow the date range or lower simulations.`);
  const suitOf=i=>i<22?0:1+Math.floor((i-22)/14),SUITS=['Major Arcana','Wands','Cups','Swords','Pentacles'];
  const exp=total/78,expSuit=[22,14,14,14,14].map(n=>total*n/78);
  const chi=(o,e)=>o.reduce((a,x,i)=>a+(x-e[i])**2/e[i],0),expArr=new Float64Array(78).fill(exp);
  const obsSuit=[0,0,0,0,0];obs.forEach((c,i)=>obsSuit[suitOf(i)]+=c);
  const obsChi=chi(obs,expArr),obsSuitChi=chi(obsSuit,expSuit),obsMax=Math.max(...obs),obsMajor=obsSuit[0];
  // Mulberry32 (same generator family as the archived baseline benchmark).
  let a=sd;const rnd=()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296};
  const deck=new Uint8Array(78),cnt=new Float64Array(78),exceed=new Float64Array(78),dev=obs.map(o=>Math.abs(o-exp)-1e-9);
  let geChi=0,geSuit=0,geMax=0,geRev=0,geMajor=0;const devRev=Math.abs(obsRev-total/2)-1e-9,devMajor=Math.abs(obsMajor-expSuit[0])-1e-9;
  for(let s=0;s<sims;s++){
   cnt.fill(0);let rev=0;
   for(const k of sizes){for(let i=0;i<78;i++)deck[i]=i;for(let i=0;i<k;i++){const j=i+Math.floor(rnd()*(78-i)),t=deck[i];deck[i]=deck[j];deck[j]=t;cnt[deck[i]]++;if(rnd()<0.5)rev++}}
   const su=[0,0,0,0,0];let c2=0,mx=0;
   for(let i=0;i<78;i++){const c=cnt[i];su[suitOf(i)]+=c;c2+=(c-exp)**2/exp;if(c>mx)mx=c;if(Math.abs(c-exp)>=dev[i])exceed[i]++}
   if(c2>=obsChi-1e-9)geChi++;if(chi(su,expSuit)>=obsSuitChi-1e-9)geSuit++;if(mx>=obsMax)geMax++;if(Math.abs(rev-total/2)>=devRev)geRev++;if(Math.abs(su[0]-expSuit[0])>=devMajor)geMajor++;
  }
  const p=x=>(x+1)/(sims+1);  // add-one Monte Carlo p-value
  const raw=[...obs].map((o,i)=>({card:DECK[i],observed:o,expected:+exp.toFixed(4),p:p(exceed[i])}));
  const order=raw.map((r,i)=>i).sort((i,j)=>raw[i].p-raw[j].p);let prev=1;
  for(let r=order.length-1;r>=0;r--){const i=order[r],v=Math.min(prev,raw[i].p*78/(r+1));raw[i].pBH=+v.toFixed(6);prev=v}
  raw.forEach(r=>{r.pBonferroni=+Math.min(1,r.p*78).toFixed(6);r.p=+r.p.toFixed(6)});
  const hist={};for(const k of sizes)hist[k]=(hist[k]??0)+1;
  return {experiment:{saved:false,note:'Not written anywhere. Ask to save it to analysis/monte-carlo/experiments/ if you want a record.',scope,from:from??null,to:to??null,spread:spread??null,archiveCommit:recs.archiveCommit},
   method:{prng:'Mulberry32 (32-bit state)',seed:sd,simulations:sims,algorithm:'Per deck: partial Fisher-Yates over a fresh 78-card RWS deck for k cards (one uniform draw per card); after each card, one uniform draw < 0.5 means reversed.',
    assumptions:['fresh independent 78-card deck per spread instance','uniform selection without replacement within a deck','independent 50/50 orientation','decks independent across spreads and sessions','conditioned on the actual deck sizes below'],
    pValues:'two-sided Monte Carlo p = (exceedances + 1) / (simulations + 1); per-card p-values also adjusted for 78 comparisons (Benjamini-Hochberg false discovery rate and Bonferroni)'},
   data:{decks:sizes.length,cards:total,deckSizes:hist,excludedDecks:excluded},
   tests:{cardFrequencies:{statistic:'chi-square over 78 cards',observed:+obsChi.toFixed(4),degreesOfFreedom:77,p:+p(geChi).toFixed(6)},
    suits:{observed:Object.fromEntries(SUITS.map((n,i)=>[n,obsSuit[i]])),expected:Object.fromEntries(SUITS.map((n,i)=>[n,+expSuit[i].toFixed(3)])),chiSquare:+obsSuitChi.toFixed(4),p:+p(geSuit).toFixed(6)},
    majorVsMinor:{major:obsMajor,minor:total-obsMajor,expectedMajor:+expSuit[0].toFixed(3),p:+p(geMajor).toFixed(6)},
    reversed:{observed:obsRev,expected:total/2,proportion:+(obsRev/total).toFixed(4),p:+p(geRev).toFixed(6)},
    mostRepeatedCard:{maxCount:obsMax,cards:raw.filter(r=>r.observed===obsMax).map(r=>r.card),p:+p(geMax).toFixed(6),meaning:'chance that some card would appear at least this often'}},
   perCard:raw,
   reading:'Descriptive counts are not evidence on their own. Use the adjusted per-card p-values (pBH, pBonferroni) when looking across all 78 cards; with many cards some small raw p-values are expected by chance.',
   historicalBaseline:'The archived analyses in analysis/monte-carlo are unchanged and are a separate benchmark; this is a new, separately conditioned simulation.'};
 }

 // ---- reconciliation ----------------------------------------------------------------------
 reconcile(){
  const x=this.index(),man=x.manifest,cp=x.checkpoint,rep={archiveCommit:x.head,problems:[...x.problems]};
  rep.ledger={v1Rows:x.rows.filter(r=>r.ledger==='v1').length,v2Rows:x.rows.filter(r=>r.ledger==='v2').length,manifestScoreCount:man.counts.score,checkpointRows:cp.total.rows};
  rep.ledger.consistent=rep.ledger.v1Rows+rep.ledger.v2Rows===man.counts.score&&man.counts.score===cp.total.rows;
  const byDate=new Map();for(const s of x.sessions.values()){const d=s.date;if(!byDate.has(d))byDate.set(d,[]);byDate.get(d).push(s)}
  rep.sessionsByDate=[...byDate].sort().map(([d,ss])=>({date:d,sessions:ss.length,positions:ss.reduce((n,s)=>n+s.rows.length,0)}));
  const all=this.#metric(x.rows,true);
  rep.trackingTotals={recomputedFromStoredRows:all,checkpoint:{n:cp.total.n,sum:cp.total.sum,index:cp.total.index},matches:all.eligible===cp.total.n&&all.sum===cp.total.sum};
  rep.daily=this.spreadByDate({}).days.map(d=>({date:d.date,sessions:d.sessions,rows:d.tracking?.rows,n:d.adjusted.eligible,sum:d.adjusted.sum,checkpointN:d.tracking?.n,checkpointSum:d.tracking?.sum,reconciles:d.reconciles}));
  // Every tracked session must point to a retrievable source.
  const src=[];
  for(const s of x.sessions.values()){
   const files=[...new Set(s.rows.map(r=>String(r.origin).split('#')[0].replace(/:\d+$/,'')))];
   const archiveOk=s.archive?this.repo.exists(s.archive)&&(!s.archiveBlob||blob(this.repo.read(s.archive))===s.archiveBlob):false;
   let cardCheck=null;
   if(archiveOk){const a=this.#archiveRecords(s.archive);if(a){let ok=0,bad=0,none=0;for(const r of s.rows){const p=a.map.get(r.spread+'#'+r.position);if(!p)none++;else if(CANON(p.card??p.answer)===r.card&&(ORIENT[p.orientation]??p.orientation)===r.orientation)ok++;else bad++}cardCheck={matched:ok,mismatched:bad,notFound:none}}}
   src.push({session:s.id,date:s.date,ledger:s.ledger,positions:s.rows.length,archive:s.archive,archiveExists:archiveOk,cardCheck,
    originFiles:files.slice(0,6),originFilesMissing:files.filter(f=>!this.repo.exists(f)&&!this.repo.exists('data/reading-ledger-v1/'+f)&&!this.repo.exists('data/master-v1/'+f)).slice(0,6)});
  }
  rep.sources={sessions:src.length,withArchive:src.filter(s=>s.archiveExists).length,
   archiveCardsMatchLedger:src.filter(s=>s.cardCheck&&s.cardCheck.mismatched===0&&s.cardCheck.notFound===0).length,
   archiveCardMismatches:src.filter(s=>s.cardCheck?.mismatched).map(s=>({session:s.session,...s.cardCheck})),
   archivePartial:src.filter(s=>s.cardCheck&&!s.cardCheck.mismatched&&s.cardCheck.notFound).map(s=>({session:s.session,...s.cardCheck})),
   ledgerOnly:src.filter(s=>!s.archiveExists).map(s=>({session:s.session,date:s.date,positions:s.positions,originFiles:s.originFiles,originFilesMissing:s.originFilesMissing}))};
  const tp={};for(const s of x.sessions.values()){tp[s.timePrecision]=(tp[s.timePrecision]??0)+1}
  rep.timePrecision={sessionsByLabel:tp,
   approximateSessions:[...x.sessions.values()].filter(s=>!s.timeExact).map(s=>({session:s.id,date:s.date,precision:s.timePrecision,note:s.timeNote??s.time}))};
  const versions={};for(const r of x.rows){(versions[r.family]??={})[r.spread]=(versions[r.family][r.spread]??0)+1}
  rep.spreadVersions=versions;
  rep.matrixVersions=Object.fromEntries([...new Set(x.rows.map(r=>String(r.matrixVersion)))].map(v=>[v,x.rows.filter(r=>String(r.matrixVersion)===v).length]));
  rep.scoringStatus=Object.fromEntries([...new Set(x.rows.map(r=>r.status))].map(v=>[v,x.rows.filter(r=>r.status===v).length]));
  const missing=x.rows.filter(r=>r.eligible&&r.score===null);rep.missingEligibleScores=missing.length;
  rep.withinDeckDuplicates=this.#group(x.rows).filter(g=>new Set(g.rows.map(r=>r.card)).size!==g.rows.length).map(g=>({session:g.rows[0].batch,deck:g.readingId,spread:g.spread}));
  const scopes={};for(const o of x.others.values())scopes[o.scope]=(scopes[o.scope]??0)+1;rep.otherArchives=scopes;
  rep.mirrors=[...x.others.values()].filter(o=>o.scope==='user_mirror').map(o=>{const a=JSON.parse(this.repo.read(o.path)),recs=a.records??[];
   return {id:o.id,path:o.path,date:o.date,time:a.time??null,subject:a.subject??null,dataset:a.dataset??null,spreads:recs.length,cards:recs.reduce((n,s)=>n+(s.positions??s.cards??[]).length,0),scored:!!a.scoring}});
  return rep;
 }
}
