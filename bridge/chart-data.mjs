// Presentation only: consume stored metrics; never score or draw.
import assert from 'node:assert/strict';
export const labels={A:'Apology',B:'Barriers / defenses',C:'Communication',E:'Emotional state',F:'Forgiveness / trust',L:'Love / attachment',R:'Reconciliation',S:'Separation / trajectory'};
const value=x=>{assert(typeof x==='number'&&Number.isFinite(x));return x};
export function themeSnapshot(themes,scope){
 assert(['individual','daily'].includes(scope));
 const rows=Object.entries(themes).map(([key,m])=>({key,label:labels[key]??key,index:value(typeof m==='number'?m:m.index)})).sort((a,b)=>b.index-a.index);
 const scale=Math.max(20,Math.ceil(Math.max(0,...rows.map(r=>Math.abs(r.index)))/10)*10);
 return {scope,scale,rows:rows.map(r=>({...r,fill:Math.abs(r.index)/scale,sign:Math.sign(r.index)}))};
}
export function overallWave(rows,scope,benchmark){
 assert(['intraday','historical'].includes(scope));
 const points=rows.map(r=>({id:r.id??r.date,time:r.time??r.date,overall:value(r.index),balanced:value(r.themeBalanced)}));
 assert(points.every((p,i)=>Number.isFinite(Date.parse(p.time))&&(!i||Date.parse(p.time)>=Date.parse(points[i-1].time))));
 return {scope,series:[{key:'overall',label:'Overall'},{key:'balanced',label:'Theme-balanced'}],points,benchmark:benchmark??null,latest:points.at(-1)??null};
}
