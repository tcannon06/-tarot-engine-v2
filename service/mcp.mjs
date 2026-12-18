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
Supplemental spreads: call find_supplemental with the user's description. If it returns a resolved definition, draw it with draw_supplemental (one or more spread ids). If the questions are new or changed (approval_required or no match), show the user the exact numbered questions and stop. Only after the user explicitly approves those exact questions call approve_supplemental with the exact proposal you showed and the user's exact approval words; a topic request or "go" before seeing the questions is not approval. Never invent approval.
Clarifiers: draw_clarifier clarifies every position of a completed Standard 11 reading (105 cards drawn from the cards remaining in each original deck). Call it only when the user explicitly asks for clarifiers, with the parent reading id.
Supplemental and clarifier readings are completed with complete_reading exactly like Standard 11 (one line per position: [shortMeaning, interpretation, alternatives]). They are archived but never added to primary tracking; clarifiers return original, clarifier and combined scores.
Only one reading can be open at a time. If a draw returns existing=true, complete that reading first.
For trends use get_tracking. If anything looks wrong, call get_reading or get_status and report exactly what they say.`;

const str={type:'string'};
const TOOLS=[
 {name:'draw_reading',title:'Draw Standard 11 reading',
  description:'Draw one Standard 11 reading (11 spreads, 105 cards) using the service randomizer, or return the reading that is still open. Call once per explicit user request; never call again to obtain different cards.',
  inputSchema:{type:'object',properties:{request:{...str,description:"The user's exact words requesting the reading."},clientRequestId:{...str,description:'Optional unique id; repeating it returns the same reading.'}},required:['request'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},
 {name:'complete_reading',title:'Submit interpretations',
  description:'Submit interpretations for a drawn reading (Standard 11, supplemental or clarifier). One entry per drawn spread, in drawn order; each has summary and lines, one line per position in order, each line [shortMeaning, interpretation, alternatives]. Returns verified scores and archive status. Safe to repeat with identical content.',
  inputSchema:{type:'object',properties:{id:str,summary:{...str,description:'Overall interpretation of the whole reading.'},
   spreads:{type:'array',minItems:1,maxItems:30,items:{type:'object',properties:{spread:str,summary:str,lines:{type:'array',items:{type:'array',minItems:3,maxItems:3,items:str}}},required:['spread','summary','lines'],additionalProperties:false}}},
   required:['id','summary','spreads'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'find_supplemental',title:'Find supplemental spread',description:'Look up a supplemental spread by name or topic in the approved catalog. Returns its exact questions and approval state, or candidates.',
  inputSchema:{type:'object',properties:{query:{...str,description:'Spread id, name or the user\'s description'}},required:['query'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
 {name:'approve_supplemental',title:'Record question approval',
  description:'Record the user\'s explicit approval of the exact questions of a new or pending supplemental spread. Only after the user has seen the exact numbered questions and explicitly approved them. A changed established definition needs a new spread id.',
  inputSchema:{type:'object',properties:{spread:{...str,description:'Spread id, e.g. ABC06-custom-v1'},title:str,
   positions:{type:'array',minItems:1,maxItems:78,items:{type:'object',properties:{position:{type:'integer'},question:str},required:['position','question'],additionalProperties:false}},
   proposalMessage:{...str,description:'The exact text you showed the user, with the numbered questions.'},approvalMessage:{...str,description:"The user's exact approval words."}},
   required:['spread','positions','proposalMessage','approvalMessage'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'draw_supplemental',title:'Draw supplemental spreads',
  description:'Draw one or more approved supplemental spreads (fresh deck per spread) with the service randomizer, or return the reading that is still open. Call once per explicit user request.',
  inputSchema:{type:'object',properties:{request:{...str,description:"The user's exact words."},spreads:{type:'array',minItems:1,maxItems:30,items:str,description:'Exact spread ids from find_supplemental.'},clientRequestId:str},required:['request','spreads'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},
 {name:'draw_clarifier',title:'Draw full clarifier',
  description:'Clarify every position of a completed Standard 11 reading: 105 cards drawn from the cards remaining in each original deck. Only on the user\'s explicit request.',
  inputSchema:{type:'object',properties:{request:{...str,description:"The user's exact words."},parentId:{...str,description:'The Standard 11 reading id (D2-...).'},clientRequestId:str},required:['request','parentId'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},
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
  case 'find_supplemental':return service.findSupplemental(a.query);
  case 'approve_supplemental':return service.approveSupplemental(a);
  case 'draw_supplemental':return service.drawSupplemental({request:a.request,spreads:a.spreads,clientRequestId:a.clientRequestId});
  case 'draw_clarifier':return service.drawClarifier({request:a.request,parentId:a.parentId,clientRequestId:a.clientRequestId});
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
