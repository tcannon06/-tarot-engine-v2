// Supplemental and clarifier planning for the service. No randomness, no network.
// Re-implements the pre-reservation checks of protected-archive-worker/supplementary_capture.py
// prepare()/require_question_approval() on top of the service's archive working copy, and
// accepts service (v5) parents and prior clarifiers alongside the earlier protected transports.
import {DECK} from '../runtime.mjs';
import {blob,sha,authorizationKey,require} from './core.mjs';
import {questionApprovalStatus,resolveSupplemental,applyApprovedDefinition,orderedQuestions} from './resolver.mjs';
import {questions} from './supplementary-assemble.mjs';

export const TRANSPORT='service-supplementary-v5';
export const CATALOG='definitions/supplemental-spread-index-v1.json';
export const LEGACY_INDEX='draw-v2/supplementary-legacy-deck-index-v1.json';
export const PINS={capture:'f7e467e32bbd88c5ff2ec44786566b0ae601e520',deck:'9abfa14814e32d034bd51e65fef9e67a24006935',
 resolver:'1b7de7294aaed55845864fd580e52c457c00d186',clarifierScore:'4e9d3fb5f170d759e293133e434f80b8e368a17b',
 legacyDeckIndex:'de84d54781c46947a8ea540545e4ff874a7a9be7'};
const SUPP_TRANSPORTS=new Set(['protected-supplementary-private-v1',TRANSPORT]);
const PRIMARY_TRANSPORTS=new Set(['protected-direct-private-v4','protected-issue-v3','service-direct-v5']);
const DONE=new Set(['completed','archived']);
const ARCHIVE_PATH=/^readings\/\d{4}-\d{2}-\d{2}\/[A-Za-z0-9_-]+\.json$/;

export {resolveSupplemental,questionApprovalStatus,applyApprovedDefinition,orderedQuestions};

export function readingName(kind,{spreads,id,date,cards}){
 const tag=id.slice(3,15),d=date.replaceAll('-','');
 if(kind==='clarifier')return `CL105-${d}-${tag}`;
 const base=spreads.length===1?spreads[0].replace(/-custom-v\d+$|-v\d+$|-\d{8}$/,''):String(cards);
 return spreads.length===1?`SUP-${base}-${d}-${tag}`:`SUP${base}-${d}-${tag}`;
}

// Supplemental: exact cataloged definitions with resolved question approval; fresh deck per spread.
export function planSupplemental({catalogRaw,spreadIds,readingId,approvalCheck=true}){
 const catalog=JSON.parse(catalogRaw);
 require(Array.isArray(spreadIds)&&spreadIds.length>0&&spreadIds.length<=30&&new Set(spreadIds).size===spreadIds.length,'Choose 1 to 30 distinct supplemental spreads');
 const defs=new Map();for(const d of catalog.spreads){require(!defs.has(d.spread),'Duplicate catalog definition '+d.spread);defs.set(d.spread,d)}
 const spreads=spreadIds.map(id=>{
  const d=defs.get(id);require(d,'Unknown supplemental spread '+id+'. Use find_supplemental to look it up.');
  const status=questionApprovalStatus(d);
  if(approvalCheck)require(status==='resolved',status==='approval_required'?`Spread ${id} has new or changed questions that need your explicit approval before any draw (approve_supplemental).`:`Spread ${id} needs its source version resolved before it can be drawn.`);
  const positions=questions(d.positions);require(positions.length===d.cardCount,'Definition count mismatch for '+id);
  return {spread:id,positions,definitionSource:d.source};
 });
 const expectedCards=spreads.reduce((n,s)=>n+s.positions.length,0);require(expectedCards<=500,'Batch exceeds 500 positions');
 return {catalogBlob:blob(catalogRaw),spreads,expectedCards,plan:spreads.map((s,i)=>({spread:s.spread,deckSession:readingId+'-D'+(i+1),positions:s.positions,remaining:[...DECK]}))};
}

