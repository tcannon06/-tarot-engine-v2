// Presentation-only contract. Never draws, changes scores or rewrites originals.
import assert from 'node:assert/strict';
import {themeSnapshot} from './chart-data.mjs';
import {readingPresentation as basePresentation} from '../reporting.mjs';
const valid=x=>typeof x==='string'&&x.trim().length>0;
const esc=x=>String(x??'').replace(/\|/g,'\\|').replace(/\r?\n/g,' ');
const fmt=x=>x===null||x===undefined?'—':x>0?'+'+x:String(x);
const card=p=>esc(p.card)+(p.orientation==='R'?' R':'');
export function validatePresentationFields(submission){
 assert.equal(submission.spreads.length,11);
 let n=0;
 for(const spread of submission.spreads)for(const p of spread.positions){
  assert(valid(p.questionOverview)&&valid(p.shortMeaning),'Each position requires questionOverview and shortMeaning');
  n++;
 }
 assert.equal(n,105);
}
export function standardPresentation(a,{requireFields=false}={}){
 if(requireFields)validatePresentationFields(a.submission);
 const result=basePresentation(a);
 result.sections=result.sections.map((section,i)=>{
  const spread=a.records[i],m=section.metrics;
  const rows=section.rows.map((row,j)=>({...row,questionOverview:spread.positions[j].questionOverview??row.question,shortMeaning:spread.positions[j].shortMeaning??row.interpretation}));
  const grid=['| Position | Card | Interpretation | Score |','|---|---|---|---:|',...rows.map(p=>'| '+[esc(p.questionOverview),card(p),esc(p.shortMeaning),fmt(p.score)].join(' | ')+' |')];
  if(m)grid.push('| **Total** | | **Adjusted index: '+m.index.toFixed(2)+'** | **'+fmt(m.sum)+'** |');
  const details=rows.map(p=>'**'+p.position+'. '+esc(p.card)+(p.orientation==='R'?' reversed':'')+' — '+esc(p.questionOverview)+'**\n\n*'+esc(p.question)+'*\n\n'+p.interpretation+'\n\nAlternative: '+p.alternatives).join('\n\n');
  return {...section,rows,markdown:['### '+esc(spread.spread),grid.join('\n'),'**Individual interpretations**',details,spread.summary].join('\n\n')};
 });
 const metric=result.metrics.adjusted; const pct=x=>x==null?'—':(x>0?'+':'')+x.toFixed(2)+'%';
 const summary=['### Complete 11-set scores','| Spread | Cards | Weighted score |','|---|---:|---:|',...result.sections.map(s=>'| '+esc(s.spread)+' | '+s.rows.length+' | '+pct(metric.spreads[s.spread]?.index)+' |'),'| **Total** | **105** | **'+pct(metric.index)+'** |'].join('\n');
 const themes=['### Individual reading theme scores',...Object.entries(metric.themes).sort((a,b)=>b[1].index-a[1].index).map(([k,v])=>({A:'Apology',B:'Barriers / defenses',C:'Communication',E:'Emotional state',F:'Forgiveness / trust',L:'Love / attachment',R:'Reconciliation',S:'Separation / trajectory'}[k]??k)+': '+pct(v.index))].join('\n\n');
 result.markdown=[summary,themes,...result.sections.map(s=>s.markdown),'### Overall interpretation',a.submission.summary].join('\n\n');
 result.themeSnapshot=themeSnapshot(metric.themes,'individual');
 result.formatVersion='standard-11-position-grid-v3';
 return result;
}
