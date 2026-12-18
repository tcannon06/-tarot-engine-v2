// Clarifiers for completed supplemental readings of any size. One clarifier card per original
// position, drawn (by the pinned draw_trace, mode "clarifier") from the cards still remaining in
// that position's original deck after the original reading and every earlier clarifier of it.
// No randomness, no writes.
import {DECK} from '../runtime.mjs';
import {blob,require,authorizationKey} from './core.mjs';
import {questions} from './supplementary-assemble.mjs';

const SUPP_TRANSPORTS=new Set(['protected-supplementary-private-v1','service-supplementary-v5']);
const DONE=new Set(['completed','archived']);
const ARCHIVE_PATH=/^readings\/\d{4}-\d{2}-\d{2}\/[A-Za-z0-9_-]+\.json$/;
const receiptPath=id=>`draw-v2/supplementary-captures/${id}/receipt.json`;

// Which kind of parent? Returns the registry entry for a supplemental parent, else null.
export function supplementalParentEntry(registry,parentId){
 const hits=Object.values(registry.requests).filter(e=>(e.id===parentId||e.readingId===parentId)&&(e.mode==='supplemental'||(!e.mode&&!e.parent&&SUPP_TRANSPORTS.has(e.transport))));
 return hits.length===1?hits[0]:null;
}

function verifyParent(parent,raw){
 require(parent.schema==='supplementary-batch-v1'&&Array.isArray(parent.spreads)&&parent.spreads.length,'Parent must be a completed supplemental reading');
 const v=parent.verification;require(v&&['external_verified','service_verified'].includes(v.status),'Original supplemental reading must be verified');
 const t=parent.receipt?.trace;require(t&&!t.failed&&t.id===parent.id&&t.results.length===parent.spreads.length,'Parent capture incomplete');
 parent.spreads.forEach((s,i)=>{const row=t.results[i];
  require(row.spread===s.spread&&row.deckSession===s.deckSession&&row.cards.length===s.positions.length,'Parent spread/deck mismatch');
  s.positions.forEach((p,j)=>require(row.cards[j][1]===p.card&&row.cards[j][2]===p.orientation&&p.position===j+1,'Parent card mismatch'));
 });
 return {raw,parent};
}

export function plan({repo,registry,parentId,synthetic=false,syntheticParent,syntheticPriors=[]}){
 let entry,parentPath,raw;
 if(synthetic){({path:parentPath,raw}=syntheticParent??{});require(raw,'Synthetic parent archive not found');entry={id:JSON.parse(raw).transportId??JSON.parse(raw).registration.id}}
 else{
  entry=supplementalParentEntry(registry,parentId);require(entry,'Parent supplemental reading not found');
  require(DONE.has(entry.state)&&SUPP_TRANSPORTS.has(entry.transport)&&/^[0-9a-f]{40}$/.test(entry.receiptBlob??''),'Parent must be a completed, verified supplemental reading');
  parentPath=entry.archivePath??findArchive(repo,entry.readingId);require(parentPath&&ARCHIVE_PATH.test(parentPath),'Parent archive not found');
  raw=repo.read(parentPath);require(raw,'Parent archive missing');if(entry.archiveBlob)require(blob(raw)===entry.archiveBlob,'Parent archive does not match its registered blob');
  const rc=repo.read(receiptPath(entry.id));require(rc&&blob(rc)===entry.receiptBlob,'Parent receipt does not match the registry');
 }
 const {parent}=verifyParent(JSON.parse(raw),raw);
 if(!synthetic)require(parent.verification.receiptBlob===entry.receiptBlob&&parent.id===entry.readingId,'Parent archive is not the registered reading');
 const transportId=synthetic?entry.id:entry.id;
 const consumed=new Map(parent.spreads.map(s=>[s.deckSession,new Set(s.positions.map(p=>p.card))]));
 require(consumed.size===parent.spreads.length,'Repeated parent deck');
 const prior=synthetic?syntheticPriors:Object.values(registry.requests).filter(v=>v.parent===transportId&&v.mode==='clarifier').map(v=>{
  require(DONE.has(v.state)&&/^[0-9a-f]{40}$/.test(v.receiptBlob??''),'An earlier clarifier of this reading is unresolved');
  const pr=repo.read(receiptPath(v.id));require(pr&&blob(pr)===v.receiptBlob,'Prior clarifier receipt changed');return JSON.parse(pr).trace});
 for(const t of prior){
  require(t.parent===transportId&&!t.failed&&t.results.length===parent.spreads.length,'Invalid prior clarifier trace');
  parent.spreads.forEach((s,i)=>{const row=t.results[i],used=consumed.get(s.deckSession);
   require(row.spread===s.spread&&row.deckSession===s.deckSession&&row.cards.length===s.positions.length,'Prior deck geometry mismatch');
   for(const [,card] of row.cards){require(DECK.includes(card)&&!used.has(card),'Prior deck overlap');used.add(card)}});
 }
 const spreads=parent.spreads.map(s=>({spread:s.spread,parentReadingId:s.readingId,deckSession:s.deckSession,positions:questions(s.positions.map(p=>({position:p.position,question:p.question})))}));
 const planned=parent.spreads.map((s,i)=>{const remaining=DECK.filter(c=>!consumed.get(s.deckSession).has(c));
  require(remaining.length>=s.positions.length,`Not enough cards left in the ${s.spread} deck for another clarifier`);
  return {spread:s.spread,deckSession:s.deckSession,positions:spreads[i].positions,remaining}});
 return {parent,parentRaw:raw,parentPath,transportId,spreads,plan:planned,expectedCards:spreads.reduce((n,s)=>n+s.positions.length,0)};
}
function findArchive(repo,id){const d=repo.git(['ls-files','readings']).split('\n').filter(p=>p.endsWith('/'+id+'.json'));return d.length===1?d[0]:null}

