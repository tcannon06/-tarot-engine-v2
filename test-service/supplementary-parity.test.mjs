// Private parity for supplemental and clarifier readings already archived by the protected route:
// the service planner must reproduce each recorded deck (remainingBefore, card membership, deck
// sessions), the copied assembler must rebuild each archive's spreads exactly, and the copied
// clarifier scorer must reproduce each stored score file. Skipped unless TAROT_LOG_ROOT is set.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {isDeepStrictEqual} from 'node:util';
import {planSupplemental,planClarifier,LEGACY_INDEX,CATALOG} from '../service/supplementary.mjs';
import * as cat from '../service/catalog.mjs';
import * as supclar from '../service/supclar.mjs';
import {assembleSupplementary} from '../service/supplementary-assemble.mjs';
import {scoreClarifierDelta} from '../service/clarifier-score.mjs';
import {blob} from '../service/core.mjs';

const root=process.env.TAROT_LOG_ROOT;
const repo={read:p=>existsSync(join(root,p))?readFileSync(join(root,p)):null,git:a=>execFileSync('git',['-C',root,...a],{maxBuffer:1<<28}).toString()};
// Speed: (1) every historical catalog version is looked up once (by blob id) instead of searching git
// history for each reading; (2) receipt start times are read once; (3) readings that already passed with
// exactly the same service code and the same stored files are not replayed again (cache in
// ~/.cache/tarot-parity-v1.json). Any change to the replay code or to a reading's files re-checks it.
// TAROT_PARITY_FULL=1 replays everything.
const HERE=new URL('.',import.meta.url).pathname;
const CODE=createHash('sha256').update(['../service/supplementary.mjs','../service/catalog.mjs','../service/supclar.mjs','../service/supplementary-assemble.mjs','../service/clarifier-score.mjs','../service/core.mjs','supplementary-parity.test.mjs'].map(f=>readFileSync(join(HERE,f))).join('\0')).digest('hex');
const CACHE=join(homedir(),'.cache','tarot-parity-v1.json');
test('historical supplemental and clarifier readings replay',{skip:!root&&'private archive clone not configured'},()=>{
 const registry=JSON.parse(repo.read('draw-v2/request-authorizations.json'));
 const dir=join(root,'draw-v2/supplementary-captures');let n=0,clar=0,scored=0,skipped=0;
 const commits=execFileSync('git',['-C',root,'log','--format=%H','--',CATALOG],{maxBuffer:1<<28}).toString().split('\n').filter(Boolean);
 const blobOf=new Map();for(const l of execFileSync('git',['-C',root,'cat-file','--batch-check'],{input:commits.map(c=>c+':'+CATALOG).join('\n')+'\n',maxBuffer:1<<28}).toString().split('\n'))if(l)blobOf.set(l.split(' ')[0],true);
 const catalogs=new Map();const catalogFor=b=>{if(!catalogs.has(b))catalogs.set(b,blobOf.has(b)?execFileSync('git',['-C',root,'cat-file','blob',b],{maxBuffer:1<<28}):Buffer.alloc(0));return catalogs.get(b)};
 const starts=new Map();const startOf=id=>{if(!starts.has(id))starts.set(id,JSON.parse(repo.read(`draw-v2/supplementary-captures/${id}/receipt.json`)??'{"trace":{"start":"9999"}}').trace.start);return starts.get(id)};
 let cache={code:null,passed:{}};try{cache=JSON.parse(readFileSync(CACHE,'utf8'))}catch{}
 if(cache.code!==CODE||process.env.TAROT_PARITY_FULL==='1')cache={code:CODE,passed:{}};
 const files=new Map(execFileSync('git',['-C',root,'ls-files','-s','--','draw-v2/supplementary-captures','readings','reports/supplementary'],{maxBuffer:1<<28}).toString().split('\n').filter(Boolean).map(l=>[l.slice(l.indexOf('\t')+1),l.split(' ')[1]]));
 const fp=(id,entry,reg)=>[`draw-v2/supplementary-captures/${id}/registration.json`,`draw-v2/supplementary-captures/${id}/receipt.json`,entry?.archivePath,reg.parentPath,reg.mode==='clarifier'?`reports/supplementary/${reg.readingId}-scores-v1.json`:null,JSON.stringify(entry??null)].map(p=>p&&(files.get(p)??p)).join('|');
 for(const id of readdirSync(dir))try{
  const reg=JSON.parse(repo.read(`draw-v2/supplementary-captures/${id}/registration.json`)),receipt=JSON.parse(repo.read(`draw-v2/supplementary-captures/${id}/receipt.json`)),t=receipt.trace;
  const entry0=Object.values(registry.requests).find(v=>v.id===id),key=createHash('sha256').update(fp(id,entry0,reg)).digest('hex');
  if(cache.passed[id]===key){skipped++;continue}
  if(reg.mode==='supplemental'){
   // Catalog as registered (its blob is pinned in the registration).
   const catalogRaw=catalogFor(reg.catalogBlob);
   if(catalogRaw.length){
    const yn=reg.spreads[0]?.yesNo||reg.spreads[0]?.singleCard,p=yn?cat.plan({catalogRaw,ids:[reg.spreads[0].spread],readingId:reg.readingId,date:reg.registeredAt.slice(0,10),question:reg.spreads[0].positions[0].question}):reg.bundle?cat.plan({catalogRaw,ids:[reg.bundle.id],readingId:reg.readingId,date:reg.registeredAt.slice(0,10)})
     :reg.spreads.some(x=>x.dates)?cat.plan({catalogRaw,ids:reg.spreads.map(x=>x.spread),readingId:reg.readingId,date:reg.registeredAt.slice(0,10)})   // dated templates drawn on their own
     :planSupplemental({catalogRaw,spreadIds:reg.spreads.map(s=>s.spread),readingId:reg.readingId,approvalCheck:false});  // historical registrations predate the approval gate
    assert.deepEqual(p.spreads,reg.spreads,id+' registered spreads');
    p.plan.forEach((s,i)=>{assert.equal(t.results[i].deckSession,s.deckSession);assert.equal(t.results[i].remainingBefore,s.remaining.length);assert.ok(t.results[i].cards.every(c=>s.remaining.includes(c[1])))});
   }
  }else{
   const earlier=Object.fromEntries(Object.entries(registry.requests).filter(([,v])=>v.id!==id&&!(v.parent===reg.parent&&startOf(v.id)>t.start)));
   const p=reg.parentKind==='supplemental'?supclar.plan({repo,registry:{requests:earlier},parentId:reg.parentReadingId})
    :planClarifier({repo,registry:{requests:earlier},parentId:reg.parent,legacyIndexRaw:repo.read(LEGACY_INDEX)});
   assert.deepEqual(p.spreads,reg.spreads,id+' clarifier spreads');
   p.plan.forEach((s,i)=>{assert.equal(t.results[i].deckSession,s.deckSession);assert.equal(t.results[i].remainingBefore,s.remaining.length,id+' remaining '+s.spread);assert.ok(t.results[i].cards.every(c=>s.remaining.includes(c[1])),id+' card outside remaining deck')});
   clar++;
  }
  // Rebuild the archive from registration, receipt and the archived interpretations.
  const entry=Object.values(registry.requests).find(v=>v.id===id);
  if(!entry?.archivePath||entry.proceduralExceptionPath){cache.passed[id]=key;continue}  // hand-recorded exception archives are not assembler output
  const arch=JSON.parse(repo.read(entry.archivePath));
  if(reg.parentKind==='supplemental'){
   const sp={summary:arch.summary,spreads:arch.spreads.map(s=>({spread:s.spread,summary:s.summary,lines:s.positions.map(x=>[x.shortMeaning,x.interpretation,x.alternatives,x.combinedInterpretation])}))};
   const proof=Object.fromEntries(Object.entries(arch.verification).filter(([k])=>!['serviceVerified','originalArchiveBlob'].includes(k)));
   const rebuilt=supclar.assemble({reg,receipt,proof,interpretations:sp,parent:JSON.parse(repo.read(reg.parentPath))});
   assert.ok(isDeepStrictEqual(rebuilt,arch),id+' supplemental clarifier archive');n++;cache.passed[id]=key;continue;
  }
  const interpretations={summary:arch.summary,spreads:arch.spreads.map(s=>({spread:s.spread,summary:s.summary,lines:s.positions.map(x=>[x.shortMeaning,x.interpretation,x.alternatives])}))};
  const proof=Object.fromEntries(Object.entries(arch.verification).filter(([k])=>!['externalProtectedVerification','originalArchiveBlob'].includes(k)));
  const parentFile=reg.parent?{content:repo.read(reg.parentPath).toString(),sha:reg.parentBlob}:null;
  const rebuilt=assembleSupplementary({verified:{reg,receipt,proof},interpretations,parentFile});
  if(reg.spreads[0]?.yesNo){const a=arch.spreads[0].positions[0];assert.ok(['yes','no','inconclusive'].includes(a.determination),id+' determination');rebuilt.readingType='yes_no';rebuilt.spreads[0].positions[0].determination=a.determination;rebuilt.determination=a.determination}
  if(reg.bundle){rebuilt.spreads.forEach((s,i)=>s.positions.forEach((x,j)=>{const a=arch.spreads[i].positions[j];assert.ok(Number.isInteger(a.labelScore)&&a.label===reg.bundle.scoring.scale[String(a.labelScore)],id+' label');x.labelScore=a.labelScore;x.label=a.label}))}
  if(entry.transport==='service-supplementary-v5'){rebuilt.verification.externalProtectedVerification=false;rebuilt.verification.serviceVerified=true;rebuilt.source='Service capture (pinned supplementary selection) and complete original interpretation'}
  for(const k of ['schema','id','transportId','timestamp','drawType','registration','receipt','verification','spreads','summary'])assert.ok(isDeepStrictEqual(rebuilt[k],arch[k]),id+' '+k);
  if(reg.mode==='clarifier'&&entry.scoreBlob){
   const scorePath=`reports/supplementary/${reg.readingId}-scores-v1.json`,stored=JSON.parse(repo.read(scorePath));
   const config=repo.read('draw-v2/engine/production/config/TRACK105-v1.json');
   const s=scoreClarifierDelta({parent:JSON.parse(parentFile.content),clarifier:arch,config:JSON.parse(config),parentBlob:reg.parentBlob,clarifierBlob:entry.archiveBlob,configBlob:blob(config)});
   assert.ok(isDeepStrictEqual(s,stored),id+' clarifier scores');scored++;
  }
  n++;cache.passed[id]=key;
 }catch(err){err.message=id+': '+err.message;throw err}
 mkdirSync(join(homedir(),'.cache'),{recursive:true});writeFileSync(CACHE,JSON.stringify(cache));
 console.log('supplementary archives rebuilt:',n,'clarifier plans:',clar,'clarifier scores reproduced:',scored,'unchanged and already verified:',skipped);
 assert.ok(skipped>0||(n>=4&&clar>=1&&scored>=1));
});
