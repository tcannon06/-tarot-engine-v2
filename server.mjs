import {createServer} from 'node:http';
import {timingSafeEqual,createHash} from 'node:crypto';
import * as e from './runtime.mjs';
import {readingPresentation,aggregateReport} from './reporting.mjs';
const token=process.env.TAROT_API_TOKEN,dbPath=process.env.TAROT_DB_PATH;
if(!token||token.length<32||!dbPath)throw Error("Private token (32+ chars) and DB path required");
const db=e.open(dbPath);
const hash=x=>createHash("sha256").update(x).digest();
function auth(req){return timingSafeEqual(hash(req.headers.authorization??""),hash("Bearer "+token))}
const routes={
 "/v2/config":b=>e.register(db,b.bundle),
 "/v2/intent":b=>e.intent(db,b.id,b.configHash),
 "/v2/capture":b=>e.capture(db,b.id,b.payload),
 "/v2/failure":b=>e.failure(db,b.id,b.payload),
 "/v2/complete":b=>e.complete(db,b.id,b.submission),
 "/v2/verify":b=>e.verify(db,b.id),
 "/v2/recover":b=>e.recover(db,b.id,b.kind),
 "/v2/status":b=>e.status(db,b.id),
 "/v2/report":b=>e.report(db,b.dataset,b.configHash,b.view),
 "/v2/report/range":b=>aggregateReport(e.report(db,b.dataset,b.configHash,b.view),b.options??{}),
 "/v2/presentation":b=>readingPresentation(e.recover(db,b.id,"completed").body),
 "/v2/correction":b=>e.correction(db,b.id,b.batch,b.reason),
 "/v2/clarifier/intent":b=>e.clarifierIntent(db,b.id,b.parent,b.spread,b.position,b.question),
 "/v2/clarifier/capture":b=>e.clarifierCapture(db,b.id,b.payload),
 "/v2/clarifier/complete":b=>e.clarifierComplete(db,b.id,b.interpretation,b.alternatives,b.summary)
};
const max=2*1024*1024;
const server=createServer(async(req,res)=>{
 const send=(code,body)=>{res.writeHead(code,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(body))};
 if(!auth(req))return send(401,{error:"unauthorized"});
 if(req.method==="GET"&&req.url==="/v2/health")return send(200,{status:"ok",runtime:process.version,storage:"sqlite",mode:"direct",schema:2});
 if(req.method!=="POST"||!Object.hasOwn(routes,req.url))return send(404,{error:"not found"});
 try{
 if(!String(req.headers["content-type"]??"").startsWith("application/json"))return send(415,{error:"JSON required"});
 let chunks=[],size=0;for await(const c of req){size+=c.length;if(size>max){send(413,{error:"payload too large"});return}chunks.push(c)}
 const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
 const result=routes[req.url](body);send(200,result);
 }catch(error){send(400,{error:String(error.message??"request rejected").slice(0,400)})}
});
server.requestTimeout=30000;server.headersTimeout=10000;
server.listen(Number(process.env.PORT||8787),process.env.TAROT_BIND||"127.0.0.1");