export function readingName({parentReadingId,id,date,cards}){
 const base=(parentReadingId.match(/^SUPP?-?([A-Za-z0-9]+?)(?:-\d{8})?-/)?.[1])??'SUP';
 return `CL${cards}-${base}-${date.replaceAll('-','')}-${id.slice(3,15)}`;
}

export function registration({id,readingId,request,registeredAt,planned,transport,pins}){
 require(typeof request==='string'&&request.trim(),'Exact user request required');
 return {id,authorizationKey:authorizationKey(id),readingId,mode:'clarifier',parentKind:'supplemental',transport,historicalLedgerEligible:false,
  explicitUserRequest:request,registeredAt,pins,parent:planned.transportId,parentReadingId:planned.parent.id,parentPath:planned.parentPath,parentBlob:blob(planned.parentRaw),
  spreads:planned.spreads,expectedCards:planned.expectedCards};
}

export function drawView(reg,receipt,parent){
 const t=receipt.trace;require(!t.failed&&t.cardCount===reg.expectedCards,'Capture is not a complete draw');
 return {id:reg.id,readingId:reg.readingId,kind:'clarifier',parentKind:'supplemental',parent:reg.parentReadingId,drawnAt:t.start,
  spreads:t.results.map((row,i)=>{const s=reg.spreads[i],op=parent.spreads[i];require(row.spread===s.spread,'Spread mismatch');
   return {spread:row.spread,positions:row.cards.map(([j,card,o],k)=>{const q=s.positions[k],p=op.positions[k];require(q.position===j&&p.position===j,'Position mismatch');
    return {position:j,question:q.question,originalCard:p.card,originalOrientation:p.orientation==='R'?'Reversed':'Upright',card,orientation:o==='R'?'Reversed':'Upright'}})}})};
}

// Archive record: original card, clarifier card and a question-specific combined interpretation per position.
export function assemble({reg,receipt,proof,interpretations,parent}){
 const t=receipt.trace;
 require(interpretations.summary?.trim()&&interpretations.spreads.length===reg.spreads.length,'Incomplete full interpretation');
 require(parent.id===reg.parentReadingId,'Parent archive mismatch');
 const spreads=reg.spreads.map((s,i)=>{
  const sub=interpretations.spreads[i],row=t.results[i],p=parent.spreads[i];
  require(sub.spread===s.spread&&Array.isArray(sub.lines)&&sub.lines.length===s.positions.length&&sub.summary?.trim(),'Incomplete spread interpretation for '+s.spread);
  require(p.spread===s.spread&&p.deckSession===row.deckSession,'Parent spread mismatch');
  return {spread:s.spread,readingId:reg.readingId+'-'+s.spread,deckSession:row.deckSession,parentReadingId:s.parentReadingId,summary:sub.summary,positions:s.positions.map((q,j)=>{
   const [shortMeaning,interpretation,alternatives,combinedInterpretation]=sub.lines[j],c=row.cards[j],o=p.positions[j];
   require([shortMeaning,interpretation,alternatives,combinedInterpretation].every(x=>typeof x==='string'&&x.trim()),`Position ${j+1} of ${s.spread} needs [shortMeaning, interpretation, alternatives, combinedInterpretation]`);
   require(o.position===q.position&&o.question===q.question&&o.card!==c[1],'Parent question or card mismatch');
   return {position:q.position,question:q.question,originalCard:o.card,originalOrientation:o.orientation,card:c[1],orientation:c[2],
    shortMeaning,interpretation,alternatives,combinedInterpretation,parentPosition:q.position,drawType:'clarifier'};
  })};
 });
 return {schema:'supplemental-clarifier-batch-v1',id:reg.readingId,transportId:reg.id,parent:reg.parent,parentReadingId:reg.parentReadingId,timestamp:t.start,drawType:'clarifier',
  historicalLedgerEligible:false,registration:reg,receipt,verification:{...proof,serviceVerified:true,originalArchiveBlob:reg.parentBlob},spreads,summary:interpretations.summary,
  source:'Service capture (pinned supplementary selection, clarifier mode) and complete original interpretation'};
}
