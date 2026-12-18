// Deterministic supplementary score delta; no RNG or primary writes.
export function scoreClarifierDelta({parent,clarifier,config,parentBlob,clarifierBlob,configBlob}){
 const require=(ok,msg)=>{if(!ok)throw Error(msg)};
 const hex=/^[0-9a-f]{40}$/;
 require([parentBlob,clarifierBlob,configBlob].every(x=>hex.test(x??"")),"Missing input blob identity");
 require(parent.id===clarifier.parent&&clarifier.verification.originalArchiveBlob===parentBlob&&clarifier.drawType==="clarifier"&&clarifier.historicalLedgerEligible===false,"Parent binding mismatch");
 require(parent.registration.matrixBlob===config.provenance.matrixBlob&&parent.registration.definitionBlob===config.provenance.definitionBlob&&parent.receipt.metrics.matrixVersion===config.matrixVersion,"Original scoring version mismatch");
 const deck=[..."Fool,Magician,High Priestess,Empress,Emperor,Hierophant,Lovers,Chariot,Strength,Hermit,Wheel of Fortune,Justice,Hanged Man,Death,Temperance,Devil,Tower,Star,Moon,Sun,Judgment,World".split(","),...["Wands","Cups","Swords","Pentacles"].flatMap(s=>"Ace Two Three Four Five Six Seven Eight Nine Ten Page Knight Queen King".split(" ").map(r=>r+" of "+s))];
 const indices=new Map(deck.map((c,i)=>[c,i])),valid=x=>Number.isInteger(x)&&x>=-2&&x<=2;
 const originalRecords=parent.completed.body.records,trace=clarifier.receipt.trace;
 require(trace.id===clarifier.id&&trace.parent===parent.id&&trace.cardCount===105&&originalRecords.length===11&&config.spreads.length===11&&clarifier.spreads.length===11&&trace.results.length===11,"Incomplete clarifier batch");
 let originalReads=0,clarifierLookups=0;const rows=[];
 for(let i=0;i<config.spreads.length;i++){
  const d=config.spreads[i],p=originalRecords[i],c=clarifier.spreads[i],t=trace.results[i];
  require([p.spread,c.spread,t.spread].every(x=>x===d.spread)&&c.deckSession===p.deckSession&&t.deckSession===p.deckSession&&c.parentReadingId===p.readingId,"Spread/deck mismatch");
  require([p.positions.length,c.positions.length,t.cards.length].every(x=>x===d.positions.length),"Position count mismatch");
  const used=new Set(p.positions.map(x=>x.card));require(used.size===p.positions.length,"Original deck duplicates");
  for(let j=0;j<d.positions.length;j++){
   const q=d.positions[j],o=p.positions[j],v=c.positions[j],a=t.cards[j];
   require(q.position===o.position&&q.position===v.position&&v.parentPosition===q.position&&q.question===o.question&&q.question===v.question&&q.eligible===o.eligible&&q.adjusted===o.adjusted&&q.target===o.target&&q.theme===o.theme&&o.card===v.originalCard&&o.orientation===v.originalOrientation,"Question/parent mismatch");
   require(a[0]===q.position&&a[1]===v.card&&a[2]===v.orientation&&indices.has(v.card)&&["U","R"].includes(v.orientation)&&!used.has(v.card),"Invalid clarifier/duplicate");
   used.add(v.card);
   if(!q.eligible){require(o.score===null&&!q.adjusted,"Invalid excluded score");continue;}
   require(valid(o.score),"Stored original score unavailable; no automatic rescore");
   originalReads++;
   const m=config.matrix[JSON.stringify([q.question,q.target])];
   require(Array.isArray(m)&&m.length===156,"Missing contextual matrix");
   const score=m[2*indices.get(v.card)+(v.orientation==="R"?1:0)];clarifierLookups++;
   require(valid(score),"Missing clarifier score");
   rows.push({spread:d.spread,position:q.position,theme:q.theme,adjusted:q.adjusted,originalScore:o.score,clarifierScore:score,combinedScore:(o.score+score)/2});
  }
 }
 const summarize=r=>{const n=r.length,o=r.reduce((s,x)=>s+x.originalScore,0),c=r.reduce((s,x)=>s+x.clarifierScore,0);return {n,originalSum:o,clarifierSum:c,original:50*o/n,clarifier:50*c/n,combined:25*(o+c)/n}};
 const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-10;
 function aggregate(r,key){
  const total=summarize(r),spreads=Object.fromEntries(config.spreads.map(s=>[s.spread,summarize(r.filter(x=>x.spread===s.spread))])),themes=Object.fromEntries([...new Set(r.map(x=>x.theme))].map(t=>[t,summarize(r.filter(x=>x.theme===t))]));
  const avg=(group,k)=>Object.values(group).reduce((s,x)=>s+x[k],0)/Object.keys(group).length;
  const fields=["original","clarifier","combined"];
  const equalSpread=Object.fromEntries(fields.map(k=>[k,avg(spreads,k)])),themeBalanced=Object.fromEntries(fields.map(k=>[k,avg(themes,k)]));
  const old=parent.receipt.metrics[key];
  require(old.eligible===total.n&&old.known===total.n&&old.missing===0&&old.sum===total.originalSum&&near(old.index,total.original)&&near(old.equalSpreadWeighted,equalSpread.original)&&near(old.themeBalanced,themeBalanced.original),"Archived aggregate mismatch");
  for(const [group,oldGroup] of [[spreads,old.spreads],[themes,old.themes]])for(const [k,v] of Object.entries(group)){const x=oldGroup[k];require(x?.eligible===v.n&&x.known===v.n&&x.missing===0&&x.sum===v.originalSum&&near(x.index,v.original),"Archived subgroup mismatch");}
  return {total,spreads,themes,equalSpread,themeBalanced};
 }
 const adjusted=aggregate(rows.filter(x=>x.adjusted),"adjusted"),full=aggregate(rows,"full");
 require(adjusted.total.n===83&&full.total.n===89&&originalReads===89&&clarifierLookups===89,"Unexpected scoring coverage");
 return {schema:"clarifier-score-delta-v1",id:clarifier.id,parent:parent.id,historicalLedgerEligible:false,inputs:{parentBlob,clarifierBlob,configBlob,matrixBlob:config.provenance.matrixBlob,matrixVersion:config.matrixVersion,productionApproved:config.productionApproved},weighting:"Equal original/clarifier within each eligible position; existing full and Matt-only views",counts:{originalStoredScoresReused:originalReads,originalMatrixLookups:0,clarifierMatrixLookups:clarifierLookups,missing:0},adjusted,full,rows};
}
