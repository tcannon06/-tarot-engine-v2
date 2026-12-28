// Assemble the stored Standard 11 bounds/distribution record from the three analysis outputs.
import {readFileSync,writeFileSync} from 'node:fs';
const [B,A,M,OUT,DATE]=process.argv.slice(2);
const b=JSON.parse(readFileSync(B)),a=JSON.parse(readFileSync(A)),m=JSON.parse(readFileSync(M));
const strip=x=>{const {assignment,...r}=x;return r};
const cond=Object.fromEntries((b.conditionalClarifierBounds??[]).map(x=>[x.parent,{adjusted:x.adjusted,full:x.full}]));
const k3=['original','clarifier','combined'],s=a.simStats,h=a.historical;
const table=['Nominal maximum','Exact attainable maximum','Simulated maximum','Historical maximum','Simulated mean','Exact expected value','Standard deviation (simulated)','Standard deviation (exact)','99.9th percentile','99th percentile','95th percentile','Median','5th percentile','1st percentile','0.1st percentile','Historical minimum','Simulated minimum','Exact attainable minimum'].map(label=>{
 const row={metric:label};for(const k of k3){const st=s[`${k}.adjusted.index`],ex=b.views.adjusted[k==='clarifier'?'original':k];
  row[k]={'Nominal maximum':100,'Exact attainable maximum':ex.max.index,'Simulated maximum':st.max,'Historical maximum':h[k].max?.value??null,'Simulated mean':st.mean,'Exact expected value':m.adjusted[k].mean,
   'Standard deviation (simulated)':st.sd,'Standard deviation (exact)':m.adjusted[k].sd,'99.9th percentile':st.percentiles['99.9'],'99th percentile':st.percentiles['99'],'95th percentile':st.percentiles['95'],'Median':st.median,
   '5th percentile':st.percentiles['5'],'1st percentile':st.percentiles['1'],'0.1st percentile':st.percentiles['0.1'],'Historical minimum':h[k].min?.value??null,'Simulated minimum':st.min,'Exact attainable minimum':ex.min.index}[label]}
 return row});
const rec={schema:'standard11-score-bounds-v1',date:DATE,readOnly:true,historicalLedgerEligible:false,
 scale:'Adjusted (Matt-only, 83 eligible positions) session index unless stated: 50 x sum / n for original and clarifier-only, 25 x (original + clarifier) / n for combined.',
 configuration:{version:b.configVersion,matrixVersion:b.matrixVersion,matrixBlob:b.matrixBlob,benchmark:{positionWeighted:5.062710843373379,themeBalanced:5.480175764933144,source:'analysis/monte-carlo/2026-12-14-baseline-seed14012026.json (unchanged)'}},
 summaryTable:table,
 exactBounds:{method:b.method,views:Object.fromEntries(Object.entries(b.views).map(([v,x])=>[v,{original:{max:strip(x.original.max),min:strip(x.original.min)},combined:{max:strip(x.combined.max),min:strip(x.combined.min)},clarifier:x.clarifier,nominalAttainability:x.nominalAttainability}])),
  engineVerification:a.verification,conditionalClarifierBoundsBySession:cond,
  maximumAssignmentExample:b.views.adjusted.original.max.assignment,minimumAssignmentExample:b.views.adjusted.original.min.assignment},
 exactMoments:{method:'Closed-form expectation and covariance of draws without replacement (no simulation).',...m},
 simulation:{method:'Originals: archived benchmark generator (Mulberry32 seed 14012026, partial Fisher-Yates, fresh 78-card deck per spread, orientation 50/50 drawn after each card); its first 10,000 batches reproduce the archived benchmark exactly. Clarifiers: one card per original position from that spread\'s remaining cards, independent Mulberry32 stream seed 20261227. Scores: configuration matrix lookup identical to the runtime. Isolated: never touches the protected randomizer.',
  seeds:{original:14012026,clarifier:20261227},trials:a.trials,convergence:a.convergence,benchmarkReproduction:a.benchmarkReproduction,stats:a.simStats,adjustedIndexFrequencies:a.histogram,
  uncertainty:'Mean: standard error in stats.seMean. Percentiles: 95% order-statistic intervals in stats.percentileCI95. Index values are discrete (steps of 50/83 for original/clarifier, 25/83 for combined).'},
 historical:h,
 performance:{timingMs:a.timing,peakRssMB:a.peakRssMB}};
writeFileSync(OUT,JSON.stringify(rec,null,1));console.log(Math.round(Buffer.byteLength(JSON.stringify(rec))/1024)+' KB');
for(const r of table)console.log(r.metric.padEnd(32),...k3.map(k=>(r[k]==null?'n/a':r[k].toFixed(2)).padStart(9)));
