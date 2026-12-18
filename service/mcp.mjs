// Model Context Protocol endpoint (Streamable HTTP, JSON responses, stateless) over the same
// ReadingService. Any MCP client (ChatGPT plugins, Claude connectors) gets the same two-call flow.
// Access control: the endpoint path carries a long random secret (TAROT_MCP_SECRET).
import {timingSafeEqual,createHash} from 'node:crypto';

const VERSIONS=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const INSTRUCTIONS=`Standard 11 tarot reading service. It performs the card draw (pinned Python randomizer), scoring (canonical matrix) and private archival. Never draw, choose, shuffle or simulate cards yourself, and never calculate scores yourself.
When the user explicitly asks for a Standard 11 reading:
1. Call draw_reading once with request = the user's exact words. Never call it again to get different cards. If the result has existing=true, interpret and complete that open reading instead.
2. Interpret every position from the returned card, orientation and exact question. For each spread write one line per position, in order: [shortMeaning, interpretation, alternatives], plus a spread summary; and one overall summary.
3. Call complete_reading once with {id, summary, spreads:[{spread, summary, lines}]} in the drawn order. If it returns an error, fix only the interpretation payload and call complete_reading again with the same id. Never draw again to recover.
4. Present the reading: for each spread a table of position (questionOverview), card (R if reversed), short meaning and the returned score; then the full interpretations and alternatives; then spread and theme scores and the daily and cumulative tracking from the result. get_presentation returns the service's own formatted version.
For trends use get_tracking. If anything looks wrong, call get_reading or get_status and report exactly what they say.`;

const str={type:'string'};
const TOOLS=[
 {name:'draw_reading',title:'Draw Standard 11 reading',
  description:'Draw one Standard 11 reading (11 spreads, 105 cards) using the service randomizer, or return the reading that is still open. Call once per explicit user request; never call again to obtain different cards.',
  inputSchema:{type:'object',properties:{request:{...str,description:"The user's exact words requesting the reading."},clientRequestId:{...str,description:'Optional unique id; repeating it returns the same reading.'}},required:['request'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},
 {name:'complete_reading',title:'Submit interpretations',
  description:'Submit interpretations for a drawn reading. Exactly 11 spreads in drawn order; each has summary and lines, one line per position in order, each line [shortMeaning, interpretation, alternatives]. Returns verified scores and tracking. Safe to repeat with identical content.',
  inputSchema:{type:'object',properties:{id:str,summary:{...str,description:'Overall interpretation of the whole reading.'},
   spreads:{type:'array',minItems:11,maxItems:11,items:{type:'object',properties:{spread:str,summary:str,lines:{type:'array',items:{type:'array',minItems:3,maxItems:3,items:str}}},required:['spread','summary','lines'],additionalProperties:false}}},
   required:['id','summary','spreads'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'get_reading',title:'Get reading',description:"Get a reading's state, verified cards and results. Use to recover after an error.",
  inputSchema:{type:'object',properties:{id:str},required:['id'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
 {name:'get_presentation',title:'Get formatted reading',description:'Full formatted presentation (grids, interpretations, scores) of an archived reading.',
  inputSchema:{type:'object',properties:{id:str},required:['id'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
 {name:'get_tracking',title:'Get tracking',description:'Cumulative, daily and intraday tracking scores.',
  inputSchema:{type:'object',properties:{days:{type:'integer',minimum:1,maximum:60}},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
 {name:'get_status',title:'Get status',description:'Service mode and any outstanding reading.',
  inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}}
];
const ID=/^D2-[0-9a-f]{32}$/;
const needId=a=>{if(typeof a?.id!=='string'||!ID.test(a.id))throw Object.assign(new Error('Valid reading id required'),{status:400});return a.id};

async function callTool(service,name,a={}){
 switch(name){
  case 'draw_reading':return service.draw({request:a.request,clientRequestId:a.clientRequestId});
  case 'complete_reading':return service.complete(needId(a),{summary:a.summary,spreads:a.spreads});
  case 'get_reading':return service.reading(needId(a));
  case 'get_presentation':return service.presentation(needId(a));
  case 'get_tracking':return service.tracking({days:Number(a.days||7)});
  case 'get_status':return service.status();
  default:throw Object.assign(new Error('Unknown tool '+name),{rpc:-32602});
 }
}

async function handle(service,msg){
 const reply=result=>({jsonrpc:'2.0',id:msg.id,result}),error=(code,message)=>({jsonrpc:'2.0',id:msg.id??null,error:{code,message}});
 if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string')return error(-32600,'Invalid request');
 if(msg.id===undefined)return null;  // notification (e.g. notifications/initialized)
 switch(msg.method){
  case 'initialize':{
   const v=msg.params?.protocolVersion;
   return reply({protocolVersion:VERSIONS.includes(v)?v:VERSIONS[0],capabilities:{tools:{listChanged:false}},
    serverInfo:{name:'tarot-reading-service',title:'Tarot Standard 11 reading service',version:'5.0.0'},instructions:INSTRUCTIONS});
  }
  case 'ping':return reply({});
  case 'tools/list':return reply({tools:TOOLS});
  case 'tools/call':{
   const {name,arguments:args}=msg.params??{};
   if(!TOOLS.some(t=>t.name===name))return error(-32602,'Unknown tool: '+name);
   try{const out=await callTool(service,name,args??{});return reply({content:[{type:'text',text:JSON.stringify(out)}],structuredContent:out,isError:false})}
   catch(err){return reply({content:[{type:'text',text:'Error: '+String(err.message).replace(/x-access-token:[^@\s]+/g,'***').slice(0,600)}],isError:true})}
  }
  case 'resources/list':return reply({resources:[]});
  case 'prompts/list':return reply({prompts:[]});
  default:return error(-32601,'Method not found: '+msg.method);
 }
}

export function mcpHandler(service,secret){
 if(!secret||secret.length<32)return null;
 const digest=x=>createHash('sha256').update(x).digest(),want=digest(secret);
 const matches=path=>{
  if(!path.startsWith('/mcp/'))return false;
  let s=path.slice(5);try{s=decodeURIComponent(s)}catch{return false}
  return timingSafeEqual(digest(s),want);
 };
 return {matches,async serve(req,res,body){
  const send=(code,obj)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(obj===undefined?'':JSON.stringify(obj))};
  if(req.method==='GET'||req.method==='DELETE')return send(405,{error:'Streaming sessions not supported; POST JSON-RPC'});
  if(req.method!=='POST')return send(405,{error:'POST required'});
  let msg;try{msg=JSON.parse(body)}catch{return send(400,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})}
  if(Array.isArray(msg)){const out=(await Promise.all(msg.map(m=>handle(service,m)))).filter(Boolean);return out.length?send(200,out):send(202)}
  const out=await handle(service,msg);return out?send(200,out):send(202);
 }};
}
