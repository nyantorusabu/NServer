// Operator-side composition of the same scoped settings client and the separately authorized
// catalog broker. Install from the trusted NSERVER_PROVIDER module, not from a browser input.
import {isAbsolute} from 'node:path';
import {access,constants} from 'node:fs/promises';
import {createNeHubScopedProvider} from './ne-hub-scoped-provider.mjs';
import {createPublicNodenoteAudioAcquirer} from '../catalog/ndnt-public-audio.mjs';
import {nodenoteWatchUrl} from '../catalog/format/nodenote-audio-bundle.mjs';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const capabilities=Object.freeze(['nyaitter-authenticated-session','nus-private-binary-app','reviewed-distribution','approved-audio']);
export function createProductionCatalogProvider({
 apiOrigin,appOrigin,issuerOrigin,consentBase,appId,apiToken,brokerOrigin,ca,cert,key,maxObjectBytes,
 enableCatalog=false,enableRanking=false,publicMedia
}={}){
 if(apiOrigin!=='https://ne-api.nyaitter.jp'||appOrigin!=='https://game.nyaitter.jp'||enableCatalog!==true||
   typeof enableRanking!=='boolean'||publicMedia?.enabled!==true||
   ![publicMedia?.ytDlpPath,publicMedia?.probePath].every(p=>isAbsolute(p??'')))throw TypeError('Explicit reviewed catalog configuration required');
 const eligible=({videoId})=>{try{nodenoteWatchUrl(videoId);return true}catch{return false}};
 // The operator enables normal anonymous retrieval, not a video-by-video release allowlist.
 // The downloader itself accepts only accessible unrestricted public audio. Bytes remain private
 // until the reviewer separately confirms distribution rights on that exact immutable work/version.
 const acquireNodenoteAudio=createPublicNodenoteAudioAcquirer({
  enabled:true,ytDlpPath:publicMedia.ytDlpPath,probePath:publicMedia.probePath,authorizeVideo:eligible
 });
 const scoped=createNeHubScopedProvider({apiOrigin,appOrigin,issuerOrigin,consentBase,appId,apiToken,
  brokerOrigin,ca,cert,key,maxObjectBytes,catalogEnabled:true,
  grantFor:async({id})=>({scopes:enableRanking&&uuid.test(id)?['nelaser:score:submit']:[]})});
 return Object.freeze({...scoped,kind:'nyaitter-production',async ready({origin,appOrigin:game,application,signal}){
   if(origin!==apiOrigin||game!==appOrigin||application!=='ne-hub')return {ready:false};
   signal?.throwIfAborted();
   await Promise.all([access(publicMedia.ytDlpPath,constants.X_OK),access(publicMedia.probePath,constants.X_OK)]);
   signal?.throwIfAborted();
   // createNServer independently confirms the exact configured broker/registry/schema before listening.
   return {ready:true,application,capabilities};
  },
  authenticate:scoped.nyaitterOAuth.authenticate,
  authorizeCatalogRead:()=>true,authorizeScoreRead:()=>enableRanking,
  authorizeRelease:({operation})=>['publish','read','rank-source'].includes(operation)&&
   (operation!=='rank-source'||enableRanking),
  isRankRevisionAllowed:()=>enableRanking,
  authorizeVideo:args=>args.application==='ne-hub'&&uuid.test(args.owner)&&eligible(args),
  acquireNodenoteAudio
 });
}
