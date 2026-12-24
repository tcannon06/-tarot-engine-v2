// All YN01 single-card yes/no readings, historical (assistant-run Python, Dec 14) and service-drawn,
// in one list. Values are exactly as recorded; a determination is null where none was recorded.
// Never part of Standard 11 scores, averages or theme tracking.
import {blob} from './core.mjs';
const ORI={U:'Upright',R:'Reversed',Upright:'Upright',Reversed:'Reversed'};
export function yesNoHistory(repo,{from,to,question}={}){
 const out=[];
 for(const p of repo.git(['ls-files','readings']).split('\n').filter(f=>/\/YN01-[^/]+\.json$/.test(f))){
  const raw=repo.read(p),d=JSON.parse(raw);
  if(d.schema==='supplementary-batch-v1'){const x=d.spreads[0].positions[0];
   out.push({id:d.id,transportId:d.transportId,drawnAt:d.timestamp,drawnAtPrecision:'recorded',question:x.question,card:x.card,orientation:ORI[x.orientation]??x.orientation,
    determination:x.determination??null,interpretation:x.interpretation,alternatives:x.alternatives,summary:d.summary,
    verification:{kind:'service',status:d.verification?.status,receiptBlob:d.verification?.receiptBlob},path:p,blob:blob(raw)});continue}
  const x=d.positions?.[0]??d;
  const det=x.assessment??null;
  out.push({id:d.id,drawnAt:d.date+(d.time&&!/unknown/i.test(d.time)?'T'+d.time:''),drawnAtPrecision:/unknown/i.test(d.time??'')?'date_only ('+d.time+')':'recorded',
   question:x.question??d.question,card:x.card,orientation:ORI[x.orientation]??x.orientation,
   determination:det?(/^\s*yes/i.test(det)?'yes':/^\s*no\b/i.test(det)?'no':/inconclusive/i.test(det)?'inconclusive':null):null,determinationAsRecorded:det,
   interpretation:x.interpretation,summary:d.summary,verification:{kind:'legacy',note:d.verification??null,source:d.source??null,executionOutput:d.executionOutput??null},path:p,blob:blob(raw)});
 }
 const q=question?String(question).toLowerCase():null;
 const rows=out.filter(r=>(!from||String(r.drawnAt).slice(0,10)>=from)&&(!to||String(r.drawnAt).slice(0,10)<=to)&&(!q||String(r.question).toLowerCase().includes(q)))
  .sort((a,b)=>String(a.drawnAt)<String(b.drawnAt)?-1:1);
 return {schema:'yes-no-history-v1',separateFromStandard11:true,count:rows.length,
  byDetermination:rows.reduce((m,r)=>(m[r.determination??'not recorded']=(m[r.determination??'not recorded']??0)+1,m),{}),readings:rows,
  note:'Historical readings (Dec 14) were drawn in an assistant\'s own Python, before the protected service; their determination is taken only from an explicit recorded assessment, otherwise null.'};
}

// SC01 standalone single-card readings (service-drawn only). Exact question, card, orientation and
// interpretations as archived; no determination or score. Never part of Standard 11 tracking.
export function singleCardHistory(repo,{from,to,question}={}){
 const out=[];
 for(const p of repo.git(['ls-files','readings']).split('\n').filter(f=>/\/SC01-[^/]+\.json$/.test(f))){
  const raw=repo.read(p),d=JSON.parse(raw),x=d.spreads[0].positions[0];
  out.push({id:d.id,transportId:d.transportId,drawnAt:d.timestamp,question:x.question,card:x.card,orientation:ORI[x.orientation]??x.orientation,
   shortMeaning:x.shortMeaning,interpretation:x.interpretation,alternatives:x.alternatives,summary:d.summary,
   verification:{kind:'service',status:d.verification?.status,receiptBlob:d.verification?.receiptBlob},path:p,blob:blob(raw)});
 }
 const q=question?String(question).toLowerCase():null;
 const rows=out.filter(r=>(!from||String(r.drawnAt).slice(0,10)>=from)&&(!to||String(r.drawnAt).slice(0,10)<=to)&&(!q||String(r.question).toLowerCase().includes(q)))
  .sort((a,b)=>String(a.drawnAt)<String(b.drawnAt)?-1:1);
 return {schema:'single-card-history-v1',separateFromStandard11:true,count:rows.length,readings:rows,note:'Clarifiers of SC01 readings are listed under their own ids (reading mode).'};
}
