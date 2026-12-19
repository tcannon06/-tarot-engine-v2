// Communication history: migrated dataset is reproducible (idempotent), reconciles, and the
// query returns both series aligned by target date in one call. Read-only on a copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReadingService} from '../service/service.mjs';
const ROOT=process.env.TAROT_LOG_ROOT,HERE=dirname(fileURLToPath(import.meta.url));
test('communication history: idempotent migration, reconciliation, one-call grid',{skip:!ROOT&&'private archive clone not configured',timeout:180000},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tarot-comm-')),work=join(dir,'work'),bare=join(dir,'origin.git');
 try{
  execFileSync('git',['clone','-q','file://'+ROOT,work]);
  const before=readFileSync(join(work,'data/communication-history-v1/records.jsonl'));
  const run=()=>{execFileSync('python3',[join(HERE,'../tools/comm_history_migration.py'),work,'--write']);return readFileSync(join(work,'data/communication-history-v1/records.jsonl'))};
  const first=run(),second=run();
  assert.ok(second.equals(first),'running the migration twice gives identical output');
  // Readings archived after the last committed migration are added; committed records never change or disappear.
  const rec=b=>new Map(b.toString().trim().split('\n').map(l=>JSON.parse(l)).map(r=>[r.recordId,JSON.stringify(r)]));
  const old=rec(before),now=rec(first);
  for(const [k,v] of old)assert.equal(now.get(k),v,'committed record unchanged: '+k);
  const audit=JSON.parse(readFileSync(join(work,'data/communication-history-v1/audit.json')));
  assert.equal(audit.discovered,audit.imported+audit.duplicates);
  const rows=first.toString().trim().split('\n').map(l=>JSON.parse(l));
  assert.equal(rows.length,JSON.parse(readFileSync(join(work,'data/communication-history-v1/audit.json'))).positions);assert.equal(new Set(rows.map(r=>r.recordId)).size,rows.length,'unique record ids');
  assert.ok(rows.every(r=>r.sources.length&&r.sources.every(s=>/^[0-9a-f]{40}$/.test(s.blob))),'provenance on every record');
  assert.ok(rows.every(r=>r.score===null||Number.isInteger(r.score)),'scores are integers or null, never invented');
  execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);execFileSync('git',['-C',bare,'branch','service-qa','main']);
  const s=new ReadingService({dataDir:join(dir,'data'),remote:bare,synthetic:true}).init();
  const h=await s.history({mode:'communication'});
  assert.equal(h.separateFromStandard11,true);
  for(const k of ['receptiveness','initiation']){const x=h.series[k];
   assert.ok(x.draws.length>5&&x.rows.length>10);assert.ok(x.rows.every(r=>r.cells.length===x.draws.length));
   const dates=x.rows.map(r=>r.targetDate);assert.deepEqual(dates,[...dates].sort());
   assert.equal(x.positions,x.rows.reduce((n,r)=>n+r.cells.filter(Boolean).length,0),'every position placed exactly once')}
  assert.equal(h.series.receptiveness.positions+h.series.initiation.positions,audit.positions+0);
  const f=await s.history({mode:'communication',from:'2026-12-20',to:'2026-12-20'});
  assert.ok(f.series.receptiveness.rows.every(r=>r.targetDate==='2026-12-20'));
 }finally{rmSync(dir,{recursive:true,force:true})}
});
