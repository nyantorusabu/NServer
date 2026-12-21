import {createHash} from 'node:crypto';
import {withOriginPolicy} from './origin-policy.mjs';
import {nodeHttp} from '../catalog/http.mjs';
import {catalogHandler,openCatalog,readPublishedExactRelease,recoverCatalogWrites} from '../catalog/catalog.mjs';
import {readRustLaserMap,readScratchAudio} from '../catalog/format/charts.mjs';
import {readBeatmapPackage,readPackagedAudio} from '../catalog/format/package-formats.mjs';
import {bindHubPackageBounds} from '../catalog/format/package-zip.mjs';
import {catalogPublishedRankSource} from '../score-service/catalog-source.mjs';
import {createMapScoreStore,MAX_CHART_BYTES} from '../score-service/map-score-store.mjs';
import {createMapScoreService} from '../score-service/map-score-service.mjs';
import {isPinnedJudge,reply} from '../score-service/handler.mjs';
import {REPLAY_JUDGE_VERSION,replayChartDigest} from '../web/replay.mjs';
import {mapContentHash} from '../web/map-hash.mjs';

export const APP_NAMESPACE='ne-hub';
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const owned=(p,method)=>typeof p?.[method]==='function';
const err=(status,code,message)=>reply(status,{error:{code,message}});
const required=['ready','authenticate','authorizeCatalogRead','authorizeScoreRead','authorizeRelease','isRankRevisionAllowed','authorizeVideo','acquireNodenoteAudio'];
const capabilities=['nyaitter-authenticated-session','nus-private-binary-app','reviewed-distribution','approved-audio'];
export function canonicalOrigin(value,{allowLoopback=false}={}){
 let u;try{u=new URL(value)}catch{throw new Error('NSERVER_ORIGIN must be an exact HTTPS origin');}
 if(value!==u.origin||u.username||u.password||!(u.protocol==='https:'||allowLoopback&&u.protocol==='http:'&&u.hostname==='127.0.0.1'))
  throw new Error('NSERVER_ORIGIN must be an exact HTTPS origin');
 return u;
}
async function ready(provider,origin,appOrigin){
 if(required.some(method=>!owned(provider,method))||['quota','put','get','discard'].some(method=>!owned(provider?.nus,method)))
  throw new Error('Production provider interface missing');
 let timer;
 const signal=AbortSignal.timeout(15_000);
 const ack=await Promise.race([provider.ready({origin,appOrigin,application:APP_NAMESPACE,signal}),
  new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Production provider did not become ready')),15_000)})]).finally(()=>clearTimeout(timer));
 if(!ack||ack.ready!==true||ack.application!==APP_NAMESPACE||!Array.isArray(ack.capabilities)||
  !capabilities.every(v=>ack.capabilities.includes(v)))throw new Error('Production provider did not confirm readiness');
}
function verifiedSession(s){
 if(!s)return null;
 if(typeof s.id!=='string'||!s.id||s.id.length>256||typeof s.displayName!=='string'||!s.displayName.trim()||s.displayName.length>128||
    !Array.isArray(s.roles)||!Array.isArray(s.scopes)||!Number.isSafeInteger(s.actorId)||s.actorId<=0||
    typeof s.sessionId!=='string'||!s.sessionId||s.sessionId.length>256)throw new Error('Invalid trusted session projection');
 return {id:s.id,displayName:s.displayName,actorId:s.actorId,sessionId:s.sessionId,roles:[...s.roles],scopes:[...s.scopes]};
}

// Captures configured services only; it does not create fake sessions, provision credentials or expose an admin route.
export async function createNServer({origin,appOrigin=origin,dbPath,provider,judgeModule,allowLoopback=false,now=Date.now}={}){
 const uri=canonicalOrigin(origin,{allowLoopback});
 canonicalOrigin(appOrigin,{allowLoopback});
 if(typeof dbPath!=='string'||!dbPath||!isPinnedJudge(judgeModule))throw new Error('Catalog index and pinned judge required');
 // Fail before opening SQLite or starting a listener if a production dependency is missing.
 await ready(provider,origin,appOrigin);
 const oauth=provider.nyaitterOAuth;
 if(oauth&&(!owned(oauth,'authenticate')||!owned(oauth,'handle')))throw new Error('Configured Nyaitter OAuth interface missing');
 const db=openCatalog(dbPath);
 try{
  const auth=async req=>verifiedSession(await (oauth?oauth.authenticate(req):provider.authenticate(req)));
  const publishedCatalog= catalogPublishedRankSource(db);
  const live=s=>{
   if(!publishedCatalog(s))return false;
   const allowed=provider.isRankRevisionAllowed(s);
   if(allowed&&typeof allowed.then==='function')void Promise.resolve(allowed).catch(()=>{});
   return allowed===true;
  };
  const store=createMapScoreStore(db,{isPublishedRevision:live,now});
  const scores=createMapScoreService({gameOrigin:appOrigin,authenticate:auth,authorizeRead:r=>provider.authorizeScoreRead(r),judgeModule,store});
  const acquire=async args=>{
   if(await provider.authorizeVideo({videoId:args.videoId,owner:args.owner,application:APP_NAMESPACE,signal:args.signal})!==true)throw new Error('Approved distribution required');
   return provider.acquireNodenoteAudio(args);
  };
  const catalog=catalogHandler({db,origin:appOrigin,authenticate:auth,nus:provider.nus,now,boardState:scores.boardState,
   authorizeRelease:args=>provider.authorizeRelease(args),acquireNodenoteAudio:acquire});
  const core=async req=>{
   const url=new URL(req.url),p=url.pathname;
   if(url.origin!==origin)return err(400,'BAD_ORIGIN','要求先を確認してください。');
   if(p==='/healthz'&&req.method==='GET')return reply(200,{ok:true});
   if(p==='/readyz'&&req.method==='GET'){
    try{await ready(provider,origin,appOrigin);return reply(200,{ready:true})}
    catch{return reply(503,{ready:false})}
   }
   if(['/api/auth/nyaitter/start','/api/auth/nyaitter/callback','/api/auth/nyaitter/logout'].includes(p))
    return oauth?oauth.handle(req):err(503,'AUTH_UNAVAILABLE','Nyaitterへの接続は未設定です。');
   if(p==='/api/hub/catalog'||p.startsWith('/api/hub/catalog/')||['/api/hub/session','/api/hub/storage','/api/hub/review-queue'].includes(p)){
    try{
     if(await provider.authorizeCatalogRead(req)!==true)return err(403,'FORBIDDEN','表示する権限がありません。');
     return await catalog(req);
    }catch{return err(503,'SERVICE_UNAVAILABLE','カタログを利用できません。')}
   }
   if(p==='/api/v1/ranked-play'||p==='/api/v1/score-submissions'||p==='/api/v1/scoreboards'||p.startsWith('/api/v1/scoreboards/'))return scores.fetch(req);
   // No CORS, arbitrary static hosting, legacy handler or gate bypass routes.
   return reply(404,{code:'not_found'});
  };
  const fetch=withOriginPolicy(core,{apiOrigin:origin,appOrigin});
  const bridge=nodeHttp(fetch,origin);
  const server=(request,response)=>{
   if(request.headers.host!==uri.host){
    response.writeHead(421,{'cache-control':'no-store'});response.end();return;
   }
   return bridge(request,response);
  };
  async function registerCatalogRevision({itemId,itemVersion,ordinal,signal}={}){
   if(!idPattern.test(itemId??'')||typeof itemVersion!=='string'||!itemVersion||itemVersion.length>64||
      !Number.isSafeInteger(ordinal)||ordinal<0)throw new Error('A specific public work, version and ordinal are required');
   const release=await readPublishedExactRelease({db,nus:provider.nus,itemId,itemVersion,authorizeRelease:a=>provider.authorizeRelease(a),signal});
   if(!release)throw new Error('Reviewed exact revision is not available');
   const known=release.charts.find(c=>c.ordinal===ordinal);
   if(!known)throw new Error('Map is not ranked-compatible');
   const {format,assetRevision}=release.identity,file=new File([release.bytes],'reviewed.'+format);
   let parsed,chart,recording;
   if(format==='rlmap'){
    parsed=await readRustLaserMap(file);chart=parsed.charts[ordinal];
    if(!chart||parsed.mods?.length||parsed.nativeMods?.some(m=>m.chartIndex===ordinal))throw new Error('Unrankable Map');
    recording=await readScratchAudio(file,parsed.embeddedAudio?.[chart.songRow]);
   }else{
    bindHubPackageBounds(file,file.size,128*MAX_CHART_BYTES+128*1024);
    const hasMods=new Set();let i=0;
    parsed=await readBeatmapPackage(file,{signal,readMap:async member=>{
     const map=await readRustLaserMap(member);
     if(map.mods?.length||map.nativeMods?.length)hasMods.add(i);
     i++;return map;
    }});
    chart=parsed.charts[ordinal];
    if(!chart||hasMods.has(ordinal))throw new Error('Unrankable Map');
    recording=await readPackagedAudio(file,parsed.maps[ordinal]?.media,signal);
   }
   const mapHash=await mapContentHash(chart);
   if(mapHash!==known.map_hash||!recording?.size||recording.size>MAX_CHART_BYTES)throw new Error('Exact playable Map or audio unavailable');
   const audioDigest=sha(new Uint8Array(await recording.arrayBuffer())),chartDigest=await replayChartDigest(chart);
   signal?.throwIfAborted();
   const source={itemId,itemVersion,ordinal,format,assetRevision,mapHash,audioDigest,chartDigest,judgeVersion:REPLAY_JUDGE_VERSION,
    revisionId:sha(JSON.stringify([itemId,itemVersion,ordinal,assetRevision,chartDigest,audioDigest])),
    overview:{title:chart.title,author:release.author,difficulty:chart.difficulty},engine:'ne013',hasMods:false,approved:true,chart};
   if(!live(source))throw new Error('Reviewed exact revision was withdrawn');
   return store.registerRevision(source);
  }
  return Object.freeze({fetch,server,registerCatalogRevision,beginRankedPlay:(req,revisionId)=>scores.beginRankedPlay(req,revisionId),
   purgeExpiredRankedTickets:()=>store.purgeExpiredTickets(),
   reconcileCatalogWrites:()=>recoverCatalogWrites(db,provider.nus,{writersQuiesced:true}),close:()=>db.close()});
 }catch(error){db.close();throw error;}
}
