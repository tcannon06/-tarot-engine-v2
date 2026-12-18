// Produce exact canonical full submission from one compact model interpretation pass. No RNG, scoring or writes.
export function buildCompactSubmission({trace,registration,overviews,summary,sections}){
 const req=(ok,m)=>{if(!ok)throw Error(m)},results=trace.results;
 req(trace.cardCount===105&&!trace.failed&&trace.id===registration.id&&results.length===11&&registration.spreads.length===11&&overviews.spreads.length===11&&overviews.definitionBlob===registration.definitionBlob&&Array.isArray(sections)&&sections.length===11&&typeof summary==="string"&&summary.trim(),"Invalid batch identity or coverage");
 const seen=new Set(),decks=new Set();
 const spreads=results.map((r,i)=>{const d=registration.spreads[i],o=overviews.spreads[i],s=sections[i];
 req(!seen.has(r.spread)&&!decks.has(r.deckSession)&&r.spread===d.spread&&r.spread===o.spread&&r.spread===s.spread&&r.cards.length===d.positions.length&&r.cards.length===o.positions.length&&Array.isArray(s.lines)&&s.lines.length===r.cards.length&&new Set(r.cards.map(c=>c[0])).size===r.cards.length&&typeof s.summary==="string"&&s.summary.trim(),"Invalid spread "+r.spread);seen.add(r.spread);decks.add(r.deckSession);
 return {spread:r.spread,summary:s.summary,positions:r.cards.map(([card,orientation],j)=>{const q=d.positions[j],v=o.positions[j],row=s.lines[j];req(q.position===j+1&&v.position===q.position&&v.question===q.question&&typeof v.questionOverview==="string"&&v.questionOverview.trim()&&typeof card==="string"&&["U","R"].includes(orientation)&&Array.isArray(row)&&row.length===3&&row.every(x=>typeof x==="string"&&x.trim()),"Invalid position "+r.spread+":"+j);return {position:q.position,question:q.question,questionOverview:v.questionOverview,card,orientation,shortMeaning:row[0],interpretation:row[1],alternatives:row[2]}})};
 });
 req(spreads.reduce((n,s)=>n+s.positions.length,0)===105,"Position count");return {summary,spreads};
}

export function compactReadingInput({trace,registration,overviews}){
 if(trace.id!==registration.id||trace.results.length!==11||overviews.definitionBlob!==registration.definitionBlob)throw Error("Input mismatch");
 return trace.results.map((s,i)=>{const r=registration.spreads[i],o=overviews.spreads[i];if(s.spread!==r.spread||s.spread!==o.spread||s.cards.length!==r.positions.length||s.cards.length!==o.positions.length)throw Error("Spread mismatch");return {spread:s.spread,positions:s.cards.map(([card,orientation],j)=>{const q=r.positions[j],v=o.positions[j];if(q.position!==v.position||q.question!==v.question)throw Error("Question mismatch");return [q.position,q.question,card,orientation]})}});
}
