import { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import { makeDelta,restoreDelta } from './byte-delta.mjs';
import { readRustLaserMap } from './format/charts.mjs';
import { readBeatmapPackage } from './format/package-formats.mjs';
import { inspectPackageZip,bindHubPackageBounds } from './format/package-zip.mjs';
import { mapContentHash } from '../web/map-hash.mjs';
import { NdntBundleError,bundleNodenoteUpload,inspectNodenoteChart,nodenoteMapMaxBytes,nodenoteWatchUrl } from './format/nodenote-audio-bundle.mjs';

export const limits={mapMaxBytes:nodenoteMapMaxBytes};
const rxId=/^[a-f0-9-]{36}$/;
const formats={map:['rlmap','rlpack','ndnt'],plugin:['js']};
class Fault extends Error { constructor(status,code,message){super(message);this.status=status;this.code=code;} }
const need=(ok,status,code,msg)=>{if(!ok)throw new Fault(status,code,msg)};
const bad=msg=>new Fault(400,'INVALID_ARGUMENT',msg);
const normalize=v=>v.normalize('NFKC').toLowerCase().trim();
const txt=(s,n,required=true)=>{
 if(typeof s!=='string'||s.length>n||(required&&!s.trim())||/[\x00-\x08\x0b-\x1f\x7f]/.test(s))throw bad('文字の長さ・内容を確認してください。');
 return s.trim();
};
function versionLabel(value){const v=txt(value,64);if(v==='.'||v==='..'||/[\\/\x00-\x1f\x7f]/.test(v))throw bad('版の名前を確認してください。');return v}
const dt=t=>new Date(t).toISOString();
const err=(status,code,message)=>json({error:{code,message}},status);
const json=(v,status=200)=>Response.json(v,{status,headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff'}});
const readJson=async req=>{try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await body(req,2048)))}catch(e){if(e instanceof Fault)throw e;throw bad('JSONを読み取れません。')}};
async function body(req,limit){
 const tooBig=()=>new Fault(413,'TOO_LARGE','ファイルまたは送信内容が大きすぎます。');
 if(Number(req.headers.get('content-length'))>limit)throw tooBig();
 if(!req.body)throw bad('送信内容がありません。');
 const stream=req.body.getReader();let size=0;const chunks=[];
 try{while(true){const {done,value}=await stream.read();if(done)break;if((size+=value.length)>limit){await stream.cancel();throw tooBig()}chunks.push(value)}} finally{stream.releaseLock()}
 return Buffer.concat(chunks,size);
}
const digest=data=>createHash('sha256').update(data).digest('hex');
const invalidFormat=()=>new Fault(422,'INVALID_FILE','この種類の譜面または配布アーカイブとして読み取れません。');
export async function validateUpload(kind,file,nusLimit) {
 if(!Object.hasOwn(formats,kind)||!(file instanceof File)||!file.size)throw invalidFormat();
 const format=file.name.split('.').length>1?file.name.split('.').at(-1).toLowerCase():'';
 if(!formats[kind].includes(format))throw new Fault(415,'UNSUPPORTED_FORMAT','選んだ種類には対応していない形式です。');
 if(!Number.isSafeInteger(nusLimit)||nusLimit<0)throw new Fault(503,'STORAGE_UNAVAILABLE','ストレージの容量を確認できません。');
 if(file.size>nusLimit||(['rlmap','ndnt'].includes(format)&&file.size>limits.mapMaxBytes))throw new Fault(413,'TOO_LARGE','Mapまたはアプリ領域の上限を超えています。');
 let charts=[],modded=new Set(),bytes,nodenote;
 try{
  if(format==='rlmap'){
   const decoded=await readRustLaserMap(file);charts=decoded.charts;
   if(!charts.length)throw Error();
   if(decoded.mods?.length)charts.forEach((_,i)=>modded.add(i));
   for(const m of decoded.nativeMods??[])modded.add(m.chartIndex);
  }
  else if(format==='rlpack'){
   bindHubPackageBounds(file,nusLimit,128*limits.mapMaxBytes+128*1024);
   const entries=await inspectPackageZip(file);
   for(const item of entries.values())if(item.name.toLowerCase().endsWith('.rlmap')&&item.size>limits.mapMaxBytes)throw new Fault(413,'TOO_LARGE','Pack内のMapは1つ10 MBまでです。');
   let ordinal=0;
   ({charts}=await readBeatmapPackage(file,{readMap:async nested=>{
    if(nested.size>limits.mapMaxBytes)throw new Fault(413,'TOO_LARGE','Pack内のMapは1つ10 MBまでです。');
    const decoded=await readRustLaserMap(nested);if(decoded.mods?.length||decoded.nativeMods?.length)modded.add(ordinal);
    ordinal++;return decoded;
   }}));if(!charts.length)throw Error();
  }else if(format==='ndnt'){
   bytes=Buffer.from(await file.arrayBuffer());nodenote=inspectNodenoteChart(bytes);
  }else{
   // Validate opaque UTF-8 text, never compile, import, evaluate, rewrite or use as a script URL.
   const stream=file.stream().pipeThrough(new TextDecoderStream('utf-8',{fatal:true}));let nonempty=false;
   for await(const chunk of stream){if(chunk.includes('\0'))throw Error();nonempty||=/\S/.test(chunk)}if(!nonempty)throw Error();
  }
 }catch(e){if(e instanceof Fault)throw e;throw invalidFormat()}
 const rankedMaps=[];
 for(const [ordinal,chart] of charts.entries()){
  const mapHash=await mapContentHash(chart,undefined,{hasMods:modded.has(ordinal)});
  if(mapHash===null)continue;
  need(/^[0-9a-f]{64}$/.test(mapHash),503,'RANKING_HASH_UNAVAILABLE','ランキングキーを照合できません。');
  rankedMaps.push({ordinal,mapHash,title:chart.title,difficulty:chart.difficulty});
 }
 return {format,bytes:bytes??Buffer.from(await file.arrayBuffer()),rankedMaps,nodenote};
}
const unavailable=()=>new Fault(503,'STORAGE_UNAVAILABLE','NyaitterUserStorage のアプリ領域に接続できません。');
const adapterConfigured=nus=>!!nus&&['quota','put','get','discard'].every(k=>typeof nus[k]==='function');
function adapter(nus){if(!adapterConfigured(nus))throw unavailable();return nus;}
async function allocation(nus,owner){
 const q=await adapter(nus).quota({owner});
 if(!q||![q.availableBytes,q.maxFileBytes].every(v=>Number.isSafeInteger(v)&&v>=0))throw unavailable();
 return {availableBytes:q.availableBytes,maxFileBytes:q.maxFileBytes,mapMaxBytes:limits.mapMaxBytes};
}
// Offline maintenance only, with writers quiesced. NUS discard is app+owner+operation scoped and idempotent;
// opaque refs and other users' storage cannot be supplied by request bodies.
export async function recoverCatalogWrites(db,nus,{writersQuiesced=false}={}){
 if(!writersQuiesced)throw Error('Stop catalog writers before reconciliation');
 let recovered=0,remaining=0;
 for(const j of db.prepare('SELECT id,owner FROM upload_jobs').all()){
  try{await adapter(nus).discard({owner:j.owner,operationId:j.id});clearReservation(db,j.id);recovered++}catch{remaining++}
 }return {recovered,remaining};
}
async function readStored(nus,r){
 const bytes=await adapter(nus).get({owner:r.owner,ref:r.object_ref,operationId:r.id});
 if(!(bytes instanceof Uint8Array)||bytes.byteLength!==r.stored_size||digest(bytes)!==r.stored_digest)throw unavailable();
 return bytes;
}
const selectVersion="SELECT i.*,v.root_id,v.parent_id,v.stored_size,v.stored_digest,v.published_at FROM items i JOIN work_versions v ON v.item_id=i.id";
const byId=(db,id)=>db.prepare(selectVersion+' WHERE i.id=?').get(id);
const head=(db,root)=>db.prepare(selectVersion+' JOIN work_heads h ON h.item_id=i.id WHERE h.root_id=?').get(root);
const byLabel=(db,root,version)=>db.prepare(selectVersion+' WHERE v.root_id=? AND i.version=?').get(root,version);
async function loadNusBytes(db,nus,r){
 const stack=[r],seen=new Set([r.id]);
 while(stack.at(-1).parent_id){
  const child=stack.at(-1),parent=byId(db,child.parent_id);
  if(!parent||seen.has(parent.id)||parent.root_id!==r.root_id||parent.owner!==r.owner||parent.format!==r.format)throw unavailable();
  seen.add(parent.id);stack.push(parent);
 }
 let result=null;
 for(const v of stack.reverse()){
  const stored=await readStored(nus,v);
  result=result===null?stored:restoreDelta(result,stored,v.size);
  if(result.length!==v.size||digest(result)!==v.digest)throw unavailable();
 }
 return result;
}
export function openCatalog(path){
 const db=new DatabaseSync(path);
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='files'").get()){db.close();throw Error('Legacy local-file prototype database is not accepted. Use a fresh catalog index.')}
 db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('map','plugin')), owner TEXT NOT NULL,author TEXT NOT NULL,
  title TEXT NOT NULL,title_key TEXT NOT NULL,description TEXT NOT NULL,version TEXT NOT NULL,license TEXT NOT NULL,
  object_ref TEXT NOT NULL,rights_at INTEGER NOT NULL, format TEXT NOT NULL,digest TEXT NOT NULL,size INTEGER NOT NULL,search TEXT NOT NULL,
  created_at INTEGER NOT NULL, published_seq INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL CHECK(status IN ('pending','published','rejected')),
  UNIQUE(owner,kind,title_key,version));
 CREATE TABLE IF NOT EXISTS upload_jobs(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,title_key TEXT NOT NULL,version TEXT NOT NULL,UNIQUE(owner,kind,title_key,version));
 CREATE TABLE IF NOT EXISTS work_versions(item_id TEXT PRIMARY KEY REFERENCES items(id),root_id TEXT NOT NULL REFERENCES items(id),parent_id TEXT REFERENCES items(id),stored_size INTEGER NOT NULL,stored_digest TEXT NOT NULL,published_at INTEGER);
 CREATE INDEX IF NOT EXISTS work_version_family ON work_versions(root_id,item_id);
 CREATE TABLE IF NOT EXISTS work_heads(root_id TEXT PRIMARY KEY REFERENCES items(id),item_id TEXT NOT NULL REFERENCES items(id));
 CREATE TABLE IF NOT EXISTS version_jobs(root_id TEXT PRIMARY KEY REFERENCES items(id),op TEXT NOT NULL UNIQUE REFERENCES upload_jobs(id));
 CREATE TABLE IF NOT EXISTS item_ndnt_bundle(item TEXT PRIMARY KEY REFERENCES items(id),video_id TEXT NOT NULL,bundle_version INTEGER NOT NULL CHECK(bundle_version=1));
 CREATE TABLE IF NOT EXISTS item_maps(item TEXT NOT NULL REFERENCES items(id),ordinal INTEGER NOT NULL,map_hash TEXT NOT NULL,title TEXT NOT NULL,difficulty TEXT NOT NULL,PRIMARY KEY(item,ordinal));
 CREATE INDEX IF NOT EXISTS public_map_hash ON item_maps(map_hash,item);
 CREATE TABLE IF NOT EXISTS ratings(item TEXT NOT NULL REFERENCES items(id),owner TEXT NOT NULL,stars INTEGER NOT NULL CHECK(stars BETWEEN 1 AND 5),PRIMARY KEY(item,owner));
 CREATE TABLE IF NOT EXISTS reviews(seq INTEGER PRIMARY KEY AUTOINCREMENT,item TEXT NOT NULL REFERENCES items(id),reviewer TEXT NOT NULL,decision TEXT NOT NULL,reviewed_at INTEGER NOT NULL,notes TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS catalog_filter ON items(status,kind,format,published_seq DESC);
 CREATE INDEX IF NOT EXISTS catalog_browse ON items(status,published_seq DESC);
 CREATE INDEX IF NOT EXISTS catalog_quota ON items(owner,created_at);`);
 // Index only approved text. Trigram MATCH answers substring searches without scanning the catalog.
 // Short Japanese searches (one or two characters) retain exact literal substring semantics.
 atomic(db,()=>{
  // Older catalog candidates used one item per work. Migrate verified immutable roots only, no file copies.
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_versions_migrated'").get()){
   db.exec(`INSERT OR IGNORE INTO work_versions SELECT id,id,NULL,size,digest,CASE WHEN status='published' THEN (SELECT MAX(reviewed_at) FROM reviews WHERE item=items.id AND decision='publish') END FROM items;
   INSERT OR IGNORE INTO work_heads SELECT v.root_id,v.item_id FROM work_versions v JOIN items i ON v.item_id=i.id WHERE i.status='published' AND v.parent_id IS NULL;
   CREATE TABLE work_versions_migrated(done INTEGER PRIMARY KEY);`);
  }
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='catalog_fts'").get()){
   db.exec("CREATE VIRTUAL TABLE catalog_fts USING fts5(search,tokenize='trigram'); INSERT INTO catalog_fts(rowid,search) SELECT rowid,search FROM items WHERE status='published'");
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS catalog_publish_index AFTER UPDATE OF status ON items WHEN new.status='published' AND old.status!='published' BEGIN INSERT INTO catalog_fts(rowid,search) VALUES(new.rowid,new.search); END;
    CREATE TRIGGER IF NOT EXISTS catalog_retract_index AFTER UPDATE OF status ON items WHEN old.status='published' AND new.status!='published' BEGIN DELETE FROM catalog_fts WHERE rowid=old.rowid; END;`);
 });
 return db;
}
function atomic(db,f){db.exec('BEGIN IMMEDIATE');try{const v=f();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}}
function clearReservation(db,id){
 db.prepare('DELETE FROM version_jobs WHERE op=?').run(id);
 db.prepare('DELETE FROM upload_jobs WHERE id=?').run(id);
}
const ndntMetadata=(db,r)=>r.format==='ndnt'?db.prepare('SELECT video_id,bundle_version FROM item_ndnt_bundle WHERE item=?').get(r.id):null;
function view(db,r){
 const root=r.root_id??db.prepare('SELECT root_id FROM work_versions WHERE item_id=?').get(r.id)?.root_id??r.id;
 const rank=Object.hasOwn(r,'vote_count')?{average:r.vote_average,count:r.vote_count}:db.prepare('SELECT AVG(stars) AS average, COUNT(*) AS count FROM ratings WHERE item=?').get(root);
 return {id:root,kind:r.kind,title:r.title,author:r.author,version:r.version,description:r.description,license:r.license,format:r.format,status:r.status,createdAt:dt(r.created_at),rating:{average:rank.average,count:rank.count},downloadUrl:'/api/hub/catalog/'+root+'/versions/'+encodeURIComponent(r.version)+'/file'};
}
// Trusted server-side discovery. Shared rank reader must intersect this with its own
// approved exact variants/access policy, not grant judging eligibility from mere content hashes.
export function lookupPublishedCatalogMaps(db,mapHash){
 if(!/^[0-9a-f]{64}$/.test(mapHash))return [];
 return db.prepare("SELECT m.*,i.version,i.format,v.root_id FROM item_maps m JOIN items i ON i.id=m.item JOIN work_versions v ON v.item_id=i.id WHERE m.map_hash=? AND i.status='published' ORDER BY i.published_seq DESC,m.ordinal").all(mapHash)
  .map(r=>({itemId:r.root_id,version:r.version,format:r.format,ordinal:r.ordinal,mapHash:r.map_hash,title:r.title,difficulty:r.difficulty}));
}
async function detailedItem(db,r,boardState,request){
 const v=view(db,r);
 if(r.format==='ndnt'){
  const media=ndntMetadata(db,r);
  const none={youtubeStatus:'not_configured',neLaser:{status:'unavailable'}};
  const playback=media?{youtubeVideoId:media.video_id,youtubeStatus:'available',
   neLaser:{status:'not_configured',bundleVersion:media.bundle_version,importUrl:v.downloadUrl}}:none;
  return {...v,rankedMaps:[],rankingAvailability:'none',...(r.status==='published'?{nodenotePlayback:playback}:{})};
 }
 if(r.status!=='published'||!['rlpack','rlmap'].includes(r.format))return {...v,rankedMaps:[],rankingAvailability:'none'};
 const rows=db.prepare('SELECT ordinal,map_hash,title,difficulty FROM item_maps WHERE item=? ORDER BY ordinal').all(r.id);
 if(!rows.length)return {...v,rankedMaps:[],rankingAvailability:'none'};
 if(!boardState)return {...v,rankedMaps:[],rankingAvailability:'unconfigured'};
 try{
  // Batch status of existing, visible boards, independent of whether it has entries yet.
  const requested=[...new Set(rows.map(r=>r.map_hash))],shown=await boardState({mapHashes:requested,request});
  if(!Array.isArray(shown)||shown.some(h=>!requested.includes(h)))throw Error('Invalid board visibility result');
  // Cover a retraction taking place across the score-service lookup.
  if(db.prepare('SELECT status FROM items WHERE id=?').get(r.id)?.status!=='published')return null;
  const allowed=new Set(shown);
  return {...v,rankedMaps:rows.filter(m=>allowed.has(m.map_hash)).map(m=>({ordinal:m.ordinal,mapHash:m.map_hash,title:m.title,difficulty:m.difficulty,rankingUrl:'/api/v1/scoreboards/'+m.map_hash+'/entries'})),rankingAvailability:allowed.size?'available':'unregistered'};
 }catch{return db.prepare('SELECT status FROM items WHERE id=?').get(r.id)?.status==='published'?{...v,rankedMaps:[],rankingAvailability:'unavailable'}:null}
}
// Server-internal immutable source only. Never resolve a version to the work's head.
const releaseIdentity=r=>({itemId:r.root_id,itemVersion:r.version,format:r.format,assetRevision:r.digest,
 operationId:r.id,owner:r.owner,size:r.size});
