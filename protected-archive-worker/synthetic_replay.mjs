// Synthetic-only test harness: exercise the exact reviewed canonical modules.
// Never impersonate the production receipt-gate context or allow real draws.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const [root]=process.argv.slice(2);
assert(root);
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const eng=join(root,'draw-v2/engine');
const e=await import(pathToFileURL(join(eng,'runtime.mjs')));
const {aggregateReport}=await import(pathToFileURL(join(eng,'reporting.mjs')));
const {standardPresentation,validatePresentationFields}=await import(pathToFileURL(join(eng,'bridge/standard-output.mjs')));
const receipt=read(join(root,'receipt.json')),t=receipt.trace,m=receipt.metadata;
assert.equal(m.synthetic,true);assert.equal(m.mode,'synthetic');
assert.equal(t.failed,false);assert.equal(t.cardCount,105);assert.equal(t.results.length,11);
assert.equal(t.protocol,e.PROTOCOL);assert.equal(t.id,m.id);
assert.equal(blob(Buffer.from(receipt.pythonCode)),'9abfa14814e32d034bd51e65fef9e67a24006935');
assert.deepEqual(JSON.parse(receipt.executionOutput),t);
const raw=readFileSync(join(eng,'production/config/TRACK105-v1.json'));
assert.equal(blob(raw),'46f098cf1ccfd98462d6d0ba8dc92f5bd9781d00');
const config=JSON.parse(raw);config.dataset='synthetic-transport-replay';config.testing=true;
const sub=read(join(root,'submission.json'));
// Add synthetic-only display fields to exercise the production presentation contract.
for(const s of sub.spreads)for(const p of s.positions){
  p.questionOverview='Synthetic QA position '+p.position;
  p.shortMeaning='Synthetic fixture; not a reading.';
}
validatePresentationFields(sub);
const db=e.open(join(root,'qa.sqlite')),out=join(root,'out');mkdirSync(out);
try{
 const h=e.register(db,config).configHash,id=t.id;
 e.intent(db,id,h);
 const payload={trace:t,executionOutput:receipt.executionOutput,pythonCode:receipt.pythonCode};
 e.capture(db,id,payload);
 const r=e.complete(db,id,sub),completed=e.recover(db,id,'completed');
 assert.equal(r.cards,105);assert.equal(r.metrics.full.eligible,89);assert.equal(r.metrics.adjusted.eligible,83);
 const report=aggregateReport(e.report(db,config.dataset,h),{includeTesting:true});
 const presentation=standardPresentation(completed.body,{requireFields:true});
 assert.equal(report.total.sessions,1);
 assert.equal(presentation.sections.length,11);
 assert.equal(presentation.sections.reduce((n,s)=>n+s.rows.length,0),105);
 for(const section of presentation.sections)for(const row of section.rows){
   assert(row.questionOverview&&row.shortMeaning&&row.question&&row.card&&row.interpretation&&row.alternatives);
   assert(Object.hasOwn(row,'score'));
 }
 // Exact duplicate completion is idempotent; incompatible completion must be rejected.
 assert.equal(e.complete(db,id,sub).sha256,r.sha256);
 const conflicting=structuredClone(sub);conflicting.summary+=' conflicting synthetic attempt';
 assert.throws(()=>e.complete(db,id,conflicting));
 assert.equal(aggregateReport(e.report(db,config.dataset,h),{includeTesting:true}).total.sessions,1);
 assert.deepEqual(e.recover(db,id,'completed'),completed);
 // A preserved failure cannot be redrawn/reused with that ID.
 const failId=id+'-qa-failure';
 e.intent(db,failId,h);
 const failure={...t,id:failId,failed:true};
 e.failure(db,failId,{...payload,trace:failure,executionOutput:JSON.stringify(failure)});
 const reused={...t,id:failId};
 assert.throws(()=>e.capture(db,failId,{...payload,trace:reused,executionOutput:JSON.stringify(reused)}));
 assert.equal(e.status(db,failId).state,'failed');
 assert.equal(aggregateReport(e.report(db,config.dataset,h),{includeTesting:true}).total.sessions,1);
 const archive={schema:2,id,historicalLedgerEligible:false,kind:'synthetic-transport-replay',registration:null,encryptedTransport:m,externalVerification:null,receipt:r,completed,report,presentation};
 writeFileSync(join(out,'archive.json'),JSON.stringify(archive,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log(JSON.stringify({id,mode:'qa',cards:r.cards,full:r.metrics.full.eligible,adjusted:r.metrics.adjusted.eligible,index:r.metrics.adjusted.index,weighted:r.metrics.adjusted.equalSpreadWeighted,balanced:r.metrics.adjusted.themeBalanced,sessions:report.total.sessions,sections:presentation.sections.length,benchmark:report.benchmark.positionWeighted,historicalLedgerEligible:false}));
}finally{db.close()}
