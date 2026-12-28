// Standard 11 clarification score index (read-only). Built only from scores already stored in the
// archive; nothing is rescored, recalculated or written back. Rebuilt incrementally per archive head
// (unchanged files are recognised by their git blob id), so it updates by itself after every
// clarification archive and can never hold duplicates (one row per clarification id).
//
// Sources, by stored schema:
//  - reports/supplementary/<CL id>-scores-v1.json   clarifier-score-delta-v1 (service and chat transports)
//  - readings/…/CL105-…json with an embedded "scoring" array   (legacy Dec 15 transport)
//  - audit/2026-12-09-scoring-v1/dec09-clarified-and-standalone-rescore-v1.json  (provisional Dec 9
//    clarified-session scores: different eligibility and manual scoring, reported as incompatible)
// CL105 readings with no stored score anywhere are listed as unscored; never given a value.
const SCORE_RE=/^reports\/supplementary\/(.+)-scores-v1\.json$/,CL_RE=/^readings\/[^/]+\/(CL105-[^/]+)\.json$/;
const AUDIT='audit/2026-12-09-scoring-v1/dec09-clarified-and-standalone-rescore-v1.json';
const REGISTRY='draw-v2/request-authorizations.json';
const num=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const triple=(o,map={original:'original',clarifier:'clarifier',combined:'combined'})=>o?{original:num(o[map.original]),clarifier:num(o[map.clarifier]),combined:num(o[map.combined])}:null;

