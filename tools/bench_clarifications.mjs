// Before/after: tool calls, server time, payload and memory to obtain every Standard 11 clarification
// score. "Before" = one history list call plus one reading call per clarification (the only way the
// stored scores were reachable); "after" = one clarification_scores call with two rankings.
import {execFileSync} from 'node:child_process';import {mkdtempSync,rmSync,chmodSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';import {fileURLToPath} from 'node:url';
const HERE=dirname(fileURLToPath(import.meta.url));const {ReadingService}=await import('../service/service.mjs');
const dir=mkdtempSync(join(tmpdir(),'tarot-bc-')),bare=join(dir,'o.git');execFileSync('git',['clone','-q','--bare','file://'+process.env.TAROT_LOG_ROOT,bare]);
const shim=join(HERE,'../test-service/fake_primary_python.py');chmodSync(shim,0o755);
const s=new ReadingService({dataDir:join(dir,'d'),remote:bare,python:shim}).init();
const kb=o=>Buffer.byteLength(JSON.stringify(o));const mem=()=>Math.round(process.memoryUsage().rss/1048576);
try{
 let t=performance.now(),bytes=0,calls=0,ok=0,fail=0;const m0=mem();
 const list=await s.history({mode:'list'});calls++;bytes+=kb(list);
 const ids=execFileSync('git',['-C',bare,'ls-tree','-r','--name-only','main','readings']).toString().split('\n').filter(p=>/\/CL105-[^/]+\.json$/.test(p)).map(p=>p.slice(p.lastIndexOf('/')+1,-5));
 for(const id of ids){calls++;try{const r=await s.history({mode:'reading',id});bytes+=kb(r);ok++}catch{fail++}}
 const before={toolCalls:calls,serverMs:Math.round(performance.now()-t),responseKB:Math.round(bytes/1024),rssMB:mem(),rssGrowthMB:mem()-m0,readingCallsFailed:fail};
 const m1=mem();t=performance.now();
 const out=await s.history({mode:'clarification_scores',rankings:[{by:'clarifier',order:'lowest',n:10},{by:'combined',order:'lowest',n:10}]});
 const first=Math.round(performance.now()-t);t=performance.now();await s.history({mode:'clarification_scores',rankings:[{by:'clarifier',order:'lowest',n:10},{by:'combined',order:'lowest',n:10}]});
 const after={toolCalls:1,serverMsFirst:first,serverMsCached:Math.round(performance.now()-t),responseKB:Math.round(kb(out)/1024),rssMB:mem(),rssGrowthMB:mem()-m1,rows:out.total};
 console.log(JSON.stringify({clarifierReadings:ids.length,before,after},null,1));
}finally{rmSync(dir,{recursive:true,force:true})}
process.exit(0);
