import {TRANSIENT} from './archive-git.mjs';
// Model Context Protocol endpoint (Streamable HTTP, JSON responses, stateless) over the same
// ReadingService. Any MCP client (ChatGPT plugins, Claude connectors) gets the same two-call flow.
// Access control: the endpoint path carries a long random secret (TAROT_MCP_SECRET).
import {timingSafeEqual,createHash} from 'node:crypto';

const VERSIONS=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const INSTRUCTIONS=`Standard 11 tarot reading service. It performs the card draw (pinned Python randomizer), scoring (canonical matrix) and private archival. Never draw, choose, shuffle or simulate cards yourself, and never calculate scores yourself.
When the user explicitly asks for a Standard 11 reading:
1. Call draw_reading once with request = the user's exact words. Never call it again to get different cards. Every draw result says drawStatus: "new_draw" (new cards) or "existing_reading_returned" (NO new cards: an earlier unfinished reading of the same kind, with its original cards); in the second case complete that reading first, then ask again.
2. Interpret every position individually, in writing, never with code, a template or generated filler. For each position: read the card's actual meaning (not a suit/number keyword) and its orientation against that exact question; say whether it answers the question favourably, unfavourably or mixed, and why; for clarifiers, interpret the clarifier together with the original card at that position and say where they reinforce or contradict each other. Alternatives must be a genuinely different reading for that specific position, never a stock sentence. For each spread write one line per position, in order: [shortMeaning, interpretation, alternatives], plus a spread summary; and one overall summary. The service rejects templated text (repeated alternatives, repeated sentence frames); if rejected, rewrite the text, never draw again.
3. Every draw result includes completionSchema: the reading type, each spread's exact position count, the exact position fields and an example. Build complete_reading exactly from it: {id, summary, spreads:[{spread, summary, positions:[{position, shortMeaning, interpretation, alternatives}]}]} in the drawn order (supplemental clarifiers add combinedInterpretation; COMM28 adds labels). Check every spread and position against completionSchema before submitting. If it is rejected, the error lists every problem at once and nothing changes: fix all of them and resubmit with the same id. Never draw again to recover. get_open_readings lists unfinished readings with their cards and schemas.
4. Present the reading: for each spread a table of position (questionOverview), card (R if reversed), short meaning and the returned score; then the full interpretations and alternatives; then spread and theme scores and the daily and cumulative tracking from the result. get_presentation returns the service's own formatted version.
Yes/no questions: use draw_yes_no with the user's exact question (no approval step). Complete it with complete_reading using its completionSchema (determination: yes, no or inconclusive). Never redraw to get a different answer.
Other single-card questions (open-ended: "draw a single card", "what is his predominant emotion", "draw a time card", "one card for the intensity 1–10"): use draw_single_card with the user's exact question; if the question was already stated in the conversation, use it without asking again. No registration or approval. Complete it with complete_reading (shortMeaning, interpretation, alternatives; no determination). Registered supplemental spreads stay on draw_supplemental; clarifiers of any reading (including SC01) use draw_clarifier.
Simulations: never run a Monte Carlo or permutation test on your own initiative. Prefer analytic results (csc without significance=permutation). query_history monte_carlo and csc significance=permutation return a saved result when one matches; if none exists the service refuses until the user explicitly permits a new run, which you pass as authorization (the user's exact words).
Always pass a new clientRequestId for each new draw (draw_reading, draw_supplemental, draw_clarifier, record_manual_reading, draw_yes_no, draw_single_card). If a result has errorType TEMPORARY_UPSTREAM_UNAVAILABLE, nothing was lost and nothing will be redrawn: wait about a minute, then call the same tool with the same clientRequestId (or same id) to resume. Never start a different draw instead.
Supplemental spreads: call find_supplemental with the user's description or the spread's name or id. It returns a definition, a bundle (e.g. COMM28) or candidates.
- approval "resolved": draw it with draw_supplemental (bundle: spreads=["COMM28"]). Dated templates such as COMM28 generate their dates from the reading date; they never need re-approval because the dates changed.
- approval "confirmation_required": the spread was recovered from the archive. Show the user its exact numbered questions once; after the user confirms them, call approve_supplemental with those exact questions, then draw. It is never asked again.
- approval "approval_required" or no match: call propose_supplemental with the spread id, title, numbered questions and any assumption. Show the user its proposalText exactly as returned (do not retype or paraphrase it) and stop. Only after the user explicitly approves it call approve_supplemental with that proposalId and the user's exact approval words; a topic request or "go" before seeing the questions is not approval. Never invent approval.
- Revising an established spread: never edit it. propose_supplemental with a new spread id (e.g. HHC10-custom-v2) and supersedes = the old id, show its proposalText, and approve with the proposalId after explicit approval. Old readings keep their original questions.
COMM28 (two-week communication): complete_reading needs, for each of its four spreads, labels: one whole number per position from -2 to 2 (-2 Very low, -1 Low, 0 Mixed, 1 Favorable, 2 High), chosen from your interpretation of that card for that date's question. The result includes the daily, weekly and 14-day heatmap (receptiveness and initiation side by side); show its markdown table.
Clarifiers: draw_clarifier clarifies every position of a completed reading: a Standard 11 reading (parent D2-... id; 105 cards) or a supplemental reading of any size (parent SUP-... reading id; one card per position). Each clarifier card comes from the cards remaining in that position's original deck. Call it only when the user explicitly asks for clarifiers.
Position fields by reading type (completionSchema states them every time): standard, standard_clarifier, supplemental and manual readings: shortMeaning, interpretation, alternatives. supplemental_clarifier: those three plus combinedInterpretation (the position's question answered with the original card and the clarifier together). Standard 11 clarifiers have no combinedInterpretation field; the service calculates their combined scores. Supplemental and clarifier readings are never added to primary tracking.
One unfinished Standard 11 and one unfinished supplemental/clarifier reading can be open at a time; they never block each other.
To rewrite the interpretations of an already archived reading, call revise_interpretation with a reason and the full rewritten text in the same format; it is saved as a dated revision beside the original, which is never changed, and scores are unaffected.
Manual readings: when the user reports cards they drew by hand, call record_manual_reading with their exact text verbatim and the cards parsed per spread (ask if any card or orientation is ambiguous; unmarked cards are upright only if the user confirms that convention), then complete_reading with the returned id. Never draw cards for a manual reading. To compare with the same day's computerized readings use query_history mode manual_comparison.
For trends use get_tracking. For history (any past reading, spread histories, spread-by-date tables, card frequencies, Monte Carlo) use query_history; it is read-only and uses stored scores only. Pre-apology question versions are separate versions; proposedEquivalence links are proposals for review, never applied to comparisons. If anything looks wrong, call get_reading or get_status and report exactly what they say.`;

