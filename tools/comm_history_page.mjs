// Builds the communication-history grid page (target dates down, draws across) from the archive.
// Usage: node tools/comm_history_page.mjs <tarot-log checkout> <out.html>
import {writeFileSync,readFileSync} from 'node:fs';
import {ArchiveRepo} from '../service/archive-git.mjs';
import {communicationHistory} from '../service/communication.mjs';
const [root,out]=process.argv.slice(2),repo=new ArchiveRepo({dir:root});
const h=communicationHistory(repo,{details:true}),audit=JSON.parse(repo.read('data/communication-history-v1/audit.json'));
const data={series:h.series,reconciliation:h.reconciliation,missing:h.missingData,coverage:h.coverage,methods:h.scoringMethods,
 audit:audit.readings.map(r=>({id:r.readingId,drawn:r.drawnAt,precision:r.precision,rec:r.positions.receptiveness,ini:r.positions.initiation,scored:r.scored,labelled:r.labelled,sources:r.sources})),
 executionOnly:audit.executionOnly,excludedCount:audit.excluded.length};
const tpl=readFileSync(new URL('./comm_history_page.html',import.meta.url),'utf8');
writeFileSync(out,tpl.replace('/*DATA*/null',JSON.stringify(data).replace(/</g,'\\u003c')));
console.log('wrote',out);
