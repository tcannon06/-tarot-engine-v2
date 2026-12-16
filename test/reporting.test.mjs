import test from 'node:test';import assert from 'node:assert/strict';import {aggregateReport,readingPresentation} from '../reporting.mjs';
const m=(n,sum)=>({eligible:n,known:n,missing:0,sum,index:50*sum/n});
const session=(id,time,n,s)=>({id,time,...m(n,s),positionWeighted:50*s/n,equalSpreadWeighted:50*s/n,themeBalanced:50*s/n,themes:{A:m(n,s)}});
test("pooled daily, running, cutoff, heatmap and equal day stay distinct",()=>{
const r=aggregateReport({dataset:"fixture",configHash:"x",view:"adjusted",sessions:[session("a","2026-01-01T21:00:00-08:00",2,2),session("b","2026-01-01T22:00:00-08:00",4,-2),session("c","2026-01-02T20:00:00-08:00",2,2)]},{cutoff:"2026-01-01T21:40:00-08:00"});
assert.equal(r.total.index,12.5);assert.equal(r.days[0].index,0);assert.equal(r.days[0].wave[1].runningIndex,0);assert.equal(r.split.before.index,50);assert.equal(r.split.after.index,0);assert.equal(r.heatmap.rows.at(-1).values.at(-1).index,12.5);assert.equal(r.equalDay.positionWeighted,31.25);
});
test("position grid retains exact full question and interpretations",()=>{
const a={id:"x",records:[{spread:"S",summary:"Spread summary",positions:[{position:1,question:"Exact question?",card:"Fool",orientation:"R",score:-1,adjusted:true,interpretation:"Detailed meaning",alternatives:"Alternative meaning"}]}],metrics:{adjusted:{spreads:{S:m(1,-1)}}},submission:{summary:"Overall narrative"}};
const p=readingPresentation(a);assert.match(p.markdown,/Fool R/);assert.match(p.markdown,/Exact question/);assert.match(p.markdown,/Alternative meaning/);assert.match(p.markdown,/Overall narrative/);
});