export class ClarificationIndex{
 constructor(repo){this.repo=repo;this.head=null;this.cache=new Map();this.built=null}
 // files: Map path -> blob for the current head
 #files(){
  const m=new Map();
  for(const l of this.repo.git(['ls-files','-s','--','readings','reports/supplementary','audit/2026-12-09-scoring-v1',REGISTRY]).split('\n')){
   const t=l.indexOf('\t');if(t<0)continue;m.set(l.slice(t+1),l.split(' ')[1]);
  }
  return m;
 }
 // Parsed files are reduced to the few fields the index needs before caching (keeps memory small).
 #json(path,blob,pick=x=>x){const k=path+'@'+blob;if(!this.cache.has(k)){const raw=this.repo.read(path);this.cache.set(k,raw?pick(JSON.parse(raw)):null)}return this.cache.get(k)}
 build({rebuild=false}={}){
  const head=this.repo.head();
  if(!rebuild&&this.built&&this.head===head)return this.built;
  if(rebuild)this.cache.clear();
  const t0=performance.now(),files=this.#files();
  // Reading files by id (parents and clarifiers), with their blob ids.
  const byId=new Map();for(const [p,b] of files)if(p.startsWith('readings/')&&p.endsWith('.json')){const id=p.slice(p.lastIndexOf('/')+1,-5);if(!byId.has(id))byId.set(id,{path:p,blob:b})}
  const regByReading=new Map(files.has(REGISTRY)?this.#json(REGISTRY,files.get(REGISTRY),d=>Object.values(d.requests).filter(v=>v.readingId).map(v=>[v.readingId,{scoreBlob:v.scoreBlob??null}])):[]);
  const TS=d=>({timestamp:d?.timestamp??null,completed:{at:d?.completed?.at??null},end:d?.end??null,drawVerification:d?.verification?.status??d?.verification?.state??null});
  const parentInfo=pid=>{const f=byId.get(pid);if(!f)return {id:pid,at:null,path:null,blob:null};const d=this.#json(f.path,f.blob,TS);
   return {id:pid,at:d?.timestamp??d?.completed?.at??d?.end??null,path:f.path,blob:f.blob}};
  const rows=[],unscored=[],excluded=[];const seen=new Set();
  // 1. Current schema: clarifier-score-delta-v1 files.
  for(const [p,blob] of files){const m=SCORE_RE.exec(p);if(!m||!m[1].startsWith('CL'))continue;
   const s=this.#json(p,blob,d=>{const {rows,...rest}=d;return rest});if(s?.schema!=='clarifier-score-delta-v1')continue;
   const id=s.id??m[1],cf=byId.get(id),c=cf&&this.#json(cf.path,cf.blob,TS),parent=parentInfo(s.parent),reg=regByReading.get(id);
   const issues=[],checks={};
   checks.clarifierArchive=cf?(s.inputs?.clarifierBlob===cf.blob?'match':'mismatch'):'missing';
   checks.parentArchive=parent.blob?(s.inputs?.parentBlob===parent.blob?'match':'mismatch'):'missing';
   // Clarifiers drawn by Python in a conversation (not the protected service) have no request-list entry of their own.
   const conversationDraw=!!(c&&/visible_python|conversation/.test(c.drawVerification??''));
   checks.registryScoreBlob=reg?.scoreBlob?(reg.scoreBlob===blob?'match':'mismatch'):conversationDraw?'not_applicable (conversation draw)':'not_recorded';
   for(const [k,v] of Object.entries(checks))if(v!=='match'&&!/^not_applicable/.test(v))issues.push(k+': '+v);
   const a=s.adjusted,f=s.full,missing=[];
   for(const [k,v] of [['adjusted.total',a?.total],['full.total',f?.total]])if(!v)missing.push(k);
   if(s.counts?.missing)issues.push(s.counts.missing+' position score(s) missing in stored record');
   seen.add(id);
   rows.push({clarificationId:id,clarifiedAt:c?.timestamp??null,parentId:s.parent,parentAt:parent.at,
    sourceKind:'clarifier-score-delta-v1',drawVerification:conversationDraw?'conversation Python (not protected service)':'protected service',
    configuration:{configBlob:s.inputs?.configBlob??null,matrixVersion:s.inputs?.matrixVersion??null,matrixBlob:s.inputs?.matrixBlob??null,productionApproved:s.inputs?.productionApproved??null,weighting:s.weighting??null},
    eligible:{adjusted:a?.total?.n??null,full:f?.total?.n??null},
    adjusted:a?.total?{original:num(a.total.original),originalSum:num(a.total.originalSum),clarifier:num(a.total.clarifier),clarifierSum:num(a.total.clarifierSum),combined:num(a.total.combined)}:null,
    full:f?.total?{original:num(f.total.original),originalSum:num(f.total.originalSum),clarifier:num(f.total.clarifier),clarifierSum:num(f.total.clarifierSum),combined:num(f.total.combined)}:null,
    equalSpread:triple(a?.equalSpread),themeBalanced:triple(a?.themeBalanced),
    themes:a?.themes?Object.fromEntries(Object.entries(a.themes).map(([k,v])=>[k,{n:v.n,...triple(v)}])):null,
    source:{path:p,blob,clarifierPath:cf?.path??null,parentPath:parent.path},
    integrity:{status:issues.some(x=>/mismatch/.test(x))?'mismatch':issues.length?'incomplete':'verified',checks},
    missingFields:missing,issues});
  }
  // 2. Legacy embedded scoring (Dec 15 transport) and 3. CL105 readings without any stored score.
  for(const [p,blob] of files){const m=CL_RE.exec(p);if(!m||seen.has(m[1]))continue;
   const d=this.#json(p,blob,x=>({id:x.id,timestamp:x.timestamp,date:x.date,scope:x.scope,schema:x.schema,parentReadingId:x.parentReadingId,parent:x.parent?{readingId:x.parent.readingId,kind:x.parent.kind}:null,parentReading:x.parentReading,registration:{parentKind:x.registration?.parentKind},scoring:x.scoring,parentBlobs:x.parentBlobs,matrixVersion:x.matrixVersion,matrixBlob:x.matrixBlob,productionApproved:x.productionApproved,scoringMethod:x.scoringMethod})),id=d?.id??m[1];if(seen.has(id))continue;
   if(Array.isArray(d?.scoring)&&d.scoring.length){
    for(const [i,sc] of d.scoring.entries()){
     const pid=sc.parentBatch,parent=parentInfo(pid),rid=d.scoring.length>1?id+'#'+(i+1):id,issues=[];
     const pb=(d.parentBlobs??[])[i]??null;const check=parent.blob?(pb===parent.blob?'match':'mismatch'):'missing';if(check!=='match')issues.push('parentArchive: '+check);
     const v=x=>x?{original:num(x.primary),originalSum:num(x.p),clarifier:num(x.clarifier),clarifierSum:num(x.c),combined:num(x.combined)}:null;
     seen.add(rid);
     rows.push({clarificationId:rid,clarifiedAt:d.timestamp??null,parentId:pid,parentAt:parent.at,sourceKind:'embedded-scoring-legacy-v1',
      configuration:{configBlob:null,matrixVersion:d.matrixVersion??null,matrixBlob:d.matrixBlob??null,productionApproved:d.productionApproved??null,weighting:d.scoringMethod??null},
      eligible:{adjusted:sc.overall?.n??null,full:sc.full?.n??null},adjusted:v(sc.overall),full:v(sc.full),equalSpread:null,themeBalanced:null,
      themes:sc.themes?Object.fromEntries(Object.entries(sc.themes).map(([k,x])=>[k,{n:x.n,original:num(x.primary),clarifier:num(x.clarifier),combined:num(x.combined)}])):null,
      source:{path:p,blob,clarifierPath:p,parentPath:parent.path},
      integrity:{status:check==='mismatch'?'mismatch':check==='missing'?'incomplete':'verified',checks:{parentArchive:check,clarifierArchive:'self'}},
      missingFields:['equalSpread (not stored in this schema)','themeBalanced (not stored in this schema)','configBlob (not stored in this schema)'],issues});
    }
    continue;
   }
   const pid=d?.parentReadingId??d?.parent?.readingId??d?.parentReading??null,pk=d?.registration?.parentKind??d?.parent?.kind;
   if(pk==='supplemental'||d?.schema==='supplemental-clarifier-batch-v1')excluded.push({clarificationId:id,clarifiedAt:d?.timestamp??null,parentId:pid,path:p,reason:'Clarifier of a supplemental reading, not of a Standard 11 session; supplemental clarifiers are not scored'});
   else unscored.push({clarificationId:id,clarifiedAt:d?.timestamp??(d?.date&&d?.time?null:null),date:d?.date??null,parentId:pid,path:p,reason:d?.scope??'No stored clarification score in the archive'});
  }
  // 4. Dec 9 provisional clarified-session scores (different eligibility; manual scoring).
  if(files.has(AUDIT)){const au=this.#json(AUDIT,files.get(AUDIT),x=>({results:(x.results??[]).map(({sets,spread,...r})=>r)}));
   for(const r of au.results??[])if(/clarified/.test(r.type)){
    const ts=/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(r.source??'');
    rows.push({clarificationId:'DEC09-'+r.time.replace(':','')+'-'+(r.type.includes('partial')?'partial':'full'),clarifiedAt:ts?`${ts[1]}-${ts[2]}-${ts[3]}T${ts[4]}:${ts[5]}:${ts[6]}-08:00`:null,
     clarifiedTime:r.time,clarifiedDate:'2026-12-09',parentId:null,parentAt:null,sourceKind:'dec09-provisional-audit',
     configuration:{configBlob:null,matrixVersion:'dec09 provisional predominant-context (manual)',matrixBlob:null,productionApproved:false,weighting:'clarified session scored as one set; no separate original/clarifier scores'},
     eligible:{adjusted:r.n??null,full:null},adjusted:{original:null,originalSum:null,clarifier:null,clarifierSum:null,combined:num(r.index),combinedSum:num(r.sum)},
     full:null,equalSpread:null,themeBalanced:null,themes:null,source:{path:AUDIT,blob:files.get(AUDIT),record:r.source},
     integrity:{status:/not repository archive|archive missing/.test(r.source??'')?'source_not_archived':'provisional',checks:{}},
     missingFields:['original','clarifier','full','themes'],issues:['Incompatible historical configuration: eligibility n='+r.n+' (current n=83), provisional manual scoring']});
   }}
  // Multiple clarifications of the same parent.
  const perParent=new Map();for(const r of rows)if(r.parentId)perParent.set(r.parentId,(perParent.get(r.parentId)??0)+1);
  for(const r of rows){r.clarificationsOfParent=r.parentId?perParent.get(r.parentId):null;
   // Ranking-compatible: same eligibility as the current scoring (83 adjusted / 89 full) and all three stored adjusted scores present.
   r.comparable=r.eligible.adjusted===83&&r.adjusted?.original!=null&&r.adjusted?.clarifier!=null&&r.adjusted?.combined!=null;
   r.change=r.adjusted&&r.adjusted.original!=null&&r.adjusted.combined!=null?r.adjusted.combined-r.adjusted.original:null;
   r.clarifiedDate=r.clarifiedDate??(r.clarifiedAt?String(r.clarifiedAt).slice(0,10):null);}
  rows.sort((a,b)=>String(a.clarifiedAt??a.clarifiedDate)<String(b.clarifiedAt??b.clarifiedDate)?-1:1);
  const configs={};for(const r of rows){const k=r.configuration.matrixVersion+' | config '+(r.configuration.configBlob??'n/a');configs[k]=(configs[k]??0)+1}
  this.built={head,rows,unscored,excluded,configurations:configs,buildMs:Math.round(performance.now()-t0)};this.head=head;
  // Keep the parse cache to current blobs only.
  const live=new Set([...files].map(([p,b])=>p+'@'+b));for(const k of this.cache.keys())if(!live.has(k))this.cache.delete(k);
  return this.built;
 }
}

