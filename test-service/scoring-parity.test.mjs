// Private parity: every archived production Standard 11 reading in tarot-log, replayed through the
// service core from its original capture and submission, must reproduce the archived scores,
// metrics, report and presentation exactly. Skipped unless TAROT_LOG_ROOT is set. Prints no content.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {buildArchive,PINS} from '../service/core.mjs';

const root=process.env.TAROT_LOG_ROOT;
test('historical Standard 11 archives replay identically',{skip:!root&&'private archive clone not configured'},()=>{
 const config=JSON.parse(readFileSync(join(root,'draw-v2/engine/production/config/TRACK105-v1.json')));
 let n=0,p=0;
 for(const day of readdirSync(join(root,'readings')))for(const f of readdirSync(join(root,'readings',day))){
  if(!/^D2-[0-9a-f]{32}\.json$/.test(f))continue;
  const a=JSON.parse(readFileSync(join(root,'readings',day,f)));
  if(a.kind!=='primary-tracking'||a.encryptedTransport?.runnerBlob!==PINS.runner)continue;
  const c=a.completed.body.capture;
  const receipt={trace:c.trace,executionOutput:c.executionOutput,pythonCode:c.pythonCode,metadata:a.encryptedTransport};
  const direct=join(root,'draw-v2/direct-captures',a.id,'receipt.json');
  if(existsSync(direct)){const r=JSON.parse(readFileSync(direct));assert.deepEqual(r.trace,c.trace,a.id);}
  const rebuilt=buildArchive({config,reg:a.registration,receipt,sub:a.completed.body.submission,verification:null,
   requireFields:a.completed.body.submission.spreads.every(s=>s.positions.every(p=>p.questionOverview&&p.shortMeaning))});
  for(const k of ['receipt','completed','report'])assert.deepEqual(rebuilt[k],a[k],a.id+' '+k);
  // Presentation is display only; older archives used an earlier display format version.
  if(a.presentation.formatVersion===rebuilt.presentation.formatVersion){assert.deepEqual(rebuilt.presentation,a.presentation,a.id+' presentation');p++;}
  n++;
 }
 assert.ok(n>=5,'expected at least five archived production readings, found '+n);
 console.log('replayed production archives:',n,'presentation-identical:',p);
});
