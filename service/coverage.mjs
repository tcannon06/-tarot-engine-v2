// Bulk supplemental catalog and coverage: every catalog definition with its approval status and basis,
// how often and when it was last drawn (from archived readings), and any archived spread ids the
// catalog does not cover. Read-only; built once per archive head.
import * as cat from './catalog.mjs';

const STANDARD=new Set(['RS13','RS18','FS06','RTS06','BU06','HHS09','LOVE07','ACS12','ES10','CI08','RT10','RS07']);
const SKIP=/^(D2-|TRACK|MIRROR|BATCH|MANUAL|HAND)/;
const DATE=/readings\/(\d{4}-\d{2}-\d{2})\//;

// Spread ids drawn in one archived reading file.
function spreadsIn(path,raw){
 const out=new Set();
 if(path.endsWith('.json')){
  let d;try{d=JSON.parse(raw)}catch{return out}
  for(const s of d.registration?.spreads??[])if(s?.spread)out.add(s.spread);
  if(!out.size)for(const k of ['spreads','records'])for(const s of Array.isArray(d[k])?d[k]:[])if(typeof s?.spread==='string')out.add(s.spread);
 }else{
  const name=path.split('/').pop();
  for(const m of (name+'\n'+String(raw).split('\n').filter(l=>l.startsWith('#')).join('\n')).matchAll(/\b([A-Z]{2,7}\d{2,3})(?:-(?:v\d+|custom-v\d+|custom|trial-v\d+))?\b/g))out.add(m[0]);
 }
 return out;
}

export function coverage(repo,catalog){
 const all=catalog.spreads,byId=new Map(all.map(d=>[d.spread,d])),byCode=new Map();
 for(const d of all){const c=cat.codeOf(d.spread);if(!byCode.has(c))byCode.set(c,[]);byCode.get(c).push(d.spread)}
 const aliases=new Set([...(catalog.bundles??[]).flatMap(b=>[b.bundle,...b.aliases]),...(catalog.batchAliases??[]).map(b=>b.alias),...(catalog.freeQuestionSpreads??[]).map(f=>f.spread)].map(x=>cat.codeOf(x)));   // free-question types (YN01, SC01) need no spread entry
 const unresolvedKnown=new Set(Object.keys(catalog.knownUnresolved??{}).map(cat.codeOf));
 const usage=new Map(),unregistered=new Map();
 for(const p of repo.git(['ls-files','readings']).split('\n').filter(f=>/\.(json|md)$/.test(f))){
  const name=p.split('/').pop();if(SKIP.test(name)||/-CL\d|^CL\d|clarif/i.test(name))continue;
  const date=DATE.exec(p)?.[1]??null;
  for(const id of spreadsIn(p,repo.read(p))){
   const code=cat.codeOf(id);if(/^MIRROR-/.test(id)||STANDARD.has(code)||/^(TRACK|CL|D|MIRROR|SUP|SUPP|HOURS|TRIAL)\d/.test(code))continue;
   const key=byId.has(id)?id:(byCode.get(code)?.length===1?byCode.get(code)[0]:null);
   if(key){const u=usage.get(key)??{count:0,last:null,files:[]};u.count++;if(date&&(!u.last||date>u.last))u.last=date;if(u.files.length<5)u.files.push(p);usage.set(key,u)}
   else if(!byCode.has(code)&&!aliases.has(code)&&!unresolvedKnown.has(code)){const u=unregistered.get(id)??[];if(u.length<5)u.push(p);unregistered.set(id,u)}
  }
 }
 const spreads=all.map(d=>{const u=usage.get(d.spread);return {spread:d.spread,code:cat.codeOf(d.spread),title:d.title??null,cardCount:d.cardCount,
  approval:cat.status(catalog,d),basis:cat.approvalBasis(catalog,d),drawCount:u?.count??0,lastDrawn:u?.last??null,
  ...(d.supersedes?{supersedes:d.supersedes}:{}),...(all.some(y=>y.supersedes===d.spread)?{supersededBy:all.find(y=>y.supersedes===d.spread).spread}:{}),
  ...(d.dateSpecific&&!d.template&&d.bundle===undefined&&/^(Receptiveness|Initiation)-W\d/.test(d.spread)?{replacedBy:'COMM28'}:{})}}).sort((a,b)=>a.spread<b.spread?-1:1);
 const pendingButDrawn=spreads.filter(s=>s.basis==='missing_explicit_approval'&&s.drawCount>0).map(s=>s.spread);
 const counts={};for(const s of spreads)counts[s.basis]=(counts[s.basis]??0)+1;
 return {schema:'supplemental-coverage-v1',definitions:spreads.length,drawable:spreads.filter(s=>s.approval==='resolved').length,byBasis:counts,
  bundles:(catalog.bundles??[]).map(b=>({bundle:b.bundle,members:b.members,aliases:b.aliases})),batchAliases:(catalog.batchAliases??[]).map(b=>({alias:b.alias,components:b.components})),
  discrepancies:{unregisteredArchivedSpreads:[...unregistered].map(([id,files])=>({id,files})),
   drawnWithoutRecordedApproval:pendingButDrawn,knownUnresolved:catalog.knownUnresolved??{}},
  fields:['spread','code','title','cardCount','approval','basis','drawCount','lastDrawn','useInstead'],
  rows:spreads.map(s=>[s.spread,s.code,s.title,s.cardCount,s.approval,s.basis,s.drawCount,s.lastDrawn,s.supersededBy??s.replacedBy??null])};
}
