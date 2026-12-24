// Supplemental catalog layer on top of the pinned resolver (resolver.mjs is unchanged).
// Adds: dated templates (dates generated from the reading date), bundles (COMM28), recovered
// archive definitions that need one confirmation before reuse, and version families.
// No randomness, no writes.
import {DECK} from '../runtime.mjs';
import {blob,require} from './core.mjs';
import {questionApprovalStatus,resolveSupplemental,applyApprovedDefinition,orderedQuestions} from './resolver.mjs';
import {questions} from './supplementary-assemble.mjs';

const norm=s=>String(s).toLowerCase().replace(/[’']/g,'').replace(/[^a-z0-9]+/g,' ').trim();
const stripVersion=s=>s.replace(/-(custom-)?v\d+$|-archived-[a-z]$|-template-v\d+$|-\d{8}$/,'');
export function addDays(date,n){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
export const familyOf=d=>d.family??stripVersion(d.spread);
// Short code (e.g. FR04 for FR04-custom, SIL03 for SIL03-meeting-custom-v1, ACC06 for ACC06-reconstructed).
export const codeOf=s=>(/^[A-Za-z]+\d+/.exec(String(s))?.[0]??String(s)).toUpperCase();

export function bundleOf(catalog,id){
 const q=norm(id);return (catalog.bundles??[]).find(b=>norm(b.bundle)===q||norm(b.version)===q||b.aliases.some(a=>norm(a)===q))??null;
}
function bundleApproved(catalog,name){const b=(catalog.bundles??[]).find(x=>x.bundle===name);return !!(b&&b.approval?.kind==='user_decision'&&b.approval.decisions)}

// resolved | approval_required | confirmation_required | source_resolution_required
export function status(catalog,d){
 if(!d)return 'source_resolution_required';
 if(d.template)return d.source?.kind==='established_template'&&bundleApproved(catalog,d.bundle)&&typeof d.template.baseQuestion==='string'?'resolved':'approval_required';
 // Historical definitions recovered exactly from the archive: no new approval (user decision recorded in catalog.historicalPolicy).
 if(d.recovered&&!d.questionApprovalEvidence)return catalog.historicalPolicy?.active===true&&d.source?.kind==='recovered_from_archive'?'resolved':'confirmation_required';
 return questionApprovalStatus(d);
}

// Exact positions for a draw on `date` (Pacific YYYY-MM-DD). Templates get generated dates.
export function positionsFor(d,date){
 if(!d.template)return questions(d.positions);
 require(/^\d{4}-\d{2}-\d{2}$/.test(date??''),'Reading date required for a dated template');
 return d.template.dayOffsets.map((o,i)=>({position:i+1,question:d.template.format.replace('{date}',addDays(date,o)).replace('{question}',d.template.baseQuestion)}));
}

// Why a definition is (or is not) drawable, from the evidence it carries.
export function approvalBasis(catalog,d){
 const st=status(catalog,d);
 if(d.template)return st==='resolved'?'template_with_user_decision':'template_unapproved';
 if(d.questionApprovalEvidence?.kind==='explicit_user_question_approval')return 'explicit_user_question_approval';
 if(d.recovered)return st==='resolved'?'historical_recovered_exact':'historical_recovered_unconfirmed';
 if(st==='resolved')return 'legacy_baseline_definition';
 if(d.dateSpecific&&st==='source_resolution_required')return 'date_specific_historical';
 if(d.questionApproval==='pending_explicit_user_approval'||d.questionApproval==='not_obtained')return 'missing_explicit_approval';
 return st;
}

// Free-question spreads (YN01): the question is supplied with each draw, so no per-question approval.
export function freeQuestionOf(catalog,id){const q=norm(id);return (catalog.freeQuestionSpreads??[]).find(f=>norm(f.spread)===q||(f.aliases??[]).some(a=>norm(a)===q))??null}

// Expand requested ids: a bundle id/alias becomes its members (alone, in archived order).
export function expand(catalog,ids){
 require(Array.isArray(ids)&&ids.length>0&&ids.every(x=>typeof x==='string'),'List the supplemental spread ids to draw');
 const bundles=ids.map(x=>bundleOf(catalog,x)).filter(Boolean);
 if(!bundles.length)return {spreadIds:ids,bundle:null};
 require(ids.length===1,'Draw a bundle ('+bundles[0].bundle+') on its own');
 const b=bundles[0];
 return {spreadIds:[...b.members],bundle:{id:b.bundle,version:b.version,title:b.title,scoring:b.scoring??null}};
}

export function plan({catalogRaw,ids,readingId,date,question}){
 const catalog=JSON.parse(catalogRaw),{spreadIds,bundle}=expand(catalog,ids);
 require(spreadIds.length<=30&&new Set(spreadIds).size===spreadIds.length,'Choose 1 to 30 distinct supplemental spreads');
 const defs=new Map();for(const d of catalog.spreads){require(!defs.has(d.spread),'Duplicate catalog definition '+d.spread);defs.set(d.spread,d)}
 const spreads=spreadIds.map(id=>{
  const fq=question!==undefined&&freeQuestionOf(catalog,id);   // YN01 with a question = free-question draw; without one, the recovered fixed-question entry
  if(fq){const sc=fq.readingType==='single_card',what=sc?'A single-card draw':'A yes/no draw';
   require(typeof question==='string'&&question.trim().length>=3&&question.length<=500,what+' needs the exact question (3 to 500 characters)');
   require(spreadIds.length===1,what+' is drawn on its own');
   // SC01 keeps the question exactly as submitted; YN01 keeps its existing (trimmed) behaviour.
   return sc?{spread:fq.spread,positions:[{position:1,question}],definitionSource:fq.source,singleCard:true}
    :{spread:fq.spread,positions:[{position:1,question:question.trim()}],definitionSource:fq.source,yesNo:true};}
  const d=defs.get(id);require(d,'Unknown supplemental spread '+id+'. Use find_supplemental to look it up.');
  const st=status(catalog,d);
  require(st==='resolved',st==='confirmation_required'?`Spread ${id} was recovered from the archive. Show the user its exact questions once; after the user confirms them call approve_supplemental with those exact questions, then draw.`
   :st==='approval_required'?`Spread ${id} has new or changed questions that need your explicit approval before any draw (approve_supplemental).`:`Spread ${id} needs its source version resolved before it can be drawn.`);
  const positions=positionsFor(d,date);require(positions.length===d.cardCount,'Definition count mismatch for '+id);
  return {spread:id,positions,definitionSource:d.source,...(d.spreadQuestion?{spreadQuestion:d.spreadQuestion}:{}),...(d.template?{dates:{start:addDays(date,d.template.dayOffsets[0]),end:addDays(date,d.template.dayOffsets.at(-1))}}:{})};
 });
 const expectedCards=spreads.reduce((n,s)=>n+s.positions.length,0);require(expectedCards<=500,'Batch exceeds 500 positions');
 return {catalogBlob:blob(catalogRaw),spreads,bundle,expectedCards,
  plan:spreads.map((s,i)=>({spread:s.spread,deckSession:readingId+'-D'+(i+1),positions:s.positions,remaining:[...DECK]}))};
}

// Lookup by bundle, exact id, family (any version), pinned aliases, then title/question words.
export function find(catalog,query,date){
 require(typeof query==='string'&&query.trim(),'Supplemental query required');
 const q=norm(query),all=catalog.spreads;
 const view=d=>{const st=status(catalog,d),fam=familyOf(d),vers=all.filter(x=>familyOf(x)===fam);
  return {spread:d.spread,title:d.title??null,cardCount:d.cardCount,approval:st,...(d.spreadQuestion?{spreadQuestion:d.spreadQuestion}:{}),...(d.recovered?{historical:true}:{}),
   positions:d.template?positionsFor(d,date):Array.isArray(d.positions)?d.positions.map(p=>({position:p.position,question:p.question})):null,
   ...(d.template?{datedFrom:date,note:'Dates are generated from the reading date when drawn.'}:{}),
   ...(d.recovered?{recoveredFrom:d.source.readingIds?.length?d.source.readingIds:d.source.files.map(f=>f.path),uses:d.source.uses}:{}),
   ...(d.supersedes?{supersedes:d.supersedes}:{}),
   ...(vers.length>1?{versions:vers.map(x=>({spread:x.spread,approval:status(catalog,x),current:!all.some(y=>y.supersedes===x.spread)}))}:{})}};
 const fqs=catalog.freeQuestionSpreads??[],fqOf=id=>fqs.find(f=>f.spread===id)??null;
 const fq=freeQuestionOf(catalog,query)??(/\byes\s*\/?\s*no\b|\byn01\b/i.test(query)?fqOf('YN01'):/\bsingle[\s-]*card\b|\bone[\s-]*card\b|\bsc01\b/i.test(query)?fqOf('SC01'):null);
 if(fq){const tool=fq.readingType==='single_card'?'draw_single_card':'draw_yes_no';
  return {state:'resolved',freeQuestion:{spread:fq.spread,title:fq.title,cardCount:1,...(fq.determination?{determination:fq.determination}:{}),note:'Any question; no approval needed. Draw with '+tool+'.'},drawWith:{tool}};}
 const b=bundleOf(catalog,query)??(catalog.bundles??[]).find(b=>[b.bundle,...b.aliases].some(a=>(' '+q+' ').includes(' '+norm(a)+' ')));
 if(b){const members=b.members.map(id=>all.find(d=>d.spread===id));
  const st=members.every(d=>status(catalog,d)==='resolved')?'resolved':'approval_required';
  return {state:st,bundle:{id:b.bundle,version:b.version,title:b.title,cardCount:members.reduce((n,d)=>n+d.cardCount,0),scoring:b.scoring??null,
   spreads:members.map(view)},drawWith:{spreads:[b.bundle]}};}
 const one=d=>{const st=status(catalog,d);return {state:st,definition:view(d)}};
 const batch=(catalog.batchAliases??[]).find(x=>norm(x.alias)===q);
 if(batch)return {state:batch.components.length?'batch':'not_a_spread',batch:{alias:batch.alias,note:batch.note,components:batch.components.map(id=>all.find(d=>d.spread===id)).filter(Boolean).map(view)},
  ...(batch.components.length?{drawWith:{spreads:batch.components}}:{})};
 const exact=all.filter(d=>norm(d.spread)===q);if(exact.length===1)return one(exact[0]);
 const fam=all.filter(d=>norm(familyOf(d))===q||norm(stripVersion(d.spread))===q||(/^[a-z]+\d+$/.test(q)&&codeOf(d.spread).toLowerCase()===q));
 const current=fam.filter(d=>!all.some(y=>y.supersedes===d.spread));
 if(current.length===1)return one(current[0]);
 if(fam.length)return {state:'ambiguous',candidates:fam.map(view)};
 const r=resolveSupplemental(catalog,query);
 if(r.definition)return one(r.definition);
 if(r.candidates?.length)return {state:'ambiguous',candidates:r.candidates.map(s=>view(all.find(d=>d.spread===s)))};
 const words=q.split(' ').filter(w=>w.length>3);
 const hits=words.length?all.filter(d=>{const text=norm([d.title??'',...(Array.isArray(d.positions)?d.positions.map(p=>p.question):[d.template?.baseQuestion??''])].join(' '));return words.every(w=>text.includes(w))}):[];
 if(hits.length)return {state:hits.length===1?status(catalog,hits[0]):'ambiguous',...(hits.length===1?{definition:view(hits[0])}:{candidates:hits.slice(0,10).map(view)})};
 return {state:'archive_lookup_required',candidates:[],note:'No cataloged definition matches. Propose exact questions to the user and, only after the user explicitly approves them, call approve_supplemental.'};
}

// Approval / confirmation / new version. A changed definition always needs a new spread id.
export function approve(catalog,{spread,title,positions,proposalMessage,approvalMessage,approvedAt,supersedes,assumption,proposalId,catalogPath}){
 const q=orderedQuestions(positions),old=catalog.spreads.find(d=>d.spread===spread);
 let link={};
 if(supersedes){
  const prev=catalog.spreads.find(d=>d.spread===supersedes);require(prev,'Unknown spread to supersede: '+supersedes);
  require(!old,'A new version needs a new spread id (for example '+stripVersion(supersedes)+'-custom-v2)');
  require(!catalog.spreads.some(d=>d.supersedes===supersedes),supersedes+' already has a newer version');
  link={family:familyOf(prev),supersedes,previousVersionSource:{spread:prev.spread,cardCount:prev.cardCount}};
 }
 require(!old?.template,'Templates are fixed; create a new version instead');
 const proposal={...(old?structuredClone(old):{}),spread,cardCount:q.length,positions:q,...(title?{title}:{}),...(assumption?{assumption}:{}),...link,
  source:old?.source??{path:catalogPath,kind:'explicit_user_approved_new_definition',date:approvedAt.slice(0,10),request:proposalMessage.slice(0,500)}};
 delete proposal.questionApproval;delete proposal.questionApprovalEvidence;
 return applyApprovedDefinition(catalog,{proposal,approval:{kind:'explicit_user_question_approval',spread,positions:q,proposalMessage,approvalMessage,approvedAt,...(proposalId?{proposalId,proposalRecordedByService:true}:{})}});
}

// COMM28-style label heatmap: one row per date, receptiveness and initiation side by side.
const LABELS={'-2':'Very low','-1':'Low','0':'Mixed','1':'Favorable','2':'High'};
const avg=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length*100)/100:null;
export function heatmap(archive){
 const rows=new Map(),track=s=>/^Receptiveness/i.test(s)?'receptiveness':/^Initiation/i.test(s)?'initiation':null;
 for(const s of archive.spreads){const t=track(s.spread);if(!t)continue;
  for(const p of s.positions){const date=p.question.slice(0,10);if(!rows.has(date))rows.set(date,{date});rows.get(date)[t]={card:p.card,orientation:p.orientation,score:p.labelScore,label:p.label}}}
 const days=[...rows.values()].sort((a,b)=>a.date<b.date?-1:1).map(r=>({...r,combined:(r.receptiveness?.score??0)+(r.initiation?.score??0)}));
 const sum=(a,k)=>a.reduce((n,r)=>n+(r[k]?.score??0),0);
 const weeks=[days.slice(0,7),days.slice(7,14)].filter(w=>w.length).map((w,i)=>({week:i+1,from:w[0].date,to:w.at(-1).date,
  receptivenessAverage:avg(w.map(r=>r.receptiveness?.score).filter(Number.isInteger)),initiationAverage:avg(w.map(r=>r.initiation?.score).filter(Number.isInteger)),combinedAverage:avg(w.map(r=>r.combined))}));
 return {schema:'communication-timing-qualitative-display-v2',id:archive.id,scale:LABELS,days,weeks,
  totals:{receptiveness:sum(days,'receptiveness'),initiation:sum(days,'initiation'),combined:days.reduce((n,r)=>n+r.combined,0)},
  averages:{receptiveness:avg(days.map(r=>r.receptiveness?.score).filter(Number.isInteger)),initiation:avg(days.map(r=>r.initiation?.score).filter(Number.isInteger)),combined:avg(days.map(r=>r.combined))},
  note:'Labels were chosen per card during interpretation (qualitative, not matrix scores). Combined = receptiveness + initiation for that date. Never added to primary tracking.'};
}
const CELL={'-2':'🟥','-1':'🟧','0':'🟨','1':'🟩','2':'💚'};
export function heatmapMarkdown(h){
 const c=x=>x?`${CELL[x.score]} ${x.card}${x.orientation==='R'?' (R)':''} ${x.score>0?'+':''}${x.score}`:'';
 return ['| Date | Receptiveness | Initiation | Combined |','|---|---|---|---|',
  ...h.days.map(r=>`| ${r.date} | ${c(r.receptiveness)} | ${c(r.initiation)} | ${r.combined>0?'+':''}${r.combined} |`),'',
  ...h.weeks.map(w=>`Week ${w.week} (${w.from} to ${w.to}) averages: receptiveness ${w.receptivenessAverage}, initiation ${w.initiationAverage}, combined ${w.combinedAverage}`),
  `14-day totals: receptiveness ${h.totals.receptiveness}, initiation ${h.totals.initiation}, combined ${h.totals.combined}`,
  'Key: 🟥 −2 Very low · 🟧 −1 Low · 🟨 0 Mixed · 🟩 +1 Favorable · 💚 +2 High'].join('\n');
}
