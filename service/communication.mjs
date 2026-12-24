// Communication-timing history: migrated historical records (data/communication-history-v1, built by
// tools/comm_history_migration.py) plus service COMM28 readings archived after the migration.
// Read-only. Kept entirely separate from Standard 11 tracking. One call returns everything.
import {blob} from './core.mjs';

export const DIR='data/communication-history-v1';
const SERIES=['receptiveness','initiation'];

// Service COMM28 archives newer than the migration are added on the fly (same record shape).
// Same classifiers as tools/comm_history_migration.py (question wording decides the series when the spread name doesn't).
const REC=/receptiv|receiving (additional )?communication|hearing from me|receiv\w* my apology|perceive my apology/i,INI=/independently|initiat|reestablish|re-establish|reach out to me|contact me/i;
const seriesOfQuestion=q=>{const r=REC.test(q),i=INI.test(q);return r&&!i?'receptiveness':i&&!r?'initiation':null};
// Live files: SUP-COMM28 bundles, and COMM templates drawn on their own (SUP28-…, SUP-COMM08-…).
function liveRecords(repo,known){
 const out=[];
 for(const p of repo.git(['ls-files','readings']).split('\n').filter(f=>/\/SUP[^/]*\.json$/.test(f))){
  const id=p.split('/').pop().slice(0,-5);if(known.has(id))continue;
  const raw=repo.read(p),a=JSON.parse(raw);if(a.schema!=='supplementary-batch-v1')continue;
  for(const s of a.spreads)for(const x of s.positions){const m=/^(\d{4}-\d{2}-\d{2}) \| (.*)$/.exec(x.question);if(!m)continue;
   const series=/^Receptiveness/i.test(s.spread)?'receptiveness':/^Initiation/i.test(s.spread)?'initiation':seriesOfQuestion(m[2]);if(!series)continue;
   out.push({recordId:`LIVE-${id}:${series}:${m[1]}:1`,readingKey:'LIVE-'+id,readingId:id,series,targetDate:m[1],drawnAt:a.timestamp,drawnAtPrecision:'recorded',
    card:x.card,orientation:x.orientation,score:Number.isInteger(x.labelScore)?x.labelScore:null,scoreLabel:x.label??null,
    scoringMethod:Number.isInteger(x.labelScore)?'service-label-v1':'none',question:m[2],deckSession:s.deckSession,interpretation:x.interpretation??null,
    sources:[{path:p,blob:blob(raw)}]});}
 }
 return out;
}

export function communicationHistory(repo,{from,to,details=false}={}){
 const raw=repo.read(DIR+'/records.jsonl');if(!raw)throw Object.assign(new Error('Communication history has not been migrated yet'),{status:404});
 const audit=JSON.parse(repo.read(DIR+'/audit.json'));
 let recs=raw.toString().split('\n').filter(Boolean).map(l=>JSON.parse(l));
 const live=liveRecords(repo,new Set(recs.map(r=>r.readingId)));recs=recs.concat(live);
 const inRange=d=>(!from||d>=from)&&(!to||d<=to);
 const series={};
 for(const s of SERIES){
  const rs=recs.filter(r=>r.series===s&&inRange(r.targetDate));
  const draws=[...new Map(rs.map(r=>[r.readingKey,{readingKey:r.readingKey,readingId:r.readingId,drawnAt:r.drawnAt,drawnAtPrecision:r.drawnAtPrecision,
   scoringMethods:[...new Set(rs.filter(x=>x.readingKey===r.readingKey).map(x=>x.scoringMethod))]}])).values()].sort((a,b)=>String(a.drawnAt)<String(b.drawnAt)?-1:1);
  const col=new Map(draws.map((d,i)=>[d.readingKey,i])),dates=[...new Set(rs.map(r=>r.targetDate))].sort();
  const grid=dates.map(d=>{const cells=new Array(draws.length).fill(null);
   for(const r of rs)if(r.targetDate===d)cells[col.get(r.readingKey)]=details?[r.card,r.orientation,r.score,r.scoreLabel,r.interpretation]:[r.card,r.orientation,r.score,r.scoreLabel];
   const sc=cells.filter(c=>c&&Number.isInteger(c[2])).map(c=>c[2]);
   return {targetDate:d,cells,scored:sc.length,mean:sc.length?Math.round(sc.reduce((a,b)=>a+b,0)/sc.length*100)/100:null}});
  series[s]={draws,cellFormat:details?['card','orientation','score','scoreLabel','interpretation']:['card','orientation','score','scoreLabel'],rows:grid,
   positions:rs.length,scored:rs.filter(r=>r.score!==null).length,labelOnly:rs.filter(r=>r.score===null&&r.scoreLabel).length,missing:rs.filter(r=>r.score===null&&!r.scoreLabel).length};
 }
 return {schema:'communication-history-v1',separateFromStandard11:true,range:{from:from??null,to:to??null},
  coverage:audit.coverage,reconciliation:{filesScanned:audit.filesScanned,discovered:audit.discovered,imported:audit.imported,duplicates:audit.duplicates,
   incompleteReadings:audit.incomplete,positions:audit.positions,liveReadingsAfterMigration:[...new Set(live.map(r=>r.readingId))]},
  missingData:{scoreNull:recs.filter(r=>r.score===null).length,scoreAndLabelNull:recs.filter(r=>r.score===null&&!r.scoreLabel).length,approximateDrawTimes:audit.approximateDrawTimes},
  scoringMethods:{'provisional-integer':'integer -2..+2 recorded with the reading','qualitative-rating-integer':'qualitativeRating integer field','provisional-interpretive-rating':'rating integer field (provisional interpretive)',
   'qualitative-label':'label only (e.g. Low, Favorable); never converted to a number','service-label-v1':'COMM28 label chosen during interpretation (service)','heatmap-v1-provisional-display-mapping':'Dec 17 heatmap provisional mapping','none':'no score or label recorded (null)'},
  discrepancies:audit.discrepancies,executionOnly:audit.executionOnly,series,
  note:'Rows are target dates (ascending); columns are draws ordered by original draw time. Scores are exactly as originally recorded; labels are never converted to numbers; missing values are null.'};
}
