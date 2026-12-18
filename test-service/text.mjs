// Varied synthetic interpretation text that passes the templating check (tests only).
const A=['steady','guarded','tender','restless','hopeful','weary','curious','conflicted','open','distant','warm','cautious','resolute','uncertain','reflective','impatient','gentle','proud','quiet','searching'];
const B=['in how he holds back','in what he is ready to show','around trust','about timing','in his private thinking','about reaching out','about the past','about what comes next','in his defenses','in small gestures','under pressure','when alone','with mixed motives'];
export function lines(draw,{summary='Synthetic overall summary for testing.'}={}){
 let i=0;
 return {summary,spreads:draw.spreads.map(s=>({spread:s.spread,summary:'Synthetic summary for '+s.spread,lines:s.positions.map(p=>{i++;
  return ['Meaning '+i,`${p.card} ${p.orientation==='Reversed'?'reversed':'upright'} points to something ${A[i%A.length]} ${B[(i*7)%B.length]} for this question, number ${i}.`,`A different reading for position ${i}: the energy may be ${A[(i*3+5)%A.length]} rather than ${A[(i*11+2)%A.length]}.`]})}))};
}
