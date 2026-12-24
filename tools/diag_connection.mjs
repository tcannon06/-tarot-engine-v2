// Connection-lifecycle diagnostic. Runs the real HTTP/MCP server in-process against a throwaway copy of
// the archive (synthetic randomness, simulated GitHub delays) and measures, per request: whether the
// TCP connection was new or reused, connect time, time to first byte, total time, and failures.
// Nothing touches the real archive.
// usage: TAROT_LOG_ROOT=... node tools/diag_connection.mjs [label]   (env DIAG_KEEPALIVE_MS to override)
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const HERE=dirname(fileURLToPath(import.meta.url));
process.env.PATH=join(HERE,'slowgit')+':'+process.env.PATH;
const {ReadingService}=await import('../service/service.mjs');
const {createApp,configureServer}=await import('../service/server.mjs');
const {lines}=await import('../test-service/text.mjs');
const ROOT=process.env.TAROT_LOG_ROOT,dir=mkdtempSync(join(tmpdir(),'tarot-diag-')),bare=join(dir,'origin.git');
execFileSync('git',['clone','-q','--bare','file://'+ROOT,bare]);
const shim=join(HERE,'../test-service/fake_primary_python.py');chmodSync(shim,0o755);
const service=new ReadingService({dataDir:join(dir,'data'),remote:bare,python:shim}).init();
const SECRET='d'.repeat(40),server=createApp(service,{token:'t'.repeat(40),mcpSecret:SECRET});
if(configureServer)configureServer(server);else{server.requestTimeout=120000;server.headersTimeout=15000}   // production settings of the build under test
if(process.env.DIAG_KEEPALIVE_MS)server.keepAliveTimeout=Number(process.env.DIAG_KEEPALIVE_MS);
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
// One persistent connection, like a reverse proxy (Render's edge) reusing its upstream connection.
const agent=new http.Agent({keepAlive:true,maxSockets:1,keepAliveMsecs:1000});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let rpcId=0;
function request(path,{method='POST',body}={}){
 return new Promise(resolve=>{
  const t0=performance.now();let tConn=null,tFirst=null,reused=null;
  const req=http.request({host:'127.0.0.1',port,path,method,agent,headers:body?{'Content-Type':'application/json'}:{}},res=>{
   tFirst=performance.now();const chunks=[];res.on('data',c=>chunks.push(c));
   res.on('end',()=>{const t=performance.now();let json=null;try{json=JSON.parse(Buffer.concat(chunks))}catch{}
    resolve({ok:res.statusCode<500,status:res.statusCode,reused,connectMs:tConn===null?0:Math.round(tConn-t0),ttfbMs:Math.round(tFirst-t0),totalMs:Math.round(t-t0),bytes:Buffer.concat(chunks).length,json})});
  });
  req.on('socket',s=>{reused=!s.connecting;if(s.connecting)s.once('connect',()=>{tConn=performance.now()})});
  req.on('error',err=>resolve({ok:false,error:err.code||err.message,reused,totalMs:Math.round(performance.now()-t0)}));
  req.end(body?JSON.stringify(body):undefined);
 });
}
const mcp=(method,params)=>request('/mcp/'+SECRET,{body:{jsonrpc:'2.0',id:++rpcId,method,params}});
const tool=async(name,args)=>{const r=await mcp('tools/call',{name,arguments:args});const out=r.json?.result?.structuredContent;return {...r,out,toolError:r.json?.result?.isError?r.json.result.content?.[0]?.text?.slice(0,200):null,serverMs:out?.timingMs?.totalServer??null}};
const report={label:process.argv[2]??'',keepAliveTimeoutMs:server.keepAliveTimeout,headersTimeoutMs:server.headersTimeout,tests:{}};
const summarize=rs=>({n:rs.length,failures:rs.filter(r=>!r.ok).length,errors:[...new Set(rs.filter(r=>!r.ok).map(r=>r.error??r.status))],
 newConnections:rs.filter(r=>r.reused===false).length,maxTotalMs:Math.max(...rs.map(r=>r.totalMs)),avgTotalMs:Math.round(rs.reduce((a,r)=>a+r.totalMs,0)/rs.length)});
