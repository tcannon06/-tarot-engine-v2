// Verbatim copies of assembleSupplementary() and questions() from tarot-log
// draw-v2/chat-protected-supplementary.mjs (helperBlob 4a190119...). Pure functions, no RNG or writes.
const check=(x,m)=>{if(!x)throw Error(m)};
const parse=f=>JSON.parse(f.content);
export function questions(rows){check(Array.isArray(rows)&&rows.length>0&&rows.length<=78&&rows.every((p,i)=>p.position===i+1&&typeof p.question==="string"&&p.question.trim()),"Exact ordered questions required");return rows.map(p=>({position:p.position,question:p.question}))}
export function assembleSupplementary({verified,interpretations,parentFile}){
 const {reg,receipt,proof}=verified,t=receipt.trace,clarifier=reg.mode==="clarifier";
 check(interpretations.summary?.trim()&&interpretations.spreads.length===reg.spreads.length,"Incomplete full interpretation");
 const parent=clarifier?parse(parentFile):null;if(clarifier)check(parent.id===reg.parent&&parentFile.sha===reg.parentBlob,"Parent archive mismatch");
 const spreads=reg.spreads.map((s,i)=>{
  const original=interpretations.spreads[i],sub=original.lines?{...original,positions:original.lines.map((v,j)=>({position:j+1,shortMeaning:v[0],interpretation:v[1],alternatives:v[2]}))}:original,row=t.results[i],p=clarifier?parent.completed.body.records[i]:null;
  check(sub.spread===s.spread&&sub.positions.length===s.positions.length&&sub.summary?.trim(),"Incomplete spread interpretation");
  if(clarifier)check(p.spread===s.spread&&p.readingId===s.parentReadingId&&p.deckSession===row.deckSession&&p.positions.length===s.positions.length,"Parent spread mismatch");
  return {spread:s.spread,readingId:reg.readingId+"-"+s.spread,deckSession:row.deckSession,...(clarifier?{parentReadingId:s.parentReadingId}:{}),summary:sub.summary,positions:s.positions.map((q,j)=>{
    const a=sub.positions[j],c=row.cards[j],o=p?.positions[j];check(a.position===q.position&&["shortMeaning","interpretation","alternatives"].every(k=>typeof a[k]==="string"&&a[k].trim()),"Incomplete position interpretation");
    if(clarifier)check(o.position===q.position&&o.question===q.question&&o.card!==c[1],"Parent question or card mismatch");
    return {position:q.position,question:q.question,questionOverview:o?.questionOverview??q.question,card:c[1],orientation:c[2],shortMeaning:a.shortMeaning,interpretation:a.interpretation,alternatives:a.alternatives,...(clarifier?{parentPosition:q.position,originalCard:o.card,originalOrientation:o.orientation}:{}),drawType:clarifier?"clarifier":"supplementary"};
   })};
 });
 return {schema:clarifier?"clarifier-batch-v1":"supplementary-batch-v1",id:reg.readingId,transportId:reg.id,...(clarifier?{parent:reg.parent}:{}),timestamp:t.start,drawType:clarifier?"clarifier":"supplementary",historicalLedgerEligible:false,registration:reg,receipt,verification:{...proof,externalProtectedVerification:true,...(clarifier?{originalArchiveBlob:parentFile.sha}:{})},spreads,summary:interpretations.summary,source:"Protected external capture and complete original interpretation"};
}
