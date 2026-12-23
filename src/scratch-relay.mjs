import {createHash,randomUUID} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {normalizeMapText as normalize} from './map-search-text.mjs';

// This is a fixed read-only Scratch integration. No caller-controlled URL, arbitrary studio, or credential forwarding.
const API='https://api.scratch.mit.edu';
const PROJECTS='https://projects.scratch.mit.edu';
const ASSETS='https://assets.scratch.mit.edu';
const IMAGES='https://uploads.scratch.mit.edu';
const STUDIO=26812335;
const officialOrigins=new Set([API,PROJECTS,ASSETS,IMAGES]);
export const ORIGINAL_PROJECT=388537072;
export const ORIGINAL_SHA256='7eff6921b08fdabab94f8c197926375140614bdaf63ad2d5adf6ef882d8b2b68';
const pinnedAssets=new Set(['67995dbfb69181574ff3219b5dbc8d29.mp3','55f806f84774057868313f0b7f7ee00f.mp3']);
const prefix='/api/relay/scratch';
const maxIndexedMaps=20_000,indexBytes=32*1024*1024;
// Bump when the stored per-difficulty layout fingerprint (chartDigest)
// changes. Quicks analyzed without this version are re-analyzed on the
// next refresh, so a rollout never needs the stored index to be deleted.
export const CHART_DIGEST_VERSION=1;
const metadataBytes=1_048_576,projectMax=20*1_048_576,assetMax=24*1_048_576,imageMax=512*1024;
const remotePage=40,pageSize=24,maxProjects=4000,studioTimeout=50_000;
const idRe='[1-9][0-9]{0,14}',assetRe='[a-f0-9]{32}\\.(?:svg|png|jpe?g|gif|webp|wav|mp3)';
const routeRe=new RegExp('^'+prefix+'/(?:studio|projects/('+idRe+')(?:/assets/('+assetRe+'))?|(?:thumbnails|avatars)/('+idRe+'))$');
const revisionOK=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const validId=id=>Number.isSafeInteger(id)&&id>0&&String(id).length<=15;
const digest=(algorithm,buffer)=>createHash(algorithm).update(buffer).digest('hex');
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:false});
const headers={'cache-control':'private, no-store','x-content-type-options':'nosniff',
 'content-security-policy':"sandbox; default-src 'none'",'referrer-policy':'no-referrer'};
const hexUUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const assetKey=new RegExp('^'+assetRe+'$');
const tokenPattern=/^[a-zA-Z0-9._~-]{8,2048}$/;
const isObject=v=>v&&typeof v==='object'&&!Array.isArray(v);
export const discoveryHeaders=headers;
export const relayUUID=hexUUID;
const notFound=()=>new RelayFault(404,'RELAY_NOT_FOUND','公開作品または公開アセットが見つかりません。');
const upstream=()=>new RelayFault(503,'RELAY_UPSTREAM_UNAVAILABLE','Scratchの公開データを取得できません。');
const bad=()=>new RelayFault(400,'RELAY_BAD_PARAMETERS','検索語またはページ指定を確認してください。');
class RelayFault extends Error{
 constructor(status,code,message){super(message);this.status=status;this.code=code}
}
export const isScratchRelayPath=path=>routeRe.test(path);

