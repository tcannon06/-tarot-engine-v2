// Reconstruction of the Dec 14 synthetic baseline generator (analysis/monte-carlo/2026-12-14-baseline-seed14012026.json),
// written from its archived method text. Literal reading: Mulberry32(seed); deck = card keys in first-occurrence
// order of Object.keys(matrix.entries); one fresh deck per spread; partial Fisher-Yates (j = i + floor(r*(n-i)),
// card = deck[i]) with each card's orientation drawn right after it (r < 0.5 -> U). Draw-order check only:
// usage: node baseline-v1.mjs <matrix.json> <definitions reading.json> [seed] [batches]
import {readFileSync} from 'node:fs';
const [mp,dp,seedArg,batchArg]=process.argv.slice(2);
const m=JSON.parse(readFileSync(mp)),d=JSON.parse(readFileSync(dp));
const cards=[];for(const k of Object.keys(m.entries)){const c=JSON.parse(k)[2];if(!cards.includes(c))cards.push(c)}
const sizes=d.records.map(r=>r.positions.length);
let a=Number(seedArg??14012026)>>>0;const rnd=()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296};
const B=Number(batchArg??10000),count=new Map(cards.map(c=>[c,0]));let up=0,n=0;
for(let b=0;b<B;b++)for(const size of sizes){const deck=cards.slice();
 for(let i=0;i<size;i++){const j=i+Math.floor(rnd()*(deck.length-i));[deck[i],deck[j]]=[deck[j],deck[i]];const o=rnd()<0.5?'U':'R';count.set(deck[i],count.get(deck[i])+1);if(o==='U')up++;n++}}
const v=[...count.values()];
console.log(JSON.stringify({cardsInDeck:cards.length,spreadSizes:sizes,cards:n,upright:up,cardMin:Math.min(...v),cardMax:Math.max(...v)}));
