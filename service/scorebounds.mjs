// Read-only Standard 11 score bounds/distribution report: serves the stored analysis record
// (analysis/standard11-bounds/*-score-bounds-v1.json); nothing is recomputed or simulated here.
export function latestBoundsPath(repo){
 const f=repo.git(['ls-files','--','analysis/standard11-bounds']).split('\n').filter(p=>/-score-bounds-v1\.json$/.test(p)).sort();
 return f.at(-1)??null;
}
export function loadBounds(repo,cache){
 const p=latestBoundsPath(repo);if(!p)return null;
 const blob=repo.git(['rev-parse','HEAD:'+p]);
 if(cache.blob!==blob){const r=JSON.parse(repo.read(p));
  // Cumulative frequency tables for percentile look-ups.
  const cdf={};for(const [k,h] of Object.entries(r.simulation.adjustedIndexFrequencies)){let c=0;const tot=Object.values(h).reduce((a,x)=>a+x,0);cdf[k]=Object.entries(h).map(([v,n])=>[Number(v),(c+=n)/tot])}
  Object.assign(cache,{blob,path:p,record:r,cdf});}
 return cache;
}
// Share of simulated sessions at or below a value (adjusted index).
export function simPercentile(cache,kind,value){
 if(value==null||!cache?.cdf?.[kind])return null;let p=0;for(const [v,c] of cache.cdf[kind]){if(v<=value+1e-9)p=c;else break}return 100*p;
}
export function scoreBounds(cache,q={}){
 if(!cache)return {available:false,note:'No stored score-bounds analysis in the archive.'};
 const r=cache.record,full=q.detail==='full',pick=k=>Object.fromEntries(['n','min','max','mean','median','sd','variance','seMean','percentiles','percentileCI95'].map(x=>[x,r.simulation.stats[k][x]]));
 const strip=h=>({n:h.n,max:h.max,min:h.min,mean:h.mean,empiricalPercentiles:h.empiricalPercentiles,simulationExceedingHistoricalMax:h.simulationExceedingHistoricalMax,simulationBelowHistoricalMin:h.simulationBelowHistoricalMin,lowest10:h.lowest10,highest10:h.highest10});
 const out={schema:'score-bounds-report-v1',record:cache.path,analysisDate:r.date,readOnly:true,scale:r.scale,configuration:r.configuration,summaryTable:r.summaryTable,
  exactBounds:Object.fromEntries(Object.entries(r.exactBounds.views).map(([v,x])=>[v,{original:{max:x.original.max.index,min:x.original.min.index,equalSpread:[x.original.min.equalSpread,x.original.max.equalSpread],themeBalanced:[x.original.min.themeBalanced,x.original.max.themeBalanced],themes:{max:x.original.max.themes,min:x.original.min.themes},spreads:Object.fromEntries(Object.entries(x.original.max.spreads).map(([k,s])=>[k,{maxRawSum:s.rawSum,minRawSum:x.original.min.spreads[k].rawSum,n:s.n}]))},
   combined:{max:x.combined.max.index,min:x.combined.min.index},clarifier:x.clarifier,nominalAttainability:x.nominalAttainability}])),
  engineVerification:r.exactBounds.engineVerification.map(v=>({view:v.view,kind:v.kind,sense:v.sense,match:v.match})),
  exactMoments:r.exactMoments,
  simulation:{method:r.simulation.method,seeds:r.simulation.seeds,trials:r.simulation.trials,uncertainty:r.simulation.uncertainty,benchmarkReproduction:r.simulation.benchmarkReproduction,convergence:r.simulation.convergence,
   original:pick('original.adjusted.index'),clarifier:pick('clarifier.adjusted.index'),combined:pick('combined.adjusted.index'),
   ...(full?{allStats:r.simulation.stats}:{byViewAndMeasure:Object.fromEntries(Object.keys(r.simulation.stats).filter(k=>!/\.(spread|theme)\./.test(k)).map(k=>[k,{mean:r.simulation.stats[k].mean,sd:r.simulation.stats[k].sd,min:r.simulation.stats[k].min,max:r.simulation.stats[k].max}]))})},
  historical:{asOf:r.date,original:strip(r.historical.original),clarifier:strip(r.historical.clarifier),combined:strip(r.historical.combined),
   incompatibleSessions:full?r.historical.incompatibleSessions:r.historical.incompatibleSessions.length,incompatibleClarifications:r.historical.incompatibleClarifications,note:r.historical.note},
  performance:r.performance,
  note:'Exact bounds, exact moments, simulation and historical observations are separate sections. Simulated scores never enter primary tracking. Re-running the analysis scripts in analysis/standard11-bounds/ refreshes this record.'};
 if(full)out.conditionalClarifierBoundsBySession=r.exactBounds.conditionalClarifierBoundsBySession;
 return out;
}
