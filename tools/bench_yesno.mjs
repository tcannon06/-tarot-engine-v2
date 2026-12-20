// Benchmark: YN01 draw + completion in primary-mode code paths against a throwaway copy of the archive,
// with simulated GitHub delay on network git commands (tools/slowgit). Synthetic randomness only.
// usage: TAROT_LOG_ROOT=... node tools/bench_yesno.mjs [runs]
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const HERE=dirname(fileURLToPath(import.meta.url));
process.env.PATH=join(HERE,'slowgit')+':'+process.env.PATH;
const {ReadingService}=await import('../service/service.mjs');
const ROOT=process.env.TAROT_LOG_ROOT,dir=mkdtempSync(join(tmpdir(),'tarot-bench-')),bare=join(dir,'origin.git');
execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
const shim=join(HERE,'../test-service/fake_primary_python.py');chmodSync(shim,0o755);
const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,python:shim}).init();
const out=[];
try{
 for(let i=0;i<Number(process.argv[2]??3);i++){
  const t=performance.now(),d=await s.drawYesNo({request:'benchmark',question:'Synthetic benchmark question?',clientRequestId:'bench-'+i});
  const p=d.draw.spreads[0].positions[0],c=await s.complete(d.id,{summary:'Synthetic benchmark summary '+i,spreads:[{spread:d.draw.spreads[0].spread,summary:'Synthetic spread summary '+i,
   positions:[{position:1,shortMeaning:'synthetic '+i,interpretation:'Synthetic interpretation number '+i+' for '+p.card,alternatives:'Synthetic alternative '+i,determination:'inconclusive'}]}]});
  out.push({run:i,card:p.card+' '+p.orientation,draw:d.timingMs,complete:c.timingMs,wall:Math.round(performance.now()-t)});
 }
}finally{rmSync(dir,{recursive:true,force:true})}
console.log(JSON.stringify(out,null,1));
