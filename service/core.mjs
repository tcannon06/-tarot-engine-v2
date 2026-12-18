// Deterministic, provider-independent core of the reading service. No randomness, no network.
// Scoring, metrics, reports and presentation come from the existing canonical modules, unchanged:
// runtime.mjs (blob 2e72ce84), reporting.mjs (21ad1bec), bridge/standard-output.mjs (1d977585).
// buildArchive() repeats the steps of the private completion bridge (tarot-log
// draw-v2/engine/bridge/private-completion.mjs) so archives keep the same structure and values.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as e from '../runtime.mjs';
import {aggregateReport} from '../reporting.mjs';
import {standardPresentation,validatePresentationFields} from '../bridge/standard-output.mjs';
import {buildCompactSubmission} from './interpretation.mjs';
import {requireQuality} from './quality.mjs';

export const PINS={
 runner:'9abfa14814e32d034bd51e65fef9e67a24006935',
 config:'46f098cf1ccfd98462d6d0ba8dc92f5bd9781d00',
 overviews:'fa0c484bda2d8ef5ab31430894d502c0df5c4334',
 runtime:'2e72ce84284edd2ff0b0f08c7db15cb8ee5f839f',
 reporting:'21ad1becda1e694a0140e294fb0c319b18d92ad8',
 standardOutput:'1d9775856d3002595e0940ab49bd26d4d9768c31',
 chartData:'65e1e38c30d6748bccf4f255724ee624713388d5',
 interpretation:'725498c2972da05e1f2e6f03f8fcc8d0589c156e'
};
export const TRANSPORT='service-direct-v5';
export const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
export const sha=b=>createHash('sha256').update(b).digest('hex');
export const require=(ok,m)=>{if(!ok)throw Object.assign(new Error(m),{status:400})};
export const authorizationKey=id=>sha('external-draw:'+id);
// Same compact+newline encoding as the v4 direct capture files.
export const encode=x=>Buffer.from(JSON.stringify(x)+'\n','utf8');
export const pacificNow=(d=new Date())=>{
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZoneName:'longOffset'}).formatToParts(d).map(x=>[x.type,x.value]));
 const off=p.timeZoneName.replace('GMT','')||'+00:00';
 return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off}`;
};

export function registration({id,config,configRaw,request,registeredAt,serviceBlobs}){
 require(blob(configRaw)===PINS.config,'Config must match pinned original');
 require(typeof request==='string'&&request.trim(),'Exact user request required');
 return {id,authorizationKey:authorizationKey(id),kind:'standard105',drawType:'primary',historicalLedgerEligible:true,
  explicitUserRequest:request,registeredAt,protocol:e.PROTOCOL,definitionBlob:config.provenance.definitionBlob,
  matrixBlob:config.provenance.matrixBlob,runnerBlob:PINS.runner,transport:TRANSPORT,serviceBlobs,
  spreads:config.spreads.map(s=>({spread:s.spread,positions:s.positions.map(p=>({position:p.position,question:p.question}))}))};
}

// What the AI receives after a draw: verified cards bound to exact questions. Nothing else needed.
export function drawView(reg,receipt,overviews){
 const t=receipt.trace;
 require(!t.failed&&t.cardCount===105&&t.id===reg.id,'Capture is not a complete primary draw');
 require(overviews.definitionBlob===reg.definitionBlob,'Overview/definition mismatch');
 return {id:reg.id,drawnAt:t.start,spreads:t.results.map((s,i)=>{
  const r=reg.spreads[i],o=overviews.spreads[i];require(s.spread===r.spread&&s.spread===o.spread,'Spread mismatch');
  return {spread:s.spread,positions:s.cards.map(([card,orientation],j)=>{
   const q=r.positions[j],v=o.positions[j];require(q.question===v.question&&q.position===v.position,'Question mismatch');
   return {position:q.position,question:q.question,questionOverview:v.questionOverview,card,orientation:orientation==='R'?'Reversed':'Upright'};
  })};
 })};
}

// The AI sends only its interpretation text; questions, cards and orientations are injected from the capture.
export function submission(reg,receipt,overviews,body){
 require(body&&typeof body==='object','Interpretation body required');
 let sub;
 try{sub=buildCompactSubmission({trace:receipt.trace,registration:reg,overviews,summary:body.summary,sections:body.spreads})}
 catch(err){throw Object.assign(new Error('Interpretation rejected: '+err.message),{status:400})}
 requireQuality(sub.spreads.flatMap(s=>s.positions));
 return sub;
}

// Replays capture + submission through the canonical runtime in a private temporary database,
// exactly as the private completion bridge does, and returns the archive object.
export function buildArchive({config,reg,receipt,sub,verification,testing=false,requireFields=!testing}){
 const t=receipt.trace,m=receipt.metadata;
 require(blob(Buffer.from(receipt.pythonCode))===PINS.runner&&m.runnerBlob===PINS.runner,'Runner pin mismatch');
 require(isDeepStrictEqual(JSON.parse(receipt.executionOutput),t)&&t.id===m.id&&t.protocol===e.PROTOCOL,'Receipt trace mismatch');
 require(m.synthetic===testing,'Synthetic flag mismatch');
 const b=structuredClone(config);
 if(testing){b.dataset='synthetic-transport-replay';b.testing=true}
 else{
  require(reg.id===t.id&&reg.drawType==='primary'&&reg.historicalLedgerEligible===true&&reg.explicitUserRequest.trim(),'Registration mismatch');
  require(reg.definitionBlob===b.provenance.definitionBlob&&reg.matrixBlob===b.provenance.matrixBlob&&reg.runnerBlob===m.runnerBlob,'Registration pins mismatch');
  require(isDeepStrictEqual(reg.spreads,b.spreads.map(s=>({spread:s.spread,positions:s.positions.map(p=>({position:p.position,question:p.question}))}))),'Registered questions differ from canonical definition');
  if(requireFields)validatePresentationFields(sub);
 }
 const dir=mkdtempSync(join(tmpdir(),'tarot-archive-')),db=e.open(join(dir,'replay.sqlite'));
 try{
  const h=e.register(db,b).configHash,id=t.id;e.intent(db,id,h);
  e.capture(db,id,{trace:t,executionOutput:receipt.executionOutput,pythonCode:receipt.pythonCode});
  const r=e.complete(db,id,sub),completed=e.recover(db,id,'completed');
  require(r.cards===105&&r.metrics.full.eligible===89&&r.metrics.adjusted.eligible===83,'Unexpected scoring coverage');
  const report=aggregateReport(e.report(db,b.dataset,h),{includeTesting:testing}),presentation=standardPresentation(completed.body,{requireFields});
  require(report.total.sessions===1&&presentation.sections.length===11&&presentation.sections.reduce((n,s)=>n+s.rows.length,0)===105,'Report/presentation coverage');
  return {schema:2,id,historicalLedgerEligible:!testing,kind:testing?'synthetic-transport-replay':'primary-tracking',registration:reg,
   serviceTransport:m,serviceVerification:verification,receipt:r,completed,report,presentation};
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
}

// Compact result returned to the AI after completion.
export function completionView(archive,ledger,archived=!!ledger){
 const c=archive.completed.body,a=c.metrics.adjusted;
 return {id:archive.id,state:archived?'archived':'scored',
  scores:{adjusted:{index:a.index,equalSpreadWeighted:a.equalSpreadWeighted,themeBalanced:a.themeBalanced,sum:a.sum,eligible:a.eligible},
   full:{index:c.metrics.full.index,equalSpreadWeighted:c.metrics.full.equalSpreadWeighted,themeBalanced:c.metrics.full.themeBalanced},
   spreads:Object.fromEntries(Object.entries(a.spreads).map(([k,v])=>[k,v.index])),themes:Object.fromEntries(Object.entries(a.themes).map(([k,v])=>[k,v.index])),
   positions:c.records.map(s=>({spread:s.spread,scores:s.positions.map(p=>p.adjusted===false?null:p.score)}))},
  benchmark:archive.report.benchmark,matrixVersion:c.metrics.matrixVersion,productionApproved:c.metrics.productionApproved,
  tracking:ledger?{date:ledger.date,sessionsToday:ledger.sessions,daily:ledger.daily,cumulative:ledger.total,wave:ledger.wave}:null};
}
