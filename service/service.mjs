// Reading service: owns all deterministic orchestration that the chat AI used to perform.
// The AI makes two calls per reading: draw() and complete(). Everything else here is server-side.
//
// Draw safeguards (unchanged in substance from the v4 protected direct capture):
//  * registration, reservation and registry entry are committed to the private archive BEFORE RNG;
//  * the pinned Python runner executes once per ID (local exclusive marker + receipt file);
//  * the exact receipt is committed to the private archive BEFORE it is returned to the AI;
//  * only one reading may be outstanding across all transports; an incomplete reading is returned
//    again instead of drawing a new one; an interrupted draw blocks further draws (never redraw).
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import * as e from '../runtime.mjs';
import * as core from './core.mjs';
import {ArchiveRepo} from './archive-git.mjs';
import * as sup from './supplementary.mjs';
import * as cat from './catalog.mjs';
import * as supclar from './supclar.mjs';
import * as csc from './csc.mjs';
import {communicationHistory} from './communication.mjs';
import {coverage} from './coverage.mjs';
import * as interp from './interp.mjs';
import * as exp from './experiments.mjs';
import {yesNoHistory,singleCardHistory} from './yesno.mjs';
import {ClarificationIndex,clarificationScores} from './clarindex.mjs';
import {loadBounds,scoreBounds,simPercentile} from './scorebounds.mjs';
import {createHash} from 'node:crypto';
import {assembleSupplementary} from './supplementary-assemble.mjs';
import {scoreClarifierDelta} from './clarifier-score.mjs';
import {History} from './history.mjs';
import {requireQuality} from './quality.mjs';
import * as manual from './manual.mjs';

const HERE=dirname(fileURLToPath(import.meta.url));
const REGISTRY='draw-v2/request-authorizations.json';
const CONFIG='draw-v2/engine/production/config/TRACK105-v1.json';
const OVERVIEWS='draw-v2/question-overviews.json';
const TERMINAL=new Set(['completed','archived','invalidated_unrecoverable']);
const pretty=x=>Buffer.from(JSON.stringify(x,null,2)+'\n','utf8');
const fail=(status,message)=>Object.assign(new Error(message),{status});
const pacificDate=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));

export class ReadingService{
 constructor({dataDir,remote,branch,token,synthetic=false,python='python3',now=()=>new Date()}){
  Object.assign(this,{dataDir,synthetic,python,now});
  this.repo=new ArchiveRepo({dir:join(dataDir,'archive'),remote,branch:branch??(synthetic?'service-qa':'main'),token});
  this.receipts=join(dataDir,'receipts');
  this.busy=Promise.resolve();
  // Crash-injection points for recovery tests; only honoured against a local test remote.
  this.testHooks=/^(\/|file:)/.test(remote)&&!!process.env.TAROT_TEST_CRASH_AT;
 }
 crashPoint(stage){if(this.testHooks&&process.env.TAROT_TEST_CRASH_AT===stage)process.exit(86)}
 init(){
  mkdirSync(this.dataDir,{recursive:true,mode:0o700});
  this.db=e.open(join(this.dataDir,'service.sqlite'));
  this.db.exec(`CREATE TABLE IF NOT EXISTS v5_reading(id TEXT PRIMARY KEY,client_request_id TEXT UNIQUE,created_at TEXT NOT NULL,state TEXT NOT NULL,
   registration BLOB NOT NULL,reservation_commit TEXT,receipt BLOB,receipt_commit TEXT,submission BLOB,archive_path TEXT,archive_commit TEXT,completion BLOB,error TEXT);
   CREATE TABLE IF NOT EXISTS v5_proposal(id TEXT PRIMARY KEY,created_at TEXT NOT NULL,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS v5_event(seq INTEGER PRIMARY KEY AUTOINCREMENT,reading TEXT NOT NULL,at TEXT NOT NULL,event TEXT NOT NULL,detail TEXT);
   CREATE TRIGGER IF NOT EXISTS immutable_v5_event_UPDATE BEFORE UPDATE ON v5_event BEGIN SELECT RAISE(ABORT,'append only'); END;
   CREATE TRIGGER IF NOT EXISTS immutable_v5_event_DELETE BEFORE DELETE ON v5_event BEGIN SELECT RAISE(ABORT,'append only'); END;`);
  if(!this.db.prepare('PRAGMA table_info(v5_reading)').all().some(c=>c.name==='kind'))this.db.exec("ALTER TABLE v5_reading ADD COLUMN kind TEXT NOT NULL DEFAULT 'standard'");
  this.repo.init();
  this.configRaw=this.repo.read(CONFIG);this.overviewsRaw=this.repo.read(OVERVIEWS);
  if(!this.configRaw||core.blob(this.configRaw)!==core.PINS.config)throw new Error('Pinned TRACK105 configuration missing or changed in archive');
  if(!this.overviewsRaw||core.blob(this.overviewsRaw)!==core.PINS.overviews)throw new Error('Pinned question overviews missing or changed in archive');
  this.config=JSON.parse(this.configRaw);this.overviews=JSON.parse(this.overviewsRaw);
  this.historyIndex=new History(this.repo);this.lastSync=Date.now();
  const b=structuredClone(this.config);if(this.synthetic){b.dataset='synthetic-transport-replay';b.testing=true}
  this.configHash=e.register(this.db,b).configHash;
  this.serviceBlobs=Object.fromEntries(['service.mjs','core.mjs','draw.py','ledger.py','archive-git.mjs','interpretation.mjs','supplementary.mjs','supplementary-assemble.mjs','draw_supplementary.py','resolver.mjs','clarifier-score.mjs','catalog.mjs','supclar.mjs'].map(f=>[f,core.blob(readFileSync(join(HERE,f)))]));
  for(const [k,f] of [['runtime','../runtime.mjs'],['reporting','../reporting.mjs'],['standardOutput','../bridge/standard-output.mjs'],['chartData','../bridge/chart-data.mjs'],['interpretation','interpretation.mjs'],['runner','../draw-transport-v2/runner.py']])
   if(core.blob(readFileSync(join(HERE,f)))!==core.PINS[k])throw new Error('Pinned module changed: '+f);
  for(const [k,f] of [['resolver','resolver.mjs'],['clarifierScore','clarifier-score.mjs'],['capture','../protected-archive-worker/supplementary_capture.py']])
   if(core.blob(readFileSync(join(HERE,f)))!==sup.PINS[k])throw new Error('Pinned module changed: '+f);
  return this;
 }
 // Serialize every mutating operation; one reading pipeline at a time.
 exclusive(fn){const run=this.busy.then(fn,fn);this.busy=run.catch(()=>{});return run}
 row(id){const r=this.db.prepare('SELECT * FROM v5_reading WHERE id=?').get(id);if(!r)throw fail(404,'Unknown reading');return r}
 set(id,fields){const k=Object.keys(fields);this.db.prepare('UPDATE v5_reading SET '+k.map(x=>x+'=?').join(',')+' WHERE id=?').run(...k.map(x=>fields[x]),id)}
 event(id,event,detail=null){this.db.prepare('INSERT INTO v5_event(reading,at,event,detail) VALUES(?,?,?,?)').run(id,this.now().toISOString(),event,detail&&JSON.stringify(detail))}
 kindOf(id){return this.db.prepare('SELECT kind FROM v5_reading WHERE id=?').get(id)?.kind??'standard'}
 prefix(id,kind=this.kindOf(id)){return this.synthetic?'qa/service-v5/'+id+'/':kind==='standard'?'draw-v2/service-captures/'+id+'/':'draw-v2/supplementary-captures/'+id+'/'}
 regPath(id,kind=this.kindOf(id)){return this.synthetic||kind!=='standard'?this.prefix(id,kind)+'registration.json':'draw-v2/registrations/'+id+'/registration.json'}

