// Optional add-on for the operator's existing reviewed catalog/score provider.
// Does not grant public catalog distribution or video acquisition, or install credentials.
import {AsyncLocalStorage} from 'node:async_hooks';
import {createNyaitterAppAuth} from './nyaitter-app-auth.mjs';
import {createNeHubNusClient} from './ne-hub-nus-client.mjs';
export function createNeHubScopedProvider({apiOrigin,appOrigin,issuerOrigin,consentBase,appId,apiToken,grantFor,fetcher,now,brokerOrigin,ca,cert,key,maxObjectBytes,catalogEnabled=false}={}){
 const client=createNeHubNusClient({brokerOrigin,issuerOrigin,appId,callbackUrl:apiOrigin+'/api/auth/nyaitter/callback',ca,cert,key,maxObjectBytes});
 const local=new AsyncLocalStorage();
 const oauth=createNyaitterAppAuth({apiOrigin,appOrigin,issuerOrigin,consentBase,appId,apiToken,grantFor,fetcher,now,
   catalogReviewers:catalogEnabled,bindPrivateNus:(bearer,owner)=>client.forGrant(bearer,owner)});
 const delegate=action=>async arg=>{
  const slot=local.getStore();if(!slot||!slot.active)throw Object.assign(new Error('NUS_DENIED'),{code:'NUS_DENIED'});return slot.port[action](arg);
 };
 if(typeof catalogEnabled!=='boolean')throw TypeError('Invalid catalog configuration');
 const catalog=catalogEnabled?Object.freeze({
  // Resolve current browser session without leaking the bearer, and check PG grant on every operation.
  health:client.catalogHealth, visible:client.catalogStatus,
  publicGet:client.catalogRead,
  ownerQuota:(req,arg)=>oauth.privateGrant(req,p=>p.quota(arg)),
  ownerPut:(req,arg)=>oauth.privateGrant(req,p=>p.catalogPut(arg)),
  ownerGet:(req,arg)=>oauth.privateGrant(req,p=>p.catalogGet(arg)),
  ownerDiscard:(req,arg)=>oauth.privateGrant(req,p=>p.catalogDiscard(arg)),
  reviewerGet:(req,arg)=>oauth.privateGrant(req,p=>p.catalogReview(arg)),
  publish:(req,arg)=>oauth.privateGrant(req,p=>p.catalogPublish(arg)),
  reject:(req,arg)=>oauth.privateGrant(req,p=>p.catalogReject(arg))
 }):null;
 return Object.freeze({nyaitterOAuth:oauth,...catalog&&{catalogNus:catalog},settingsNus:Object.freeze({
  port:Object.freeze({quota:delegate('quota'),put:delegate('put'),get:delegate('get'),discard:delegate('discard')}),
  handle:(req,fn)=>oauth.withPrivateNus(req,async p=>{
   const slot={port:p,active:true};
   try{return await local.run(slot,fn)}finally{slot.active=false;slot.port=null}
  }),close:()=>client.close()
 })});
}
