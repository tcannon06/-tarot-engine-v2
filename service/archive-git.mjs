// Private archive repository (tarot-log) access through the git CLI.
// Every write is one commit pushed without force: a moved remote rejects the push (head lease),
// and the change is recomputed on the new head. After a push the remote branch head is read back
// and must equal the local commit, which pins every committed byte.
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';

export const TRANSIENT=/returned error: (5\d\d|429)|unable to access|Could not resolve host|Connection (reset|refused|timed out)|timed out|early EOF|RPC failed|hung up unexpectedly|gnutls|SSL|TLS|Temporary failure/i;
const RETRY_DELAYS=(process.env.TAROT_GIT_RETRY_DELAYS??'1000,2000,4000,8000').split(',').filter(Boolean).map(Number);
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
  const network=['fetch','ls-remote','push'].includes(args[0]),delays=network?RETRY_DELAYS:[];
  for(let i=0;;i++){
   try{return execFileSync('git',[...auth,'-c','core.hooksPath=/dev/null','-c','core.autocrlf=false','-C',this.dir,...args],{input,stdio:['pipe','pipe','pipe'],maxBuffer:256<<20}).toString()}
   catch(err){
    const m=String(err.stderr||err.message).replace(/x-access-token:[^@\s]+/g,'***'),transient=TRANSIENT.test(m);
    if(transient&&i<delays.length){sleep(delays[i]);continue}
    if(allowFail&&!transient)return null;
    throw Object.assign(new Error('git '+args[0]+' failed: '+m.slice(0,300)),{transient});
   }
  }
 }
 init(){
  if(!existsSync(join(this.dir,'.git'))){
   mkdirSync(this.dir,{recursive:true,mode:0o700});
   this.git(['init','-q']);this.git(['remote','add','origin',this.remote]);
  }
  this.git(['config','user.name',this.author]);this.git(['config','user.email','tarot-service@users.noreply.github.com']);
  this.sync();
 }
 sync(){
  this.git(['fetch','-q','--depth=50','origin','+refs/heads/'+this.branch+':refs/remotes/origin/'+this.branch]);
  this.git(['checkout','-q','-B',this.branch,'refs/remotes/origin/'+this.branch]);
  this.git(['reset','-q','--hard','refs/remotes/origin/'+this.branch]);
  this.git(['clean','-qfd']);
  return this.head();
 }
 head(){return this.git(['rev-parse','HEAD']).trim()}
 path(p){return join(this.dir,p)}
 read(p){const f=this.path(p);return existsSync(f)?readFileSync(f):null}
 exists(p){return existsSync(this.path(p))}
 remoteHead(){const out=this.git(['ls-remote','origin','refs/heads/'+this.branch]);return out.split(/\s/)[0]}
 // build(repo) runs on a freshly synced head and returns {files:{path:Buffer}, message, result}.
 // Returns null files to mean "nothing to write". Retries on a moved remote; never forces.
 transact(build,{attempts=4}={}){
  let last;
  for(let i=0;i<attempts;i++){
   const parent=this.sync(),{files,message,result}=build(this);
   if(!files||!Object.keys(files).length)return {commit:parent,result,changed:false};
   for(const [p,data] of Object.entries(files)){const f=this.path(p);mkdirSync(dirname(f),{recursive:true});writeFileSync(f,data)}
   this.git(['add','--',...Object.keys(files)]);
   if(this.git(['diff','--cached','--quiet'],{allowFail:true})!==null)return {commit:parent,result,changed:false};
   this.git(['commit','-q','-m',message]);
   const commit=this.head();
   if(this.git(['push','-q','origin','HEAD:refs/heads/'+this.branch],{allowFail:true})===null){last=new Error('Archive head moved or push refused');continue}
   if(this.remoteHead()!==commit)throw new Error('Archive readback mismatch after push');
   for(const [p,data] of Object.entries(files))if(!Buffer.from(this.git(['show',commit+':'+p]),'utf8').equals(Buffer.from(data)))throw new Error('Archive file readback mismatch: '+p);
   return {commit,result,changed:true};
  }
  throw last??new Error('Archive transaction failed');
 }
}