const str={type:'string'};
const TOOLS=[
 {name:'draw_reading',title:'Draw Standard 11 reading',
  description:'Draw one Standard 11 reading (11 spreads, 105 cards) using the service randomizer, or return the reading that is still open. Call once per explicit user request; never call again to obtain different cards.',
  inputSchema:{type:'object',properties:{request:{...str,description:"The user's exact words requesting the reading."},clientRequestId:{...str,description:'Optional unique id; repeating it returns the same reading.'}},required:['request'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},
 {name:'complete_reading',title:'Submit interpretations',
  description:'Submit interpretations for a drawn reading (Standard 11, supplemental or clarifier). One entry per drawn spread, in drawn order; each has summary and lines, one line per position in order, each line [shortMeaning, interpretation, alternatives] (clarifiers of supplemental readings add a fourth item, combinedInterpretation; COMM28 spreads also need labels). Returns verified scores and archive status. Safe to repeat with identical content.',
  inputSchema:{type:'object',properties:{id:str,summary:{...str,description:'Overall interpretation of the whole reading.'},
   spreads:{type:'array',minItems:1,maxItems:30,items:{type:'object',properties:{spread:str,summary:str,positions:{type:'array',items:{type:'object',properties:{position:{type:'integer'},shortMeaning:str,interpretation:str,alternatives:str,combinedInterpretation:{...str,description:'Supplemental clarifiers only'}},required:['shortMeaning','interpretation','alternatives'],additionalProperties:false},description:'One per position, in order, with the fields completionSchema lists.'},lines:{type:'array',items:{type:'array',minItems:3,maxItems:4,items:str},description:'Alternative to positions: positional arrays in completionSchema field order.'},labels:{type:'array',items:{type:'integer',minimum:-2,maximum:2},description:'COMM28 only: one label per position, -2..2'}},required:['spread','summary'],additionalProperties:false}}},
   required:['id','summary','spreads'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'find_supplemental',title:'Find supplemental spread',description:'Look up a supplemental spread or bundle (e.g. COMM28) by id, family, name or topic. Covers approved, recovered archive and versioned definitions. Returns exact questions (dated templates with today\'s dates), approval state, versions, or candidates.',
  inputSchema:{type:'object',properties:{query:{...str,description:'Spread id, name or the user\'s description'}},required:['query'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
 {name:'propose_supplemental',title:'Propose supplemental questions',
  description:'Record a proposed new (or revised) supplemental spread. Returns proposalText written by the service and a proposalId. Show proposalText to the user exactly as returned, then wait for explicit approval.',
  inputSchema:{type:'object',properties:{spread:{...str,description:'New spread id, e.g. RRP06-v1'},title:str,
   positions:{type:'array',minItems:1,maxItems:78,items:{type:'object',properties:{position:{type:'integer'},question:str},required:['position','question'],additionalProperties:false}},
   assumption:{...str,description:'Optional assumption shown with the questions'},supersedes:{...str,description:'For a revised version: the earlier spread id it replaces.'}},
   required:['spread','positions'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'approve_supplemental',title:'Record question approval',
  description:'Record the user\'s explicit approval of a proposal from propose_supplemental. The stored proposal text is used exactly; only call after the user has seen proposalText and explicitly approved it.',
  inputSchema:{type:'object',properties:{proposalId:{...str,description:'From propose_supplemental'},approvalMessage:{...str,description:"The user's exact approval words."}},
   required:['proposalId','approvalMessage'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'draw_yes_no',title:'Draw a yes/no card (YN01)',
  description:'One card for one yes/no question, from a fresh 78-card deck with a 50/50 orientation, drawn and archived by the protected service. Any question; no spread approval needed. Complete it with complete_reading: one position with shortMeaning, interpretation, alternatives and determination (yes, no or inconclusive). Never part of Standard 11 tracking.',
  inputSchema:{type:'object',properties:{question:{...str,description:'The exact question, as the user asked it'},request:{...str,description:"The user's exact words asking for the draw"},clientRequestId:{...str,description:'New id per draw; the same id never draws twice'}},
   required:['question','request'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'draw_single_card',title:'Draw a single card (SC01)',
  description:'One card for any open-ended question (not yes/no): "draw a single card", "what is at the root of…", "what is his predominant emotion", "draw a time card", "one card for the intensity 1–10". Fresh 78-card deck, 50/50 orientation, drawn and archived by the protected service; the question is recorded exactly as given. No registration or approval. If the question was already stated in the conversation, use it as asked. Complete it with complete_reading: one position with shortMeaning, interpretation (for this exact question) and alternatives; no determination or score. A clarifier is draw_clarifier with this reading as parent. Never part of Standard 11 tracking.',
  inputSchema:{type:'object',properties:{question:{...str,description:'The exact open-ended question, as the user asked it'},request:{...str,description:"The user's exact words asking for the draw"},clientRequestId:{...str,description:'New id per draw; the same id never draws twice'}},
   required:['question','request'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'get_open_readings',title:'Get unfinished readings',description:'Every unfinished reading with its original cards, questions, timestamps and exact completionSchema. Read-only; never draws.',
  inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
 {name:'draw_supplemental',title:'Draw supplemental spreads',
  description:'Draw one or more approved supplemental spreads (fresh deck per spread) with the service randomizer, or return the reading that is still open. Call once per explicit user request.',
  inputSchema:{type:'object',properties:{request:{...str,description:"The user's exact words."},spreads:{type:'array',minItems:1,maxItems:30,items:str,description:'Exact spread ids, or one bundle id (COMM28), from find_supplemental.'},clientRequestId:str},required:['request','spreads'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},
 {name:'draw_clarifier',title:'Draw full clarifier',
  description:'Clarify every position of a completed Standard 11 reading (105 cards) or supplemental reading (one card per position), each drawn from the cards remaining in its original deck. Only on the user\'s explicit request.',
  inputSchema:{type:'object',properties:{request:{...str,description:"The user's exact words."},parentId:{...str,description:'The Standard 11 reading id (D2-...) or the supplemental reading id (SUP-...).'},clientRequestId:str},required:['request','parentId'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},
 {name:'revise_interpretation',title:'Save revised interpretations',
  description:'Save a full rewrite of the interpretations of an archived reading (Standard 11, supplemental or clarifier) as a dated revision beside the original. The original is never changed; cards, questions and scores are unaffected. Same format as complete_reading, plus a reason.',
  inputSchema:{type:'object',properties:{id:{...str,description:'Reading id (D2-..., SUP-..., CL105-...)'},reason:{...str,description:'Why the interpretations are being revised'},summary:str,
   spreads:{type:'array',minItems:1,maxItems:30,items:{type:'object',properties:{spread:str,summary:str,lines:{type:'array',items:{type:'array',minItems:3,maxItems:4,items:str}}},required:['spread','summary','lines'],additionalProperties:false}}},
   required:['id','reason','summary','spreads'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
 {name:'record_manual_reading',title:'Record a manual (physical) reading',
  description:'Record a reading the user drew by hand from a physical deck. Pass the user\'s exact card report verbatim and the parsed cards per spread in position order. The cards are saved to the archive before any interpretation; then complete it with complete_reading using the returned id. Never randomizes; kept out of computerized tracking; scored with the stored matrix for comparison.',
  inputSchema:{type:'object',properties:{request:{...str,description:"The user's exact words."},reportedText:{...str,description:"The user's card list exactly as typed, verbatim."},
   spreads:{type:'array',minItems:1,maxItems:15,items:{type:'object',properties:{spread:{...str,description:'Exact version (RS13-v2), family (RS13) or approved supplemental id'},
    cards:{type:'array',items:{type:'object',properties:{position:{type:'integer'},card:{...str,description:'Rider-Waite-Smith name, e.g. Wheel of Fortune, Eight of Cups'},orientation:{type:'string',enum:['upright','reversed']}},required:['card','orientation'],additionalProperties:false}}},required:['spread','cards'],additionalProperties:false}},
   drawnAt:{...str,description:'Offset-aware time if the user gave one, e.g. 2026-12-17T20:15-08:00'},timeNote:{...str,description:'What the user said about the time, if not exact'},clientRequestId:str},
   required:['request','reportedText','spreads'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},
 {name:'query_history',title:'Query historical readings',
  description:'Read-only access to all archived readings and stored scores (Dec 6 onward). Modes: list (sessions by date/scope/spread, paged); reading (one archived reading by id, with interpretations); spread_history (every occurrence of one spread family or exact version, stored scores; details=true adds interpretations; paged); spread_by_date (spread-version x date matrix with sessions, positions, sums and pooled index, reconciled to tracking); card_records (bulk card rows, columnar); monte_carlo (simulation conditioned on actual deck sizes; saved results reused; a new run needs authorization); reconciliation (archive vs ledger vs tracking audit); manual_comparison (a manual reading vs same-day computerized readings of the same spreads, stored scores). yes_no (every YN01 single-card yes/no reading, historical and new: question, time, card, orientation, determination, interpretation and verification; separate from Standard 11); single_card (every SC01 open-ended single-card reading: exact question, time, card, orientation, interpretations and verification; filter with from/to or question text). supplemental_catalog (every supplemental definition in one call: approval status and basis, draw count and last draw date from the archive, bundles, batch names, and discrepancies such as archived spreads missing from the catalog or spreads drawn without a recorded approval; rows are [spread, code, title, cardCount, approval, basis, drawCount, lastDrawn, useInstead]). Use it instead of many find_supplemental calls. communication (every communication-timing reading since Dec 6 in one call: receptiveness and initiation separately, rows = target dates, columns = draws by original draw time, cells [card, orientation, score, scoreLabel] (details=true adds interpretation); original scores only, labels never converted, missing = null; coverage, reconciliation counts, missing data and discrepancies; separate from Standard 11 tracking; from/to filter target dates). within each Standard 11 session, from the archived CSC v1.1 groups: direct and thematic agreement, favorable/unfavorable/neutral agreement, contradictions, card/orientation/suit/exact matches, observed vs analytic expected, exact p-values; view=summary|days|groups|session(id); cached per dataset version; significance=permutation runs an on-request permutation test with adaptive simulation counts, saved with seed and dataset fingerprint). Default view is Matt-only (adjusted); view=full for all scored positions. Scopes: matt_primary (default), user_mirror, supplemental, clarifier.',
  inputSchema:{type:'object',properties:{mode:{type:'string',enum:['list','reading','spread_history','spread_by_date','card_records','monte_carlo','reconciliation','manual_comparison','csc','communication','supplemental_catalog','yes_no','single_card']},
   id:str,from:{...str,description:'YYYY-MM-DD (Pacific)'},to:{...str,description:'YYYY-MM-DD (Pacific)'},scope:{type:'string',enum:['matt_primary','user_mirror','supplemental','clarifier','manual']},significance:{type:'string',enum:['analytic','permutation'],description:'csc only; default analytic (no simulation)'},authorization:{...str,description:"monte_carlo and csc permutation only: the user's exact words explicitly permitting a NEW simulation. Omit it to get a saved result; never fill it in without the user's explicit permission for this run."},
   spread:{...str,description:'Family (RS13) or exact version (RS13-v2)'},view:{type:'string',enum:['adjusted','full','summary','days','groups','session']},details:{type:'boolean'},
   limit:{type:'integer',minimum:1,maximum:500},cursor:{type:'integer',minimum:0},simulations:{type:'integer',minimum:100,maximum:100000},seed:{type:'integer'}},
   required:['mode'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
 {name:'get_reading',title:'Get reading',description:"Get any reading by id: in-progress service readings (state, cards, results) or archived readings (D2-..., TRACK105-..., older session ids, MIRROR105, SUP, CL) with cards, stored scores and interpretations.",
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
  case 'propose_supplemental':return service.proposeSupplemental(a);
  case 'approve_supplemental':{if(typeof a?.proposalId!=='string')throw Object.assign(new Error('proposalId required: call propose_supplemental and show the user its proposalText first'),{status:400});return service.approveSupplemental({proposalId:a.proposalId,approvalMessage:a.approvalMessage})}
  case 'get_open_readings':return service.openReadings();
  case 'draw_yes_no':return service.drawYesNo({request:a.request,question:a.question,clientRequestId:a.clientRequestId});
  case 'draw_single_card':return service.drawSingleCard({request:a.request,question:a.question,clientRequestId:a.clientRequestId});
  case 'draw_supplemental':return service.drawSupplemental({request:a.request,spreads:a.spreads,clientRequestId:a.clientRequestId});
  case 'draw_clarifier':return service.drawClarifier({request:a.request,parentId:a.parentId,clientRequestId:a.clientRequestId});
  case 'revise_interpretation':return service.reviseInterpretation(a);
  case 'record_manual_reading':return service.recordManual(a);
  case 'query_history':return service.history(a);
  case 'get_reading':{if(typeof a?.id!=='string'||!/^[A-Za-z0-9_.:-]{3,120}$/.test(a.id))throw Object.assign(new Error('Reading id required'),{status:400});return service.reading(a.id)}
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
   catch(err){
    const msg=String(err.message).replace(/x-access-token:[^@\s]+/g,'***').slice(0,600);
    if(err.transient||TRANSIENT.test(msg)){
     // Upstream (GitHub) outage, not a bad request: report what is already safely recorded and how to resume.
     const known=DRAW_TOOLS.has(name)&&args?.clientRequestId?service.clientRequest(args.clientRequestId):null,id=known?.id??(typeof args?.id==='string'?args.id:null);
     const out={ok:false,errorType:'TEMPORARY_UPSTREAM_UNAVAILABLE',retryable:true,...(id?{id}:{}),...(known?{readingId:known.readingId,state:known.state}:{}),
      detail:msg,instruction:known||id?'The archive (GitHub) was temporarily unavailable after retries. Nothing was lost and no cards will be redrawn. Wait a minute, then call the same tool again with the same '+(known?'clientRequestId':'id')+' to resume.'
       :'The archive (GitHub) was temporarily unavailable after retries. No reading was started. Wait a minute and call the same tool again with the same clientRequestId.'};
     return reply({content:[{type:'text',text:JSON.stringify(out)}],structuredContent:out,isError:false});
    }
    return reply({content:[{type:'text',text:'Error: '+msg}],isError:true});
   }
  }
  case 'resources/list':return reply({resources:[]});
  case 'prompts/list':return reply({prompts:[]});
  default:return error(-32601,'Method not found: '+msg.method);
 }
}

const DRAW_TOOLS=new Set(['draw_reading','draw_supplemental','draw_clarifier','record_manual_reading','draw_yes_no','draw_single_card']);
export function mcpHandler(service,secret){
 if(!secret||secret.length<32)return null;
 const digest=x=>createHash('sha256').update(x).digest(),want=digest(secret);
 const matches=path=>{
  if(!path.startsWith('/mcp/'))return false;
  let s=path.slice(5);try{s=decodeURIComponent(s)}catch{return false}
  return timingSafeEqual(digest(s),want);
 };
 return {matches,toolNames:TOOLS.map(t=>t.name),async serve(req,res,body){
  const send=(code,obj)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(obj===undefined?'':JSON.stringify(obj))};
  if(req.method==='GET'||req.method==='DELETE')return send(405,{error:'Streaming sessions not supported; POST JSON-RPC'});
  if(req.method!=='POST')return send(405,{error:'POST required'});
  let msg;try{msg=JSON.parse(body)}catch{return send(400,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})}
  if(Array.isArray(msg)){const out=(await Promise.all(msg.map(m=>handle(service,m)))).filter(Boolean);return out.length?send(200,out):send(202)}
  const out=await handle(service,msg);return out?send(200,out):send(202);
 }};
}
