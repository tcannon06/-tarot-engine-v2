// Durable Git transport rehearsal. Synthetic fixtures only; never generates cards.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,renameSync,mkdtempSync,rmSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import * as e from './runtime.mjs';
import {aggregateReport,readingPresentation} from './reporting.mjs';

const requestPath=process.argv[2];
assert(requestPath&&/^qa\/transport-requests\/[A-Za-z0-9_-]+\.json$/.test(requestPath),'Only explicit QA requests accepted');
const requestBytes=readFileSync(requestPath),request=JSON.parse(requestBytes);
assert(request.synthetic===true&&request.historicalLedgerEligible===false&&request.kind==='standard105-transport','Synthetic request required');
assert(/^[A-Za-z0-9_-]+$/.test(request.id)&&requestPath.endsWith('/'+request.id+'.json'),'Request identity mismatch');
const sha=b=>createHash('sha256').update(b).digest('hex');
const json=o=>Buffer.from(JSON.stringify(o,null,2)+'\n');
const output=resolve('qa/transport-archives',request.id+'.json');
const dir=mkdtempSync(join(tmpdir(),'tarot-git-transport-'));
let db;
try {
 const id=request.id,counts=[13,18,6,6,6,9,7,12,10,8,10],matrix={};
 let ordinal=0;
 const spreads=counts.map((n,k)=>({spread:'Fixture-'+k,positions:Array.from({length:n},(_,p)=>{const x=ordinal++,q={position:p+1,question:'Synthetic question '+x,target:'Synthetic target '+x,theme:'T'+x%8,eligible:x<89,adjusted:x<83};if(q.eligible)matrix[JSON.stringify([q.question,q.target])]=Array(156).fill(1);return q})}));
 const bundle={version:'git-transport-fixture',matrixVersion:'synthetic',productionApproved:false,dataset:'qa-only',testing:true,standard105:true,spreads,matrix};
 db=e.open(join(dir,'test.sqlite'));
 const h=e.register(db,bundle).configHash,intent=e.intent(db,id,h);
 const trace={id,protocol:e.PROTOCOL,start:'2026-01-01T12:00:00-08:00',end:'2026-01-01T12:00:01-08:00',failed:false,cardCount:105,results:spreads.map((s,k)=>({spread:s.spread,readingId:id+'-R'+k,deckSession:id+'-D'+k,cards:s.positions.map((_,p)=>[e.DECK[(p+k)%78],p%2?'R':'U'])}))};
 const payload={trace,executionOutput:JSON.stringify(trace),pythonCode:'Synthetic deterministic fixture; no actual randomization'};
 const capture=e.capture(db,id,payload);
 const submission={summary:'Synthetic overall interpretation',spreads:spreads.map((s,k)=>({spread:s.spread,summary:'Synthetic spread interpretation',positions:s.positions.map((q,p)=>({position:q.position,question:q.question,card:trace.results[k].cards[p][0],orientation:trace.results[k].cards[p][1],interpretation:'Synthetic interpretation '+k+' '+p,alternatives:'Synthetic alternative '+k+' '+p}))}))};
 const receipt=e.complete(db,id,submission),recovered=e.recover(db,id,'completed');
 assert.equal(receipt.cards,105);assert.equal(receipt.metrics.full.eligible,89);assert.equal(receipt.metrics.adjusted.eligible,83);assert.equal(receipt.metrics.adjusted.index,50);
 const report=aggregateReport(e.report(db,'qa-only',h),{includeTesting:true});
 assert.equal(report.total.sessions,1);assert.equal(report.total.index,50);
 const presentation=readingPresentation(recovered.body);assert.equal(presentation.sections.length,11);
 const archive={schema:1,kind:'synthetic-transport-receipt',synthetic:true,historicalLedgerEligible:false,requestHash:sha(requestBytes),bundle,intent,capture,receipt,completed:recovered,report,presentation};
 db.close();db=null;
 // Reopen the database before proving durable output; the Git file is the portable record.
 db=e.open(join(dir,'test.sqlite'));assert.deepEqual(e.verify(db,id),receipt);assert.deepEqual(e.recover(db,id,'completed'),recovered);
 const prior=existsSync(output)?JSON.parse(readFileSync(output)):null;
 if(prior){assert.equal(prior.requestHash,archive.requestHash);assert.deepEqual(prior.completed,archive.completed);assert.deepEqual(prior.receipt,archive.receipt);assert.deepEqual(prior.report,archive.report);assert.deepEqual(prior.presentation,archive.presentation);console.log('Verified existing immutable QA archive; no duplicate write.')}
 else {mkdirSync(dirname(output),{recursive:true});const tmp=output+'.tmp';writeFileSync(tmp,json(archive),{flag:'wx'});renameSync(tmp,output);assert.deepEqual(JSON.parse(readFileSync(output)),archive);console.log('Created portable synthetic QA archive.')}
 console.log(JSON.stringify({id,requestHash:archive.requestHash,archiveFileSha256:sha(readFileSync(output)),cards:receipt.cards,full:receipt.metrics.full.eligible,adjusted:receipt.metrics.adjusted.eligible,archiveHash:receipt.sha256,sessionCount:report.total.sessions,historicalLedgerEligible:false}));
} finally {if(db)db.close();rmSync(dir,{recursive:true,force:true})}