export async function readPublishedExactRelease({db,nus,itemId,itemVersion,authorizeRelease,signal}){
 const row=byLabel(db,itemId,itemVersion);
 if(row?.status!=='published'||row.kind!=='map'||!['rlmap','rlpack'].includes(row.format))return null;
 const source=releaseIdentity(row);
 if(await authorizeRelease({source,operation:'rank-source'})!==true)return null;
 signal?.throwIfAborted();
 const bytes=await loadNusBytes(db,nus,row);
 signal?.throwIfAborted();
 if(byId(db,row.id)?.status!=='published'||await authorizeRelease({source,operation:'rank-source'})!==true||byId(db,row.id)?.status!=='published')return null;
 const charts=db.prepare('SELECT ordinal,map_hash FROM item_maps WHERE item=? ORDER BY ordinal').all(row.id);
 return {identity:source,title:row.title,author:row.author,bytes,charts};
}
const moderator=u=>Array.isArray(u?.roles)&&u.roles.includes('catalog:review');
export function catalogHandler({db,origin,authenticate,nus,boardState,acquireNodenoteAudio,authorizeRelease,now=Date.now}) {
 if(!db||!origin||new URL(origin).origin!==origin)throw Error('DB and canonical origin required');
 if(acquireNodenoteAudio!==undefined&&typeof acquireNodenoteAudio!=='function')throw Error('Invalid audio adapter');
 if(boardState!==undefined&&typeof boardState!=='function')throw Error('Invalid board adapter');
 if(authenticate!==undefined&&typeof authenticate!=='function')throw Error('Invalid auth adapter');
 const actor=async(req,required=false)=>{if(!authenticate)throw new Fault(503,'AUTH_UNAVAILABLE','アカウント接続は未設定です。');
  let u;try{u=await authenticate(req)}catch{throw new Fault(503,'AUTH_UNAVAILABLE','認証サービスに接続できません。')}
  if(u&&(!(typeof u.id==='string'&&u.id.length>0&&u.id.length<=256)||!(typeof u.displayName==='string'&&u.displayName.trim()&&u.displayName.length<=128)))throw new Fault(503,'AUTH_UNAVAILABLE','認証結果を確認できません。');
  if(required&&!u)throw new Fault(401,'LOGIN_REQUIRED','Nyaitterアカウントでログインしてください。');
  return u??null};
 async function submit(req,parent=null){
    const u=await actor(req,true),type=req.headers.get('content-type')??'';
    need(/^multipart\/form-data;/i.test(type),415,'UNSUPPORTED_TYPE','フォームでファイルを送ってください。');
    if(parent&&parent.owner!==u.id)throw new Fault(403,'FORBIDDEN','作者だけが新版を投稿できます。');
    const q=await allocation(nus,u.id),maxFile=Math.min(q.availableBytes,q.maxFileBytes);
    const incoming=parent?q.maxFileBytes:maxFile;
    const buffer=await body(req,Math.min(Number.MAX_SAFE_INTEGER,incoming+16384));let f;
    try{f=await new Response(buffer,{headers:{'content-type':type}}).formData()}catch{throw bad('フォームを読み取れません。')}
    const keys=['kind','title','version','description','license','rightsConfirmed','file',...(parent?['baseVersion']:[])];
    if([...f.keys()].some(k=>!keys.includes(k)&&k!=='youtubeVideoId')||f.getAll('youtubeVideoId').length>1||keys.some(k=>f.getAll(k).length!==(k==='description'&&!f.has(k)?0:1)))throw bad('フォームの項目を確認してください。');
    const kind=f.get('kind'),title=txt(f.get('title'),160),version=versionLabel(f.get('version')),description=txt(f.get('description')??'',2000,false),license=txt(f.get('license'),250);
    need(f.get('rightsConfirmed')==='true',422,'RIGHTS_REQUIRED','譜面・楽曲など投稿内容を取得し配布する権利の確認が必要です。');
    if(parent&&f.get('baseVersion')!==parent.version)throw new Fault(409,'BASE_CHANGED','公開中の最新版を確認してから投稿してください。');
    const {bytes:originalBytes,format,rankedMaps,nodenote}=await validateUpload(kind,f.get('file'),incoming),id=randomUUID(),time=now(),titleKey=normalize(title);
    const youtubeVideoId=f.get('youtubeVideoId');
    if(format==='ndnt')nodenoteWatchUrl(youtubeVideoId);
    else need(!f.has('youtubeVideoId'),400,'INVALID_ARGUMENT','YouTube動画IDはNODENOTE譜面だけに指定できます。');
    if(parent&&(parent.kind!==kind||parent.format!==format))throw new Fault(415,'UNSUPPORTED_FORMAT','新版は同じ種類と形式で投稿してください。');
    const root=parent?.root_id??id;
    atomic(db,()=>{
     const prev=db.prepare('SELECT id FROM items WHERE owner=? AND kind=? AND title_key=? AND version=? UNION ALL SELECT id FROM upload_jobs WHERE owner=? AND kind=? AND title_key=? AND version=? LIMIT 1').get(...[u.id,kind,titleKey,version,u.id,kind,titleKey,version]);
     need(!prev,409,'VERSION_EXISTS','同じ名前と版は既に登録されています。');
     if(parent){
      need(head(db,root)?.id===parent.id,409,'BASE_CHANGED','公開中の最新版を確認してください。');
      need(!byLabel(db,root,version),409,'VERSION_EXISTS','この作品のその版は登録済みです。');
      need(!db.prepare("SELECT 1 FROM work_versions v JOIN items i ON i.id=v.item_id WHERE v.root_id=? AND i.status='pending'").get(root)&&!db.prepare('SELECT 1 FROM version_jobs WHERE root_id=?').get(root),409,'VERSION_IN_PROGRESS','審査中または投稿中の版があります。');
     }
     db.prepare('INSERT INTO upload_jobs VALUES(?,?,?,?,?)').run(id,u.id,kind,titleKey,version);
     if(parent)db.prepare('INSERT INTO version_jobs VALUES(?,?)').run(root,id);
    });
    let mayHaveWritten=false;
    try{
     const bundled=nodenote?await bundleNodenoteUpload({bytes:originalBytes,chart:nodenote,videoId:youtubeVideoId,nusLimit:maxFile,rightsConfirmed:true,acquireAudio:acquireNodenoteAudio&&((args)=>acquireNodenoteAudio({...args,owner:u.id})),signal:req.signal}):null;
     const bytes=bundled?.bytes??originalBytes,sha=digest(bytes);
     const storageBytes=parent?makeDelta(await loadNusBytes(db,nus,parent),bytes):bytes,storageDigest=digest(storageBytes);
     if(storageBytes.length>maxFile)throw new Fault(413,'TOO_LARGE','差分を保存する空き容量がありません。');
     req.signal.throwIfAborted();
     // The backend must atomically recheck app/owner scope and remaining capacity at put, not rely on quota().
     mayHaveWritten=true;
     const saved=await nus.put({owner:u.id,operationId:id,bytes:storageBytes,sha256:storageDigest});
     if(!saved||typeof saved.ref!=='string'||!saved.ref||saved.ref.length>512||saved.size!==storageBytes.length||saved.sha256!==storageDigest)throw unavailable();
     await readStored(nus,{owner:u.id,object_ref:saved.ref,id,stored_size:storageBytes.length,stored_digest:storageDigest});
     req.signal.throwIfAborted();
     atomic(db,()=>{
      if(parent)need(head(db,root)?.id===parent.id,409,'BASE_CHANGED','公開中の最新版が変更されました。');
      db.prepare("INSERT INTO items(id,kind,owner,author,title,title_key,description,version,license,rights_at,format,digest,size,search,created_at,status,object_ref) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)").run(id,kind,u.id,u.displayName,title,titleKey,description,version,license,time,format,sha,bytes.length,normalize([title,u.displayName,description,format].join(' ')),time,saved.ref);
      db.prepare('INSERT INTO work_versions VALUES(?,?,?,?,?,NULL)').run(id,root,parent?.id??null,storageBytes.length,storageDigest);
      if(bundled)db.prepare('INSERT INTO item_ndnt_bundle VALUES(?,?,?)').run(id,bundled.metadata.youtubeVideoId,bundled.metadata.bundleVersion);
      const insertMap=db.prepare('INSERT INTO item_maps VALUES(?,?,?,?,?)');
      for(const m of rankedMaps)insertMap.run(id,m.ordinal,m.mapHash,m.title,m.difficulty);
      clearReservation(db,id);
     });
    }catch(e){
     try{if(mayHaveWritten)await nus.discard({owner:u.id,operationId:id});clearReservation(db,id)}catch{/* durable cleanup marker */}
     if(e?.code==='NUS_QUOTA')throw new Fault(413,'TOO_LARGE','アプリ領域の空き容量が変わりました。');
     if(e instanceof Fault||e instanceof NdntBundleError)throw e;
     throw unavailable();
    }
    return json({item:view(db,byId(db,id))},201);
 }
 return async function handle(req){try{
  const url=new URL(req.url),p=url.pathname,m=req.method,qp=url.searchParams;
  if(m!=='GET'&&m!=='HEAD'){need(req.headers.get('origin')===origin,403,'WRONG_ORIGIN','送信元が一致しません。')}
  if(p==='/api/hub/session'&&m==='GET'){const user=await actor(req);return json({user:user&&{id:user.id,displayName:user.displayName}})}
  if(p==='/api/hub/storage'&&m==='GET'){const u=await actor(req,true);return json(await allocation(nus,u.id))}
  if(p==='/api/hub/catalog'){
   if(m==='GET'){
    const kind=qp.get('kind'),fmt=qp.get('format'),q=normalize(txt(qp.get('q')??'',150,false)),n=Number(qp.get('limit')??24);
    if(kind&&!Object.hasOwn(formats,kind)||fmt&&!Object.values(formats).flat().includes(fmt)||!(Number.isInteger(n)&&n>=1&&n<=100))throw bad('検索条件を確認してください。');
    const cursor=qp.get('cursor'),next=cursor===null?Number.MAX_SAFE_INTEGER:Number(cursor);
    if(!Number.isSafeInteger(next)||next<=0)throw bad('カーソルが正しくありません。');
    const where=["status='published'","id IN (SELECT item_id FROM work_heads)","published_seq < ?"],params=[next];
    if(kind){where.push('kind=?');params.push(kind)}if(fmt){where.push('format=?');params.push(fmt)}if(q){
     if(Array.from(q).length>=3){where.push('rowid IN (SELECT rowid FROM catalog_fts WHERE catalog_fts MATCH ?)');params.push('"'+q.replaceAll('"','""')+'"')}
     else{where.push('instr(search,?)>0');params.push(q)}
    }
    const rows=db.prepare('WITH page AS (SELECT * FROM items WHERE '+where.join(' AND ')+' ORDER BY published_seq DESC LIMIT ?) SELECT page.*,v.root_id,COUNT(rr.stars) AS vote_count,AVG(rr.stars) AS vote_average FROM page JOIN work_versions v ON v.item_id=page.id LEFT JOIN ratings rr ON rr.item=v.root_id GROUP BY page.id ORDER BY page.published_seq DESC').all(...params,n+1);
    return json({items:rows.slice(0,n).map(r=>view(db,r)),nextCursor:rows.length>n?String(rows[n-1].published_seq):null});
   }
   if(m==='POST')return await submit(req);
   return err(405,'METHOD','対応していない操作です。');
  }
  if(p==='/api/hub/review-queue'&&m==='GET'){
   const u=await actor(req,true);need(moderator(u),403,'FORBIDDEN','審査権限が必要です。');
   const cursor=Number(qp.get('cursor')??Number.MAX_SAFE_INTEGER),n=Number(qp.get('limit')??24);
   if(!Number.isSafeInteger(cursor)||cursor<1||!Number.isInteger(n)||n<1||n>100)throw bad('検索条件を確認してください。');
   const rows=db.prepare("SELECT rowid AS queue_seq,*,0 AS vote_count,NULL AS vote_average FROM items WHERE rowid<? AND status='pending' ORDER BY rowid DESC LIMIT ?").all(cursor,n+1);
   return json({items:rows.slice(0,n).map(r=>{const v=view(db,r);return {...v,reviewUrl:'/api/hub/catalog/'+v.id+'/versions/'+encodeURIComponent(v.version)+'/review'}}),nextCursor:rows.length>n?String(rows[n-1].queue_seq):null});
  }
  const match=/^\/api\/hub\/catalog\/([a-f0-9-]+)(?:(?:\/(file|rating|review))|(?:\/versions(?:\/([^/]+)(?:\/(file|review))?)?))?$/.exec(p);
  if(!match||!rxId.test(match[1]))return err(404,'NOT_FOUND','見つかりません。');
  const [,root,mainOp,versionPart,versionOp]=match,op=mainOp??versionOp;
  const rootRow=byId(db,root);
  if(!rootRow||rootRow.root_id!==root)return err(404,'NOT_FOUND','見つかりません。');
  const latest=head(db,root);
  if(p.endsWith('/versions')&&!versionPart&&!op){
   const user=authenticate?await actor(req):null,own=user?.id===rootRow.owner;
   if(!latest&&!own&&!moderator(user))return err(404,'NOT_FOUND','見つかりません。');
   if(m==='POST'){
    need(own,403,'FORBIDDEN','作者だけが新版を投稿できます。');
    need(latest,409,'BASE_CHANGED','公開済みの版がありません。');
    return await submit(req,latest);
   }
   if(m==='GET'){
    const versions=[];
    for(const row of db.prepare(selectVersion+" WHERE v.root_id=? AND i.status='published' ORDER BY i.published_seq DESC").all(root)){
     const v=await detailedItem(db,row,boardState,req);
     if(v)versions.push({version:v.version,createdAt:v.createdAt,publishedAt:row.published_at===null?null:dt(row.published_at),title:v.title,downloadUrl:v.downloadUrl,rankedMaps:v.rankedMaps,rankingAvailability:v.rankingAvailability});
    }
    const active=head(db,root);
    if(!active&&!own&&!moderator(user))return err(404,'NOT_FOUND','見つかりません。');
    const pending=own?db.prepare(selectVersion+" WHERE v.root_id=? AND i.status='pending'").get(root):null;
    return json({versions,latestVersion:active?.version??null,canUploadVersion:Boolean(own&&active&&!pending&&adapterConfigured(nus)&&!db.prepare('SELECT 1 FROM version_jobs WHERE root_id=?').get(root)),...(own?{pendingVersion:pending?.version??null}:{})});
   }
   return err(405,'METHOD','対応していない操作です。');
  }
  let label;if(versionPart){try{label=versionLabel(decodeURIComponent(versionPart))}catch{return err(404,'NOT_FOUND','見つかりません。')}}
  const r=label?byLabel(db,root,label):latest??rootRow,id=r?.id;
  if(op==='review'&&m==='POST'){
   const u=await actor(req,true);need(moderator(u),403,'FORBIDDEN','審査権限が必要です。');need(r,404,'NOT_FOUND','見つかりません。');
   need(u.id!==r.owner,403,'SELF_REVIEW','自分の投稿は公開審査できません。');
   const x=await readJson(req);
   if(!x||typeof x!=='object'||!['publish','reject'].includes(x.decision))throw bad('審査結果を確認してください。');
   const notes=txt(x.notes,500);
   if(x.decision==='publish')need(x.distributionReviewed===true&&x.contentReviewed===true,422,'REVIEW_INCOMPLETE','配布権と内容を確認してください。');
   const status=x.decision==='publish'?'published':'rejected';
   if(status==='published'){
    if(authorizeRelease)need(await authorizeRelease({source:releaseIdentity(r),operation:'publish',request:req})===true,403,'DISTRIBUTION_NOT_ALLOWED','配布権限を確認できません。');
    await loadNusBytes(db,nus,r);
   }
   atomic(db,()=>{
    const row=db.prepare('SELECT status FROM items WHERE id=?').get(id);
    need(row.status==='pending'||row.status==='published'&&status==='rejected',409,'STATE_CHANGED','状態が変わりました。');
    const rev=db.prepare('INSERT INTO reviews(item,reviewer,decision,reviewed_at,notes) VALUES(?,?,?,?,?)').run(id,u.id,x.decision,now(),notes);
    if(status==='published'&&r.parent_id)need(head(db,root)?.id===r.parent_id,409,'BASE_CHANGED','親版の公開状態が変わりました。');
    db.prepare('UPDATE items SET status=?,published_seq=? WHERE id=?').run(status,status==='published'?rev.lastInsertRowid:0,id);
    if(status==='published')db.prepare('UPDATE work_versions SET published_at=? WHERE item_id=?').run(now(),id);
    // Publish or withdraw atomically with the active pointer; older published versions remain playable.
    const next=db.prepare("SELECT i.id FROM items i JOIN work_versions v ON v.item_id=i.id WHERE v.root_id=? AND i.status='published' ORDER BY i.published_seq DESC LIMIT 1").get(root);
    if(next)db.prepare('INSERT INTO work_heads VALUES(?,?) ON CONFLICT(root_id) DO UPDATE SET item_id=excluded.item_id').run(root,next.id);
    else db.prepare('DELETE FROM work_heads WHERE root_id=?').run(root);
   });return json({item:view(db,{...r,status})});
  }
  // Non-public item IDs never disclose status, bytes or author to visitors.
  if(!r)return err(404,'NOT_FOUND','見つかりません。');
  if(r.status!=='published'){const u=authenticate?await actor(req):null;if(u?.id!==r.owner&&!moderator(u))return err(404,'NOT_FOUND','見つかりません。')}
  if(!op&&m==='GET'){const item=await detailedItem(db,r,boardState,req);return item?json({item}):err(404,'NOT_FOUND','見つかりません。');}
  if(op==='file'&&m==='GET'){
   if(r.status==='published'&&authorizeRelease)need(await authorizeRelease({source:releaseIdentity(r),operation:'read',request:req})===true,404,'NOT_FOUND','見つかりません。');
   const bytes=await loadNusBytes(db,nus,r);
   if(r.status==='published'&&authorizeRelease)need(await authorizeRelease({source:releaseIdentity(r),operation:'read',request:req})===true,404,'NOT_FOUND','見つかりません。');
   // A review may have withdrawn a formerly public item while the NUS read was in flight.
   const fresh=db.prepare('SELECT status FROM items WHERE id=?').get(id);
   if(!fresh||fresh.status!==r.status)return err(404,'NOT_FOUND','見つかりません。');
   return new Response(bytes,{headers:{
   'content-type':'application/octet-stream','content-length':String(r.size),'content-disposition':'attachment; filename="ne-hub-'+root+'.'+(ndntMetadata(db,r)?'zip':r.format)+'"',
   'x-content-type-options':'nosniff','content-security-policy':"sandbox; default-src 'none'",'cache-control':'private, no-store'}});}
  if(op==='rating'&&m==='GET'){
   const u=await actor(req,true);
   need(r.status==='published',409,'NOT_PUBLISHED','公開前の投稿は評価できません。');
   return json({rating:view(db,r).rating,myStars:db.prepare('SELECT stars FROM ratings WHERE owner=? AND item=?').get(u.id,root)?.stars??null});
  }
  if(op==='rating'&&m==='PUT'){
   const u=await actor(req,true);need(r.status==='published',409,'NOT_PUBLISHED','公開前の投稿は評価できません。');
   const x=await readJson(req);if(!Number.isInteger(x?.stars)||x.stars<1||x.stars>5)throw bad('1〜5の評価を選んでください。');
   return atomic(db,()=>{need(db.prepare('SELECT status FROM items WHERE id=?').get(id).status==='published',409,'NOT_PUBLISHED','公開済みの投稿ではありません。');
    db.prepare('INSERT INTO ratings(item,owner,stars) VALUES(?,?,?) ON CONFLICT(item,owner) DO UPDATE SET stars=excluded.stars').run(root,u.id,x.stars);
    return json({rating:view(db,r).rating,myStars:x.stars});});
  }
  return err(405,'METHOD','対応していない操作です。');
 }catch(e){if(e instanceof Fault||e instanceof NdntBundleError)return err(e.status,e.code,e.message);return err(503,'STORAGE_UNAVAILABLE','現在サービスを利用できません。')}};
}
