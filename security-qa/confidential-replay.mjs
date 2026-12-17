// Synthetic-only confidential transport rehearsal. No card generation.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import * as e from '../runtime.mjs';
import {aggregateReport,readingPresentation} from '../reporting.mjs';
const [input,output,dbPath]=process.argv.slice(2);
const f=JSON.parse(readFileSync(input,'utf8'));
assert.equal(f.synthetic,true);assert.equal(f.historicalLedgerEligible,false);
assert.equal(f.bundle.testing,true);assert.equal(f.bundle.dataset,'qa-only');
assert.equal(f.kind,'synthetic-transport-receipt');
const body=f.completed.body;
assert.equal(body.testing,true);
const db=e.open(dbPath);
try {
 const h=e.register(db,f.bundle).configHash;
 assert.equal(h,body.configHash);
 e.intent(db,body.id,h);e.capture(db,body.id,body.capture);
 const receipt=e.complete(db,body.id,body.submission);
 const completed=e.recover(db,body.id,'completed');
 const report=aggregateReport(e.report(db,f.bundle.dataset,h),{includeTesting:true});
 const presentation=readingPresentation(completed.body);
 assert.deepEqual(receipt,f.receipt);assert.deepEqual(completed,f.completed);
 assert.deepEqual(report,f.report);assert.deepEqual(presentation,f.presentation);
 assert.deepEqual(e.verify(db,body.id),receipt);
 writeFileSync(output,JSON.stringify({receipt,completed,report,presentation}),{flag:'wx',mode:0o600});
} finally {db.close()}
