// Read-only lookup and exact-question approval. No RNG, scoring or writes.
export function orderedQuestions(rows){
 if(!Array.isArray(rows)||rows.length<1||rows.length>78||!rows.every((p,i)=>p.position===i+1&&typeof p.question==="string"&&p.question.trim()))throw Error("Exact ordered questions required");
 return rows.map(p=>({position:p.position,question:p.question}));
}

export function questionApprovalStatus(d){
 if(!d||d.dateSpecific)return "source_resolution_required";
 if(d.questionApproval==="pending_explicit_user_approval"||d.questionApproval==="not_obtained")return "approval_required";
 if(d.requiresVersionResolution)return "source_resolution_required";
 const a=d.questionApprovalEvidence,q=orderedQuestions(d.positions);
 if(d.cardCount!==q.length||!a||a.spread!==d.spread||JSON.stringify(a.positions)!==JSON.stringify(q))return "approval_required";
 if(a.kind==="existing_definition_baseline"&&a.baselineCommit==="ee3f926031f2e5c51ec8c56f87248ab876abc2b6"&&JSON.stringify(a.source)===JSON.stringify(d.source))return "resolved";
 if(a.kind==="explicit_user_question_approval"&&typeof a.proposalMessage==="string"&&a.proposalMessage.trim()&&typeof a.approvalMessage==="string"&&a.approvalMessage.trim()&&typeof a.approvedAt==="string"&&/^\d{4}-\d{2}-\d{2}T.+(?:[+-]\d{2}:\d{2}|Z)$/.test(a.approvedAt))return "resolved";
 return "approval_required";
}

export function resolveSupplemental(catalog,query){
 const norm=s=>s.toLowerCase().replace(/[’']/g,"").replace(/[^a-z0-9]+/g," ").trim();
 if(typeof query!=="string"||!query.trim())throw Error("Supplemental query required");
 const q=norm(query),exact=catalog.spreads.filter(d=>norm(d.spread)===q),matches=exact.length?exact:catalog.spreads.filter(d=>(" "+q+" ").includes(" "+norm(d.spread)+" ")||(catalog.aliases??[]).some(a=>a.spread===d.spread&&a.match.some(v=>q===norm(v)||(" "+q+" ").includes(" "+norm(v)+" "))));
 if(matches.length!==1)return {state:matches.length?"ambiguous":"archive_lookup_required",candidates:matches.map(d=>d.spread)};
 const d=matches[0];return {state:questionApprovalStatus(d),spread:d.spread,definition:d};
}

export async function lookupSupplemental({tools,query}){
 const f=(await tools.mcp__GitHub__fetch_file({repository_full_name:"tcannon06/tarot-log",path:"definitions/supplemental-spread-index-v1.json"})).result;
 if(!/^[a-f0-9]{40}$/.test(f.sha)||typeof f.content!=="string")throw Error("Catalog unavailable");
 const result=resolveSupplemental(JSON.parse(f.content),query);
 return {...result,catalogBlob:f.sha,connectorReads:1,draws:0};
}

export function applyApprovedDefinition(catalog,{proposal,approval}){
 const q=orderedQuestions(proposal?.positions),e=approval;
 if(!proposal.spread||proposal.cardCount!==q.length||proposal.dateSpecific||!proposal.source||!e||e.kind!=="explicit_user_question_approval"||e.spread!==proposal.spread||JSON.stringify(e.positions)!==JSON.stringify(q)||typeof e.proposalMessage!=="string"||!e.proposalMessage.trim()||typeof e.approvalMessage!=="string"||!e.approvalMessage.trim()||typeof e.approvedAt!=="string"||!/^\d{4}-\d{2}-\d{2}T.+(?:[+-]\d{2}:\d{2}|Z)$/.test(e.approvedAt))throw Error("Explicit approval of exact displayed questions required");
 const next=JSON.parse(JSON.stringify(catalog)),i=next.spreads.findIndex(d=>d.spread===proposal.spread);
 if(i>=0){const old=next.spreads[i];if(questionApprovalStatus(old)!=="approval_required"||JSON.stringify(orderedQuestions(old.positions))!==JSON.stringify(q)||JSON.stringify(old.source)!==JSON.stringify(proposal.source))throw Error("Use a new version for changed or established definitions")}
 const d={...JSON.parse(JSON.stringify(proposal)),positions:q,requiresVersionResolution:false,dateSpecific:false,questionApproval:"approved",questionApprovalEvidence:JSON.parse(JSON.stringify(e))};
 if(questionApprovalStatus(d)!=="resolved")throw Error("Invalid approval");
 if(i>=0)next.spreads[i]=d;else next.spreads.push(d);
 if(next.questionApprovalPolicy)next.questionApprovalPolicy.pendingDefinitions=(next.questionApprovalPolicy.pendingDefinitions??[]).filter(s=>s!==d.spread);
 return next;
}