 // ---- public operations -------------------------------------------------------------
 // Lookup used to report a captured reading when a later archive step failed.
 clientRequest(clientRequestId){
  const r=typeof clientRequestId==='string'?this.db.prepare('SELECT id,state,registration FROM v5_reading WHERE client_request_id=?').get(clientRequestId):null;
  return r?{id:r.id,readingId:JSON.parse(r.registration)?.readingId??null,state:r.state}:null;
 }
 // Server-side timing for one request (monotonic clock). Excludes MCP transport and assistant time.
 #measure(work){
  const t0=performance.now();this.repo.startTiming();this.stages={};
  const done=out=>{const g=this.repo.stopTiming(),r=x=>Math.round(x);
   if(out&&typeof out==='object')out.timingMs={totalServer:r(performance.now()-t0),stages:Object.fromEntries(Object.entries(this.stages).map(([k,v])=>[k,r(v)])),
    github:{requests:g.github.count,ms:r(g.github.ms),byCommand:g.github.by},localGit:{commands:g.local.count,ms:r(g.local.ms)},retries:g.retries,
    note:'Measured on the server only; does not include connection, MCP transport or assistant processing time.'};
   this.stages=null;return out};
  try{const out=work();return out instanceof Promise?out.then(done,e=>{this.repo.timing&&this.repo.stopTiming();this.stages=null;throw e}):done(out)}
  catch(e){this.repo.timing&&this.repo.stopTiming();this.stages=null;throw e}
 }
 #st(name,fn){const t=performance.now();try{return fn()}finally{if(this.stages)this.stages[name]=(this.stages[name]??0)+performance.now()-t}}
 draw({request,clientRequestId}){return this.exclusive(()=>this.#measure(()=>this.#draw(request,clientRequestId)))}
 async complete(id,body,{profile}={}){const t0=performance.now(),out=await this.exclusive(()=>this.#measure(()=>this.#complete(id,body)));
  if(profile==='presentation'&&out?.state==='archived')try{Object.assign(out,this.#presentationProfile(id))}catch(err){out.presentationError=err.message}
  // Primary Standard 11: add this session's cross-spread convergence (deterministic for the session; never blocks completion).
  if(out?.state==='archived'&&!this.synthetic&&out.kind!=='supplemental'&&out.kind!=='clarifier'&&!out.heatmap){try{const r=await this.#csc();out.convergence=this.cscEngine.session(id)}catch{}}
  // Report the whole server time, including presentation and convergence work done after the archive step.
  if(out?.timingMs){const extra=Math.round(performance.now()-t0)-out.timingMs.totalServer;if(extra>0){out.timingMs.stages.afterArchive=extra;out.timingMs.totalServer+=extra}}
  return out}
 // Cross-spread convergence (archived analysis/csc-v1.1.mjs + reporting extension). Incremental and cached.
 // Test hook: the primary rows CSC is computed from.
 cscRowsForTest(){return [...this.#freshHistory().index().sessions.values()].filter(s=>s.scope==='matt_primary').flatMap(s=>s.rows)}
 async #csc(){
  const h=this.#freshHistory(),rows=[...h.index().sessions.values()].filter(s=>s.scope==='matt_primary').flatMap(s=>s.rows);
  this.cscEngine??=new csc.CSC();this.cscMethod??=await csc.loadMethod(this.repo.read(csc.CSC_PATH));
  return this.cscEngine.analyze(rows,this.cscMethod);
 }
 async #cscQuery(q){
  if(q.scope!==undefined&&q.scope!=='matt_primary')throw fail(400,'CSC covers primary (Matt-only) Standard 11 sessions; scope must be matt_primary');
  for(const d of [q.from,q.to])if(d!==undefined)core.require(typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d),'from/to must be YYYY-MM-DD');
  const r=await this.#csc(),fp=r.datasetFingerprint,savedAt=core.pacificNow(this.now()),range={from:q.from??null,to:q.to??null};
  if(q.significance==='permutation'){
   const seed=q.seed===undefined?20261218:Math.floor(Number(q.seed))>>>0,max=q.simulations===undefined?100000:Math.min(100000,Math.max(1000,Math.floor(Number(q.simulations))));
   const hit=csc.cached(this.repo,{fp,kind:'permutation',seed,range});if(hit)return {...hit,reused:true};
   try{exp.requireAuthorization(q.authorization,'CSC permutation test')}catch(e){throw fail(e.status,e.message)}
   return this.exclusive(()=>{const t={...this.cscEngine.permutation({seed,maxSimulations:max,from:q.from,to:q.to}),authorization:q.authorization};return {...t,reused:false,saved:csc.persist(this.repo,t,{kind:'permutation',savedAt})}});
  }
  const agg=this.cscEngine.aggregate(range);
  const base={datasetFingerprint:fp,scope:'matt_primary',range,sessionsInDataset:r.sessions,sessionsInRange:agg.sessionsInRange,methodology:r.methodology,matrixVersions:r.matrixVersions,
   cached:r.cached,thisRequest:r.thisRequest,lastBuild:r.lastBuild,
   significance:'pAssumingIndependence values are PRELIMINARY (independence assumed). Validated significance: significance=permutation (spread-block, dependence-preserving, with Bonferroni and BH across groups).'};
  if(!range.from&&!range.to&&!csc.cached(this.repo,{fp,kind:'analytic',range}))await this.exclusive(()=>csc.persist(this.repo,{...base,...agg,datasetFingerprint:fp},{kind:'analytic',savedAt}));
  const view=q.view??'summary';
  if(view==='session'){core.require(typeof q.id==='string','id required');const v=this.cscEngine.session(q.id);if(!v)throw fail(404,'No primary Standard 11 session '+q.id);return {...base,...v}}
  if(view==='days')return {...base,days:agg.days};
  if(view==='groups')return {...base,groups:agg.groups};
  return {...base,totals:agg.totals,excludedSpreadVersions:r.excludedSpreadVersions};
 }
 drawSupplemental({request,spreads,clientRequestId,question}){return this.exclusive(()=>this.#measure(()=>this.#drawSupplementary('supplemental',request,clientRequestId,{spreads,question})))}
 drawYesNo({request,question,clientRequestId}){return this.drawSupplemental({request,question,clientRequestId,spreads:['YN01']})}
 // SC01: one card for any open-ended question; same protected draw, completion and archive path as YN01, no determination.
 drawSingleCard({request,question,clientRequestId}){return this.drawSupplemental({request,question,clientRequestId,spreads:['SC01']})}
 // Batches: several independent readings in one call. Each reading keeps its own fresh deck, protected
 // draw, registration, capture and archive record (identical to drawing them one by one); the batch is
 // one logical request, so its own unfinished readings don't block each other. Item i uses clientRequestId
 // "<batch id>.<i>", so repeating the call with the same clientRequestId resumes it: captured readings are
 // returned unchanged and only the missing ones are drawn.
 async drawSingleCards({request,questions,clientRequestId}){
  core.require(Array.isArray(questions)&&questions.length>=1&&questions.length<=10,'List 1 to 10 questions');
  const items=questions.map(q=>{const x=typeof q==='string'?{question:q}:q;core.require(x&&typeof x.question==='string','Each item needs its exact question');
   core.require(x.type===undefined||['single_card','yes_no'].includes(x.type),'type must be single_card or yes_no');
   return {kind:'supplemental',args:{spreads:[x.type==='yes_no'?'YN01':'SC01'],question:x.question}}});
  return this.#batch(request,clientRequestId,items);
 }
 async drawClarifiers({request,parentIds,clientRequestId}){
  core.require(Array.isArray(parentIds)&&parentIds.length>=1&&parentIds.length<=10&&parentIds.every(x=>typeof x==='string'),'List 1 to 10 parent reading ids');
  core.require(new Set(parentIds).size===parentIds.length,'Each parent can appear once per batch (draw a second clarifier of the same reading separately)');
  return this.#batch(request,clientRequestId,parentIds.map(parentId=>({kind:'clarifier',args:{parentId}})));
 }
 async completeReadings({readings,profile}={}){
  core.require(Array.isArray(readings)&&readings.length>=1&&readings.length<=20,'List 1 to 20 readings, each {id, summary, spreads}');
  const rejected=[],accepted=[];
  // Validate and store every submission, then archive all accepted single-card/supplemental/clarifier
  // readings in ONE commit (Standard 11 and manual readings keep their own archive step).
  const t=await this.exclusive(()=>this.#measure(()=>{
   for(const x of readings){const {id,...body}=x??{};
    try{this.#complete(id,body,{deferArchive:true});accepted.push({id,body})}catch(err){rejected.push({id:id??null,status:err.status??500,error:err.message})}}
   const steps=[];
   for(const {id} of accepted){const st=this.row(id).state,k=this.kindOf(id);
    if(['completed','archive_pending'].includes(st)&&k!=='standard'&&k!=='manual')try{steps.push(this.#archiveSupplementary(id,true))}catch{}}
   if(steps.length){try{const {commit}=this.#st('archiveCommit',()=>this.repo.transactGroup(steps.map(x=>x.build),{message:`Archive ${steps.length} service reading(s)`}));steps.forEach(x=>x.after(commit))}
    catch(err){steps.forEach(x=>x.pending(err))}}
   return {};
  }));
  // Results (already archived: no further commits; anything still pending is retried one by one here).
  const results=[];
  for(const a of accepted){try{results.push(await this.complete(a.id,a.body,{profile}))}catch(err){rejected.push({id:a.id,status:err.status??500,error:err.message})}}
  return {completed:results.length,rejected:rejected.length,results,errors:rejected,timingMs:t.timingMs,
   ...(rejected.length?{note:'Accepted readings are archived and stay archived. Fix and resubmit only the rejected readings (same ids); no cards change.'}:{})};
 }
 #batch(request,clientRequestId,items){
  core.require(clientRequestId===undefined||(typeof clientRequestId==='string'&&/^[\w:-]{1,90}$/.test(clientRequestId)),'Invalid clientRequestId (letters, digits, _ : - only)');
  const batchId=clientRequestId??('B-'+randomUUID().replaceAll('-','').slice(0,20));
  return this.exclusive(()=>this.#measure(()=>{
   // An unfinished reading outside this batch still blocks, exactly as for a single draw.
   const outside=this.#openGate(undefined,'extra',batchId);if(outside)return {...outside,batchId,note:outside.note+' The batch was not started.'};
   // Register every new reading, then: ONE commit reserving them all (before any randomization), the
   // protected draws, ONE commit preserving every capture (before any card is returned). Readings that
   // already exist for this batch (same clientRequestId) are returned unchanged.
   const readings=new Array(items.length).fill(null),fresh=[];let failure=null;
   for(const [i,it] of items.entries()){
    try{const out=this.#drawSupplementary(it.kind,request,batchId+'.'+i,{...it.args,batch:{id:batchId,index:i,size:items.length},registerOnly:true});
     if(out.registeredId)fresh.push({i,id:out.registeredId});else readings[i]=out}
    catch(err){failure={item:i,error:err.message,status:err.status??500};break}
   }
   const partial=(f)=>({batchId,drawStatus:readings.some(Boolean)?'partial':'not_drawn',readings:readings.filter(Boolean),failedItem:f.item,error:f.error,errorStatus:f.status,
    note:'Readings already captured are kept with their cards. Call again with the same clientRequestId ('+batchId+') to resume; only the missing readings are drawn.'});
   if(fresh.length){
    const rs=fresh.map(f=>this.#reserveStep(f.id));
    try{const {commit}=this.#st('reserveCommit',()=>this.repo.transactGroup(rs.map(x=>x.build),{message:`Batch ${batchId}: reserve ${fresh.length} service draw(s) before randomization`}));rs.forEach(x=>x.after(commit))}
    catch(err){return partial({item:fresh[0].i,error:'Reservation not saved; no cards were drawn: '+err.message,status:err.status??503})}
    const caps=[];
    for(const f of fresh){try{caps.push({...f,...this.#randomize(f.id)})}catch(err){failure??={item:f.i,error:err.message,status:err.status??500}}}
    const cs=caps.map(c=>({c,step:this.#receiptStep(c.id,c.raw,c.receipt)}));
    if(cs.length){
     try{const {commit}=this.#st('captureCommit',()=>this.repo.transactGroup(cs.map(x=>x.step.build),{message:`Batch ${batchId}: preserve ${cs.length} service capture(s)`}));
      for(const {c,step} of cs){try{step.after(commit);readings[c.i]={...this.reading(c.id),drawStatus:'new_draw',newCardsDrawn:true}}catch(err){failure??={item:c.i,error:err.message,status:err.status??500}}}}
     catch(err){return partial({item:cs[0].c.i,error:'Cards were drawn but their capture is not yet saved (they will not be redrawn): '+err.message,status:err.status??503})}
    }
   }
   if(failure)return partial(failure);
   return {batchId,drawStatus:readings.every(r=>r.drawStatus==='new_draw')?'new_draw':readings.some(r=>r.drawStatus==='new_draw')?'resumed':'existing_reading_returned',
    newCardsDrawn:readings.filter(r=>r.drawStatus==='new_draw').length,readings,
    completeWith:'complete_readings with one entry per reading: {id, summary, spreads} following each reading\'s completionSchema'};
  }));
 }
 drawClarifier({request,parentId,clientRequestId}){return this.exclusive(()=>this.#measure(()=>this.#drawSupplementary('clarifier',request,clientRequestId,{parentId})))}
 // Unfinished readings with their original cards and the exact completion schema (no state change).
 openReadings(){
  const rows=this.db.prepare("SELECT id FROM v5_reading WHERE state NOT IN ('archived','failed') ORDER BY created_at").all();
  return {open:rows.map(r=>{try{this.#recover(r.id)}catch{}return this.reading(r.id)}).filter(v=>v.state!=='archived'),
   note:'Complete each with complete_reading using its completionSchema. Cards are never redrawn; resubmitting after a rejection is always safe.'};
 }
 // The service writes the proposal text; the assistant shows it verbatim and approval refers to it by id.
 proposeSupplemental({spread,title,positions,assumption,supersedes}){
  core.require(typeof spread==='string'&&/^[A-Za-z0-9][\w.-]{1,60}$/.test(spread),'spread id required');
  const q=sup.orderedQuestions(positions);
  for(const [k,v] of [['title',title],['assumption',assumption],['supersedes',supersedes]])if(v!==undefined)core.require(typeof v==='string'&&v.trim(),k+' must be text');
  const text=[`${spread}${title?' — '+title:''}`,...q.map(p=>`${p.position}. ${p.question}`),...(assumption?['Assumption: '+assumption]:[]),...(supersedes?['Replaces: '+supersedes+' (which stays unchanged)']:[])].join('\n');
  const body={spread,...(title?{title}:{}),positions:q,...(assumption?{assumption}:{}),...(supersedes?{supersedes}:{}),proposalText:text};
  const id='P-'+createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0,16);
  this.db.prepare('INSERT OR IGNORE INTO v5_proposal(id,created_at,body) VALUES(?,?,?)').run(id,core.pacificNow(this.now()),JSON.stringify(body));
  return {proposalId:id,proposalText:text,instruction:'Show proposalText to the user exactly as written, then stop. After the user explicitly approves, call approve_supplemental with this proposalId and the user\'s exact approval words.'};
 }
 async approveSupplemental(args){
  if(args?.proposalId!==undefined){
   const row=this.db.prepare('SELECT body FROM v5_proposal WHERE id=?').get(String(args.proposalId));
   if(!row)throw fail(404,'Unknown proposalId; call propose_supplemental and show the user its proposalText first');
   const b=JSON.parse(row.body);
   return this.exclusive(()=>this.#approveSupplemental({spread:b.spread,title:b.title,positions:b.positions,assumption:b.assumption,supersedes:b.supersedes,proposalMessage:b.proposalText,approvalMessage:args.approvalMessage,proposalId:args.proposalId}));
  }
  return this.exclusive(()=>this.#approveSupplemental(args));
 }
 reviseInterpretation(args){return this.exclusive(()=>this.#reviseInterpretation(args))}
 recordManual(args){return this.exclusive(()=>this.#recordManual(args))}
 // Manual (physical) reading: cards reported by the user are committed to the archive before any
 // interpretation, then completed like any reading. Never randomized, never in computerized tracking.
 #recordManual({request,reportedText,spreads,drawnAt,timeNote,clientRequestId}){
  core.require(typeof request==='string'&&request.trim(),'Exact user request required');
  core.require(typeof reportedText==='string'&&reportedText.trim()&&reportedText.length<=6000,"The user's exact card report (verbatim) is required");
  core.require(drawnAt===undefined||drawnAt===null||(typeof drawnAt==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?([+-]\d{2}:\d{2})$/.test(drawnAt)),'drawnAt must be an offset-aware time such as 2026-12-17T20:15-08:00, or omitted');
  if(clientRequestId){const r=this.db.prepare('SELECT id FROM v5_reading WHERE client_request_id=?').get(clientRequestId);if(r)return {...this.reading(r.id),existing:true,drawStatus:'existing_reading_returned',newCardsDrawn:false,reason:'same clientRequestId as an earlier request'}}
  this.repo.sync();this.lastSync=Date.now();
  const planned=manual.planManual({config:this.config,catalog:JSON.parse(this.repo.read(sup.CATALOG)),spreads});
  const id='D2-'+randomUUID().replaceAll('-',''),recordedAt=core.pacificNow(this.now()),date=(drawnAt??recordedAt).slice(0,10);
  const base=planned.length===1?planned[0].spread.replace(/-custom-v\d+$|-v\d+$|-trial-v\d+$|-current-v\d+$|-\d{8}$/,''):planned.reduce((n,x)=>n+x.positions.length,0);
  const readingId=`MANUAL-${base}-${date.replaceAll('-','')}-${id.slice(3,15)}`;
  const reg={id,readingId,kind:'manual',dataset:'manual-physical',drawType:'manual_physical',historicalLedgerEligible:false,
   verification:'user-reported physical draw; not service-randomized; no independent physical verification',
   explicitUserRequest:request,reportedText,drawnAt:drawnAt??null,timePrecision:drawnAt?'reported_exact':'unknown_exact',timeNote:timeNote??null,recordedAt,
   scoringSource:{matrixVersion:this.config.matrixVersion,productionApproved:this.config.productionApproved,definitionBlob:this.config.provenance.definitionBlob,matrixBlob:this.config.provenance.matrixBlob},
   spreads:planned};
  this.db.prepare('INSERT INTO v5_reading(id,client_request_id,created_at,state,registration,kind) VALUES(?,?,?,?,?,?)').run(id,clientRequestId??null,this.now().toISOString(),'recorded',JSON.stringify(reg),'manual');
  this.event(id,'recorded');this.#commitManualCards(id);
  return {...this.reading(id),drawStatus:'new_draw',newCardsDrawn:true,note:'Cards recorded in the archive before interpretation. Complete with complete_reading using this id and completionSchema.'};
 }
 #manualPath(id){return this.synthetic?'qa/service-v5/'+id+'/manual-cards.json':'draw-v2/manual-captures/'+id+'/cards.json'}
 #commitManualCards(id){
  const r=this.row(id),raw=pretty(JSON.parse(r.registration)),path=this.#manualPath(id);
  const {commit}=this.repo.transact(repo=>{
   if(repo.exists(path)){if(!repo.read(path).equals(raw))throw fail(500,'Archive holds different manual cards for '+id);return {files:null}}
   return {files:{[path]:raw},message:'Record manual reading cards '+JSON.parse(r.registration).readingId+' before interpretation'};
  });
  this.set(id,{state:'captured',receipt:raw.toString('utf8'),receipt_commit:commit});this.event(id,'captured',{commit});
 }
 #manualSubmission(reg,body){
  core.require(body&&typeof body.summary==='string'&&body.summary.trim()&&Array.isArray(body.spreads)&&body.spreads.length===reg.spreads.length,`Overall summary and ${reg.spreads.length} spread(s) required`);
  const spreads=reg.spreads.map((s,i)=>{const v=body.spreads[i];
   core.require(v?.spread===s.spread&&typeof v.summary==='string'&&v.summary.trim()&&Array.isArray(v.lines)&&v.lines.length===s.positions.length,`Spread ${i+1} must be ${s.spread} with a summary and ${s.positions.length} lines`);
   return {spread:s.spread,kind:s.kind,summary:v.summary,positions:s.positions.map((p,j)=>{const l=v.lines[j];core.require(Array.isArray(l)&&l.length===3&&l.every(x=>typeof x==='string'&&x.trim()),`${s.spread} position ${j+1}: line must be [shortMeaning, interpretation, alternatives]`);
    return {...p,shortMeaning:l[0],interpretation:l[1],alternatives:l[2]}})};
  });
  requireQuality(spreads.flatMap(s=>s.positions));
  return {summary:body.summary,spreads};
 }
 #archiveManual(id){
  const r=this.row(id),reg=JSON.parse(r.registration),sub=JSON.parse(r.submission),scored=manual.scoreManual(this.config,sub.spreads);
  const archive={schema:'manual-reading-v1',id:reg.readingId,transportId:id,kind:'manual',dataset:reg.dataset,drawType:reg.drawType,historicalLedgerEligible:false,
   verification:reg.verification,reportedText:reg.reportedText,drawnAt:reg.drawnAt,timePrecision:reg.timePrecision,timeNote:reg.timeNote,recordedAt:reg.recordedAt,
   cardsRecord:{path:this.#manualPath(id),blob:core.blob(Buffer.from(r.receipt)),commit:r.receipt_commit},scoringSource:reg.scoringSource,
   spreads:scored.spreads,metrics:scored.metrics,summary:sub.summary,source:'User-reported physical cards; interpretations submitted through the reading service'};
  const bytes=pretty(archive),date=(reg.drawnAt??reg.recordedAt).slice(0,10),path=this.synthetic?'qa/service-v5/'+id+'/manual-archive.json':`readings/${date}/${reg.readingId}.json`;
  const a=scored.metrics?.adjusted;
  const completion={id,readingId:reg.readingId,kind:'manual',state:'archived',archivePath:path,
   scores:a?{adjusted:{index:a.index,equalSpreadWeighted:a.equalSpreadWeighted,themeBalanced:a.themeBalanced,sum:a.sum,eligible:a.eligible},full:{index:scored.metrics.full.index},
    spreads:Object.fromEntries(Object.entries(a.spreads).map(([k,v])=>[k,v.index])),positions:scored.spreads.map(s=>({spread:s.spread,scores:s.positions.map(p=>p.adjusted===false?null:p.score)}))}:null,
   matrixVersion:this.config.matrixVersion,productionApproved:this.config.productionApproved,tracking:null,
   note:'Manual readings are archived and scored with the stored matrix but kept out of the computerized Matt-only tracking. Compare with query_history mode manual_comparison.'};
  try{
   const {commit}=this.repo.transact(repo=>{
    if(repo.exists(path)){if(!repo.read(path).equals(bytes))throw fail(500,'Archive holds a different record for '+reg.readingId);return {files:null}}
    return {files:{[path]:bytes},message:'Archive manual reading '+reg.readingId+(this.synthetic?' (synthetic QA)':'')};
   });
   this.set(id,{state:'archived',archive_path:path,archive_commit:commit,completion:JSON.stringify({...completion,archiveCommit:commit}),error:null});this.event(id,'archived',{commit});
  }catch(err){this.set(id,{state:'archive_pending',completion:JSON.stringify({...completion,state:'scored'}),error:String(err.message).slice(0,300)});this.event(id,'archive_retry',{error:String(err.message).slice(0,300)})}
 }
 // A later, separately stored rewrite of an archived reading's interpretations. The original archive
 // is never changed; cards, questions and scores come from the archive and are not affected.
 #reviseInterpretation({id,reason,summary,spreads}){
  core.require(typeof id==='string'&&/^[A-Za-z0-9_.:-]{3,120}$/.test(id),'Reading id required');
  core.require(typeof reason==='string'&&reason.trim().length>=10,'A reason for the revision is required');
  core.require(typeof summary==='string'&&summary.trim()&&Array.isArray(spreads),'Overall summary and spreads required');
  this.repo.sync();this.lastSync=Date.now();
  let path=this.db.prepare('SELECT archive_path FROM v5_reading WHERE id=?').get(id)?.archive_path;
  if(!path){const h=this.historyIndex.archivedReading(id,{details:false});path=h?.archivePath??h?.path??null}
  if(!path){const r=this.historyIndex.index().registry,e=Object.values(r).find(v=>v.readingId===id||v.id===id);path=e?.archivePath??null}
  core.require(path&&this.repo.exists(path),'No archived reading found for '+id);
  const raw=this.repo.read(path),a=JSON.parse(raw);
  const recs=a.completed?.body?.records?a.completed.body.records.map(s=>({spread:s.spread,positions:s.positions})):['supplementary-batch-v1','clarifier-batch-v1','supplemental-clarifier-batch-v1','manual-reading-v1'].includes(a.schema)?a.spreads:null;
  if(!recs)throw fail(409,'Revisions are supported for service-era Standard 11, supplemental and clarifier archives; this archive uses an older format');
  const readingId=a.id;
  core.require(spreads.length===recs.length,`Expected ${recs.length} spreads in drawn order`);
  const out=recs.map((s,i)=>{const v=spreads[i];
   core.require(v?.spread===s.spread&&typeof v.summary==='string'&&v.summary.trim()&&Array.isArray(v.lines)&&v.lines.length===s.positions.length,`Spread ${i+1} must be ${s.spread} with a summary and ${s.positions.length} lines`);
   return {spread:s.spread,summary:v.summary,positions:s.positions.map((p,j)=>{const l=v.lines[j];
    const n=a.schema==='supplemental-clarifier-batch-v1'?4:3;
    core.require(Array.isArray(l)&&l.length===n&&l.every(x=>typeof x==='string'&&x.trim()),`${s.spread} position ${j+1}: line must be [shortMeaning, interpretation, alternatives${n===4?', combinedInterpretation':''}]`);
    return {position:p.position,question:p.question,...(p.questionOverview?{questionOverview:p.questionOverview}:{}),card:p.card,orientation:p.orientation,
     ...(p.originalCard?{originalCard:p.originalCard,originalOrientation:p.originalOrientation}:{}),...(p.label?{labelScore:p.labelScore,label:p.label}:{}),shortMeaning:l[0],interpretation:l[1],alternatives:l[2],...(n===4?{combinedInterpretation:l[3]}:{})}})};
  });
  const quality=requireQuality(out.flatMap(s=>s.positions));
  const dir='interpretation-revisions/'+readingId+'/';
  const {commit,result}=this.repo.transact(repo=>{
   const existing=repo.git(['ls-files',dir]).split('\n').filter(Boolean).sort();
   const last=existing.length?JSON.parse(repo.read(existing.at(-1))):null;
   if(last&&isDeepStrictEqual(last.spreads,out)&&last.summary===summary)return {files:null,result:{path:existing.at(-1),revision:last.revision,existing:true}};
   const n=existing.length+1,rec={schema:'interpretation-revision-v1',readingId,archivePath:path,archiveBlob:core.blob(raw),revision:n,createdAt:core.pacificNow(this.now()),reason,
    note:'Later rewrite of the interpretations only. The original archived interpretations are unchanged; cards, questions and scores are taken from the archive and are not affected.',
    quality,summary,spreads:out};
   const file=dir+'revision-'+String(n).padStart(2,'0')+'.json';
   return {files:{[file]:pretty(rec)},message:'Add interpretation revision '+n+' for '+readingId,result:{path:file,revision:n}};
  });
  return {readingId,state:'revision_saved',...result,commit,quality:{passed:quality.passed,notes:quality.notes},note:'Saved beside the original; the original interpretations and all scores are unchanged.'};
 }
 findSupplemental(query){
  this.repo.sync();const catalog=JSON.parse(this.repo.read(sup.CATALOG));try{return cat.find(catalog,query,core.pacificNow(this.now()).slice(0,10))}catch(err){throw fail(400,err.message)}
  const r=sup.resolveSupplemental(catalog,query);
  const view=d=>({spread:d.spread,title:d.title??null,cardCount:d.cardCount,approval:sup.questionApprovalStatus(d),positions:Array.isArray(d.positions)?d.positions.map(p=>({position:p.position,question:p.question})):null});
  if(r.definition)return {state:r.state,definition:view(r.definition)};
  return {state:r.state,candidates:r.candidates.map(s=>view(catalog.spreads.find(d=>d.spread===s))),note:r.state==='archive_lookup_required'?'No cataloged definition matches. Propose exact questions to the user and, only after the user explicitly approves them, call approve_supplemental.':undefined};
 }
 retryPending(){return this.exclusive(()=>this.#retryPending())}
 // Read-only history. Refreshes the archive copy at most every 5 minutes; never writes.
 #freshHistory(){if(Date.now()-this.lastSync>300000){try{this.repo.sync()}catch{}this.lastSync=Date.now()}return this.historyIndex}
 history(q={}){
  const h=this.#freshHistory(),m=q.mode;
  switch(m){
   case 'list':return h.list(q);
   case 'reading':{core.require(typeof q.id==='string','id required');const r=h.archivedReading(q.id,{details:q.details!==false});if(!r)throw fail(404,'No archived reading with id '+q.id);return r}
   case 'spread_history':return h.spreadHistory(q);
   case 'spread_by_date':return h.spreadByDate(q);
   case 'card_records':return h.cardRecords(q);
   case 'monte_carlo':{
    // Saved result reused when method, parameters and data match; a new run needs the user's explicit permission.
    const params={from:q.from??null,to:q.to??null,scope:q.scope??'matt_primary',spread:q.spread??null,simulations:Math.floor(Number(q.simulations??20000)),seed:Math.floor(Number(q.seed??20261217))>>>0};
    const fingerprint=exp.datasetFingerprint(this.repo),method='history-monte-carlo-v1',key=exp.runKey({method,params,fingerprint});
    const hit=exp.cachedRun(this.repo,key);if(hit)return hit;
    try{exp.requireAuthorization(q.authorization,'Monte Carlo simulation')}catch(e){throw fail(e.status,e.message)}
    const result=h.monteCarlo({...params,from:q.from,to:q.to,spread:q.spread});
    return this.exclusive(()=>({...result,reused:false,saved:exp.saveRun(this.repo,{kind:'monte-carlo',method,params,fingerprint,key,authorization:q.authorization,result,savedAt:core.pacificNow(this.now())})}));
   }
   case 'reconciliation':return h.reconcile();
   case 'manual_comparison':{core.require(typeof q.id==='string','id required');return h.manualComparison(q)}
   case 'csc':return this.#cscQuery(q);
   case 'supplemental_catalog':{this.#freshHistory();const head=this.repo.head();if(this.coverageCache?.head!==head)this.coverageCache={head,v:coverage(this.repo,JSON.parse(this.repo.read(sup.CATALOG)))};return this.coverageCache.v}
   case 'yes_no':{this.#freshHistory();return yesNoHistory(this.repo,q)}
   case 'single_card':{this.#freshHistory();return singleCardHistory(this.repo,q)}
   case 'clarification_scores':{this.#freshHistory();this.clarIndex??=new ClarificationIndex(this.repo);const out=clarificationScores(this.clarIndex,q);
    // Integration with the stored distribution analysis: simulated percentile of each stored score, and the exact
    // clarifier range attainable from that session's remaining cards.
    const b=loadBounds(this.repo,this.boundsCache??={});
    if(b&&q.withPercentiles){const cond=b.record.exactBounds.conditionalClarifierBoundsBySession;
     const add=r=>({...r,simulationPercentile:{original:simPercentile(b,'original',r.original??r.adjusted?.original),clarifier:simPercentile(b,'clarifier',r.clarifier??r.adjusted?.clarifier),combined:simPercentile(b,'combined',r.combined??r.adjusted?.combined)},
      attainableClarifierRange:cond[r.parent??r.parentId]?.adjusted??null});
     out.rows=out.rows.map(add);for(const k of out.rankings??[])k.rows=k.rows.map(add);out.distributionSource=b.path}
    return out}
   case 'score_bounds':{this.#freshHistory();return scoreBounds(loadBounds(this.repo,this.boundsCache??={}),q)}
   case 'communication':{this.#freshHistory();try{return communicationHistory(this.repo,q)}catch(e){throw fail(e.status??400,e.message)}}
   default:throw fail(400,'mode must be one of list, reading, spread_history, spread_by_date, card_records, monte_carlo, reconciliation, manual_comparison, csc, communication, supplemental_catalog, yes_no, single_card, clarification_scores, score_bounds');
  }
 }
 reading(id){
  if(!this.db.prepare('SELECT 1 FROM v5_reading WHERE id=?').get(id)){
   // Not drawn through this service: look it up in the private archive (read-only).
   const a=this.#freshHistory().archivedReading(id);if(!a)throw fail(404,'Unknown reading: not in the service or the archive');return a;
  }
  const r=this.row(id),out={id,state:r.state,createdAt:r.created_at};
  out.kind=r.kind;
  if(r.receipt&&['captured','completed','archive_pending'].includes(r.state))out.completionSchema=interp.schemaFor(r.kind,JSON.parse(r.registration));
  if(r.receipt){const reg=JSON.parse(r.registration),rc=JSON.parse(r.receipt);
   out.draw=r.kind==='manual'?{readingId:reg.readingId,kind:'manual',reportedText:reg.reportedText,drawnAt:reg.drawnAt,timePrecision:reg.timePrecision,spreads:reg.spreads.map(x=>({spread:x.spread,positions:x.positions.map(p=>({position:p.position,question:p.question,card:p.card,orientation:p.orientation==='R'?'Reversed':'Upright',...(p.cardAsReported?{cardAsReported:p.cardAsReported}:{})}))}))}
    :r.kind==='standard'?core.drawView(reg,rc,this.overviews):reg.parentKind==='supplemental'?supclar.drawView(reg,rc,this.#parentArchive(reg)):sup.drawView(reg,rc,reg.parent?this.#parentArchive(reg):null);}
  if(r.completion)out.result=JSON.parse(r.completion);
  if(r.state==='archived'){const rid=r.kind==='standard'?id:JSON.parse(r.registration).readingId,revs=this.historyIndex.revisions(rid);if(revs.length){out.revisions=revs;out.latestRevision=this.historyIndex.revisions(rid,{text:true}).at(-1)}}
  if(r.error)out.error=r.error;
  return out;
 }
 // Completion "presentation" profile: everything the standard presentation needs, from stored data only
 // (no recalculation): the formatted presentation, the previous comparable Standard 11 session's stored
 // spread/theme scores with changes, and stored historical daily averages.
 #presentationProfile(id){
  const r=this.row(id),out={presentation:this.presentation(id)};
  if(r.kind!=='standard'||this.synthetic)return out;
  const mine=JSON.parse(this.repo.read(r.archive_path)).completed.body.metrics.adjusted;
  const prev=this.db.prepare("SELECT id,archive_path,created_at FROM v5_reading WHERE kind='standard' AND state='archived' AND created_at<? ORDER BY created_at DESC LIMIT 1").get(r.created_at);
  const pa=prev&&JSON.parse(this.repo.read(prev.archive_path)??'null');
  if(pa){const m=pa.completed.body.metrics.adjusted,d=(a,b)=>a==null||b==null?null:a-b;
   out.previousComparable={id:prev.id,completedAt:pa.completed?.at??prev.created_at,index:m.index,themeBalanced:m.themeBalanced,
    spreads:Object.fromEntries(Object.entries(mine.spreads).map(([k,v])=>[k,{now:v.index,previous:m.spreads[k]?.index??null,change:d(v.index,m.spreads[k]?.index)}])),
    themes:Object.fromEntries(Object.entries(mine.themes).map(([k,v])=>[k,{now:v.index,previous:m.themes[k]?.index??null,change:d(v.index,m.themes[k]?.index)}])),
    indexChange:d(mine.index,m.index)}}
  const ptr=JSON.parse(this.repo.read('reports/latest-cumulative.json')??'null'),cp=ptr&&JSON.parse(this.repo.read(ptr.path)??'null');
  if(cp)out.historicalDaily=Object.fromEntries(Object.entries(cp.daily).sort().map(([k,v])=>[k,{index:v.index,n:v.n,themes:Object.fromEntries(Object.entries(v.themes??{}).map(([t,x])=>[t,x.index]))}]));
  return out;
 }
 presentation(id){
  const r=this.row(id);if(!r.archive_path)throw fail(409,'Reading not completed');
  const a=JSON.parse(this.repo.read(r.archive_path)??'null');if(!a)throw fail(503,'Archive not available locally');
  if(r.kind==='standard')return {id,markdown:a.presentation.markdown,themeSnapshot:a.presentation.themeSnapshot};
  const c=JSON.parse(r.completion??'{}'),esc=x=>String(x??'').replace(/\|/g,'\\|').replace(/\r?\n/g,' '),card=(n,o)=>esc(n)+(o==='R'?' R':'');
  const md=a.spreads.map((s,i)=>{const sc=c.scores?.spreads?.[s.spread];
   return ['### '+esc(s.spread)+(sc?` (clarifier ${sc.clarifier.toFixed(2)}, combined ${sc.combined.toFixed(2)})`:''),
    r.kind==='clarifier'?'| Position | Original | Clarifier | Meaning |\n|---|---|---|---|':'| Position | Card | Meaning |\n|---|---|---|',
    ...s.positions.map(p=>'| '+[esc(p.questionOverview??p.question),...(r.kind==='clarifier'?[card(p.originalCard,p.originalOrientation)]:[]),card(p.card,p.orientation),esc(p.shortMeaning)].join(' | ')+' |'),
    ...s.positions.map(p=>'**'+p.position+'. '+esc(p.question)+'** — '+(p.originalCard?card(p.originalCard,p.originalOrientation)+' → ':'')+card(p.card,p.orientation)+(p.label?` (${p.labelScore>0?'+':''}${p.labelScore} ${p.label})`:'')+'\n\n'+p.interpretation+'\n\nAlternative: '+p.alternatives+(p.combinedInterpretation?'\n\nCombined: '+p.combinedInterpretation:'')),s.summary].join('\n\n')});
  return {id,readingId:a.id,kind:r.kind,markdown:[...(c.heatmap?['### Two-week heatmap',c.heatmap.markdown]:[]),...md,'### Overall interpretation',a.summary].join('\n\n')};
 }
 status(){
  const open=this.db.prepare("SELECT id,state FROM v5_reading WHERE state NOT IN ('archived','failed') ORDER BY created_at").all();
  const last=this.db.prepare("SELECT id,created_at FROM v5_reading WHERE state='archived' ORDER BY created_at DESC LIMIT 1").get();
  return {mode:this.synthetic?'synthetic':'primary',outstanding:open,lastArchived:last??null,archiveHead:this.repo.head()};
 }
 tracking({days=7}={}){
  if(this.synthetic)throw fail(409,'Tracking reports are only available in primary mode');
  this.repo.sync();
  const pointer=JSON.parse(this.repo.read('reports/latest-cumulative.json')),cp=JSON.parse(this.repo.read(pointer.path));
  const recent=Object.keys(cp.daily).sort().slice(-Math.max(1,Math.min(60,days)));
  const last=recent.at(-1),wavePath=existsSync(this.repo.path('reports'))?this.#latestWave(last):null;
  const wave=wavePath?JSON.parse(this.repo.read(wavePath)):null;
  return {through:cp.throughTime,scope:pointer.scope,benchmark:this.config.benchmark,cumulative:cp.total,latestSession:cp.latestSession,
   daily:Object.fromEntries(recent.map(d=>[d,cp.daily[d]])),todayWave:wave&&wave.date===last?wave.wave:null};
 }
 #latestWave(date){
  const pointer=JSON.parse(this.repo.read('reports/latest-cumulative.json')),id=pointer.path.replace(/^reports\/cumulative-|\.json$/g,'');
  const p=`reports/daily-wave-${date}-through-${id}.json`;return this.repo.exists(p)?p:null;
 }

 // ---- draw --------------------------------------------------------------------------
 #draw(request,clientRequestId){
  core.require(typeof request==='string'&&request.trim()&&request.length<=4000,'Exact user request text required');
  core.require(clientRequestId===undefined||(typeof clientRequestId==='string'&&/^[\w.:-]{1,100}$/.test(clientRequestId)),'Invalid clientRequestId');
  const gate=this.#openGate(clientRequestId,'standard');if(gate)return gate;
  const id='D2-'+randomUUID().replaceAll('-',''),registeredAt=core.pacificNow(this.now());
  const reg=core.registration({id,config:this.config,configRaw:this.configRaw,request,registeredAt,serviceBlobs:this.serviceBlobs});
  e.intent(this.db,id,this.configHash);
  this.db.prepare('INSERT INTO v5_reading(id,client_request_id,created_at,state,registration) VALUES(?,?,?,?,?)').run(id,clientRequestId??null,this.now().toISOString(),'registered',JSON.stringify(reg));
  this.event(id,'registered');this.crashPoint('after_register');
  this.#reserve(id);this.crashPoint('after_reserve');
  this.#execute(id);
  return {...this.reading(id),drawStatus:'new_draw',newCardsDrawn:true};
 }
 // Idempotent replay of a client request id, and the one-open-reading rule across all kinds.
 // One open reading per lane: Standard 11 never waits on an unfinished supplemental/clarifier,
 // and vice versa. Manual readings are never randomized and never block.
 #openGate(clientRequestId,lane,batchId){
  core.require(clientRequestId===undefined||(typeof clientRequestId==='string'&&/^[\w.:-]{1,100}$/.test(clientRequestId)),'Invalid clientRequestId');
  if(clientRequestId){const r=this.db.prepare('SELECT id FROM v5_reading WHERE client_request_id=?').get(clientRequestId);if(r){this.#recover(r.id);return {...this.reading(r.id),existing:true,drawStatus:'existing_reading_returned',newCardsDrawn:false,reason:'same clientRequestId as an earlier request'}}}
  const open=this.db.prepare(`SELECT id,registration FROM v5_reading WHERE state NOT IN ('archived','failed') AND ${lane==='standard'?"kind='standard'":"kind IN ('supplemental','clarifier')"} ORDER BY created_at`).all()
   .find(x=>!batchId||JSON.parse(x.registration).batch?.id!==batchId);   // readings of the same requested batch don't block each other
  if(!open)return null;
  this.#recover(open.id);const v=this.reading(open.id);
  if(v.state==='interrupted')throw fail(409,'A previous draw '+open.id+' was interrupted with unknown outcome. It must be reviewed before another draw; it will never be redrawn.');
  if(['captured','completed','archive_pending'].includes(v.state))return {...v,existing:true,drawStatus:'existing_reading_returned',newCardsDrawn:false,reason:'unfinished_reading_blocks_new_draw',
   note:'NO NEW CARDS WERE DRAWN. This is the earlier unfinished '+v.kind+' reading '+v.id+' with its original cards. Complete it with complete_reading using completionSchema; then request the new draw again.'};
  throw fail(503,'Reading '+open.id+' is '+v.state+' and the private archive could not be reached to finish it. Retry shortly; no new cards will be drawn until it is resolved.');
 }
 #drawSupplementary(kind,request,clientRequestId,{spreads,parentId,question,batch,registerOnly}){
  core.require(typeof request==='string'&&request.trim()&&request.length<=4000,'Exact user request text required');
  const gate=this.#openGate(clientRequestId,'extra',batch?.id);if(gate)return gate;
  this.#st('initialSync',()=>this.repo.ensureFresh(30000));
  const id='D2-'+randomUUID().replaceAll('-',''),registeredAt=core.pacificNow(this.now()),date=registeredAt.slice(0,10);
  let planned,readingId;
  if(kind==='supplemental'){
   core.require(Array.isArray(spreads)&&spreads.every(x=>typeof x==='string'),'List the supplemental spread ids to draw');
   const catalogRaw=this.repo.read(sup.CATALOG),probe=cat.plan({catalogRaw,ids:spreads,readingId:'probe',date,question});
   readingId=probe.spreads[0]?.yesNo?`YN01-${date.replaceAll('-','')}-${id.slice(3,15)}`:probe.spreads[0]?.singleCard?`SC01-${date.replaceAll('-','')}-${id.slice(3,15)}`:probe.bundle?`SUP-${probe.bundle.id}-${date.replaceAll('-','')}-${id.slice(3,15)}`:sup.readingName(kind,{spreads:probe.spreads.map(x=>x.spread),id,date,cards:probe.expectedCards});
   planned=cat.plan({catalogRaw,ids:spreads,readingId,date,question});
  }else if(this.#supParent(parentId)){
   const sp=this.#supParent(parentId);planned=supclar.plan({repo:this.repo,registry:sp.registry,parentId,synthetic:this.synthetic,syntheticParent:sp.parent,syntheticPriors:sp.priors});
   readingId=supclar.readingName({parentReadingId:planned.parent.id,id,date,cards:planned.expectedCards});
  }else{
   readingId=sup.readingName(kind,{id,date});
   planned=sup.planClarifier({repo:this.repo,registry:this.synthetic?{requests:{}}:JSON.parse(this.repo.read(REGISTRY)),parentId,legacyIndexRaw:this.repo.read(sup.LEGACY_INDEX),synthetic:this.synthetic,qaPrefix:x=>this.prefix(x,'standard')});
  }
  const reg=planned.transportId?supclar.registration({id,readingId,request,registeredAt,planned,transport:sup.TRANSPORT,pins:{captureBlob:sup.PINS.capture,deckBlob:sup.PINS.deck}})
   :{...sup.registration({id,readingId,mode:kind,request,registeredAt,planned,parentId}),...(planned.bundle?{bundle:planned.bundle}:{})};
  if(batch)reg.batch=batch;
  this.db.prepare('INSERT INTO v5_reading(id,client_request_id,created_at,state,registration,kind) VALUES(?,?,?,?,?,?)').run(id,clientRequestId??null,this.now().toISOString(),'registered',JSON.stringify(reg),kind);
  this.event(id,'registered');
  if(registerOnly)return {registeredId:id};
  this.#st('reserveCommit',()=>this.#reserve(id));this.#execute(id);
  return {...this.reading(id),drawStatus:'new_draw',newCardsDrawn:true};
 }
 // Re-derive the deck plan from the archive immediately before randomization and require that it
 // still matches the registration (catalog, approval, parent and earlier clarifiers unchanged).
 #plan(id,reg){
  this.repo.ensureFresh(60000);   // the reservation was pushed moments ago; a moved remote would have refused it
  if(reg.mode==='supplemental'){
   const catalogRaw=this.repo.read(sup.CATALOG),p=cat.plan({catalogRaw,ids:reg.bundle?[reg.bundle.id]:reg.spreads.map(s=>s.spread),readingId:reg.readingId,date:reg.registeredAt.slice(0,10),question:(reg.spreads[0]?.yesNo||reg.spreads[0]?.singleCard)?reg.spreads[0].positions[0].question:undefined});
   if(p.catalogBlob!==reg.catalogBlob||!isDeepStrictEqual(p.spreads,reg.spreads))throw fail(409,'The supplemental definitions changed after registration; no cards were drawn');
   return p.plan;
  }
  if(reg.parentKind==='supplemental'){
   const sp=this.#supParent(reg.parentReadingId,id);
   const p=supclar.plan({repo:this.repo,registry:sp.registry,parentId:reg.parentReadingId,synthetic:this.synthetic,syntheticParent:sp.parent,syntheticPriors:sp.priors});
   if(p.parentPath!==reg.parentPath||core.blob(p.parentRaw)!==reg.parentBlob||!isDeepStrictEqual(p.spreads,reg.spreads))throw fail(409,'The parent reading changed after registration; no cards were drawn');
   return p.plan;
  }
  const registry=this.synthetic?{requests:{}}:JSON.parse(this.repo.read(REGISTRY));
  if(!this.synthetic)for(const [k,v] of Object.entries(registry.requests))if(v.id===id)delete registry.requests[k];
  const p=sup.planClarifier({repo:this.repo,registry,parentId:reg.parent,legacyIndexRaw:this.repo.read(sup.LEGACY_INDEX),synthetic:this.synthetic,qaPrefix:x=>this.prefix(x,'standard')});
  if(p.parentPath!==reg.parentPath||core.blob(p.parentRaw)!==reg.parentBlob||!isDeepStrictEqual(p.spreads,reg.spreads))throw fail(409,'The parent reading changed after registration; no cards were drawn');
  return p.plan;
 }
 // Supplemental parent lookup (registry in primary mode; this service's own QA records in synthetic mode).
 // `self` excludes the clarifier being planned from the prior-clarifier list.
 #supParent(parentId,self){
  if(typeof parentId!=='string')return null;
  if(!this.synthetic){
   const registry=JSON.parse(this.repo.read(REGISTRY));if(!supclar.supplementalParentEntry(registry,parentId))return null;
   if(self)for(const [k,v] of Object.entries(registry.requests))if(v.id===self)delete registry.requests[k];
   return {registry};
  }
  const rows=this.db.prepare("SELECT id,registration,archive_path FROM v5_reading WHERE kind='supplemental' AND state='archived'").all().filter(r=>r.id===parentId||JSON.parse(r.registration).readingId===parentId);
  if(rows.length!==1)return null;
  const tid=rows[0].id,priors=this.db.prepare("SELECT id,receipt FROM v5_reading WHERE kind='clarifier' AND receipt IS NOT NULL").all()
   .filter(r=>r.id!==self&&JSON.parse(r.receipt).trace.parent===tid).map(r=>JSON.parse(r.receipt).trace);
  return {registry:{requests:{}},parent:{path:rows[0].archive_path,raw:this.repo.read(rows[0].archive_path)},priors};
 }
 #parentArchive(reg){const raw=this.repo.read(reg.parentPath);core.require(raw&&core.blob(raw)===reg.parentBlob,'Parent archive changed');return JSON.parse(raw)}
 #approveSupplemental({spread,title,positions,proposalMessage,approvalMessage,supersedes,assumption,proposalId}){
  core.require(typeof spread==='string'&&/^[A-Za-z0-9_-]{2,60}$/.test(spread),'Spread id required (letters, digits, - or _)');
  core.require([proposalMessage,approvalMessage].every(x=>typeof x==='string'&&x.trim()),'The exact proposal shown to the user and the user\'s exact approval message are required');
  const approvedAt=core.pacificNow(this.now());
  const {commit,result}=this.repo.transact(repo=>{
   const catalog=JSON.parse(repo.read(sup.CATALOG)),q=sup.orderedQuestions(positions),recovered=catalog.spreads.find(d=>d.spread===spread)?.recovered;
   if(supersedes!==undefined)core.require(typeof supersedes==='string'&&supersedes!==spread,'supersedes must name the earlier version');
   let next;try{next=cat.approve(catalog,{spread,title,positions:q,proposalMessage,approvalMessage,approvedAt,supersedes,assumption,proposalId,catalogPath:sup.CATALOG})}catch(err){throw fail(400,err.message)}
   return {files:{[sup.CATALOG]:pretty(next)},message:(recovered?'Record user confirmation of archived questions for ':supersedes?'Record new version '+spread+' (supersedes '+supersedes+') with explicit user approval: ':'Record explicit user approval of exact questions for ')+spread,result:{spread,cardCount:q.length,approvedAt,...(supersedes?{supersedes}:{})}};
  });
  return {...result,state:'approved',catalogCommit:commit,note:'Approved exactly as shown. It can now be drawn with draw_supplemental.'};
 }
 #reserve(id){const st=this.#reserveStep(id);st.after(this.repo.transact(st.build).commit)}
 // Each archive step is a build (what to write, computed from the current archive) plus what to record
 // locally once its commit is confirmed, so single readings and batches share exactly the same logic.
 #reserveStep(id){
  const r=this.row(id),reg=JSON.parse(r.registration),regRaw=pretty(reg),kind=r.kind,transport=kind==='standard'?core.TRANSPORT:sup.TRANSPORT;
  const reservation=core.encode({id,registrationBlob:core.blob(regRaw),host:'service',transport,state:'executing',...(kind==='standard'?{}:{readingId:reg.readingId,mode:reg.mode})});
  return {build:repo=>{
   if(repo.exists(this.prefix(id)+'reservation.json')){
    if(!repo.read(this.prefix(id)+'reservation.json').equals(reservation))throw fail(409,'Conflicting reservation in archive');
    return {files:null};
   }
   const files={[this.regPath(id)]:regRaw,[this.prefix(id)+'reservation.json']:reservation};
   if(!this.synthetic){
    const registry=JSON.parse(repo.read(REGISTRY));
    const blocking=Object.entries(registry.requests).filter(([k,v])=>k!==reg.authorizationKey&&!TERMINAL.has(v.state)&&!(reg.batch&&v.batch===reg.batch.id));
    if(blocking.length)throw fail(409,'Another reading is outstanding in the archive ('+blocking.map(([,v])=>v.id).join(', ')+'); it must be completed or reconciled first');
    registry.requests[reg.authorizationKey]=kind==='standard'
     ?{id,state:'reserved',transport,serviceBlobs:reg.serviceBlobs,registrationBlob:core.blob(regRaw),reservationBlob:core.blob(reservation)}
     :{id,readingId:reg.readingId,mode:reg.mode,state:'reserved',transport,pins:reg.pins,...(reg.parent?{parent:reg.parent}:{}),...(reg.batch?{batch:reg.batch.id}:{}),serviceBlobs:this.serviceBlobs,registrationBlob:core.blob(regRaw),reservationBlob:core.blob(reservation)};
    files[REGISTRY]=pretty(registry);
   }
   return {files,message:'Reserve service draw '+id+' before randomization'};
  },after:commit=>{this.set(id,{state:'reserved',reservation_commit:commit});this.event(id,'reserved',{commit})}};
 }
 #execute(id){const {raw,receipt}=this.#randomize(id);this.#st('captureCommit',()=>this.#commitReceipt(id,raw,receipt))}
 // Protected draw for a reserved reading; the receipt is kept locally (and in the database) until committed.
 #randomize(id){
  const r=this.row(id),reg=JSON.parse(r.registration);
  const marker=join(this.receipts,id+'.reserved'),file=join(this.receipts,id+'.receipt.json');
  if(!existsSync(file)){
   if(existsSync(marker)){this.set(id,{state:'interrupted',error:'Draw started but no receipt was saved; outcome unknown. Never redrawn.'});this.event(id,'interrupted');throw fail(409,'Draw '+id+' was interrupted with unknown outcome; it will not be redrawn')}
   const meta={registrationBlob:core.blob(pretty(reg)),reservationBlob:core.blob(this.repo.read(this.prefix(id)+'reservation.json')??Buffer.alloc(0)),host:'service'};
   const standard=r.kind==='standard',input=standard?meta:{registration:reg,plan:this.#st('planVerify',()=>this.#plan(id,reg)),meta};
   try{this.#st('randomize',()=>execFileSync(this.python,[join(HERE,standard?'draw.py':'draw_supplementary.py'),'--id',id,'--mode',this.synthetic?'synthetic':'primary','--dir',this.receipts],{input:JSON.stringify(input),stdio:['pipe','pipe','pipe'],maxBuffer:64<<20}))}
   catch(err){if(!existsSync(file)){this.set(id,{state:'interrupted',error:'Draw process failed: '+String(err.stderr||err.message).slice(0,200)});this.event(id,'interrupted');throw fail(500,'Draw process failed for '+id+'; it will not be redrawn')}}
  }
  const raw=readFileSync(file),receipt=JSON.parse(raw);
  this.crashPoint('after_draw');
  this.set(id,{receipt:raw.toString('utf8')});this.event(id,'drawn');
  return {raw,receipt};
 }
 #commitReceipt(id,raw,receipt){const st=this.#receiptStep(id,raw,receipt);st.after(this.repo.transact(st.build).commit)}
 #receiptStep(id,raw,receipt){
  const reg=JSON.parse(this.row(id).registration),path=this.prefix(id)+'receipt.json';
  return {build:repo=>{
   if(repo.exists(path)){if(!repo.read(path).equals(raw))throw fail(500,'Archive holds a different receipt for '+id);return {files:null}}
   const files={[path]:raw};
   if(!this.synthetic){
    const registry=JSON.parse(repo.read(REGISTRY)),entry=registry.requests[reg.authorizationKey];
    if(!entry||entry.id!==id)throw fail(500,'Registry entry missing for '+id);
    Object.assign(entry,{state:receipt.trace.failed?'failed_preserved':'captured',receiptBlob:core.blob(raw)});files[REGISTRY]=pretty(registry);
   }
   return {files,message:'Preserve service capture '+id};
  },after:commit=>{
  if(receipt.trace.failed){this.set(id,{state:'failed',receipt_commit:commit,error:'Draw failed and was preserved; not redrawn'});this.event(id,'failed_preserved',{commit});throw fail(500,'Draw failed and was preserved; not redrawn')}
  const got=this.kindOf(id)==='standard'?e.status(this.db,id):{state:'n/a'};
  if(got.state==='registered_or_interrupted')e.capture(this.db,id,{trace:receipt.trace,executionOutput:receipt.executionOutput,pythonCode:receipt.pythonCode});
  this.set(id,{state:'captured',receipt_commit:commit});this.event(id,'captured',{commit});
  }};
 }
 // Bring a reading forward after a crash or lost connection, without ever drawing twice.
 #recover(id){
  const r=this.row(id);
  try{
   if(r.state==='recorded'&&r.kind==='manual')this.#commitManualCards(id);
   else if(r.state==='registered'){
    const present=(this.repo.sync(),this.repo.exists(this.prefix(id)+'reservation.json'));
    if(!present)this.#reserve(id);else this.set(id,{state:'reserved'});
    this.#execute(id);
   }else if(r.state==='reserved')this.#execute(id);
   else if(r.state==='drawn'||(r.state==='captured'&&!r.receipt_commit))this.#commitReceipt(id,Buffer.from(r.receipt),JSON.parse(r.receipt));
   else if(r.state==='completed'||r.state==='archive_pending')this.#archive(id);
  }catch(err){if(err.status===409||err.status===500)return;throw err}
 }

 // ---- complete ----------------------------------------------------------------------
 #complete(id,body,{deferArchive=false}={}){
  const r=this.row(id);
  if(['registered','reserved','drawn','recorded'].includes(r.state))this.#recover(id);
  const s=this.row(id);
  core.require(['captured','completed','archive_pending','archived'].includes(s.state),'Reading '+id+' is '+s.state+' and cannot be completed');
  const reg=JSON.parse(s.registration),receipt=JSON.parse(s.receipt),standard=s.kind==='standard';
  try{body=this.#st('validation',()=>interp.normalize(interp.schemaFor(s.kind,reg),body))}catch(err){throw fail(err.status??400,err.message)}
  const sub=s.kind==='manual'?this.#manualSubmission(reg,body):standard?core.submission(reg,receipt,this.overviews,body):this.#supplementarySubmission(id,reg,receipt,body);
  if(s.submission){
   if(!isDeepStrictEqual(JSON.parse(s.submission),sub))throw fail(409,'This reading was already completed with different interpretations; originals are immutable');
  }else{
   if(standard)e.complete(this.db,id,sub);
   this.set(id,{submission:JSON.stringify(sub),state:'completed'});this.event(id,'scored');this.crashPoint('after_score');
  }
  if(this.row(id).state!=='archived'){if(deferArchive)return {deferred:true};this.#archive(id)}
  const done=this.row(id);
  if(done.state!=='archived')return {...JSON.parse(done.completion),archive:'pending',note:'Scores are verified and stored. Archive commit will retry automatically.'};
  return JSON.parse(done.completion);
 }
 #supplementarySubmission(id,reg,receipt,body){
  core.require(body&&typeof body.summary==='string'&&Array.isArray(body.spreads),'Interpretation body required');
  const labelled=!!reg.bundle?.scoring,interpretations={summary:body.summary,spreads:body.spreads.map(x=>({spread:x?.spread,summary:x?.summary,lines:x?.lines,...(labelled?{labels:x?.labels}:{})}))};
  if(labelled)interpretations.spreads.forEach((x,i)=>{const n=reg.spreads[i]?.positions.length;
   if(!(Array.isArray(x.labels)&&x.labels.length===n&&x.labels.every(v=>Number.isInteger(v)&&v>=-2&&v<=2)))throw fail(400,`Interpretation rejected: ${x.spread??'spread '+(i+1)} needs labels: one whole number from -2 to 2 per position (${Object.entries(reg.bundle.scoring.scale).map(([k,v])=>k+' '+v).join(', ')})`)});
  if(reg.parentKind!=='supplemental'&&!reg.spreads.some(x=>x.yesNo))interpretations.spreads.forEach((x,i)=>{if(Array.isArray(x.lines)&&x.lines.some(l=>Array.isArray(l)&&l.length!==3))throw fail(400,'Interpretation rejected: spread '+(i+1)+' lines must be [shortMeaning, interpretation, alternatives]')});
  let assembled;try{assembled=this.#assemble(id,reg,receipt,interpretations)}catch(err){throw fail(400,'Interpretation rejected: '+err.message)}
  requireQuality(assembled.archive.spreads.flatMap(s=>s.positions));
  return interpretations;
 }
 #proof(id,r,reg){
  return {id,readingId:reg.readingId,status:'service_verified',transport:sup.TRANSPORT,registrationBlob:core.blob(pretty(reg)),
   reservationBlob:core.blob(this.repo.read(this.prefix(id)+'reservation.json')??Buffer.alloc(0)),receiptBlob:core.blob(Buffer.from(r.receipt)),
   receiptSha256:core.sha(Buffer.from(r.receipt)),captureCommit:r.receipt_commit,reservationCommit:r.reservation_commit,historicalLedgerEligible:false};
 }
 #assemble(id,reg,receipt,interpretations){
  const r=this.row(id),parentRaw=reg.parent?this.repo.read(reg.parentPath):null;
  if(reg.parent)core.require(parentRaw&&core.blob(parentRaw)===reg.parentBlob,'Parent archive changed');
  if(reg.parentKind==='supplemental')return {archive:supclar.assemble({reg,receipt,proof:this.#proof(id,r,reg),interpretations,parent:JSON.parse(parentRaw)}),parentRaw};
  const yn=reg.spreads.some(x=>x.yesNo);
  const a=assembleSupplementary({verified:{reg,receipt,proof:this.#proof(id,r,reg)},interpretations:{...interpretations,spreads:interpretations.spreads.map(({labels,...x})=>yn?{...x,lines:x.lines.map(l=>l.slice(0,3))}:x)},parentFile:reg.parent?{content:parentRaw.toString('utf8'),sha:reg.parentBlob}:null});
  if(yn){a.readingType='yes_no';a.spreads.forEach((s,i)=>s.positions.forEach((p,j)=>{p.determination=interpretations.spreads[i].lines[j][3].trim().toLowerCase()}));a.determination=a.spreads[0].positions[0].determination}
  if(reg.spreads.some(x=>x.singleCard))a.readingType='single_card';
  if(reg.bundle?.scoring){const scale=reg.bundle.scoring.scale;
   a.spreads.forEach((s,i)=>s.positions.forEach((p,j)=>{const v=interpretations.spreads[i].labels[j];p.labelScore=v;p.label=scale[String(v)]}));
   a.bundle={id:reg.bundle.id,version:reg.bundle.version,title:reg.bundle.title,scoring:reg.bundle.scoring};}
  // Verified by this service, not by the retired external GitHub job proof.
  a.verification.externalProtectedVerification=false;a.verification.serviceVerified=true;a.source='Service capture (pinned supplementary selection) and complete original interpretation';
  return {archive:a,parentRaw};
 }
 #archiveSupplementary(id,stepOnly=false){
  const r=this.row(id),reg=JSON.parse(r.registration),receipt=JSON.parse(r.receipt),{archive,parentRaw}=this.#assemble(id,reg,receipt,JSON.parse(r.submission));
  const bytes=pretty(archive),archiveBlob=core.blob(bytes),date=archive.timestamp.slice(0,10);
  const path=this.synthetic?this.prefix(id)+'archive.json':`readings/${date}/${archive.id}.json`;
  const scorePath=this.synthetic?this.prefix(id)+(reg.bundle?.scoring?'heatmap.json':'scores.json'):reg.bundle?.scoring?`reports/supplementary/${archive.id}-heatmap-v2.json`:`reports/supplementary/${archive.id}-scores-v1.json`;
  let scores=null,scoreBytes=null;
  if(reg.mode==='clarifier'&&reg.parentKind!=='supplemental'){
   const parent=JSON.parse(parentRaw),config=this.configRaw;
   scores=scoreClarifierDelta({parent,clarifier:archive,config:JSON.parse(config),parentBlob:reg.parentBlob,clarifierBlob:archiveBlob,configBlob:core.blob(config)});
   core.require(scores.counts.originalMatrixLookups===0&&scores.counts.clarifierMatrixLookups===89&&scores.counts.missing===0&&scores.adjusted.total.n===83&&scores.full.total.n===89,'Invalid stored score reuse');
   scoreBytes=pretty(scores);
  }
  if(reg.bundle?.scoring){scores=cat.heatmap(archive);scores.archiveBlob=archiveBlob;scoreBytes=pretty(scores)}
  const heat=reg.bundle?.scoring?scores:null;if(heat)scores=null;
  const view=sc=>sc&&{total:sc.total,equalSpread:sc.equalSpread,themeBalanced:sc.themeBalanced,spreads:sc.spreads,themes:sc.themes};
  const completion={id,readingId:archive.id,kind:reg.mode,state:'archived',archivePath:path,...(reg.parent?{parent:reg.parent}:{}),
   scores:scores?{note:'Clarifier scores: original (stored), clarifier and combined (equal weight per position). Not added to primary tracking.',adjusted:view(scores.adjusted),full:view(scores.full),spreads:Object.fromEntries(Object.entries(scores.adjusted.spreads).map(([k,v])=>[k,v]))}:null,
   ...(heat?{heatmap:{days:heat.days,weeks:heat.weeks,totals:heat.totals,averages:heat.averages,reportPath:scorePath,markdown:cat.heatmapMarkdown(heat)}}:{}),
   tracking:null,note:reg.mode==='supplemental'?'Supplemental readings are archived but not scored or added to primary tracking.':'Clarifiers are excluded from primary tracking.'};
  const step={build:repo=>{
    if(repo.exists(path)){if(!repo.read(path).equals(bytes))throw fail(500,'Archive holds a different record for '+id);return {files:null}}
    const files={[path]:bytes};if(scoreBytes)files[scorePath]=scoreBytes;
    if(!this.synthetic){
     const registry=JSON.parse(repo.read(REGISTRY)),entry=registry.requests[reg.authorizationKey];
     if(!entry||entry.id!==id)throw fail(500,'Registry entry missing for '+id);
     Object.assign(entry,{state:'completed',presentation:'service_returned',archiveBlob,archivePath:path,...(scoreBytes?{[heat?'reportBlob':'scoreBlob']:core.blob(scoreBytes)}:{}),serviceVerification:archive.verification});
     files[REGISTRY]=pretty(registry);
    }
    return {files,message:'Archive service '+reg.mode+' reading '+archive.id+(this.synthetic?' (synthetic QA)':'')};
   },
   after:commit=>{const done={...completion,archiveCommit:commit};
    this.set(id,{state:'archived',archive_path:path,archive_commit:commit,completion:JSON.stringify(done),error:null});this.event(id,'archived',{commit})},
   pending:err=>{this.set(id,{state:'archive_pending',completion:JSON.stringify({...completion,state:'scored'}),error:String(err.message).slice(0,300)});this.event(id,'archive_retry',{error:String(err.message).slice(0,300)})}};
  if(stepOnly)return step;
  try{step.after(this.repo.transact(step.build).commit)}catch(err){step.pending(err)}
 }
 #archive(id){
  if(this.kindOf(id)==='manual')return this.#archiveManual(id);
  if(this.kindOf(id)!=='standard')return this.#st('archiveCommit',()=>this.#archiveSupplementary(id));
  const r=this.row(id),reg=JSON.parse(r.registration),receipt=JSON.parse(r.receipt),sub=JSON.parse(r.submission),raw=Buffer.from(r.receipt);
  const verification={status:'service_verified',id,authorizationKey:reg.authorizationKey,transport:core.TRANSPORT,receiptPath:this.prefix(id)+'receipt.json',
   receiptBlob:core.blob(raw),receiptCommit:r.receipt_commit,reservationCommit:r.reservation_commit,runnerBlob:core.PINS.runner,serviceBlobs:this.serviceBlobs};
  const archive=core.buildArchive({config:this.config,reg,receipt,sub,verification,testing:this.synthetic});
  // The persistent working database and the clean replay must agree exactly.
  const stored=e.recover(this.db,id,'completed');
  if(stored.hash!==archive.completed.hash)throw fail(500,'Replay mismatch with stored completion for '+id);
  const bytes=pretty(archive),path=this.synthetic?this.prefix(id)+'archive.json':'readings/'+pacificDate(receipt.trace.start)+'/'+id+'.json';
  let ledger=null;
  try{
   const {commit,result}=this.repo.transact(repo=>{
    if(repo.exists(path)){
     if(!repo.read(path).equals(bytes))throw fail(500,'Archive holds a different record for '+id);
     return {files:null,result:r.completion?JSON.parse(r.completion).tracking:null};
    }
    const files={[path]:bytes};let summary=null;
    if(!this.synthetic){
     mkdirSync(dirname(repo.path(path)),{recursive:true});writeFileSync(repo.path(path),bytes);
     const out=JSON.parse(execFileSync(this.python,[join(HERE,'ledger.py'),'--root',repo.dir,'--archive',path,'--registry-key',reg.authorizationKey],{maxBuffer:512<<20}).toString());
     for(const [p,text] of Object.entries(out.files))files[p]=Buffer.from(text,'utf8');
     // Earlier transports treat only 'completed' as terminal; the result is returned to the caller here.
     const registry=JSON.parse(out.files[REGISTRY]);Object.assign(registry.requests[reg.authorizationKey],{state:'completed',presentation:'service_returned'});files[REGISTRY]=pretty(registry);
     summary=out.summary;
    }
    return {files,message:'Archive service reading '+id+(this.synthetic?' (synthetic QA)':' and append ledger'),result:summary};
   });
   ledger=result;
   const completion={...core.completionView(archive,ledger,true),archivePath:path,archiveCommit:commit};
   this.set(id,{state:'archived',archive_path:path,archive_commit:commit,completion:JSON.stringify(completion),error:null});this.event(id,'archived',{commit});
  }catch(err){
   const completion=core.completionView(archive,null);
   this.set(id,{state:'archive_pending',completion:JSON.stringify(completion),error:String(err.message).slice(0,300)});this.event(id,'archive_retry',{error:String(err.message).slice(0,300)});
  }
 }
 #retryPending(){
  for(const {id} of this.db.prepare("SELECT id FROM v5_reading WHERE state IN ('registered','reserved','drawn','recorded','completed','archive_pending')").all())this.#recover(id);
  return this.status();
 }
}
