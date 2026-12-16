// Read-only presentation and analytics. No new draw or score calculation.
const require=(ok,m)=>{if(!ok)throw Error(m)};
const finite=x=>typeof x==="number"&&Number.isFinite(x);
const average=a=>a.length&&a.every(finite)?a.reduce((s,x)=>s+x,0)/a.length:null;
const sum=a=>a.reduce((s,x)=>s+x,0);
const date=s=>{require(/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s,"Invalid date");return s};
const instant=s=>{require(typeof s==="string"&&/(Z|[+-]\d\d:\d\d)$/.test(s)&&Number.isFinite(Date.parse(s)),"Offset-aware time required");return Date.parse(s)};
const pacific=s=>{const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(instant(s)));const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day};
const group=(rows,key)=>{const g=new Map;for(const r of rows){const k=key(r);if(!g.has(k))g.set(k,[]);g.get(k).push(r)}return g};
function pooled(ms){
 const n=sum(ms.map(m=>m.eligible)),known=sum(ms.map(m=>m.known)),missing=n-known;
 const total=missing===0?sum(ms.map(m=>m.sum??0)):null;
 return {eligible:n,known,missing,sum:total,index:n&&total!==null?50*total/n:null};
}
function aggregate(ss){
 const themes=[...new Set(ss.flatMap(s=>Object.keys(s.themes)))].sort();
 const tm=Object.fromEntries(themes.map(t=>[t,pooled(ss.map(s=>s.themes[t]).filter(Boolean))]));
 const p=pooled(ss);
 return {...p,sessions:ss.length,themes:tm,themeBalanced:average(Object.values(tm).map(x=>x.index)),equalSession:Object.fromEntries(["positionWeighted","equalSpreadWeighted","themeBalanced"].map(k=>[k,average(ss.map(s=>s[k]))]))};
}
export function aggregateReport(report,{from,to,cutoff,excludeIds=[],includeTesting=false}={}){
 require(!report.testing||includeTesting,"Testing dataset excluded by default");
 if(from)date(from);if(to)date(to);require(!from||!to||from<=to,"Date range reversed");
 const excluded=new Set(excludeIds);
 const ss=report.sessions.filter(s=>!excluded.has(s.id)&&(!from||pacific(s.time)>=from)&&(!to||pacific(s.time)<=to)).sort((a,b)=>instant(a.time)-instant(b.time));
 const days=[...group(ss,s=>pacific(s.time))].map(([day,rs])=>{
  let n=0,known=0,total=0,missing=false;
  const wave=rs.map(s=>{n+=s.eligible;known+=s.known;missing||=s.missing>0;total+=s.sum??0;return {id:s.id,time:s.time,index:s.index,positionWeighted:s.positionWeighted,equalSpreadWeighted:s.equalSpreadWeighted,themeBalanced:s.themeBalanced,themes:Object.fromEntries(Object.entries(s.themes).map(([k,m])=>[k,m.index])),runningIndex:n&&!missing?50*total/n:null,eligible:n,known}});
  return {date:day,...aggregate(rs),wave};
 });
 const total=aggregate(ss),themes=Object.keys(total.themes),heatmap={columns:days.map(d=>d.date).concat("Total"),rows:themes.map(t=>({theme:t,values:days.map(d=>d.themes[t]??null).concat(total.themes[t])})).concat({theme:"Overall",values:days.map(d=>({eligible:d.eligible,known:d.known,missing:d.missing,sum:d.sum,index:d.index})).concat({eligible:total.eligible,known:total.known,missing:total.missing,sum:total.sum,index:total.index})})};
 const equalDay=Object.fromEntries(["positionWeighted","equalSpreadWeighted","themeBalanced"].map(k=>[k,average(days.map(d=>d.equalSession[k]))]));
 const split=cutoff?{cutoff,before:aggregate(ss.filter(s=>instant(s.time)<instant(cutoff))),after:aggregate(ss.filter(s=>instant(s.time)>=instant(cutoff)))}:null;
 return {dataset:report.dataset,configHash:report.configHash,view:report.view,benchmark:report.benchmark??null,days,total,equalDay,heatmap,split,excludedIds:excludeIds,metricDefinitions:{raw:"50 * sum / eligible count",benchmark:"Separate pinned reference, not a replacement for raw normalized index",daily:"pooled",equalDay:"mean of daily equal-session metrics"}};
}
export function readingPresentation(a){
 require(a?.id&&Array.isArray(a.records),"Missing completed archive");
 const esc=x=>String(x??"").replace(/\|/g,"\\|").replace(/\r?\n/g," ");
 const card=p=>esc(p.card)+(p.orientation==="R"?" R":"");
 const value=p=>p.adjusted===false?null:p.score;
 const sections=a.records.map(s=>{
 const rows=s.positions.map(p=>({position:p.position,question:p.question,card:p.card,orientation:p.orientation,interpretation:p.interpretation,alternatives:p.alternatives,score:value(p),date:p.date??null}));
 const m=a.metrics.adjusted.spreads[s.spread]??null;
 const grid=["| Position | Card | Score |","|---:|---|---:|",...s.positions.map(p=>"| "+[p.position,card(p),value(p)??"—"].join(" | ")+" |")].join("\n");
 const markdown=["### "+esc(s.spread),m&&finite(m.index)?"Adjusted index: "+m.index.toFixed(2)+" | Raw sum: "+m.sum+" | Eligible: "+m.eligible:"Not scored",grid,...s.positions.flatMap(p=>["**"+p.position+". "+esc(p.question)+"** — "+card(p),p.interpretation,"Alternative: "+p.alternatives]),s.summary].join("\n\n");
 return {spread:s.spread,rows,metrics:m,summary:s.summary,markdown};
 });
 let communication=null;
 if(a.paired14){
 const init=sections.slice(0,2).flatMap(s=>s.rows),rec=sections.slice(2).flatMap(s=>s.rows);
 require(init.length===14&&rec.length===14&&init.every((r,i)=>r.date&&r.date===rec[i].date),"Invalid paired data");
 communication=init.map((r,i)=>({date:r.date,initiative:r,receptiveness:rec[i]}));
 }
 const communicationMarkdown=communication?["| Date | Initiative | Score | Receptiveness | Score |","|---|---|---:|---|---:|",...communication.map(x=>"| "+[x.date,card(x.initiative),x.initiative.score??"—",card(x.receptiveness),x.receptiveness.score??"—"].join(" | ")+" |")].join("\n"):null;
 return {id:a.id,sections,communication,summary:a.submission.summary,metrics:a.metrics,markdown:[communicationMarkdown,...sections.map(s=>s.markdown),"### Overall interpretation",a.submission.summary].filter(Boolean).join("\n\n")};
}
