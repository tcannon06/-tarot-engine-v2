// Authenticated HTTP API for the reading service. Provider independent: any client that can send
// HTTPS + a bearer token (ChatGPT Actions, Claude, scripts) uses the same two calls.
import {createServer} from 'node:http';
import {timingSafeEqual,createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReadingService} from './service.mjs';
import {mcpHandler} from './mcp.mjs';

const HERE=dirname(fileURLToPath(import.meta.url));
const MAX_BODY=2*1024*1024;
const digest=x=>createHash('sha256').update(x).digest();

// Connection settings. Render's edge keeps idle HTTP/1.1 connections to the instance open for up to ~75 s
// and reuses them; Node's default keepAliveTimeout (5 s) closes them first, so a request sent on a
// connection Node has just closed fails at the edge (502 / "connector unavailable") without ever reaching
// this server. Keep idle connections open longer than the edge does; headersTimeout must exceed it.
export function configureServer(server){
 server.keepAliveTimeout=120000;server.headersTimeout=125000;server.requestTimeout=300000;
 return server;
}
const STARTED=new Date().toISOString();
export function createApp(service,{token,publicUrl,mcpSecret}){
 if(!token||token.length<32)throw new Error('TAROT_API_TOKEN must be at least 32 characters');
 const authorized=req=>timingSafeEqual(digest(req.headers.authorization??''),digest('Bearer '+token));
 const openapi=readFileSync(join(HERE,'openapi.json'),'utf8').replace('https://YOUR-SERVICE.onrender.com',publicUrl||'https://YOUR-SERVICE.onrender.com');
 const mcp=mcpHandler(service,mcpSecret);
 return createServer(async(req,res)=>{
  const send=(code,body)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body))};
  const url=new URL(req.url,'http://local'),path=url.pathname;
  try{
   if(req.method==='GET'&&path==='/health')return send(200,{status:'ok',startedAt:STARTED,uptimeS:Math.round(process.uptime()),disk:(({free,total})=>{const MB=1048576,st=f=>{try{return statSync(f).size}catch{return 0}};
    return {freeMB:free&&Math.round(free/MB),totalMB:total&&Math.round(total/MB),
     archiveGitMB:service.repo.lastGit?Math.round(service.repo.lastGit.bytes/MB):null,archiveGitMeasuredAt:service.repo.lastGit?.at??null,
     databaseMB:Math.round((st(join(service.dataDir,'service.sqlite'))+st(join(service.dataDir,'service.sqlite-wal')))/MB)}})(service.repo.disk(false)),version:(process.env.RENDER_GIT_COMMIT??'').slice(0,7)||null,tools:mcp?mcp.toolNames:null});
   if(req.method==='GET'&&path==='/openapi.json'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(openapi)}
   if(mcp&&mcp.matches(path)){
    const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>MAX_BODY)return send(413,{error:'payload too large'});chunks.push(c)}
    return await mcp.serve(req,res,Buffer.concat(chunks).toString('utf8'));
   }
   if(path.startsWith('/mcp'))return send(404,{error:'not found'});
   if(!authorized(req))return send(401,{error:'unauthorized'});
   let body=null;
   if(req.method==='POST'){
    if(!String(req.headers['content-type']??'').startsWith('application/json'))return send(415,{error:'JSON body required'});
    const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>MAX_BODY)return send(413,{error:'payload too large'});chunks.push(c)}
    body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{};
   }
   let m;
   if(req.method==='POST'&&path==='/v3/readings')return send(200,await service.draw({request:body.request,clientRequestId:body.clientRequestId}));
   if((m=path.match(/^\/v3\/readings\/(D2-[0-9a-f]{32})$/))&&req.method==='GET')return send(200,service.reading(m[1]));
   if((m=path.match(/^\/v3\/readings\/(D2-[0-9a-f]{32})\/complete$/))&&req.method==='POST')return send(200,await service.complete(m[1],body));
   if((m=path.match(/^\/v3\/readings\/(D2-[0-9a-f]{32})\/presentation$/))&&req.method==='GET')return send(200,service.presentation(m[1]));
   if(req.method==='GET'&&path==='/v3/status')return send(200,service.status());
   if(req.method==='POST'&&path==='/v3/history')return send(200,await service.history(body));
   if(req.method==='POST'&&path==='/v3/revise')return send(200,await service.reviseInterpretation(body));
   if(req.method==='POST'&&path==='/v3/manual')return send(200,await service.recordManual(body));
   if(req.method==='POST'&&path==='/v3/supplemental')return send(200,await service.drawSupplemental({request:body.request,spreads:body.spreads,clientRequestId:body.clientRequestId}));
   if(req.method==='POST'&&path==='/v3/clarifier')return send(200,await service.drawClarifier({request:body.request,parentId:body.parentId,clientRequestId:body.clientRequestId}));
   if(req.method==='POST'&&path==='/v3/supplemental/propose')return send(200,await service.proposeSupplemental(body));
   if(req.method==='GET'&&path==='/v3/open')return send(200,await service.openReadings());
   if(req.method==='POST'&&path==='/v3/supplemental/approve')return send(200,await service.approveSupplemental(body));
   if(req.method==='GET'&&path==='/v3/supplemental')return send(200,service.findSupplemental(url.searchParams.get('query')??''));
   if(req.method==='GET'&&path==='/v3/tracking')return send(200,service.tracking({days:Number(url.searchParams.get('days')||7)}));
   if(req.method==='POST'&&path==='/v3/retry')return send(200,await service.retryPending());
   return send(404,{error:'not found'});
  }catch(err){
   const status=err instanceof SyntaxError?400:err.status??(/git |Archive|push/.test(err.message)?503:500);
   return send(status,{error:String(err.message??'request failed').replace(/x-access-token:[^@\s]+/g,'***').slice(0,600)});
  }
 });
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const env=process.env;
 for(const k of ['TAROT_API_TOKEN','TAROT_DATA_DIR','TAROT_ARCHIVE_REMOTE'])if(!env[k])throw new Error(k+' is required');
 const service=new ReadingService({dataDir:env.TAROT_DATA_DIR,remote:env.TAROT_ARCHIVE_REMOTE,branch:env.TAROT_ARCHIVE_BRANCH||undefined,
  token:env.TAROT_ARCHIVE_TOKEN||null,synthetic:env.TAROT_MODE==='synthetic'}).init();
 const server=createApp(service,{token:env.TAROT_API_TOKEN,publicUrl:env.TAROT_PUBLIC_URL,mcpSecret:env.TAROT_MCP_SECRET});
 configureServer(server);
 server.listen(Number(env.PORT||8787),env.TAROT_BIND||'0.0.0.0',()=>console.log(JSON.stringify({status:'listening',mode:env.TAROT_MODE||'primary'})));
 // Finish anything a crash or lost connection left half done (never draws again).
 const retry=()=>service.retryPending().catch(err=>console.error('retry failed:',err.message));
 retry();setInterval(retry,60000).unref();
}
