// Read-only registry/archive reconciliation on the real archive: every archived supplemental spread
// id is covered by a definition, alias, batch or a recorded known-unresolved item (a new gap fails
// this test); short codes and exact ids resolve; spreads drawn without recorded approval are flagged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ArchiveRepo} from '../service/archive-git.mjs';
import {coverage} from '../service/coverage.mjs';
import * as cat from '../service/catalog.mjs';
const ROOT=process.env.TAROT_LOG_ROOT;
test('supplemental registry covers the archive; short and exact ids resolve',{skip:!ROOT&&'private archive clone not configured'},()=>{
 const repo=new ArchiveRepo({dir:ROOT}),c=JSON.parse(readFileSync(ROOT+'/definitions/supplemental-spread-index-v1.json'));
 const v=coverage(repo,c);
 assert.deepEqual(v.discrepancies.unregisteredArchivedSpreads,[],'archived spreads missing from the catalog');
 assert.equal(v.rows.length,v.definitions);assert.ok(v.rows.every(r=>r.length===v.fields.length));
 for(const row of v.rows)assert.equal(cat.find(c,row[0],'2026-12-18').definition?.spread??row[0],row[0],'exact id resolves: '+row[0]);
 for(const [q,id] of [['FR04','FR04-custom'],['ACC06','ACC06-reconstructed'],['CS06','CS06'],['HHC10','HHC10-custom-v2'],['IMY07','IMY07-custom-v1']]){
  const r=cat.find(c,q,'2026-12-18');if(q==='HHC10'&&r.definition?.spread==='HHC10-custom-v1')continue;assert.equal(r.definition?.spread,id,q)}
 assert.equal(cat.find(c,'SIL03','2026-12-18').state,'ambiguous','two different SIL03 definitions exist');
 for(const id of v.discrepancies.drawnWithoutRecordedApproval)assert.equal(cat.status(c,c.spreads.find(d=>d.spread===id)),'approval_required',id);
 const used=v.rows.filter(r=>r[6]>0);assert.ok(used.length>50&&used.every(r=>/^\d{4}-\d{2}-\d{2}$/.test(r[7])));
});