function trimDisplayPrefix(value){
 // Only strip known contiguous leading markers, not matches inside song names.
 return value.trim().replace(/^(?:(?:\[\s*(?:音ゲー|Re:?\s*LASER|ZERONE(?:III|Ⅲ)?)\s*\]|【\s*(?:音ゲー|Re:?\s*LASER|ZERONE(?:III|Ⅲ)?)\s*】|(?:音ゲー|Re:?\s*LASER|ZERONE(?:III|Ⅲ)?)(?=[：:\s\[【]|$))[：:\s]*)+/iu,'').trim();
}
const countOk=v=>Number.isSafeInteger(v)&&v>=0;
function metricDate(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(value))return null;
 const t=Date.parse(value);
 return Number.isFinite(t)?new Date(t).toISOString():null;
}
function metricFrom(row,when){
 const publishedAt=metricDate(row.history?.shared),loves=countOk(row.stats?.loves)?row.stats.loves:null;
 return {publishedAt,loves,observedAt:publishedAt!==null||loves!==null?when:0};
}
function quickValue(raw){
 const state=raw?.state;
 if(!['ready','unsupported','pending','stale','failed'].includes(state))return {state:'pending',maps:[]};
 if(state==='pending')return {state,maps:[]};
 if(!revisionOK(raw.revision)||!Array.isArray(raw.maps)||raw.maps.length>512||typeof raw.marker!=='string')
  return {state:'pending',maps:[]};
 const maps=[];
 for(const m of raw.maps){
  if(typeof m?.mapId!=='string'||!/^row:[0-9]+$/.test(m.mapId)||!Number.isSafeInteger(m.position)||
     !Number.isSafeInteger(m.sourceRow)||m.sourceRow<0||m.position<0||(m.title!==null&&typeof m.title!=='string')||
     !Array.isArray(m.difficulties)||m.difficulties.length>128)throw upstream();
  maps.push(m);
 }
 if(new Set(maps.map(x=>x.mapId)).size!==maps.length)throw upstream();
 return {state,revision:raw.revision,marker:raw.marker,maps,
  ...(Number.isSafeInteger(raw.digestVersion)?{digestVersion:raw.digestVersion}:{})};
}
function validateStudioCard(row){
 if(!validId(row?.id)||typeof row.title!=='string'||row.title.length>4096||
    typeof row.username!=='string'||! /^[a-zA-Z0-9_-]{1,40}$/.test(row.username))throw upstream();
 const {id,title,username:author}=row,uid=validId(row.creator_id)?row.creator_id:null;
 const display=trimDisplayPrefix(title)||'Scratch #'+id;
 const candidate=row.metrics??{},publishedAt=metricDate(candidate.publishedAt),loves=countOk(candidate.loves)?candidate.loves:null;
 const observedAt=Number.isSafeInteger(candidate.observedAt)&&candidate.observedAt>0?candidate.observedAt:0;
 const metrics={publishedAt,loves,observedAt},quick=quickValue(row.quick);
 return {card:{id,title:display,author,cardAuthor:Array.from(author).slice(0,9).join(''),
   publishedAt,popularity:loves===null?null:{value:loves,metric:'scratch_loves'},
   thumbnail:prefix+'/thumbnails/'+id,avatar:uid?prefix+'/avatars/'+uid:null},
  raw:{id,title,username:author,creator_id:uid,metrics,quick},quick,uid,sort:normalize(display),fields:[normalize(title),normalize(display),normalize(author)]};
}
const knownAssetNames=(entry,fields,into)=>{
 if(!isObject(entry))return;
 for(const k of fields){if(assetKey.test(String(entry[k]??'')))into.add(String(entry[k]));}
 if(typeof entry.assetId==='string'&&typeof entry.dataFormat==='string'){
  const combined=entry.assetId+'.'+entry.dataFormat;
  if(assetKey.test(combined))into.add(combined);
 }
};
function declaredAssets(project){
 const found=new Set();
 if(!isObject(project)||Object.hasOwn(project,'project_token')||Object.hasOwn(project,'access_token'))throw upstream();
 if(Array.isArray(project.targets)&&project.targets.length&&project.targets.length<=4096){
  for(const target of project.targets){
   if(!isObject(target)||!Array.isArray(target.costumes)||!Array.isArray(target.sounds))throw upstream();
   for(const costume of target.costumes)knownAssetNames(costume,['md5ext'],found);
   for(const sound of target.sounds)knownAssetNames(sound,['md5ext'],found);
  }
 }else if(typeof project.objName==='string'){
  // Public legacy Scratch project payloads used baseLayerMD5/textLayerMD5/md5.
  const pending=[project];let count=0;
  while(pending.length){
   const target=pending.pop();
   if(++count>4096||!isObject(target))throw upstream();
   if(Array.isArray(target.children))for(const child of target.children)if(isObject(child)&&typeof child.objName==='string')pending.push(child);
   for(const costume of Array.isArray(target.costumes)?target.costumes:[])knownAssetNames(costume,['baseLayerMD5','textLayerMD5'],found);
   for(const sound of Array.isArray(target.sounds)?target.sounds:[])knownAssetNames(sound,['md5'],found);
  }
 }else throw upstream();
 if(found.size>20_000)throw upstream();
 return found;
}
function imageType(bytes){
 if(bytes.length>=12&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
 if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
 if(bytes.length>=13&&/^GIF8[79]a$/.test(bytes.toString('ascii',0,6)))return 'image/gif';
 if(bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'image/webp';
 return null;
}
function jsonType(value){
 return /^(?:application\/(?:json|[a-z0-9.+-]+\+json)|text\/json)(?:;|$)/i.test(value??'');
}
async function collect(response,max,budget){
 const announced=response.headers.get('content-length');
 if(announced!==null&&(!/^\d+$/.test(announced)||Number(announced)>max)){await response.body?.cancel();throw upstream();}
 if(!response.body)throw upstream();
 const reader=response.body.getReader(),chunks=[];
 let total=0;
 try{while(true){const {value,done}=await reader.read();if(done)break;
  if(budget&&(budget.remaining-=value.length)<0){void reader.cancel();throw upstream()}
  total+=value.length;if(total>max){void reader.cancel();throw upstream()}chunks.push(value);
 }}finally{reader.releaseLock()}
 if(!total)throw upstream();
 return Buffer.concat(chunks,total);
}
const parsed=bytes=>JSON.parse(utf8.decode(bytes));

export function createScratchRelay({db,fetcher=globalThis.fetch,now=Date.now,pinnedOriginal,startRefresh=true,refreshMs=3_600_000}={}){
 if(!db||typeof db.prepare!=='function'||!Number.isSafeInteger(refreshMs)||refreshMs<1000)throw Error('Scratch discovery needs the durable index');
 if(typeof fetcher!=='function'||typeof now!=='function')throw Error('Invalid Scratch relay configuration');
 let fixedBytes;
 if(pinnedOriginal!==undefined){
  if(!(pinnedOriginal instanceof Uint8Array)||!pinnedOriginal.length||pinnedOriginal.length>projectMax||
     digest('sha256',pinnedOriginal)!==ORIGINAL_SHA256)throw Error('Scratch release project does not match the pinned original revision');
  fixedBytes=Buffer.from(pinnedOriginal);
  declaredAssets(parsed(fixedBytes));
 }
 const leaseMs=600_000,recentPublicMs=15_000;
 const studioLeases=new Map(),hostBackoff=new Map(),metricAttempts=new Map(),snapshots=new Map(),projectCache=new Map(),loadingProjects=new Map();
 let current=null,refreshing=null,failed=false,inFlight=0,heavyInFlight=0,cachedBytes=0,closed=false,timer;
 db.exec('CREATE TABLE IF NOT EXISTS relay_scratch_snapshot(slot INTEGER PRIMARY KEY CHECK(slot=1), payload TEXT NOT NULL)');
 const readIndex=db.prepare('SELECT payload FROM relay_scratch_snapshot WHERE slot=1');
 const writeIndex=db.prepare('INSERT INTO relay_scratch_snapshot VALUES (1,?) ON CONFLICT(slot) DO UPDATE SET payload=excluded.payload');
 function makeSnapshot(raw,time,snapshot){
  if(!Array.isArray(raw)||raw.length>maxProjects||!Number.isSafeInteger(time)||time<0||time>now()+60_000||!hexUUID.test(snapshot))throw upstream();
  const projects=raw.map(validateStudioCard);
  if(projects.reduce((n,e)=>n+e.quick.maps.length,0)>maxIndexedMaps||new Set(projects.map(e=>e.card.id)).size!==projects.length)throw upstream();
  return {snapshot,time,projects,avatars:new Set(projects.map(x=>x.uid).filter(Boolean))};
 }
 try{
  const stored=readIndex.get()?.payload;
  if(stored&&Buffer.byteLength(stored)<=indexBytes){
   const saved=JSON.parse(stored);current=makeSnapshot(saved.rows,saved.time,saved.snapshot);
   snapshots.set(current.snapshot,current);
  }
 }catch{current=null;failed=true;}
 const busy=()=>new RelayFault(503,'RELAY_BUSY','Scratchの取得処理が混み合っています。');
 async function request(url,{max,accept,signal,missing=false,expectJson=false,budget}){
  const origin=new URL(url).origin,heavy=max>=projectMax;
  if(!officialOrigins.has(origin))throw upstream();
  if(now()<(hostBackoff.get(origin)??0)||inFlight>=18||heavy&&heavyInFlight>=8)throw busy();
  inFlight++;if(heavy)heavyInFlight++;
  let response;
  try{
   const deadline=AbortSignal.timeout(10_000);
   response=await fetcher(url,{method:'GET',headers:{accept},signal:signal?AbortSignal.any([deadline,signal]):deadline,
    cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
   if(response.status===429||response.status===503&&response.headers.has('retry-after')){
    const value=response.headers.get('retry-after'),seconds=value&&/^\d+$/.test(value)?Number(value):60;
    const date=value&&Date.parse(value);
    const delay=value&&!/^\d+$/.test(value)&&Number.isFinite(date)?date-now():seconds*1000;
    hostBackoff.set(origin,now()+Math.max(1000,delay));
    throw busy();
   }
   if(missing&&[401,403,404,410].includes(response.status))throw notFound();
   if(response.status!==200||response.redirected||response.headers.has('location')||
      expectJson&&!jsonType(response.headers.get('content-type')))throw upstream();
   return {buffer:await collect(response,max,budget),media:response.headers.get('content-type')};
  }catch(e){
   if(response?.body&&!response.body.locked)void response.body.cancel().catch(()=>{});
   if(e instanceof RelayFault)throw e;
   throw upstream();
  }finally{inFlight--;if(heavy)heavyInFlight--;}
 }
 const json=async(url,opts={})=>parsed((await request(url,{max:metadataBytes,accept:'application/json',expectJson:true,...opts})).buffer);
 function cleanSnapshots(clock){for(const [key,snap] of snapshots)if(clock-snap.time>=leaseMs)snapshots.delete(key);}
 async function scan(){
  const deadline=AbortSignal.timeout(studioTimeout),collected=[],seen=new Set();
  let first;
  const prior=new Map((current?.projects??[]).map(entry=>[entry.card.id,entry.raw]));
  const read=offset=>json(API+'/studios/'+STUDIO+'/projects?limit='+remotePage+'&offset='+offset,{signal:deadline});
  for(let offset=0;offset<=maxProjects;offset+=remotePage){
   const list=await read(offset);
   if(!Array.isArray(list)||list.length>remotePage)throw upstream();
   if(offset===0)first=list.map(row=>[row?.id,row?.title,row?.username,row?.creator_id]);
   if(offset===maxProjects&&list.length)throw new RelayFault(503,'RELAY_INDEX_LIMIT','完全なスタジオ一覧を取得できません。');
   for(const row of list){
    const previous=prior.get(row?.id)?.metrics,raw=metricFrom(row??{},now());
    const recovered=previous&&now()-previous.observedAt<=48*3600_000?previous:null;
    const metrics=raw.publishedAt!==null||raw.loves!==null?raw:recovered;
    const converted=validateStudioCard({...row,metrics,quick:prior.get(row?.id)?.quick});
    // Duplicate IDs across pages mean the upstream offset index probably shifted during refresh.
    if(seen.has(converted.card.id))throw upstream();
    seen.add(converted.card.id);collected.push(converted);
   }
   if(list.length<remotePage){
    if(offset>0){
     const head=await read(0);
     if(!Array.isArray(head)||JSON.stringify(first)!==JSON.stringify(head.map(row=>[row?.id,row?.title,row?.username,row?.creator_id])))throw upstream();
    }
    const budget={remaining:96*1_048_576};
    // Retry unprocessed/oldest projects first. Every reused projection has a matching official
    // modification marker and a previously hashed raw source; imported raw bytes are checked again.
    const targets=[...collected]
     .sort((a,b)=>(metricAttempts.get(a.card.id)??0)-(metricAttempts.get(b.card.id)??0))
     .slice(0,64);
    let next=0;
    await Promise.all(Array.from({length:Math.min(4,targets.length)},async()=>{
     for(let item;(item=targets[next++]);){
      if(deadline.aborted||closed)return;
      const id=item.card.id,before=item.raw.metrics,previous=item.raw.quick;
      metricAttempts.set(id,now());
      try{
       const meta=await publicMeta(id,deadline),recent=metricFrom(meta,now());
       item.raw.metrics={publishedAt:recent.publishedAt??before.publishedAt,loves:recent.loves??before.loves,
        observedAt:recent.observedAt||before.observedAt};
       const marker=metricDate(meta.history?.modified)??'';
       if(marker&&previous.marker===marker&&revisionOK(previous.revision)&&previous.state!=='pending'&&
         previous.digestVersion===CHART_DIGEST_VERSION){
        item.raw.quick={...previous,state:previous.maps.length?'ready':previous.state==='failed'?'failed':'unsupported'};
        continue;
       }
       if(budget.remaining<=0){
        if(previous.state==='ready')item.raw.quick={...previous,state:'stale'};
        continue;
       }
       const project=await projectSource(id,{metadata:meta,budget,signal:deadline,analysis:true});
       item.raw.quick=project.quick??await analyze(project.buffer,marker,deadline);
      }catch(err){
       if(err.status===404)item.raw.quick={state:'pending',maps:[]}; // not shared now; never return its old map rows
       else if(previous.maps.length)item.raw.quick={...previous,state:'stale'};
      }
     }
    }));
    const live=new Set(collected.map(x=>x.card.id));for(const key of metricAttempts.keys())if(!live.has(key))metricAttempts.delete(key);
    return makeSnapshot(collected.map(x=>x.raw),now(),randomUUID());
   }
  }
  throw upstream();
 }
 function state(){
  const projects=current?.projects??[];
  return {state:!current?'unavailable':failed||now()-current.time>=refreshMs?'stale':'ready',
   indexUpdatedAt:current?new Date(current.time).toISOString():null,
   coverage:{total:projects.length,publishedAt:projects.filter(e=>e.card.publishedAt).length,
    popularity:projects.filter(e=>e.card.popularity).length,
    analyzed:projects.filter(e=>e.quick.state==='ready'||e.quick.state==='unsupported').length,
    failed:projects.filter(e=>e.quick.state==='failed').length,
    unchangedStale:projects.filter(e=>e.quick.state==='stale').length,
    supportedMaps:projects.reduce((n,e)=>n+e.quick.maps.length,0)}};
 }
 function refresh(){
  if(closed)return Promise.reject(upstream());
  if(!refreshing){
   refreshing=scan().then(snap=>{
    if(closed)throw upstream();
    // Single SQLite statement commits the whole successfully validated index or leaves last good untouched.
    const payload=JSON.stringify({rows:snap.projects.map(x=>x.raw),time:snap.time,snapshot:snap.snapshot});
    if(Buffer.byteLength(payload)>indexBytes)throw new RelayFault(503,'RELAY_INDEX_LIMIT','完全なスタジオ一覧を取得できません。');
    writeIndex.run(payload);
    cleanSnapshots(now());current=snap;failed=false;snapshots.set(snap.snapshot,snap);
    while(snapshots.size>6)snapshots.delete(snapshots.keys().next().value);
    return snap;
   }).catch(e=>{failed=true;throw e instanceof RelayFault?e:upstream()}).finally(()=>{refreshing=null;});
  }
  return refreshing;
 }
 function schedule(delay){
  timer=setTimeout(async()=>{try{await refresh();}catch{/* keep last good and show stale or unavailable */}finally{if(!closed)schedule(refreshMs)}},delay);
  timer.unref?.();
 }
 if(startRefresh)schedule(current?Math.max(0,refreshMs-(now()-current.time)):0);
 function snapshot(id){
  cleanSnapshots(now());
  if(!id)return current;
  return snapshots.get(id)??(current?.snapshot===id?current:null);
 }
 function close(){closed=true;clearTimeout(timer);}
 async function studio(params){
  if([...params.keys()].some(k=>!['q','offset','snapshot'].includes(k))||['q','offset','snapshot'].some(k=>params.getAll(k).length>1))throw bad();
  const q=params.get('q')??'',cursor=params.get('snapshot'),raw=params.get('offset')??'0';
  if(Array.from(q).length>120||/[\u0000-\u001f\u007f\ufffd]/u.test(q)||!/^(?:0|[1-9]\d{0,3})$/.test(raw)||
     Number(raw)>maxProjects||Number(raw)%pageSize||cursor!==null&&!hexUUID.test(cursor))throw bad();
  const query=normalize(q),clock=now();
  for(const [key,lease] of studioLeases)if(clock>=lease.until)studioLeases.delete(key);
  const prior=cursor?studioLeases.get(cursor):null,index=cursor?prior?.index:current;
  if(cursor&&prior?.query!==query)throw new RelayFault(409,'RELAY_CURSOR_EXPIRED','一覧が更新されました。検索の最初から再読み込みしてください。');
  if(!index)throw cursor?new RelayFault(409,'RELAY_CURSOR_EXPIRED','一覧が更新されました。検索の最初から再読み込みしてください。'):
   new RelayFault(503,'RELAY_INDEX_UNAVAILABLE','公式スタジオの一覧を準備できていません。');
  const offset=Number(raw),matches=query?
   index.projects.filter(({fields})=>fields.some(value=>value.includes(query))):index.projects;
  if(offset>0&&offset>=matches.length)throw bad();
  const projects=matches.slice(offset,offset+pageSize).map(x=>x.card);
  const nextOffset=offset+pageSize<matches.length?offset+pageSize:null;
  const continuation=cursor??randomUUID();
  if(!cursor&&nextOffset!==null){
   studioLeases.set(continuation,{query,index,until:clock+leaseMs});
   while(studioLeases.size>256)studioLeases.delete(studioLeases.keys().next().value);
  }
  return Response.json({projects,nextOffset,exhausted:nextOffset===null,snapshot:continuation,scratchIndex:state()},{headers});
 }
 async function publicMeta(id,signal){
  const meta=await json(API+'/projects/'+id,{missing:true,signal});
  if(meta?.id!==id||meta.public!==true||meta.visibility!=='visible'||meta.is_published!==true)throw notFound();
  return meta;
 }
 function unload(id){const removed=projectCache.get(id);if(!removed)return;cachedBytes-=removed.buffer.length;projectCache.delete(id);}
 function cleanProjects(clock){for(const [id,entry] of projectCache)if(clock-entry.time>=recentPublicMs)unload(id);}
 async function analyze(bytes,marker,signal){
  const revision=digest('sha256',bytes),copy=new Uint8Array(bytes);
  const deadline=AbortSignal.timeout(5_000),limit=signal?AbortSignal.any([deadline,signal]):deadline;
  limit.throwIfAborted();
  return new Promise((resolve,reject)=>{
   const worker=new Worker(new URL('./scratch-map-worker.mjs',import.meta.url),{
    workerData:{bytes:copy,revision},transferList:[copy.buffer],execArgv:[],
    resourceLimits:{maxOldGenerationSizeMb:72,maxYoungGenerationSizeMb:12,stackSizeMb:4},
   });
   let settled=false;
   const finish=(ok,value)=>{
    if(settled)return;settled=true;limit.removeEventListener('abort',abort);
    void worker.terminate().catch(()=>{});if(ok)resolve(value);else reject(upstream());
   };
   const abort=()=>finish(false);
   limit.addEventListener('abort',abort,{once:true});
   worker.once('error',abort);worker.once('exit',abort);
   worker.once('message',body=>{
    if(Array.isArray(body?.maps))finish(true,{state:body.maps.length?'ready':'unsupported',marker,revision,maps:body.maps,digestVersion:CHART_DIGEST_VERSION});
    else if(body?.invalid===true)finish(true,{state:'failed',marker,revision,maps:[],digestVersion:CHART_DIGEST_VERSION});
    else finish(false);
   });
   if(limit.aborted)abort();
  });
 }
 async function projectSource(id,{metadata,budget,signal,analysis=false}={}){
  cleanProjects(now());
  const existing=projectCache.get(id);
  if(existing&&(!metadata||existing.marker===(metricDate(metadata.history?.modified)??'')))return existing;
  if(existing)unload(id);
  if(loadingProjects.has(id))return loadingProjects.get(id);
  if(loadingProjects.size>=10)throw busy();
  const load=(async()=>{
   const meta=metadata??await publicMeta(id,signal);
   const token=meta.project_token;
   if(!fixedBytes||id!==ORIGINAL_PROJECT){
    if(typeof token!=='string'||!tokenPattern.test(token))throw notFound();
   }
   const buffer=id===ORIGINAL_PROJECT&&fixedBytes?fixedBytes:
    (await request(PROJECTS+'/'+id+'?token='+encodeURIComponent(token),{
     max:projectMax,accept:'application/json, application/octet-stream',missing:true,budget,signal})).buffer;
   if(typeof token==='string'&&token.length>=8&&buffer.includes(Buffer.from(token)))throw upstream();
   if(id===ORIGINAL_PROJECT&&digest('sha256',buffer)!==ORIGINAL_SHA256)
    throw new RelayFault(503,'RELAY_BUILTIN_REVISION_MISSING','固定された本家譜面の版を取得できません。');
   const data=parsed(buffer),assets=declaredAssets(data);
   const authorId=validId(meta.author?.id)?meta.author.id:null;
   const marker=metricDate(meta.history?.modified)??'';
   const record={buffer,assets,authorId,time:now(),marker,quick:analysis?await analyze(buffer,marker,signal):undefined};
   projectCache.set(id,record);cachedBytes+=buffer.length;
   while(projectCache.size>16||cachedBytes>64*1_048_576)unload(projectCache.keys().next().value);
   return record;
  })().finally(()=>loadingProjects.delete(id));
  loadingProjects.set(id,load);return load;
 }
 async function project(id){
  const data=await projectSource(id);
  return new Response(data.buffer,{headers:{...headers,'content-type':'application/json; charset=utf-8','content-length':String(data.buffer.length)}});
 }
 async function asset(id,name,signal){
  const source=await projectSource(id);
  if(!source.assets.has(name)&&!(id===ORIGINAL_PROJECT&&pinnedAssets.has(name)))throw notFound();
  const {buffer}=await request(ASSETS+'/internalapi/asset/'+name+'/get',{max:assetMax,accept:'application/octet-stream',missing:true,signal});
  if(digest('md5',buffer)!==name.split('.')[0])throw upstream();
  // Even declared SVG assets are downloadable bytes, never a same-Origin SVG document/script.
  return new Response(buffer,{headers:{...headers,'content-type':'application/octet-stream',
   'content-length':String(buffer.length),'content-disposition':'attachment; filename="'+name+'"'}});
 }
 async function image(kind,id,signal){
  if(kind==='thumbnails')await publicMeta(id,signal);
  else{
   cleanSnapshots(now());cleanProjects(now());
   const authorized=current?.avatars.has(id)||[...snapshots.values()].some(v=>v.avatars.has(id))||[...projectCache.values()].some(v=>v.authorId===id);
   if(!authorized)throw notFound();
  }
  const type=kind==='thumbnails'?'project':'user',size=kind==='thumbnails'?'240x180':'32x32';
  const {buffer,media}=await request(IMAGES+'/get_image/'+type+'/'+id+'_'+size+'.png',{
   max:imageMax,accept:'image/png, image/jpeg, image/webp, image/gif',missing:true,signal});
  const detected=imageType(buffer);
  if(!detected||media&&media.split(';')[0].trim()!==detected)throw upstream();
  return new Response(buffer,{headers:{...headers,'content-type':detected,
   'content-length':String(buffer.length),'cross-origin-resource-policy':'cross-origin'}});
 }
 async function handle(req){
  try{
   const url=new URL(req.url),match=routeRe.exec(url.pathname);
   if(!match)throw notFound();
   if(req.method!=='GET')return Response.json({error:{code:'RELAY_METHOD_NOT_ALLOWED'}},{status:405,headers:{...headers,allow:'GET'}});
   if(url.pathname===prefix+'/studio')return await studio(url.searchParams);
   if(url.search)throw bad();
   if(match[1])return match[2]?await asset(Number(match[1]),match[2],req.signal):await project(Number(match[1]));
   return await image(url.pathname.startsWith(prefix+'/thumbnails/')?'thumbnails':'avatars',Number(match[3]),req.signal);
  }catch(e){
   const error=e instanceof RelayFault?e:upstream();
   return Response.json({error:{code:error.code,message:error.message}},{status:error.status,headers});
  }
 }
 return Object.freeze({handle,refresh,state,snapshot,close});
}
