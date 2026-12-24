// One completion schema for every reading type, stated explicitly in each draw response, and one
// validator that reports every problem at once and normalizes named fields into the line arrays the
// pinned assemblers expect. Validation never changes reading state; failed submissions can be
// resubmitted any number of times and the captured cards are never touched.

const BASE=['shortMeaning','interpretation','alternatives'];

// readingType + per-position fields + per-spread requirements, from the registration.
export function schemaFor(kind,reg){
 const yn=reg.spreads.some(s=>s.yesNo);
 const type=kind==='standard'?'standard':kind==='manual'?'manual':kind==='clarifier'?(reg.parentKind==='supplemental'?'supplemental_clarifier':'standard_clarifier'):yn?'yes_no':reg.spreads.some(s=>s.singleCard)?'single_card':'supplemental';
 const fields=type==='supplemental_clarifier'?[...BASE,'combinedInterpretation']:type==='yes_no'?[...BASE,'determination']:BASE;
 const labels=!!reg.bundle?.scoring;
 const spreads=reg.spreads.map(s=>({spread:s.spread,positions:s.positions.length,...(labels?{labels:'one whole number per position, -2 to 2'}:{})}));
 const ex=spreads[0];
 return {readingType:type,positionFields:fields,
  ...(type==='supplemental_clarifier'?{combinedInterpretation:'answers the position\'s question using the original card and the clarifier card together'}:{}),
  ...(type==='yes_no'?{determination:'one of: yes, no, inconclusive (symbolic reading of the card for this exact question)'}:{}),
  ...(type==='standard_clarifier'?{note:'Standard 11 clarifiers take exactly the three fields; there is no combinedInterpretation field (combined scores are calculated by the service).'}:{}),
  ...(labels?{labelScale:reg.bundle.scoring.scale}:{}),
  spreads,totalPositions:spreads.reduce((n,s)=>n+s.positions,0),
  shape:{summary:'overall interpretation (text)',spreads:'one entry per spread, in this order: {spread, summary, positions:[{position, '+fields.join(', ')+'}]'+(labels?', labels:[...]':'')+'}'},
  example:{summary:'…',spreads:[{spread:ex.spread,summary:'…',positions:[Object.fromEntries([['position',1],...fields.map(f=>[f,'…'])])],...(labels?{labels:[0]}:{})}]},
  alsoAccepted:'lines:[['+fields.join(', ')+'], …] (positional arrays) in place of positions'};
}

// Returns {body} normalized to {summary, spreads:[{spread, summary, lines, labels?}]}, or throws one
// 400 error listing every problem found.
export function normalize(schema,body){
 const errs=[],fields=schema.positionFields;
 if(!body||typeof body!=='object')throw rejected(['The body must be an object: '+JSON.stringify(schema.shape)],schema);
 if(typeof body.summary!=='string'||!body.summary.trim())errs.push('summary: required (overall interpretation text)');
 const subs=Array.isArray(body.spreads)?body.spreads:[];
 if(!Array.isArray(body.spreads))errs.push(`spreads: required, ${schema.spreads.length} entries`);
 else if(subs.length!==schema.spreads.length)errs.push(`spreads: expected ${schema.spreads.length} (${schema.spreads.map(s=>s.spread).join(', ')}), got ${subs.length}`);
 const out=schema.spreads.map((sd,i)=>{
  const x=subs[i]??{},tag=`spreads[${i}] (${sd.spread})`;
  if(subs[i]&&x.spread!==sd.spread)errs.push(`${tag}: spread must be "${sd.spread}", got "${x.spread}"`);
  if(typeof x.summary!=='string'||!x.summary.trim())errs.push(`${tag}: summary required`);
  const items=Array.isArray(x.positions)?x.positions:Array.isArray(x.lines)?x.lines:null;
  if(!items){errs.push(`${tag}: positions required (${sd.positions} entries)`);return null}
  if(items.length!==sd.positions)errs.push(`${tag}: expected ${sd.positions} positions, got ${items.length}`);
  const lines=items.map((p,j)=>{
   const at=`${tag} position ${j+1}`;
   let vals;
   if(Array.isArray(p)){
    vals=p;if(p.length!==fields.length)errs.push(`${at}: array must have ${fields.length} items [${fields.join(', ')}], got ${p.length}`);
   }else if(p&&typeof p==='object'){
    if(p.position!==undefined&&p.position!==j+1)errs.push(`${at}: position number is ${p.position}; positions must be in order 1..${sd.positions}`);
    const extra=Object.keys(p).filter(k=>k!=='position'&&!fields.includes(k));
    if(extra.length)errs.push(`${at}: unexpected field(s) ${extra.join(', ')} for a ${schema.readingType} reading (allowed: ${fields.join(', ')})`);
    vals=fields.map(f=>p[f]);
   }else{errs.push(`${at}: must be an object {${fields.join(', ')}}`);return null}
   fields.forEach((f,k)=>{if(typeof vals[k]!=='string'||!vals[k].trim())errs.push(`${at}: ${f} missing or empty`);else if(f==='determination'&&!['yes','no','inconclusive'].includes(vals[k].trim().toLowerCase()))errs.push(`${at}: determination must be yes, no or inconclusive`)});
   return vals.slice(0,fields.length);
  });
  let labels;
  if(sd.labels){labels=x.labels;
   if(!(Array.isArray(labels)&&labels.length===sd.positions&&labels.every(v=>Number.isInteger(v)&&v>=-2&&v<=2)))errs.push(`${tag}: labels must be ${sd.positions} whole numbers from -2 to 2`)}
  else if(x.labels!==undefined)errs.push(`${tag}: labels are only used for COMM28 spreads`);
  return {spread:sd.spread,summary:x.summary,lines,...(sd.labels?{labels}:{})};
 });
 if(errs.length)throw rejected(errs,schema);
 return {summary:body.summary,spreads:out};
}
function rejected(errs,schema){
 return Object.assign(new Error(`Interpretation rejected (${errs.length} problem${errs.length>1?'s':''}; nothing was changed, the cards are kept, fix all and resubmit):\n- `+errs.join('\n- ')),
  {status:400,details:{problems:errs,completionSchema:schema}});
}