// Clarifier: full 105-position clarification of a verified Standard 11 parent, drawn from the cards
// still remaining in each original deck after the parent and every earlier clarifier of that parent.
export function planClarifier({repo,registry,parentId,legacyIndexRaw,synthetic=false,qaPrefix}){
 require(/^D2-[0-9a-f]{32}$/.test(parentId??''),'Parent Standard 11 reading id required');
 const entries=Object.values(registry.requests).filter(e=>e.id===parentId);
 let parentPath,raw;
 if(synthetic){parentPath=qaPrefix(parentId)+'archive.json';raw=repo.read(parentPath);require(raw,'Synthetic parent archive not found')}
 else{
  require(entries.length===1&&DONE.has(entries[0].state)&&PRIMARY_TRANSPORTS.has(entries[0].transport),'Parent must be a completed, verified Standard 11 reading');
  parentPath=entries[0].archivePath??findArchive(repo,parentId);require(parentPath&&ARCHIVE_PATH.test(parentPath),'Parent archive not found');
  raw=repo.read(parentPath);require(raw&&blob(raw)===entries[0].archiveBlob,'Parent archive does not match its registered blob');
 }
 const parent=JSON.parse(raw),body=parent.completed.body;
 const verified=parent.externalVerification?.status==='external_verified'||parent.serviceVerification?.status==='service_verified';
 require(parent.id===parentId&&(synthetic?parent.kind==='synthetic-transport-replay':parent.historicalLedgerEligible===true&&verified),'Original parent must be verified');
 const original=body.records;
 require(original.length===11&&original.reduce((n,s)=>n+s.positions.length,0)===105,'Full Standard 11 parent only');
 const consumed=new Map(original.map(p=>[p.deckSession,new Set(p.positions.map(x=>x.card))]));
 require(consumed.size===11,'Repeated parent deck');
 const history=[];
 if(!synthetic){
  require(legacyIndexRaw&&blob(legacyIndexRaw)===PINS.legacyDeckIndex,'Legacy deck index changed');
  const old=JSON.parse(legacyIndexRaw).parents[parentId];
  if(old){require(old.state==='reconciled'&&old.archiveBlob===blob(raw),'Historical parent deck requires review');history.push(...old.receipts)}
 }
 for(const v of Object.values(registry.requests)){
  if(v.parent!==parentId)continue;
  require(DONE.has(v.state)&&SUPP_TRANSPORTS.has(v.transport)&&/^[0-9a-f]{40}$/.test(v.receiptBlob??''),'An earlier clarifier of this reading is unresolved');
  history.push({path:`draw-v2/supplementary-captures/${v.id}/receipt.json`,blob:v.receiptBlob,readingId:v.readingId});
 }
 if(synthetic)for(const r of qaClarifiers(repo,parentId,qaPrefix))history.push(r);
 require(new Set(history.map(h=>h.path)).size===history.length,'Duplicate prior receipt');
 for(const h of history){
  const pr=repo.read(h.path);require(pr&&blob(pr)===h.blob,'Prior clarifier receipt changed');
  const t=JSON.parse(pr).trace;
  require(t.id===h.readingId&&t.parent===parentId&&!t.failed&&t.results.length===11&&t.cardCount===105,'Invalid prior clarifier trace');
  original.forEach((p,i)=>{const row=t.results[i],used=consumed.get(p.deckSession),n=p.positions.length;
   require(row.spread===p.spread&&row.deckSession===p.deckSession&&row.cards.length===n,'Prior deck geometry mismatch');
   for(const [j,card,o] of row.cards){require(Number.isInteger(j)&&j>=1&&j<=n&&DECK.includes(card)&&['U','R'].includes(o)&&!used.has(card),'Prior deck overlap');used.add(card)}
   require(JSON.stringify(row.cards.map(a=>a[0]))===JSON.stringify([...Array(n)].map((_,k)=>k+1)),'Prior position mismatch');
  });
 }
 const spreads=original.map(p=>({spread:p.spread,parentReadingId:p.readingId,deckSession:p.deckSession,positions:questions(p.positions)}));
 const plan=original.map((p,i)=>{const remaining=DECK.filter(c=>!consumed.get(p.deckSession).has(c));
  require(remaining.length>=p.positions.length,`Not enough cards left in the ${p.spread} deck for another full clarifier`);
  return {spread:p.spread,deckSession:p.deckSession,positions:spreads[i].positions,remaining}});
 return {parent,parentRaw:raw,parentPath,spreads,plan,expectedCards:105};
}
function findArchive(repo,id){
 const d=repo.git(['ls-files','readings']).split('\n').filter(p=>p.endsWith('/'+id+'.json'));return d.length===1?d[0]:null;
}
function qaClarifiers(repo,parentId,qaPrefix){
 const out=[];for(const p of repo.git(['ls-files','qa/service-v5']).split('\n').filter(x=>x.endsWith('/receipt.json'))){
  const r=JSON.parse(repo.read(p));if(r.trace.parent===parentId)out.push({path:p,blob:blob(repo.read(p)),readingId:r.trace.id});
 }return out;
}

export function registration({id,readingId,mode,request,registeredAt,planned,parentId}){
 require(typeof request==='string'&&request.trim(),'Exact user request required');
 const base={id,authorizationKey:authorizationKey(id),readingId,mode,transport:TRANSPORT,historicalLedgerEligible:false,
  explicitUserRequest:request,registeredAt,pins:{captureBlob:PINS.capture,deckBlob:PINS.deck}};
 if(mode==='supplemental')return {...base,catalogBlob:planned.catalogBlob,spreads:planned.spreads,expectedCards:planned.expectedCards};
 return {...base,parent:parentId,parentPath:planned.parentPath,parentBlob:blob(planned.parentRaw),legacyDeckIndexBlob:PINS.legacyDeckIndex,spreads:planned.spreads,expectedCards:105};
}

// What the AI receives: exact questions bound to the drawn cards.
export function drawView(reg,receipt,parent){
 const t=receipt.trace;require(!t.failed&&t.cardCount===reg.expectedCards,'Capture is not a complete draw');
 return {id:reg.id,readingId:reg.readingId,kind:reg.mode,drawnAt:t.start,...(reg.parent?{parent:reg.parent}:{}),
  spreads:t.results.map((row,i)=>{const s=reg.spreads[i],op=parent?.completed.body.records[i];require(row.spread===s.spread,'Spread mismatch');
   return {spread:row.spread,...(s.spreadQuestion?{spreadQuestion:s.spreadQuestion}:{}),positions:row.cards.map(([j,card,o],k)=>{const q=s.positions[k];require(q.position===j,'Position mismatch');
    return {position:j,question:q.question,...(op?{questionOverview:op.positions[k].questionOverview??q.question,originalCard:op.positions[k].card,originalOrientation:op.positions[k].orientation==='R'?'Reversed':'Upright'}:{}),
     card,orientation:o==='R'?'Reversed':'Upright'}})}})};
}
