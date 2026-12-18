// Interpretation quality gate. Rejects text that is plainly templated or generated rather than
// written for each position. It never judges meaning and never affects cards or scores; a
// rejected submission is simply returned for rewriting (no draw happens).
const words=s=>String(s??'').trim().split(/\s+/).filter(Boolean);
const norm=s=>String(s??'').toLowerCase().replace(/[“”"'‘’]/g,'').replace(/\s+/g,' ').trim();
const cardTokens=c=>{const n=norm(c).replace(/^the /,'');return n==='judgment'?['judgment','judgement']:[n]};
const strip=(text,p)=>{let t=norm(text);for(const x of [p.question,...cardTokens(p.card),...(p.originalCard?cardTokens(p.originalCard):[])].map(norm).filter(Boolean))t=t.split(x).join(' ');return t.replace(/\s+/g,' ').trim()};
const top=list=>{const m=new Map();for(const x of list)m.set(x,(m.get(x)??0)+1);let best=['',0];for(const e of m)if(e[1]>best[1])best=e;return best};

// Blocking rules target templating only. Length and card-naming are reported as notes, because your
// established readings are often concise and show the card in the grid rather than the sentence.
export const QUALITY_RULES={maxSameTextShare:0.25,maxSharedFrameShare:0.5};

// positions: [{question, card, originalCard?, shortMeaning, interpretation, alternatives}]
export function qualityCheck(positions){
 const n=positions.length,problems=[],notes=[];
 const empty=positions.filter(p=>!words(p.interpretation).length||!words(p.alternatives).length||!words(p.shortMeaning).length).length;
 if(empty)problems.push(`${empty} position(s) missing a short meaning, interpretation or alternatives`);
 if(n>=4){
  const [alt,altCount]=top(positions.map(p=>norm(p.alternatives)));
  if(altCount>Math.max(2,QUALITY_RULES.maxSameTextShare*n))problems.push(`the same alternatives text is used for ${altCount} of ${n} positions ("${alt.slice(0,60)}…"); alternatives must be specific to each position`);
  const [same,sameCount]=top(positions.map(p=>strip(p.interpretation,p)));
  if(sameCount>Math.max(2,QUALITY_RULES.maxSameTextShare*n))problems.push(`${sameCount} of ${n} interpretations are the same text apart from the question and card names ("${same.slice(0,60)}…")`);
  const bodies=positions.map(p=>words(strip(p.interpretation,p)));
  const [open,o]=top(bodies.map(b=>b.slice(0,5).join(' '))),[end,e]=top(bodies.map(b=>b.slice(-6).join(' ')));
  if(o>QUALITY_RULES.maxSharedFrameShare*n&&e>QUALITY_RULES.maxSharedFrameShare*n)
   problems.push(`${Math.min(o,e)} of ${n} interpretations share the same sentence frame (opening "${open}…", ending "…${end}"); write each position individually`);
 }
 const short=positions.filter(p=>words(p.interpretation).length<15).length;if(short)notes.push(`${short} interpretation(s) under 15 words`);
 const mention=positions.filter(p=>cardTokens(p.card).some(t=>norm(p.interpretation).includes(t))).length;if(mention<n)notes.push(`${n-mention} interpretation(s) do not name their card`);
 return {passed:!problems.length,problems,notes,rules:QUALITY_RULES};
}
export function requireQuality(positions){
 const q=qualityCheck(positions);
 if(!q.passed)throw Object.assign(new Error('Interpretation quality check failed: '+q.problems.join('; ')+'. Interpret each position from the card\'s actual meaning against its exact question (and, for clarifiers, together with the original card). No cards were drawn; fix the text and submit again.'),{status:400,quality:q});
 return q;
}
