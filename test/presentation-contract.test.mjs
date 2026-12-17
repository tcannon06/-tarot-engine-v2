import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {standardPresentation} from '../bridge/standard-output.mjs';
import {themeSnapshot,overallWave} from '../bridge/chart-data.mjs';
const fixture=JSON.parse(readFileSync(new URL('../qa/transport-archives/QA-GIT-TRANSPORT-001.json',import.meta.url)));
test('existing synthetic archive: 11 grids, 105 exact questions/cards, no score mutation',()=>{
 const a=fixture.completed.body,original=JSON.stringify(a),p=standardPresentation(a);
 assert.equal(p.sections.length,11);assert.equal(p.sections.flatMap(s=>s.rows).length,105);
 assert.equal(JSON.stringify(a),original);
 for(const [i,s] of p.sections.entries()){
  assert(s.markdown.includes('| Position | Card | Interpretation | Score |'));
  for(const [j,r] of s.rows.entries()){
   const q=a.records[i].positions[j];
   assert.equal(r.question,q.question);assert.equal(r.card,q.card);assert.equal(r.orientation,q.orientation);
   assert.equal(r.score,q.adjusted===false?null:q.score);
   assert(s.markdown.includes('*'+q.question+'*'));
  }
 }
 assert(p.markdown.indexOf('Individual reading theme scores')<p.markdown.indexOf('Individual interpretations'));
});
test('theme snapshot uses signed values, common expanding scale and canonical labels',()=>{
 const x=themeSnapshot({E:{index:-35.71},B:{index:28.57},A:{index:0}},'individual');
 assert.equal(x.scale,40);assert.deepEqual(x.rows.map(r=>r.key),['B','A','E']);
 assert.equal(x.rows[2].sign,-1);assert.equal(x.rows[2].fill,35.71/40);
 assert.equal(x.rows[0].label,'Barriers / defenses');
});
test('wave preserves observed points and distinct theme-balanced series',()=>{
 const rows=[{id:'a',time:'2026-01-01T01:00:00-08:00',index:-4,themeBalanced:2},{id:'b',time:'2026-01-01T03:00:00-08:00',index:0,themeBalanced:5}];
 const x=overallWave(rows,'intraday',5.06);
 assert.equal(x.points.length,2);assert.equal(x.latest.overall,0);assert.equal(x.latest.balanced,5);assert.equal(x.benchmark,5.06);
 assert.throws(()=>overallWave(rows.toReversed(),'intraday'));
});
