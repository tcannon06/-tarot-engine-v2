// Private archive repository (tarot-log) access through the git CLI.
// Every write is one commit pushed without force: a moved remote rejects the push (head lease),
// and the change is recomputed on the new head. After a push the remote branch head is read back
// and must equal the local commit, which pins every committed byte.
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync,readFileSync,rmSync,statfsSync,readdirSync,statSync} from 'node:fs';
import {dirname,join} from 'node:path';

export const TRANSIENT=/returned error: (5\d\d|429)|unable to access|Could not resolve host|Connection (reset|refused|timed out)|timed out|early EOF|RPC failed|hung up unexpectedly|gnutls|SSL|TLS|Temporary failure/i;
const RETRY_DELAYS=(process.env.TAROT_GIT_RETRY_DELAYS??'1000,2000,4000,8000').split(',').filter(Boolean).map(Number);
const FRESH_MS=Number(process.env.TAROT_FRESH_MS??120000);
const sleep=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
export class ArchiveRepo{
 constructor({dir,remote,branch='main',token=null,author='tarot-service'}){
  Object.assign(this,{dir,remote,branch,token,author});
 }
 // Network commands (fetch, ls-remote, push) retry transient GitHub/network failures with bounded
 // exponential backoff. A retried push re-sends the same commit, so it can never create a second
 // write; a real rejection (moved head) is not transient and returns immediately.
 git(args,{input,allowFail=false}={}){
  const auth=this.token?['-c','http.extraHeader=Authorization: Basic '+Buffer.from('x-access-token:'+this.token).toString('base64')]:[];
  const network=['fetch','ls-remote','push'].includes(args[0]),delays=network?RETRY_DELAYS:[],t0=performance.now();
  try{for(let i=0;;i++){
   try{return execFileSync('git',[...auth,'-c','core.hooksPath=/dev/null','-c','core.autocrlf=false','-C',this.dir,...args],{input,stdio:['pipe','pipe','pipe'],maxBuffer:256<<20}).toString()}
   catch(err){
    const m=String(err.stderr||err.message).replace(/x-access-token:[^@\s]+/g,'***'),transient=TRANSIENT.test(m);
    if(transient&&i<delays.length){this.timing&&(this.timing.retries++);sleep(delays[i]);continue}
    if(allowFail&&!transient)return null;
    throw Object.assign(new Error('git '+args[0]+' failed: '+m.slice(0,300)),{transient});
   }
  }}finally{const ms=performance.now()-t0;if(this.timing){const k=network?'github':'local';this.timing[k].count++;this.timing[k].ms+=ms;if(network)this.timing.github.by[args[0]]=(this.timing.github.by[args[0]]??0)+1}}
 }
 // Disk usage of the data volume and of this working copy's .git (bytes).
 disk(withGit=true){let free=null,total=null;try{const f=statfsSync(dirname(this.dir));free=f.bavail*f.bsize;total=f.blocks*f.bsize}catch{}
  const walk=d=>{let n=0;try{for(const e of readdirSync(d,{withFileTypes:true})){const q=join(d,e.name);n+=e.isDirectory()?walk(q):statSync(q).size}}catch{}return n};
  const archiveGit=!withGit?null:existsSync(join(this.dir,'.git'))?walk(join(this.dir,'.git')):0;if(archiveGit!==null)this.lastGit={bytes:archiveGit,at:new Date().toISOString()};
  return {free,total,archiveGit,walk}}
 // The working copy is a disposable cache of the remote (every write is pushed before it counts),
 // so it can always be rebuilt: used when the volume is nearly full or the copy is damaged.
 rebuild(reason){console.log(JSON.stringify({archive:'rebuilding local copy',reason,before:this.disk()}));rmSync(this.dir,{recursive:true,force:true});this.known=null}
 // Size control while running. Every commit leaves new versions of large archive files (the request list is
 // several MB) as separate compressed objects, so the local copy grows with every reading; git's own
 // clean-up does not keep up (and cannot run once the disk is nearly full). After a confirmed save the copy
 // holds nothing that isn't on GitHub, so when it grows past the limit (or the disk runs low) it is replaced
 // by a fresh shallow download. Free space is checked after every save; the copy's size every 10 saves.
 #maintain(){
  try{
   const MB=1<<20,maxGit=Number(process.env.TAROT_ARCHIVE_MAX_GIT_MB??200)*MB,minFree=Number(process.env.TAROT_MIN_FREE_MB??300)*MB;
   this.saves=(this.saves??0)+1;
   const d=this.disk(false),low=d.free!==null&&d.free<minFree;
   if(!low&&this.saves%10!==0)return;
   const git=this.disk().archiveGit;
   // Replacing a copy that is already small frees almost nothing: then the disk itself is too small (warn, don't loop).
   if(low&&git<=80*MB){console.log(JSON.stringify({archive:'disk nearly full but the local copy is already small: the disk needs to be larger',freeMB:Math.round(d.free/MB),archiveGitMB:Math.round(git/MB)}));return}
   if(low||git>maxGit){const reason=low?'low disk space':'local copy above '+Math.round(maxGit/MB)+' MB';
    this.rebuild(reason);this.#open();console.log(JSON.stringify({archive:'rebuilt',reason,after:{freeMB:Math.round(this.disk(false).free/MB),archiveGitMB:Math.round(this.disk().archiveGit/MB)}}))}
  }catch(err){console.log(JSON.stringify({archive:'maintenance failed (will retry on the next save or request)',error:String(err.message).slice(0,200)}))}
 }
 init(){
  const MB=1<<20,d=this.disk();console.log(JSON.stringify({archive:'startup disk',freeMB:d.free&&Math.round(d.free/MB),totalMB:d.total&&Math.round(d.total/MB),archiveGitMB:Math.round(d.archiveGit/MB)}));
  if(existsSync(join(this.dir,'.git'))&&((d.free!==null&&d.free<300*MB)||d.archiveGit>400*MB))this.rebuild('low disk space');
  try{this.#open()}catch(err){if(err.transient)throw err;this.rebuild(err.message.slice(0,200));this.#open()}   // any local damage: rebuild once from the remote
  const a=this.disk();console.log(JSON.stringify({archive:'ready',freeMB:a.free&&Math.round(a.free/MB),archiveGitMB:Math.round(a.archiveGit/MB)}));
 }
 #open(){
  if(!existsSync(join(this.dir,'.git'))){
   mkdirSync(this.dir,{recursive:true,mode:0o700});
   this.git(['init','-q']);this.git(['remote','add','origin',this.remote]);
  }
  this.git(['config','user.name',this.author]);this.git(['config','user.email','tarot-service@users.noreply.github.com']);
  // Bounded git memory (Render Starter has 512 MB): small pack windows and caches, one thread.
  for(const [k,v] of [['pack.threads','1'],['pack.windowMemory','32m'],['pack.deltaCacheSize','16m'],['core.packedGitLimit','64m'],['core.packedGitWindowSize','16m'],['core.deltaBaseCacheLimit','16m'],['core.bigFileThreshold','16m'],
   // Keep the copy small: fetches trigger automatic, synchronous clean-up of old packs and unreachable objects.
   ['gc.auto','2000'],['gc.autoPackLimit','10'],['gc.autoDetach','false'],['gc.pruneExpire','1.day.ago'],['gc.reflogExpire','1.day'],['gc.reflogExpireUnreachable','1.day']])this.git(['config',k,v]);
  rmSync(join(this.dir,'.git','index.lock'),{force:true});   // left behind by a crash
  this.dirty=true;   // after a restart the working copy may hold an interrupted write: always reset it to the remote
  this.sync();
 }
 // Per-request timing (set by the service): GitHub round trips vs local git work.
 startTiming(){this.timing={github:{count:0,ms:0,by:{}},local:{count:0,ms:0},retries:0}}
 stopTiming(){const t=this.timing;this.timing=null;return t}
 sync(){
  if(!existsSync(join(this.dir,'.git'))){this.#open();return}   // the copy was rebuilt and its download didn't finish: start it again
  this.git(['fetch','-q','--depth=50','origin','+refs/heads/'+this.branch+':refs/remotes/origin/'+this.branch]);
  const remote=this.git(['rev-parse','refs/remotes/origin/'+this.branch]).trim();
  // Reset the working copy only when it may differ from the remote (another writer, or an unfinished local write).
  if(this.dirty||this.known?.head!==remote||this.head()!==remote){
   this.git(['checkout','-q','-f','-B',this.branch,'refs/remotes/origin/'+this.branch]);
   this.git(['reset','-q','--hard','refs/remotes/origin/'+this.branch]);
   this.git(['clean','-qfd']);
  }
  this.dirty=false;this.known={head:remote,at:Date.now()};
  return remote;
 }
 // Sync unless the local head is the remote head as of a sync or our own confirmed push within maxAgeMs.
 // Safe either way: every write is a non-force push, so a stale base is refused and retried after a sync.
 ensureFresh(maxAgeMs){if(!this.dirty&&this.known&&Date.now()-this.known.at<=maxAgeMs&&this.head()===this.known.head)return this.known.head;return this.sync()}
 head(){return this.git(['rev-parse','HEAD']).trim()}
 path(p){return join(this.dir,p)}
 read(p){const f=this.path(p);return existsSync(f)?readFileSync(f):null}
 exists(p){return existsSync(this.path(p))}
 remoteHead(){const out=this.git(['ls-remote','origin','refs/heads/'+this.branch]);return out.split(/\s/)[0]}
 // build(repo) runs on a freshly synced head and returns {files:{path:Buffer}, message, result}.
 // Returns null files to mean "nothing to write". Retries on a moved remote; never forces.
 // Several independent changes in ONE commit and push (batches). Each build sees the files written by
 // the builds before it (an overlay on the working copy), exactly as if they had been committed one
 // after another. Same guarantees as transact: non-force push, server confirmation, file readback; a
 // moved remote re-runs every build on the new head. results[i] is build i's result.
 transactGroup(builds,{message}={}){
  return this.transact(repo=>{
   const acc=new Map(),results=[],msgs=[],buf=v=>Buffer.isBuffer(v)?v:Buffer.from(v);
   const view={read:p=>acc.has(p)?acc.get(p):repo.read(p),exists:p=>acc.has(p)||repo.exists(p),path:p=>repo.path(p),dir:repo.dir};
   for(const b of builds){const out=b(view)??{};results.push(out.result);
    if(out.files){for(const [k,v] of Object.entries(out.files))acc.set(k,buf(v));if(out.message)msgs.push(out.message)}}
   return {files:acc.size?Object.fromEntries(acc):null,message:(message??'Batch')+(msgs.length?'\n\n'+msgs.join('\n'):''),result:results};
  });
 }
 transact(build,{attempts=4}={}){
  let last;
  for(let i=0;i<attempts;i++){
   const parent=i===0?this.ensureFresh(FRESH_MS):this.sync(),{files,message,result}=build(this);
   if(!files||!Object.keys(files).length)return {commit:parent,result,changed:false};
   this.dirty=true;
   for(const [p,data] of Object.entries(files)){const f=this.path(p);mkdirSync(dirname(f),{recursive:true});writeFileSync(f,data)}
   this.git(['add','--',...Object.keys(files)]);
   if(this.git(['diff','--cached','--quiet'],{allowFail:true})!==null){this.dirty=false;return {commit:parent,result,changed:false}}
   this.git(['commit','-q','-m',message]);
   const commit=this.head();
   const pushed=this.git(['push','--porcelain','origin','HEAD:refs/heads/'+this.branch],{allowFail:true});
   if(pushed===null){this.known=null;last=new Error('Archive head moved or push refused');continue}
   // The server's own reply confirms the branch now points at this commit (same round trip as the push).
   const line=pushed.split('\n').find(l=>l.includes('\tHEAD:refs/heads/'+this.branch+'\t')||l.includes('\trefs/heads/'+this.branch+':refs/heads/'+this.branch+'\t'));
   const m=line&&/^([ *])\t[^\t]+\t[0-9a-f]+\.\.([0-9a-f]+)/.exec(line);
   if(!(m&&commit.startsWith(m[2])||line&&/^\*\t/.test(line)&&/\[new branch\]/.test(line)))if(this.remoteHead()!==commit)throw new Error('Archive readback mismatch after push');
   for(const [p,data] of Object.entries(files))if(!Buffer.from(this.git(['show',commit+':'+p]),'utf8').equals(Buffer.from(data)))throw new Error('Archive file readback mismatch: '+p);
   this.dirty=false;this.known={head:commit,at:Date.now()};
   this.#maintain();
   return {commit,result,changed:true};
  }
  throw last??new Error('Archive transaction failed');
 }
}
