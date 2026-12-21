// Test ONLY. Never imported by catalog.mjs/http.mjs and never selected as a fallback.
// Uses a separate disposable database to model the remote NUS app container and its quota.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID,createHash } from 'node:crypto';
export function makeFixtureNus(path=':memory:',{appBytes=24_000_000,maxFileBytes=16_000_000}={}){
 const db=new DatabaseSync(path);db.exec('CREATE TABLE IF NOT EXISTS app_objects(owner TEXT,op TEXT,ref TEXT,bytes BLOB NOT NULL, PRIMARY KEY(owner,op))');
 const state={appBytes,maxFileBytes,failPutAfterWrite:false,failDiscard:false,failRead:false,putAllowance:null,validQuota:true,onRead:null,corruptOperation:null};
 const count=()=>db.prepare('SELECT count(*) n FROM app_objects').get().n;
 const quota=({owner})=>{const {n}=db.prepare('SELECT COALESCE(SUM(length(bytes)),0) n FROM app_objects WHERE owner=?').get(owner);
  return state.validQuota?{availableBytes:Math.max(0,state.appBytes-n),maxFileBytes:state.maxFileBytes}:{}};
 const api={quota,async put({owner,operationId,bytes,sha256}){
  const q=quota({owner});
  if(bytes.length>Math.min(q.availableBytes,q.maxFileBytes,state.putAllowance??Infinity))throw Object.assign(Error('full'),{code:'NUS_QUOTA'});
  const ref=randomUUID(),sha=createHash('sha256').update(bytes).digest('hex');if(sha!==sha256)throw Error('invalid checksum');
  db.prepare('INSERT INTO app_objects VALUES(?,?,?,?)').run(owner,operationId,ref,bytes);
  if(state.failPutAfterWrite)throw Error('ambiguous temporary write');
  return {ref,size:bytes.length,sha256:sha};
 },async get({owner,ref,operationId}){if(state.failRead)throw Error('NUS offline');
  const d=db.prepare('SELECT bytes FROM app_objects WHERE owner=? AND op=? AND ref=?').get(owner,operationId,ref);if(!d)throw Error('NUS scope mismatch');if(state.onRead)await state.onRead();if(state.corruptOperation===operationId){const b=new Uint8Array(d.bytes);b[0]^=1;return b}return d.bytes;
 },async discard({owner,operationId}){if(state.failDiscard)throw Error('NUS offline');db.prepare('DELETE FROM app_objects WHERE owner=? AND op=?').run(owner,operationId)}};
 return {api,state,count,close:()=>db.close()};
}
