import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {resolve,dirname,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync,chmodSync} from 'node:fs';

export const DECK = [..."Fool,Magician,High Priestess,Empress,Emperor,Hierophant,Lovers,Chariot,Strength,Hermit,Wheel of Fortune,Justice,Hanged Man,Death,Temperance,Devil,Tower,Star,Moon,Sun,Judgment,World".split(","),...["Wands","Cups","Swords","Pentacles"].flatMap(s=>"Ace Two Three Four Five Six Seven Eight Nine Ten Page Knight Queen King".split(" ").map(r=>r+" of "+s))];
export const PROTOCOL="RWS78; secrets.SystemRandom; separate fresh deck per spread; without replacement; independent 50/50 orientations";
export const require=(condition,message)=>{if(!condition)throw new Error(message)};
const nonempty=s=>typeof s==="string"&&s.trim().length>0;
const scoreValid=x=>Number.isInteger(x)&&x>=-2&&x<=2;
const canonical=x=>JSON.stringify(x,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const hash=x=>createHash("sha256").update(x).digest("hex");
const pack=x=>Buffer.from(canonical(x),"utf8");
const unpack=x=>JSON.parse(Buffer.from(x).toString("utf8"));
const qkey=q=>JSON.stringify([q.question,q.target]);
const timestamp=s=>{require(typeof s==="string"&&/(Z|[+-]\d\d:\d\d)$/.test(s)&&Number.isFinite(Date.parse(s)),"Offset-aware timestamp required");return Date.parse(s)};
const get=(db,sql,...args)=>db.prepare(sql).get(...args);
const all=(db,sql,...args)=>db.prepare(sql).all(...args);
const run=(db,sql,...args)=>db.prepare(sql).run(...args);
function transaction(db,fn){db.exec("BEGIN IMMEDIATE");try{const x=fn();db.exec("COMMIT");return x}catch(e){db.exec("ROLLBACK");throw e}}
function immutable(db,table){for(const action of ["UPDATE","DELETE"])db.exec("CREATE TRIGGER IF NOT EXISTS immutable_"+table+"_"+action+" BEFORE "+action+" ON "+table+" BEGIN SELECT RAISE(ABORT,'append only'); END")}
export function open(path){
 const p=resolve(path),root=dirname(fileURLToPath(import.meta.url)),rel=relative(root,p);
 require(rel===".."||rel.startsWith("../")||isAbsolute(rel),"Database must be outside source checkout");
 mkdirSync(dirname(p),{recursive:true,mode:0o700});
 const db=new DatabaseSync(p);chmodSync(p,0o600);
 db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS v2_config(hash TEXT PRIMARY KEY,body BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS v2_intent(id TEXT PRIMARY KEY,config_hash TEXT NOT NULL REFERENCES v2_config(hash),body BLOB NOT NULL,hash TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS v2_capture(id TEXT PRIMARY KEY REFERENCES v2_intent(id),body BLOB NOT NULL,hash TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS v2_failure(id TEXT PRIMARY KEY REFERENCES v2_intent(id),body BLOB NOT NULL,hash TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS v2_completed(id TEXT PRIMARY KEY REFERENCES v2_capture(id),dataset TEXT NOT NULL,config_hash TEXT NOT NULL,time TEXT NOT NULL,body BLOB NOT NULL,hash TEXT NOT NULL,metrics BLOB NOT NULL);
 CREATE INDEX IF NOT EXISTS v2_lookup ON v2_completed(dataset,config_hash,time);
 CREATE TABLE IF NOT EXISTS v2_scores(id TEXT NOT NULL REFERENCES v2_completed(id),spread TEXT NOT NULL,position INTEGER NOT NULL,question_key TEXT NOT NULL,theme TEXT,eligible INTEGER NOT NULL,adjusted INTEGER NOT NULL,score INTEGER,PRIMARY KEY(id,spread,position));
 CREATE TABLE IF NOT EXISTS v2_correction(id TEXT PRIMARY KEY,batch TEXT NOT NULL REFERENCES v2_intent(id),kind TEXT NOT NULL,body BLOB NOT NULL,hash TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS v2_clarifier_intent(id TEXT PRIMARY KEY,parent TEXT NOT NULL REFERENCES v2_capture(id),spread TEXT NOT NULL,position INTEGER NOT NULL,body BLOB NOT NULL,hash TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS v2_clarifier_capture(id TEXT PRIMARY KEY REFERENCES v2_clarifier_intent(id),parent TEXT NOT NULL,spread TEXT NOT NULL,card TEXT NOT NULL,body BLOB NOT NULL,hash TEXT NOT NULL,UNIQUE(parent,spread,card));
 CREATE TABLE IF NOT EXISTS v2_clarifier_complete(id TEXT PRIMARY KEY REFERENCES v2_clarifier_capture(id),body BLOB NOT NULL,hash TEXT NOT NULL);
 `);
 for(const t of ["config","intent","capture","failure","completed","scores","correction","clarifier_intent","clarifier_capture","clarifier_complete"])immutable(db,"v2_"+t);
 return db;
}
function validateBundle(b){
 require(nonempty(b.version)&&nonempty(b.matrixVersion)&&typeof b.productionApproved==="boolean"&&nonempty(b.dataset),"Missing config version, approval or dataset");
 require(Array.isArray(b.spreads)&&b.spreads.length&&new Set(b.spreads.map(s=>s.spread)).size===b.spreads.length,"Invalid spreads");
 if(b.standard105)require(b.spreads.length===11&&b.spreads.reduce((n,s)=>n+s.positions.length,0)===105&&b.spreads[0].positions.length===13,"Standard 105 composition");
 if(b.paired14){
 const names=["Initiation-W1","Initiation-W2","Receptiveness-W1","Receptiveness-W2"];
 require(b.spreads.length===4&&b.spreads.every((s,i)=>s.spread===names[i]&&s.positions.length===7),"Canonical paired communication: four independent seven-card decks");
 const dates=b.spreads.slice(0,2).flatMap(s=>s.positions.map(p=>p.date));
 require(dates.every((d,i)=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+"T00:00:00Z").toISOString().slice(0,10)===d&&(!i||Date.parse(d)-Date.parse(dates[i-1])===86400000)),"Communication dates must be consecutive");
 require(JSON.stringify(dates)===JSON.stringify(b.spreads.slice(2).flatMap(s=>s.positions.map(p=>p.date))),"Communication dates differ");
 }
 if(b.benchmark){require(nonempty(b.benchmark.version)&&nonempty(b.benchmark.sourceHash)&&Number.isFinite(b.benchmark.positionWeighted)&&Number.isFinite(b.benchmark.themeBalanced),"Unpinned benchmark");}
 if(b.mirror)require(b.spreads.every(s=>s.positions.every(q=>typeof q.comparisonEligible==="boolean"&&nonempty(q.originalQuestion))),"Mirror mapping required");
 for(const s of b.spreads){require(nonempty(s.spread)&&s.positions.length>0&&s.positions.length<=78,"Spread identity/count");
 for(const [i,q] of s.positions.entries()){require(q.position===i+1&&nonempty(q.question)&&(!q.eligible||nonempty(q.target))&&typeof q.eligible==="boolean"&&typeof q.adjusted==="boolean"&&(!q.adjusted||q.eligible),"Invalid question");
 if(q.eligible){const a=b.matrix[qkey(q)];require(nonempty(q.theme)&&Array.isArray(a)&&a.length===156&&a.every(scoreValid),"Missing/incomplete matrix");}}}
 return b;
}
function insertImmutable(db,table,id,body,sql,args){
 const bytes=pack(body),h=hash(bytes),old=get(db,"SELECT hash FROM "+table+" WHERE id=?",id);
 if(old){require(old.hash===h,"Conflicting retry: "+id);return h;}
 run(db,sql,...args,bytes,h);return h;
}
function stored(db,table,id){
 const row=get(db,"SELECT body,hash FROM "+table+" WHERE id=?",id);
 require(row&&hash(row.body)===row.hash,"Missing/corrupt "+table+" "+id);
 return {body:unpack(row.body),hash:row.hash};
}
function config(db,h){const row=get(db,"SELECT body FROM v2_config WHERE hash=?",h);require(row&&hash(row.body)===h,"Missing/corrupt config");return unpack(row.body)}
export function register(db,b){validateBundle(b);const bytes=pack(b),h=hash(bytes);run(db,"INSERT OR IGNORE INTO v2_config VALUES(?,?)",h,bytes);return {configHash:h,productionApproved:b.productionApproved}}
export function intent(db,id,h){
 require(nonempty(id),"Missing id");const b=config(db,h);
 return transaction(db,()=>{const old=get(db,"SELECT config_hash FROM v2_intent WHERE id=?",id);if(old){require(old.config_hash===h,"Config conflict");return stored(db,"v2_intent",id).body}
 const body={id,configHash:h,protocol:PROTOCOL,registeredAt:new Date().toISOString(),spreads:b.spreads.map(s=>({spread:s.spread,positions:s.positions.map(p=>({position:p.position,question:p.question,...(p.date?{date:p.date}:{})}))}))};
 insertImmutable(db,"v2_intent",id,body,"INSERT INTO v2_intent VALUES(?,?,?,?)",[id,h]);return body;});
}
function checkTrace(b,id,t){
 require(t.id===id&&t.protocol===PROTOCOL&&t.failed===false&&timestamp(t.end)>=timestamp(t.start),"Trace identity/protocol/time mismatch");
 require(Array.isArray(t.results)&&t.results.length===b.spreads.length,"Wrong spread count");
 require(new Set(t.results.map(s=>s.readingId)).size===t.results.length&&new Set(t.results.map(s=>s.deckSession)).size===t.results.length,"Duplicate session IDs");
 let n=0;for(const [i,s] of t.results.entries()){
 const d=b.spreads[i];require(s.spread===d.spread&&nonempty(s.readingId)&&nonempty(s.deckSession)&&Array.isArray(s.cards)&&s.cards.length===d.positions.length,"Spread mismatch");
 require(new Set(s.cards.map(c=>c[0])).size===s.cards.length&&s.cards.every(c=>Array.isArray(c)&&c.length===2&&DECK.includes(c[0])&&["U","R"].includes(c[1])),"Invalid/duplicate card");
 n+=s.cards.length;}require(n===t.cardCount,"Card count mismatch");
}
function execution(payload){require(nonempty(payload.pythonCode)&&nonempty(payload.executionOutput)&&payload.trace&&canonical(JSON.parse(payload.executionOutput))===canonical(payload.trace),"Execution trace/output mismatch");}
export function capture(db,id,payload){
 execution(payload);
 return transaction(db,()=>{const i=stored(db,"v2_intent",id).body;require(!get(db,"SELECT 1 FROM v2_failure WHERE id=?",id),"Failed attempt cannot be redrawn");
 require(!get(db,"SELECT 1 FROM v2_correction WHERE batch=? AND kind='invalidate'",id),"Invalidated");
 checkTrace(config(db,i.configHash),id,payload.trace);
 const body={...payload,configHash:i.configHash,verification:"protocol-reported; structurally trace-matched, not independently RNG-verified"};
 const h=insertImmutable(db,"v2_capture",id,body,"INSERT INTO v2_capture VALUES(?,?,?)",[id]);
 return {id,sha256:h,state:"captured"};});
}
export function failure(db,id,payload){
 execution(payload);require(payload.trace.id===id&&payload.trace.failed===true,"Failure trace required");
 return transaction(db,()=>{stored(db,"v2_intent",id);require(!get(db,"SELECT 1 FROM v2_capture WHERE id=?",id),"Already captured");const h=insertImmutable(db,"v2_failure",id,payload,"INSERT INTO v2_failure VALUES(?,?,?)",[id]);return {id,sha256:h,state:"failed"};});
}
function metric(rows){const n=rows.length,known=rows.filter(r=>scoreValid(r.score)),sum=known.length===n?known.reduce((a,r)=>a+r.score,0):null;return {eligible:n,known:known.length,missing:n-known.length,sum,index:n&&sum!==null?50*sum/n:null}}
const mean=a=>a.length&&a.every(x=>x!==null)?a.reduce((s,x)=>s+x,0)/a.length:null;
function group(rows,key){const m=new Map;for(const r of rows){const k=r[key];if(!m.has(k))m.set(k,[]);m.get(k).push(r)}return Object.fromEntries([...m].sort(([a],[b])=>String(a).localeCompare(String(b))).map(([k,v])=>[k,metric(v)]))}
export function metrics(rows,adjusted=true,common=null){
 const rs=rows.filter(r=>r.eligible&&(!adjusted||r.adjusted)&&(!common||common.has(r.questionKey))),spreads=group(rs,"spread"),themes=group(rs,"theme"),m=metric(rs);
 return {...m,positionWeighted:m.index,equalSpreadWeighted:mean(Object.values(spreads).map(x=>x.index)),themeBalanced:mean(Object.values(themes).map(x=>x.index)),spreads,themes};
}
export function complete(db,id,submission){
 const result=transaction(db,()=>{const i=stored(db,"v2_intent",id).body,c=stored(db,"v2_capture",id),b=config(db,i.configHash),t=c.body.trace;
 require(!get(db,"SELECT 1 FROM v2_correction WHERE batch=? AND kind='invalidate'",id),"Invalidated");
 require(nonempty(submission.summary)&&Array.isArray(submission.spreads)&&submission.spreads.length===b.spreads.length,"Missing interpretation/summary");
 const rows=[],records=[];
 for(const [j,s] of b.spreads.entries()){const v=submission.spreads[j],trace=t.results[j];require(v.spread===s.spread&&nonempty(v.summary)&&v.positions.length===s.positions.length,"Spread narrative mismatch");
 const positions=s.positions.map((q,k)=>{const p=v.positions[k],[card,orientation]=trace.cards[k];require(p.position===q.position&&p.question===q.question&&p.card===card&&p.orientation===orientation&&nonempty(p.interpretation)&&nonempty(p.alternatives),"Position narrative mismatch");
 const score=q.eligible?b.matrix[qkey(q)][2*DECK.indexOf(card)+(orientation==="R"?1:0)]:null;
 rows.push({spread:s.spread,position:q.position,questionKey:qkey(q),theme:q.theme??null,eligible:q.eligible,adjusted:q.adjusted,score,strict:q.comparisonEligible===true});
 return {...p,score,target:q.target,theme:q.theme??null,eligible:q.eligible,adjusted:q.adjusted,strict:q.comparisonEligible===true,...(q.date?{date:q.date}:{})};});
 records.push({spread:s.spread,readingId:trace.readingId,deckSession:trace.deckSession,positions,summary:v.summary});}
 const m={full:metrics(rows,false),adjusted:metrics(rows),...(b.mirror?{strict:metrics(rows.filter(r=>r.strict))}:{}),matrixVersion:b.matrixVersion,productionApproved:b.productionApproved};
 const a={schema:2,id,dataset:b.dataset,configHash:i.configHash,captureHash:c.hash,capture:c.body,submission,records,metrics:m,testing:!!b.testing,paired14:!!b.paired14,mirror:!!b.mirror};
 const bytes=pack(a),h=hash(bytes),old=get(db,"SELECT hash FROM v2_completed WHERE id=?",id);
 if(old){require(old.hash===h,"Conflicting completion");return}
 run(db,"INSERT INTO v2_completed VALUES(?,?,?,?,?,?,?)",id,b.dataset,i.configHash,t.start,bytes,h,pack(m));
 for(const r of rows)run(db,"INSERT INTO v2_scores VALUES(?,?,?,?,?,?,?,?)",id,r.spread,r.position,r.questionKey,r.theme,+r.eligible,+r.adjusted,r.score);
 });
 return verify(db,id);
}
export function verify(db,id){const a=stored(db,"v2_completed",id),c=stored(db,"v2_capture",id);
 require(a.body.captureHash===c.hash&&canonical(a.body.capture)===canonical(c.body),"Capture mismatch");
 const rows=all(db,"SELECT spread,position,question_key AS questionKey,theme,eligible,adjusted,score FROM v2_scores WHERE id=?",id);
 require(rows.length===c.body.trace.cardCount&&canonical(metrics(rows))===canonical(a.body.metrics.adjusted)&&canonical(metrics(rows,false))===canonical(a.body.metrics.full),"Score projection mismatch");
 if(a.body.mirror){const strict=new Set(a.body.records.flatMap(s=>s.positions.filter(p=>p.strict).map(p=>JSON.stringify([s.spread,p.position]))));require(canonical(metrics(rows.filter(r=>strict.has(JSON.stringify([r.spread,r.position])))))===canonical(a.body.metrics.strict),"Strict mirror projection mismatch");}
 const m=get(db,"SELECT metrics FROM v2_completed WHERE id=?",id);require(canonical(unpack(m.metrics))===canonical(a.body.metrics),"Metrics mismatch");
 return {id,sha256:a.hash,cards:rows.length,metrics:a.body.metrics,state:"verified_local_commit"};
}
export function status(db,id){for(const [t,state] of [["completed","completed"],["capture","captured"],["failure","failed"],["intent","registered_or_interrupted"]]){const row=get(db,"SELECT hash FROM v2_"+t+" WHERE id=?",id);if(row)return {id,state,sha256:row.hash,invalidated:!!get(db,"SELECT 1 FROM v2_correction WHERE batch=? AND kind='invalidate'",id)}}return {id,state:"unknown"}}
export function correction(db,id,batch,reason){require(nonempty(id)&&nonempty(reason),"Correction identity/reason required");return transaction(db,()=>{stored(db,"v2_intent",batch);const body={id,batch,kind:"invalidate",reason};const h=insertImmutable(db,"v2_correction",id,body,"INSERT INTO v2_correction VALUES(?,?,?,?,?)",[id,batch,"invalidate"]);return {id,sha256:h}})}
export function report(db,dataset,h,view="adjusted"){
 require(["full","adjusted","strict"].includes(view),"Unknown view");const b=config(db,h);require(view!=="strict"||b.mirror,"Strict view requires mirror configuration");
 const ss=all(db,"SELECT id,time,metrics FROM v2_completed c WHERE dataset=? AND config_hash=? AND NOT EXISTS(SELECT 1 FROM v2_correction WHERE batch=c.id AND kind='invalidate')",dataset,h).map(r=>({id:r.id,time:r.time,...unpack(r.metrics)[view]})).sort((a,b)=>timestamp(a.time)-timestamp(b.time));
 const days=new Map;for(const r of ss){const day=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(r.time));if(!days.has(day))days.set(day,[]);days.get(day).push(r)}
 const fields=["positionWeighted","equalSpreadWeighted","themeBalanced"],avg=rs=>Object.fromEntries(fields.map(f=>[f,mean(rs.map(r=>r[f]))]));
 const daily=[...days].map(([date,rs])=>({date,sessions:rs.length,...avg(rs)}));
 return {dataset,configHash:h,view,benchmark:b.benchmark??null,testing:!!b.testing,sessions:ss,daily,equalSession:avg(ss),equalDay:avg(daily)};
}
export function clarifierIntent(db,id,parent,spread,position,question){
 require(nonempty(id)&&nonempty(question)&&Number.isInteger(position),"Explicit clarifier question and parent position required");
 return transaction(db,()=>{const c=stored(db,"v2_capture",parent).body;
 require(!get(db,"SELECT 1 FROM v2_correction WHERE batch=? AND kind='invalidate'",parent),"Invalidated parent");
 const old=get(db,"SELECT 1 FROM v2_clarifier_intent WHERE id=?",id);
 if(old){const b=stored(db,"v2_clarifier_intent",id).body;require(b.parent===parent&&b.spread===spread&&b.position===position&&b.question===question,"Clarifier conflict");return b}
 require(!get(db,"SELECT 1 FROM v2_clarifier_intent i WHERE parent=? AND spread=? AND NOT EXISTS(SELECT 1 FROM v2_clarifier_capture c WHERE c.id=i.id)",parent,spread),"Unresolved clarifier attempt; no second draw");
 const s=c.trace.results.find(s=>s.spread===spread);require(s&&position>=1&&position<=s.cards.length,"Invalid parent position");
 const used=new Set([...s.cards.map(c=>c[0]),...all(db,"SELECT card FROM v2_clarifier_capture WHERE parent=? AND spread=?",parent,spread).map(r=>r.card)]),remaining=DECK.filter(c=>!used.has(c));require(remaining.length,"Deck exhausted");
 const b={id,parent,spread,position,question,deckSession:s.deckSession,remaining};
 insertImmutable(db,"v2_clarifier_intent",id,b,"INSERT INTO v2_clarifier_intent VALUES(?,?,?,?,?,?)",[id,parent,spread,position]);return b;});
}
export function clarifierCapture(db,id,payload){
 execution(payload);return transaction(db,()=>{const i=stored(db,"v2_clarifier_intent",id).body,t=payload.trace;
 require(t.id===id&&t.parent===i.parent&&t.spread===i.spread&&t.position===i.position&&t.deckSession===i.deckSession&&t.protocol===PROTOCOL&&t.failed===false&&timestamp(t.end)>=timestamp(t.start)&&i.remaining.includes(t.card)&&["U","R"].includes(t.orientation),"Clarifier trace mismatch");
 const b={...payload,verification:"protocol-reported; structurally trace-matched"};
 const h=insertImmutable(db,"v2_clarifier_capture",id,b,"INSERT INTO v2_clarifier_capture VALUES(?,?,?,?,?,?)",[id,i.parent,i.spread,t.card]);return {id,sha256:h,state:"captured"};});
}
export function clarifierComplete(db,id,interpretation,alternatives,summary){
 require([interpretation,alternatives,summary].every(nonempty),"Full clarifier narrative required");
 return transaction(db,()=>{const i=stored(db,"v2_clarifier_intent",id),c=stored(db,"v2_clarifier_capture",id);const b={intent:i.body,capture:c.body,captureHash:c.hash,interpretation,alternatives,summary,drawType:"clarifier",excludedFromPrimary:true};const h=insertImmutable(db,"v2_clarifier_complete",id,b,"INSERT INTO v2_clarifier_complete VALUES(?,?,?)",[id]);require(stored(db,"v2_clarifier_complete",id).hash===h,"Clarifier readback failed");return {id,sha256:h,state:"verified_local_commit"}});
}

export function recover(db,id,kind="capture"){
 require(["intent","capture","failure","completed","clarifier_intent","clarifier_capture","clarifier_complete"].includes(kind),"Unknown recovery type");
 return stored(db,"v2_"+kind,id);
}
