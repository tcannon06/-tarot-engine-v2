// Manual (physical, user-drawn) readings. No randomness: the user reports the cards. Recorded in the
// archive BEFORE interpretation, scored with the stored matrix, and kept in a separate "manual" scope,
// never in the computerized Matt-only tracking. Matches the existing PHYSICAL/HAND records.
import {DECK,metrics} from '../runtime.mjs';
import {require} from './core.mjs';
import {questionApprovalStatus} from './resolver.mjs';

export const CANON=c=>{const t=String(c??'').trim().replace(/^the /i,'');const m=DECK.find(d=>d.toLowerCase()===t.toLowerCase());return m??(t.toLowerCase()==='judgement'?'Judgment':null)};
const ORI={u:'U',upright:'U',r:'R',reversed:'R',rev:'R'};
const qkey=q=>JSON.stringify([q.question,q.target]);

// spreads: [{spread, cards:[{position, card, orientation}]}]; spread = exact version (RS13-v2), family (RS13) or approved supplemental id.
export function planManual({config,catalog,spreads}){
 require(Array.isArray(spreads)&&spreads.length>=1&&spreads.length<=15,'Give 1-15 spreads with their cards');
 const fams=new Map(config.spreads.map(s=>[s.spread.match(/^[A-Z]+\d+/)[0],s]));
 return spreads.map((x,i)=>{
  require(x&&typeof x.spread==='string'&&Array.isArray(x.cards),`Spread ${i+1}: spread id and cards required`);
  let def=config.spreads.find(s=>s.spread===x.spread)??fams.get(x.spread.toUpperCase()),kind='standard';
  if(!def){const d=catalog.spreads.find(s=>s.spread===x.spread);require(d,`Unknown spread ${x.spread}`);
   require(questionApprovalStatus(d)==='resolved',`Spread ${x.spread} has unapproved or unresolved questions`);
   def={spread:d.spread,positions:d.positions.map(p=>({position:p.position,question:p.question,eligible:false,adjusted:false}))};kind='supplemental'}
  require(x.cards.length===def.positions.length,`${def.spread} needs exactly ${def.positions.length} cards in position order (got ${x.cards.length})`);
  const seen=new Set();
  const positions=def.positions.map((q,j)=>{const c=x.cards[j];
   require(c&&(c.position===undefined||Number(c.position)===q.position),`${def.spread}: cards must be in position order (position ${q.position})`);
   const card=CANON(c.card),orientation=ORI[String(c.orientation??'').toLowerCase()];
   require(card,`${def.spread} position ${q.position}: "${c.card}" is not a Rider-Waite-Smith card name`);
   require(orientation,`${def.spread} position ${q.position}: orientation must be upright or reversed`);
   require(!seen.has(card),`${def.spread}: ${card} appears twice; one physical deck cannot produce the same card twice in a spread`);seen.add(card);
   return {position:q.position,question:q.question,card,orientation,...(String(c.card).trim()!==card?{cardAsReported:String(c.card).trim()}:{}),
    ...(kind==='standard'?{target:q.target,theme:q.theme??null,eligible:q.eligible,adjusted:q.adjusted}:{})};
  });
  return {spread:def.spread,kind,positions};
 });
}

// Stored-matrix scoring, identical lookup to the canonical runtime. Supplemental spreads are unscored.
export function scoreManual(config,planned){
 const rows=[],spreads=planned.map(s=>{
  if(s.kind!=='standard')return {...s,positions:s.positions.map(p=>({...p,score:null}))};
  return {...s,positions:s.positions.map(p=>{
   const q=config.spreads.find(d=>d.spread===s.spread).positions[p.position-1];
   const score=q.eligible?config.matrix[qkey(q)][2*DECK.indexOf(p.card)+(p.orientation==='R'?1:0)]:null;
   rows.push({spread:s.spread,position:p.position,questionKey:qkey(q),theme:q.theme??null,eligible:q.eligible,adjusted:q.adjusted,score});
   return {...p,score};
  })};
 });
 return {spreads,metrics:rows.length?{adjusted:metrics(rows),full:metrics(rows,false),matrixVersion:config.matrixVersion,productionApproved:config.productionApproved}:null};
}