const SORTS={clarifiedAt:r=>r.clarifiedAt??r.clarifiedDate,original:r=>r.adjusted?.original,clarifier:r=>r.adjusted?.clarifier,combined:r=>r.adjusted?.combined,change:r=>r.change};
const compact=r=>({id:r.clarificationId,at:r.clarifiedAt??r.clarifiedDate,parent:r.parentId,original:r.adjusted?.original??null,clarifier:r.adjusted?.clarifier??null,combined:r.adjusted?.combined??null,change:r.change,comparable:r.comparable,integrity:r.integrity.status});
export function clarificationScores(index,q={}){
 const b=index.build({rebuild:q.rebuild===true});
 const inRange=r=>{const d=r.clarifiedDate;return (!q.from||(d&&d>=q.from))&&(!q.to||(d&&d<=q.to))};
 let rows=b.rows.filter(inRange);
 if(q.comparableOnly)rows=rows.filter(r=>r.comparable);
 const by=q.sort??'clarifiedAt';if(!SORTS[by])throw Object.assign(new Error('sort must be one of '+Object.keys(SORTS).join(', ')),{status:400});
 const dir=q.order==='desc'?-1:1,key=SORTS[by];
 rows=[...rows].sort((x,y)=>{const a=key(x),c=key(y);if(a==null&&c==null)return 0;if(a==null)return 1;if(c==null)return -1;return (a<c?-1:a>c?1:0)*dir});
 const total=rows.length,offset=Math.max(0,Number(q.offset)||0),limit=q.limit==null?total:Math.max(1,Math.min(500,Number(q.limit)));
 const detail=q.detail==='full';
 const out={schema:'clarification-score-index-v1',head:b.head,buildMs:b.buildMs,
  scale:'Adjusted (Matt-only, 83 eligible positions) stored session indices; full-view, equal-spread, theme-balanced and theme scores in detail "full". change = stored combined − stored original. Not part of primary tracking.',
  filters:{from:q.from??null,to:q.to??null,sort:by,order:q.order??'asc',comparableOnly:!!q.comparableOnly},
  total,offset,limit,rows:rows.slice(offset,offset+limit).map(detail?x=>x:compact)};
 if(q.aggregate==='daily'){const days={};
  for(const r of rows.filter(x=>x.comparable)){const d=r.clarifiedDate;(days[d]??=[]).push(r)}
  const avg=(a,f)=>a.length?a.reduce((s,r)=>s+f(r),0)/a.length:null;
  out.daily=Object.fromEntries(Object.entries(days).sort().map(([d,a])=>[d,{n:a.length,original:avg(a,r=>r.adjusted.original),clarifier:avg(a,r=>r.adjusted.clarifier),combined:avg(a,r=>r.adjusted.combined),change:avg(a,r=>r.change),
   lowestCombined:Math.min(...a.map(r=>r.adjusted.combined)),highestCombined:Math.max(...a.map(r=>r.adjusted.combined))}]));
  out.dailyNote='Plain averages of the stored session indices of ranking-compatible clarifications per Pacific date (reporting only; no scoring change).';}
 if(Array.isArray(q.rankings)&&q.rankings.length){
  const base=b.rows.filter(inRange).filter(r=>r.comparable);
  out.rankings=q.rankings.slice(0,8).map(k=>{const f=SORTS[k.by];if(!f||k.by==='clarifiedAt')throw Object.assign(new Error('ranking "by" must be original, clarifier, combined or change'),{status:400});
   const n=Math.max(1,Math.min(100,Number(k.n)||10)),d=k.order==='desc'||k.order==='highest'?-1:1;
   return {by:k.by,order:d===1?'lowest':'highest',n,rows:[...base].sort((x,y)=>(f(x)-f(y))*d).slice(0,n).map((r,i)=>({rank:i+1,...compact(r)}))}});
  out.rankingNote='Rankings include only ranking-compatible clarifications (current eligibility, all three stored adjusted scores present).';}
 out.reconciliation={indexed:b.rows.length,comparable:b.rows.filter(r=>r.comparable).length,
  integrity:b.rows.reduce((a,r)=>(a[r.integrity.status]=(a[r.integrity.status]??0)+1,a),{}),
  mismatches:b.rows.filter(r=>r.integrity.status==='mismatch').map(r=>({id:r.clarificationId,issues:r.issues})),
  incomplete:b.rows.filter(r=>r.integrity.status!=='verified'&&r.integrity.status!=='mismatch').map(r=>({id:r.clarificationId,status:r.integrity.status,issues:r.issues})),
  multipleClarificationsOfSameParent:Object.entries(b.rows.reduce((a,r)=>(r.parentId&&r.clarificationsOfParent>1&&(a[r.parentId]??=[]).push(r.clarificationId),a),{})).map(([parent,ids])=>({parent,clarifications:ids})),
  unscored:b.unscored,excludedNotStandard11:b.excluded,configurations:b.configurations,
  note:'Missing values are null, never zero. Nothing here is recalculated: every score is read from its stored archive record.'};
 return out;
}
