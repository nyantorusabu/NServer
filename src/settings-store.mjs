import {representedSettings,readsExtendedSettings,absentExtendedSetting,preserveUnspecifiedSettings} from '../web/ne-settings-wire.mjs';
import {createHash,randomUUID} from 'node:crypto';
export const GAME_SETTINGS='/api/hub/settings';
const max=16384, hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fault=(status,code)=>Object.assign(new Error(code),{settingsStatus:status,settingsCode:code});
const invalid=()=>fault(400,'INVALID_SETTINGS'), changed=()=>fault(409,'SETTINGS_CHANGED'), unavailable=()=>fault(503,'SETTINGS_UNAVAILABLE');
async function parse(req){
 if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')||''))throw fault(415,'JSON_REQUIRED');
 if(Number(req.headers.get('content-length'))>max)throw fault(413,'SETTINGS_TOO_LARGE');
 if(!req.body)throw invalid();
 const reader=req.body.getReader(),parts=[];let n=0;
 try{
  for(;;){const x=await reader.read();if(x.done)break;n+=x.value.length;if(n>max){void reader.cancel().catch(()=>{});throw fault(413,'SETTINGS_TOO_LARGE')}parts.push(x.value)}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts,n)))}catch{throw invalid()}
 }finally{reader.releaseLock()}
}
function errorReply(reply,e){
 if(e?.settingsStatus)return reply(e.settingsStatus,{error:{code:e.settingsCode}});
 if(e?.code==='NUS_QUOTA')return reply(413,{error:{code:'STORAGE_QUOTA'}});
 if(e?.code==='NUS_DENIED')return reply(403,{error:{code:'STORAGE_DENIED'}});
 return reply(503,{error:{code:'SETTINGS_UNAVAILABLE'}});
}
function txn(db,fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v}catch(e){try{db.exec('ROLLBACK')}catch{}throw e}}
export function createSettingsStore({db,nus,origin,authenticate,enabled,normalizeNeSettings,isNusSubject,reply}){
 if(typeof reply!=='function')throw TypeError('Missing settings response adapter');
 if(enabled===true && (![authenticate,normalizeNeSettings,isNusSubject,nus?.put,nus?.get,nus?.discard].every(v=>typeof v==='function') || !db || !origin))throw TypeError('Missing settings ports');
 if(enabled!==true)return {handle:()=>errorReply(reply,unavailable()),recover:async()=>({recovered:0,remaining:0})};
 db.exec(`CREATE TABLE IF NOT EXISTS ne_game_settings(owner TEXT PRIMARY KEY,revision TEXT UNIQUE NOT NULL,object_ref TEXT NOT NULL,size INTEGER NOT NULL CHECK(size>0),digest TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ne_game_settings_jobs(operation TEXT PRIMARY KEY,owner TEXT NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('pending','garbage')));
 CREATE UNIQUE INDEX IF NOT EXISTS ne_settings_one_writer ON ne_game_settings_jobs(owner) WHERE phase='pending';
 CREATE INDEX IF NOT EXISTS ne_settings_owner_jobs ON ne_game_settings_jobs(owner,phase);`);
 const find=db.prepare('SELECT * FROM ne_game_settings WHERE owner=?'),head=o=>find.get(o);
 const job=db.prepare('SELECT phase FROM ne_game_settings_jobs WHERE operation=? AND owner=?');
 const enqueue=db.prepare('INSERT INTO ne_game_settings_jobs(operation,owner,phase) VALUES(?,?,?)');
 const forget=db.prepare('DELETE FROM ne_game_settings_jobs WHERE operation=? AND owner=?');
 const backlog=db.prepare('SELECT COUNT(*) AS n FROM ne_game_settings_jobs WHERE owner=?');
 const pending=db.prepare("SELECT 1 FROM ne_game_settings_jobs WHERE owner=? AND phase='pending'");
 const garbage=db.prepare("SELECT operation FROM ne_game_settings_jobs WHERE owner=? AND phase='garbage' LIMIT 4");
 const mark=db.prepare("UPDATE ne_game_settings_jobs SET phase='garbage' WHERE operation=? AND owner=?");
 const putHead=db.prepare('INSERT INTO ne_game_settings(owner,revision,object_ref,size,digest) VALUES(?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision,object_ref=excluded.object_ref,size=excluded.size,digest=excluded.digest');
 async function discard(owner,operation){
  if(!job.get(operation,owner)||head(owner)?.revision===operation)return false;
  try{await nus.discard({owner,operationId:operation});forget.run(operation,owner);return true}catch{return false}
 }
 async function readback(owner,revision,ref,size,digest,signal){
  const bytes=await nus.get({owner,operationId:revision,ref,signal});
  if(!(bytes instanceof Uint8Array)||bytes.byteLength!==size||bytes.byteLength>max||hash(bytes)!==digest)throw unavailable();
  return bytes;
 }
 const key=async req=>{const user=await authenticate(req);if(!user)throw fault(401,'LOGIN_REQUIRED');if(!isNusSubject(user.id))throw fault(403,'STORAGE_DENIED');return user};
 async function stillUser(req,first){const live=await key(req);if(live.id!==first.id||live.sessionId!==first.sessionId)throw fault(409,'ACCOUNT_CHANGED');req.signal.throwIfAborted()}
 function unpack(bytes){
  try{const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!exact(value,['version','settings'])||value.version!==1)throw unavailable();return normalizeNeSettings(value.settings)}catch{throw unavailable()}
 }
 function view(req,data){
  const res=reply(200,data);res.headers.append('vary','Accept');return res;
 }
 async function retrieve(req,user){
  const r=head(user.id);if(!r)return view(req,{subject:user.id,revision:null,settings:null});
  let bytes;try{bytes=await readback(user.id,r.revision,r.object_ref,r.size,r.digest,req.signal)}catch(e){if(head(user.id)?.revision!==r.revision)throw changed();throw e}
  await stillUser(req,user);if(head(user.id)?.revision!==r.revision)throw changed();
  const settings=representedSettings(unpack(bytes),readsExtendedSettings(req.headers));
  return view(req,{subject:user.id,revision:r.revision,settings});
 }
 async function save(req,user){
  const x=await parse(req);
  if(!exact(x,['expectedSubject','expectedRevision','settings'])||!isNusSubject(x.expectedSubject)||!(x.expectedRevision===null||isNusSubject(x.expectedRevision)))throw invalid();
  if(x.expectedSubject!==user.id)throw fault(409,'ACCOUNT_CHANGED');
  let settings;try{settings=normalizeNeSettings(x.settings)}catch{throw invalid()}
  const owner=user.id,rev=randomUUID();
  txn(db,()=>{if((head(owner)?.revision??null)!==x.expectedRevision)throw changed();if(pending.get(owner))throw fault(409,'SETTINGS_BUSY');if(backlog.get(owner).n>=32)throw unavailable();enqueue.run(rev,owner,'pending')});
  try{
   // A legacy full PUT omits newer options. Read the previous body only *after* the matching
   // revision has been locked, verifying its owner, byte count, digest and normalized schema.
   const prev=head(owner);
   if(prev&&absentExtendedSetting(settings)){
    const old=await readback(owner,prev.revision,prev.object_ref,prev.size,prev.digest,req.signal);
    settings=preserveUnspecifiedSettings(settings,unpack(old));await stillUser(req,user);
   }
   const bytes=Buffer.from(JSON.stringify({version:1,settings})),digest=hash(bytes);
   if(bytes.length>max)throw fault(413,'SETTINGS_TOO_LARGE');
   const stored=await nus.put({owner,operationId:rev,bytes,sha256:digest,signal:req.signal});
   if(!isNusSubject(stored?.ref)||stored.size!==bytes.length||stored.sha256!==digest)throw unavailable();
   await readback(owner,rev,stored.ref,bytes.length,digest,req.signal);
   await stillUser(req,user);
   txn(db,()=>{if((head(owner)?.revision??null)!==x.expectedRevision)throw changed();if(job.get(rev,owner)?.phase!=='pending')throw unavailable();putHead.run(owner,rev,stored.ref,stored.size,digest);if(x.expectedRevision)enqueue.run(x.expectedRevision,owner,'garbage');forget.run(rev,owner)});
  }catch(e){mark.run(rev,owner);await discard(owner,rev);throw e}
  if(x.expectedRevision)await discard(owner,x.expectedRevision);
  return reply(200,{revision:rev});
 }
 return {async handle(req){
  try{if(new URL(req.url).search)throw invalid();if(req.method!=='GET'&&req.method!=='PUT')throw fault(405,'METHOD_NOT_ALLOWED');if(req.method==='PUT'&&req.headers.get('origin')!==origin)throw fault(403,'ORIGIN_NOT_ALLOWED');const user=await key(req);
   // A failed write may have left a private blob after grant revocation. Only this live
   // owner can collect it. Never consider an in-flight writer garbage during request handling.
   if(req.method==='PUT'){for(const {operation} of garbage.all(user.id)){if(!await discard(user.id,operation))break}}
   return req.method==='GET'?await retrieve(req,user):await save(req,user)}catch(e){return errorReply(reply,e)}
 },async recover({writersQuiesced=false}={}){
  if(!writersQuiesced)throw Error('Stop settings writers before reconciliation');
  db.prepare("UPDATE ne_game_settings_jobs SET phase='garbage' WHERE phase='pending'").run();
  let recovered=0,remaining=0;for(const {owner,operation} of db.prepare('SELECT owner,operation FROM ne_game_settings_jobs').all()){if(await discard(owner,operation))recovered++;else remaining++}return {recovered,remaining};
 }};
}
