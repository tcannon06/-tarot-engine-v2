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
  execFileSync('python3',[join(HERE,'../tools/comm_history_migration.py'),work,'--write']);
  assert.ok(readFileSync(join(work,'data/communication-history-v1/records.jsonl')).equals(before),'re-running the migration changes nothing');
  // The audit's scan count grows with the archive; everything else must be unchanged.
  const strip=b=>{const a=JSON.parse(b);delete a.filesScanned;delete a.excluded;return a};   // both grow as unrelated readings are archived
  assert.deepEqual(strip(readFileSync(join(work,'data/communication-history-v1/audit.json'))),strip(execFileSync('git',['-C',work,'show','HEAD:data/communication-history-v1/audit.json'])),'audit unchanged apart from scan count and unrelated-file list');
  assert.deepEqual(execFileSync('git',['-C',work,'status','--porcelain']).toString().split('\n').filter(Boolean).filter(l=>!l.endsWith('audit.json')),[],'no other new or changed files');
  const audit=JSON.parse(readFileSync(join(work,'data/communication-history-v1/audit.json')));
  assert.equal(audit.discovered,audit.imported+audit.duplicates);
  const rows=before.toString().trim().split('\n').map(l=>JSON.parse(l));
  assert.equal(rows.length,audit.positions);assert.equal(new Set(rows.map(r=>r.recordId)).size,rows.length,'unique record ids');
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