try{
 // E. Edge-style connection reuse: one raw TCP connection, next request written after each gap without
 // first checking whether the server has closed it (a proxy that hasn't processed the close yet).
 {const net=await import('node:net');const res={};
  for(const gap of [1000,3000,5000,6000,10000]){const rs=[];
   for(let i=0;i<3;i++){rs.push(await new Promise(resolve=>{const sock=net.connect(port,'127.0.0.1');let buf='',stage=0;
    const req=()=>{const b=JSON.stringify({jsonrpc:'2.0',id:++rpcId,method:'tools/list'});sock.write(`POST /mcp/${SECRET} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(b)}\r\n\r\n${b}`)};
    sock.on('connect',req);sock.on('error',e=>resolve({ok:false,error:e.code}));
    sock.on('data',d=>{buf+=d;if(/\r\n\r\n/.test(buf)&&buf.includes('"tools"')){buf='';stage++;if(stage===1)setTimeout(()=>{if(sock.destroyed)return resolve({ok:false,error:'closed by server'});req();const t=setTimeout(()=>{sock.destroy();resolve({ok:false,error:'no response'})},3000);sock.once('close',()=>{clearTimeout(t);if(stage<2)resolve({ok:false,error:'closed by server'})})},gap);else{sock.destroy();resolve({ok:true})}}});
    sock.on('end',()=>{if(stage<2&&!sock.destroyed){/* server sent FIN; edge-style client keeps going */}});
   }))}
   res[gap/1000+'s']={n:rs.length,failures:rs.filter(r=>!r.ok).length,errors:[...new Set(rs.filter(r=>!r.ok).map(r=>r.error))]};}
  report.tests['E edge-style connection reuse (second request after gap)']=res;}
 // A. Non-mutating requests (initialize, tools/list, get_status) at fixed intervals on one reused connection.
 await mcp('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'diag',version:'1'}});
 for(const gap of [0,1000,3000,5000,10000]){const rs=[];
  for(let i=0;i<4;i++){await sleep(gap);rs.push(await mcp('tools/list'));await sleep(gap);rs.push(await tool('get_status',{}))}
  report.tests['A interval '+gap/1000+'s']=summarize(rs)}
 // B. Gaps right at the server's keep-alive limit (where a closing connection can be reused by the client).
 {const rs=[],ka=5000;for(let i=0;i<24;i++){await sleep(ka-60+(i%6)*20);rs.push(await mcp('tools/list'))}
  report.tests['B gaps at the old 5 s limit (±60 ms)']=summarize(rs)}
 // C. Responsiveness while a draw is running: health and tools/list sent every 250 ms on separate connections.
 {const probe=new http.Agent({keepAlive:false});const lat=[];let running=true;
  const drawP=tool('draw_single_cards',{request:'diag batch',questions:[1,2,3,4,5].map(i=>({question:'Synthetic diagnostic question '+i+'?'})),clientRequestId:'diag-c'});
  drawP.then(()=>{running=false});
  while(running){const t=performance.now();await new Promise(r=>{const q=http.get({host:'127.0.0.1',port,path:'/health',agent:probe},res=>{res.resume();res.on('end',r)});q.on('error',r)});lat.push(Math.round(performance.now()-t));await sleep(250)}
  const d=await drawP;report.tests['C health latency during a 5-card batch draw']={drawServerMs:d.serverMs,drawTotalMs:d.totalMs,probes:lat.length,maxHealthMs:Math.max(...lat),medianHealthMs:lat.sort((a,b)=>a-b)[lat.length>>1]};
  const c=await tool('complete_readings',{readings:d.out.readings.map(r=>({id:r.id,summary:'Synthetic summary.',spreads:r.draw.spreads.map(s=>({spread:s.spread,summary:'Synthetic.',positions:s.positions.map((p,j)=>({position:j+1,shortMeaning:p.card+' synthetic meaning.',interpretation:'Synthetic interpretation of '+p.card+' for this question.',alternatives:'Synthetic alternative for '+p.card+'.'}))}))}))});
  report.tests['C complete_readings']={ok:c.ok&&!c.toolError,serverMs:c.serverMs,totalMs:c.totalMs};}
 // D. Workflow transitions with gaps: Standard 11 -> clarifier -> batch -> clarifiers, each step timed.
 {const steps=[],gaps=[0,1000,3000,5000,10000];let g=0;const step=async(name,f)=>{await sleep(gaps[g++%gaps.length]);const r=await f();steps.push({step:name,gapMs:gaps[(g-1)%gaps.length],ok:r.ok&&!r.toolError,error:r.error??r.toolError??null,reused:r.reused,connectMs:r.connectMs,serverMs:r.serverMs,totalMs:r.totalMs,KB:Math.round(r.bytes/102.4)/10});return r};
  const s11=await step('draw_reading',()=>tool('draw_reading',{request:'diag standard 11',clientRequestId:'diag-s11'}));
  await step('complete_reading (presentation)',()=>tool('complete_reading',{id:s11.out.id,...lines(s11.out.draw),profile:'presentation'}));
  const cl=await step('draw_clarifier',()=>tool('draw_clarifier',{request:'diag clarifier',parentId:s11.out.id,clientRequestId:'diag-s11c'}));
  await step('complete_reading (clarifier)',()=>tool('complete_reading',{id:cl.out.id,...lines(cl.out.draw)}));
  const b=await step('draw_single_cards x3',()=>tool('draw_single_cards',{request:'diag batch 2',questions:['Q one?','Q two?',{question:'Q three?',type:'yes_no'}],clientRequestId:'diag-d'}));
  const body=r=>({id:r.id,summary:'Synthetic summary.',spreads:r.draw.spreads.map(s=>({spread:s.spread,summary:'Synthetic.',positions:s.positions.map((p,j)=>({position:j+1,shortMeaning:p.card+' synthetic meaning.',interpretation:'Synthetic interpretation of '+p.card+'.',alternatives:'Synthetic alternative.',...(r.completionSchema.readingType==='yes_no'?{determination:'inconclusive'}:{}),...(r.completionSchema.readingType==='supplemental_clarifier'?{combinedInterpretation:'Synthetic combined.'}:{})}))}))});
  await step('complete_readings x3',()=>tool('complete_readings',{readings:b.out.readings.map(body)}));
  const cls=await step('draw_clarifiers x2',()=>tool('draw_clarifiers',{request:'diag clarifiers',parentIds:b.out.readings.slice(0,2).map(r=>r.draw.readingId),clientRequestId:'diag-e'}));
  await step('complete_readings x2',()=>tool('complete_readings',{readings:cls.out.readings.map(body)}));
  await step('query_history list',()=>tool('query_history',{mode:'list'}));
  await step('get_tracking',()=>tool('get_tracking',{days:7}));
  report.tests['D workflow transitions']=steps;}
}finally{server.close();agent.destroy();rmSync(dir,{recursive:true,force:true})}
console.log(JSON.stringify(report,null,1));
process.exit(0);
