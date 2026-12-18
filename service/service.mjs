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
   CREATE TABLE IF NOT EXISTS v5_event(seq INTEGER PRIMARY KEY AUTOINCREMENT,reading TEXT NOT NULL,at TEXT NOT NULL,event TEXT NOT NULL,detail TEXT);
   CREATE TRIGGER IF NOT EXISTS immutable_v5_event_UPDATE BEFORE UPDATE ON v5_event BEGIN SELECT RAISE(ABORT,'append only'); END;
   CREATE TRIGGER IF NOT EXISTS immutable_v5_event_DELETE BEFORE DELETE ON v5_event BEGIN SELECT RAISE(ABORT,'append only'); END;`);
  this.repo.init();
  this.configRaw=this.repo.read(CONFIG);this.overviewsRaw=this.repo.read(OVERVIEWS);
  if(!this.configRaw||core.blob(this.configRaw)!==core.PINS.config)throw new Error('Pinned TRACK105 configuration missing or changed in archive');
  if(!this.overviewsRaw||core.blob(this.overviewsRaw)!==core.PINS.overviews)throw new Error('Pinned question overviews missing or changed in archive');
  this.config=JSON.parse(this.configRaw);this.overviews=JSON.parse(this.overviewsRaw);
  const b=structuredClone(this.config);if(this.synthetic){b.dataset='synthetic-transport-replay';b.testing=true}
  this.configHash=e.register(this.db,b).configHash;
  this.serviceBlobs=Object.fromEntries(['service.mjs','core.mjs','draw.py','ledger.py','archive-git.mjs','interpretation.mjs'].map(f=>[f,core.blob(readFileSync(join(HERE,f)))]));
  for(const [k,f] of [['runtime','../runtime.mjs'],['reporting','../reporting.mjs'],['standardOutput','../bridge/standard-output.mjs'],['chartData','../bridge/chart-data.mjs'],['interpretation','interpretation.mjs'],['runner','../draw-transport-v2/runner.py']])
   if(core.blob(readFileSync(join(HERE,f)))!==core.PINS[k])throw new Error('Pinned module changed: '+f);
  return this;
 }
 // Serialize every mutating operation; one reading pipeline at a time.
 exclusive(fn){const run=this.busy.then(fn,fn);this.busy=run.catch(()=>{});return run}
 row(id){const r=this.db.prepare('SELECT * FROM v5_reading WHERE id=?').get(id);if(!r)throw fail(404,'Unknown reading');return r}
 set(id,fields){const k=Object.keys(fields);this.db.prepare('UPDATE v5_reading SET '+k.map(x=>x+'=?').join(',')+' WHERE id=?').run(...k.map(x=>fields[x]),id)}
 event(id,event,detail=null){this.db.prepare('INSERT INTO v5_event(reading,at,event,detail) VALUES(?,?,?,?)').run(id,this.now().toISOString(),event,detail&&JSON.stringify(detail))}
 prefix(id){return this.synthetic?'qa/service-v5/'+id+'/':'draw-v2/service-captures/'+id+'/'}
 regPath(id){return this.synthetic?this.prefix(id)+'registration.json':'draw-v2/registrations/'+id+'/registration.json'}

 // ---- public operations -------------------------------------------------------------
 draw({request,clientRequestId}){return this.exclusive(()=>this.#draw(request,clientRequestId))}
 complete(id,body){return this.exclusive(()=>this.#complete(id,body))}
 retryPending(){return this.exclusive(()=>this.#retryPending())}
 reading(id){
  const r=this.row(id),out={id,state:r.state,createdAt:r.created_at};
  if(r.receipt)out.draw=core.drawView(JSON.parse(r.registration),JSON.parse(r.receipt),this.overviews);
  if(r.completion)out.result=JSON.parse(r.completion);
  if(r.error)out.error=r.error;
  return out;
 }
 presentation(id){
  const r=this.row(id);if(!r.archive_path)throw fail(409,'Reading not completed');
  const a=JSON.parse(this.repo.read(r.archive_path)??'null');if(!a)throw fail(503,'Archive not available locally');
  return {id,markdown:a.presentation.markdown,themeSnapshot:a.presentation.themeSnapshot};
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
  if(clientRequestId){const r=this.db.prepare('SELECT id FROM v5_reading WHERE client_request_id=?').get(clientRequestId);if(r){this.#recover(r.id);return {...this.reading(r.id),existing:true}}}
  const open=this.db.prepare("SELECT id FROM v5_reading WHERE state NOT IN ('archived','failed') ORDER BY created_at LIMIT 1").get();
  if(open){
   this.#recover(open.id);const v=this.reading(open.id);
   if(v.state==='interrupted')throw fail(409,'A previous draw '+open.id+' was interrupted with unknown outcome. It must be reviewed before another draw; it will never be redrawn.');
   if(['captured','completed','archive_pending'].includes(v.state))return {...v,existing:true,note:'An earlier reading is still open. These are its verified cards; complete it before a new draw.'};
   throw fail(503,'Reading '+open.id+' is '+v.state+' and the private archive could not be reached to finish it. Retry shortly; no new cards will be drawn until it is resolved.');
  }
  const id='D2-'+randomUUID().replaceAll('-',''),registeredAt=core.pacificNow(this.now());
  const reg=core.registration({id,config:this.config,configRaw:this.configRaw,request,registeredAt,serviceBlobs:this.serviceBlobs});
  e.intent(this.db,id,this.configHash);
  this.db.prepare('INSERT INTO v5_reading(id,client_request_id,created_at,state,registration) VALUES(?,?,?,?,?)').run(id,clientRequestId??null,this.now().toISOString(),'registered',JSON.stringify(reg));
  this.event(id,'registered');this.crashPoint('after_register');
  this.#reserve(id);this.crashPoint('after_reserve');
  this.#execute(id);
  return this.reading(id);
 }
 #reserve(id){
  const r=this.row(id),reg=JSON.parse(r.registration),regRaw=pretty(reg);
  const reservation=core.encode({id,registrationBlob:core.blob(regRaw),host:'service',transport:core.TRANSPORT,state:'executing'});
  const {commit}=this.repo.transact(repo=>{
   if(repo.exists(this.prefix(id)+'reservation.json')){
    if(!repo.read(this.prefix(id)+'reservation.json').equals(reservation))throw fail(409,'Conflicting reservation in archive');
    return {files:null};
   }
   const files={[this.regPath(id)]:regRaw,[this.prefix(id)+'reservation.json']:reservation};
   if(!this.synthetic){
    const registry=JSON.parse(repo.read(REGISTRY));
    const blocking=Object.entries(registry.requests).filter(([k,v])=>k!==reg.authorizationKey&&!TERMINAL.has(v.state));
    if(blocking.length)throw fail(409,'Another reading is outstanding in the archive ('+blocking.map(([,v])=>v.id).join(', ')+'); it must be completed or reconciled first');
    registry.requests[reg.authorizationKey]={id,state:'reserved',transport:core.TRANSPORT,serviceBlobs:reg.serviceBlobs,registrationBlob:core.blob(regRaw),reservationBlob:core.blob(reservation)};
    files[REGISTRY]=pretty(registry);
   }
   return {files,message:'Reserve service draw '+id+' before randomization'};
  });
  this.set(id,{state:'reserved',reservation_commit:commit});this.event(id,'reserved',{commit});
 }
 #execute(id){
  const r=this.row(id),reg=JSON.parse(r.registration);
  const marker=join(this.receipts,id+'.reserved'),file=join(this.receipts,id+'.receipt.json');
  if(!existsSync(file)){
   if(existsSync(marker)){this.set(id,{state:'interrupted',error:'Draw started but no receipt was saved; outcome unknown. Never redrawn.'});this.event(id,'interrupted');throw fail(409,'Draw '+id+' was interrupted with unknown outcome; it will not be redrawn')}
   const meta={registrationBlob:core.blob(pretty(reg)),reservationBlob:core.blob(this.repo.read(this.prefix(id)+'reservation.json')??Buffer.alloc(0)),host:'service'};
   try{execFileSync(this.python,[join(HERE,'draw.py'),'--id',id,'--mode',this.synthetic?'synthetic':'primary','--dir',this.receipts],{input:JSON.stringify(meta),stdio:['pipe','pipe','pipe'],maxBuffer:64<<20})}
   catch(err){if(!existsSync(file)){this.set(id,{state:'interrupted',error:'Draw process failed: '+String(err.stderr||err.message).slice(0,200)});this.event(id,'interrupted');throw fail(500,'Draw process failed for '+id+'; it will not be redrawn')}}
  }
  const raw=readFileSync(file),receipt=JSON.parse(raw);
  this.crashPoint('after_draw');
  this.set(id,{receipt:raw.toString('utf8')});this.event(id,'drawn');
  this.#commitReceipt(id,raw,receipt);
 }
 #commitReceipt(id,raw,receipt){
  const reg=JSON.parse(this.row(id).registration),path=this.prefix(id)+'receipt.json';
  const {commit}=this.repo.transact(repo=>{
   if(repo.exists(path)){if(!repo.read(path).equals(raw))throw fail(500,'Archive holds a different receipt for '+id);return {files:null}}
   const files={[path]:raw};
   if(!this.synthetic){
    const registry=JSON.parse(repo.read(REGISTRY)),entry=registry.requests[reg.authorizationKey];
    if(!entry||entry.id!==id)throw fail(500,'Registry entry missing for '+id);
    Object.assign(entry,{state:receipt.trace.failed?'failed_preserved':'captured',receiptBlob:core.blob(raw)});files[REGISTRY]=pretty(registry);
   }
   return {files,message:'Preserve service capture '+id};
  });
  if(receipt.trace.failed){this.set(id,{state:'failed',receipt_commit:commit,error:'Draw failed and was preserved; not redrawn'});this.event(id,'failed_preserved',{commit});throw fail(500,'Draw failed and was preserved; not redrawn')}
  const got=e.status(this.db,id);
  if(got.state==='registered_or_interrupted')e.capture(this.db,id,{trace:receipt.trace,executionOutput:receipt.executionOutput,pythonCode:receipt.pythonCode});
  this.set(id,{state:'captured',receipt_commit:commit});this.event(id,'captured',{commit});
 }
 // Bring a reading forward after a crash or lost connection, without ever drawing twice.
 #recover(id){
  const r=this.row(id);
  try{
   if(r.state==='registered'){
    const present=(this.repo.sync(),this.repo.exists(this.prefix(id)+'reservation.json'));
    if(!present)this.#reserve(id);else this.set(id,{state:'reserved'});
    this.#execute(id);
   }else if(r.state==='reserved')this.#execute(id);
   else if(r.state==='drawn'||(r.state==='captured'&&!r.receipt_commit))this.#commitReceipt(id,Buffer.from(r.receipt),JSON.parse(r.receipt));
   else if(r.state==='completed'||r.state==='archive_pending')this.#archive(id);
  }catch(err){if(err.status===409||err.status===500)return;throw err}
 }

 // ---- complete ----------------------------------------------------------------------
 #complete(id,body){
  const r=this.row(id);
  if(['registered','reserved','drawn'].includes(r.state))this.#recover(id);
  const s=this.row(id);
  core.require(['captured','completed','archive_pending','archived'].includes(s.state),'Reading '+id+' is '+s.state+' and cannot be completed');
  const reg=JSON.parse(s.registration),receipt=JSON.parse(s.receipt);
  const sub=core.submission(reg,receipt,this.overviews,body);
  if(s.submission){
   if(!isDeepStrictEqual(JSON.parse(s.submission),sub))throw fail(409,'This reading was already completed with different interpretations; originals are immutable');
  }else{
   e.complete(this.db,id,sub);
   this.set(id,{submission:JSON.stringify(sub),state:'completed'});this.event(id,'scored');this.crashPoint('after_score');
  }
  if(this.row(id).state!=='archived')this.#archive(id);
  const done=this.row(id);
  if(done.state!=='archived')return {...JSON.parse(done.completion),archive:'pending',note:'Scores are verified and stored. Archive commit will retry automatically.'};
  return JSON.parse(done.completion);
 }
 #archive(id){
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
  for(const {id} of this.db.prepare("SELECT id FROM v5_reading WHERE state IN ('registered','reserved','drawn','completed','archive_pending')").all())this.#recover(id);
  return this.status();
 }
}
