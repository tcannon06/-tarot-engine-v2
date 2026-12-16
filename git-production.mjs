// Production submission processor. No drawing; replay archived evidence exactly once.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import * as e from './runtime.mjs';
import {aggregateReport,readingPresentation} from './reporting.mjs';
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const write=(p,o)=>{mkdirSync(dirname(p),{recursive:true});const bytes=JSON.stringify(o,null,2)+'\n';if(existsSync(p)){assert.deepEqual(read(p),o,'Immutable archive conflict');return;}writeFileSync(p,bytes,{flag:'wx'});assert.deepEqual(read(p),o);};
const file=process.argv[2];assert(/^production\/inbox\/[A-Za-z0-9_-]+\.json$/.test(file),'Invalid submission path');
const sub=read(file),id=sub.id;assert(/^[A-Za-z0-9_-]+$/.test(id)&&file.endsWith('/'+id+'.json'));
const intentPath='production/registrations/'+id+'.json',capturePath='production/executions/'+id+'.json';
const intent=read(intentPath),payload=read(capturePath);assert.equal(intent.id,id);assert.equal(payload.trace.id,id);assert.equal(intent.historicalLedgerEligible,true);assert.equal(intent.protocol,e.PROTOCOL);
assert.equal(intent.configuration,'production/config/TRACK105-v1.json');const bundle=read(intent.configuration);assert.deepEqual(intent.provenance,bundle.provenance);assert.equal(bundle.testing,undefined);
assert.deepEqual(intent.spreads,bundle.spreads.map(s=>({spread:s.spread,positions:s.positions.map(p=>({position:p.position,question:p.question}))})));
const gitBlob=p=>{const b=readFileSync(p);return createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')};assert.equal(sub.executionBlob,gitBlob(capturePath));assert.equal(sub.registrationBlob,gitBlob(intentPath));
const folder=mkdtempSync(join(tmpdir(),'tarot-production-'));let db;
try{
 db=e.open(join(folder,'live.sqlite'));const configHash=e.register(db,bundle).configHash;e.intent(db,id,configHash);e.capture(db,id,payload);
 const receipt=e.complete(db,id,sub.submission),completed=e.recover(db,id,'completed');assert.equal(receipt.cards,105);assert.equal(receipt.metrics.full.eligible,89);assert.equal(receipt.metrics.adjusted.eligible,83);
 const report=aggregateReport(e.report(db,bundle.dataset,configHash),{}),presentation=readingPresentation(completed.body);
 db.close();db=e.open(join(folder,'live.sqlite'));assert.deepEqual(e.verify(db,id),receipt);assert.deepEqual(e.recover(db,id,'completed'),completed);
 const archive={schema:2,id,historicalLedgerEligible:true,kind:'primary-tracking',registration:intent,registrationSha256:sha(intentPath),executionSha256:sha(capturePath),submissionSha256:sha(file),configSha256:sha(intent.configuration),receipt,completed,reportScope:'V2 session only; historical migration pending',report,presentation};
 const path='production/archives/'+id+'.json';write(path,archive);
 const summary={id,historicalLedgerEligible:true,time:payload.trace.start,cardCount:105,archivePath:path,archiveFileSha256:sha(path),archiveHash:receipt.sha256,full:receipt.metrics.full,adjusted:receipt.metrics.adjusted,benchmark:bundle.benchmark,reportScope:archive.reportScope};
 write('production/ledger/'+id+'.json',summary);
 console.log(JSON.stringify({id,cards:105,full:89,adjusted:83,archiveFileSha256:sha(path),historicalLedgerEligible:true}));
}finally{if(db)db.close();rmSync(folder,{recursive:true,force:true})}
