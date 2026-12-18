// GitHub 503s: bounded retries absorb short outages; a longer outage after capture returns a
// retryable result with the captured id, and the same clientRequestId later returns the same cards.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {lines} from './text.mjs';

const ROOT=process.env.TAROT_LOG_ROOT,HERE=dirname(fileURLToPath(import.meta.url));
process.env.TAROT_GIT_RETRY_DELAYS='5,5,5';process.env.PATH=join(HERE,'flaky')+':'+process.env.PATH;
const {ReadingService}=await import('../service/service.mjs'),{mcpHandler}=await import('../service/mcp.mjs');
const git=(dir,...a)=>execFileSync('git',['-C',dir,...a]).toString().trim();
async function call(h,name,args){let out;await h.serve({method:'POST'},{writeHead(){},end(b){out=b}},JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}));return JSON.parse(out).result}

test('transient 503s: retried, then reported as retryable with the captured reading; no redraw',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-503-')),bare=join(dir,'origin.git'),plan=join(dir,'plan');
 execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);git(bare,'branch','service-qa','main');
 process.env.FLAKY_PLAN=plan;writeFileSync(plan,'');
 try{
  const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true}).init(),h=mcpHandler(s,'k'.repeat(40));
  writeFileSync(plan,'fetch 2\nls-remote 2\npush 1\n');                // short outage: absorbed by retries
  const a=await call(h,'draw_reading',{request:'draw',clientRequestId:'t-1'});
  assert.equal(a.isError,false);assert.equal(a.structuredContent.state,'captured');
  await call(h,'complete_reading',{id:a.structuredContent.id,...lines(a.structuredContent.draw)});
  writeFileSync(plan,'ls-remote always\n');                           // outage outlasting retries, during capture
  const b=await call(h,'draw_reading',{request:'draw again',clientRequestId:'t-2'});
  assert.equal(b.isError,false);assert.equal(b.structuredContent.errorType,'TEMPORARY_UPSTREAM_UNAVAILABLE');
  assert.equal(b.structuredContent.retryable,true);assert.match(b.structuredContent.id,/^D2-/);
  writeFileSync(plan,'');                                             // GitHub back
  const c=await call(h,'draw_reading',{request:'draw again',clientRequestId:'t-2'});
  assert.equal(c.structuredContent.id,b.structuredContent.id);assert.equal(c.structuredContent.state,'captured');
  const d=await call(h,'draw_reading',{request:'draw again',clientRequestId:'t-2'});
  assert.equal(d.structuredContent.existing,true);assert.deepEqual(d.structuredContent.draw,c.structuredContent.draw,'same cards, never redrawn');
  const bad=await call(h,'complete_reading',{id:c.structuredContent.id,summary:'x',spreads:[]});
  assert.equal(bad.isError,true,'real validation errors stay errors');
 }finally{delete process.env.FLAKY_PLAN;rmSync(dir,{recursive:true,force:true})}
});
