// Permission-gated, reusable simulation results. A run is keyed by method + parameters + dataset
// fingerprint; a saved result is always reused, and a new run needs the user's explicit permission
// (authorization text). Results are saved append-only and listed in analysis/simulation-registry-v1.json.
import {createHash} from 'node:crypto';
import {blob} from './core.mjs';
export const REGISTRY='analysis/simulation-registry-v1.json';
const DIR='analysis/experiments/';
const sha=s=>createHash('sha256').update(s).digest('hex');

// Fingerprint of the scored dataset: the v1 ledger and the v2 ledger manifest as archived.
export function datasetFingerprint(repo){
 const parts=['data/reading-ledger-v1/scoring-ledger.json','data/reading-ledger-v2/manifest.json'].map(p=>{const r=repo.read(p);return p+':'+(r?blob(r):'missing')});
 return sha(parts.join('|'));
}
export function runKey({method,params,fingerprint}){return sha(JSON.stringify({method,params,fingerprint}))}

function registry(repo){const r=repo.read(REGISTRY);if(!r)throw Object.assign(new Error('Simulation registry missing from the archive'),{status:500});return JSON.parse(r)}
export function cachedRun(repo,key){
 const e=registry(repo).runs.filter(x=>x.key===key).at(-1);if(!e)return null;
 const raw=repo.read(e.path);return raw&&blob(raw)===e.blob?{...JSON.parse(raw),reused:true,savedAt:e.savedAt,path:e.path}:null;
}
export function requireAuthorization(authorization,what){
 if(typeof authorization!=='string'||authorization.trim().length<3)
  throw Object.assign(new Error(`No saved result matches, and a new ${what} needs the user's explicit permission. Nothing was run. Ask the user; if they approve, call again with authorization = the user's exact words.`),{status:403});
}
export function saveRun(repo,{kind,method,params,fingerprint,key,authorization,result,savedAt}){
 const body=JSON.stringify({kind,method,params,datasetFingerprint:fingerprint,key,authorization,savedAt,result},null,2)+'\n',path=`${DIR}${savedAt.slice(0,10)}-${kind}-${key.slice(0,12)}.json`;
 return repo.transact(r=>{
  const reg=JSON.parse(r.read(REGISTRY));
  if(reg.runs.some(x=>x.key===key))return {files:null,result:{path,reused:true}};
  reg.runs.push({key,kind,method,params,datasetFingerprint:fingerprint,path,blob:blob(body),savedAt,authorization});
  return {files:{[path]:body,[REGISTRY]:JSON.stringify(reg,null,2)+'\n'},message:`Authorized ${kind} run ${key.slice(0,12)}`,result:{path,reused:false}};
 }).result;
}
