// Server-only: no browser cookies, request-provided origins, public links or trust-all transport.
import {Agent,request} from 'node:https';
import {createSecureContext} from 'node:tls';
import {createHash} from 'node:crypto';
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const token=v=>typeof v==='string'&&/^nyauth_[0-9a-f]{32}_[0-9a-f]{64}$/.test(v);
const catalogBlob=new Set(['catalog-own-read','catalog-review-read','catalog-public-read']);
const catalogVoid=new Set(['catalog-publish','catalog-reject','catalog-discard']);
const catalogMeta=new Set(['catalog-put','catalog-publish','catalog-reject','catalog-status','catalog-review-read','catalog-public-read']);
const catalogBools={'catalog-reviewer':'reviewer','catalog-status':'visible','catalog-health':'ready'};
const errors={401:'NUS_DENIED',403:'NUS_DENIED',404:'NUS_NOT_FOUND',409:'NUS_CONFLICT',413:'NUS_QUOTA',422:'NUS_INVALID'};
function fail(code='NUS_UNAVAILABLE'){return Object.assign(new Error(code),{code})}
function httpsUrl(value,originOnly=true){
 const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||value!==(originOnly?u.origin:u.href))throw TypeError('Expected exact HTTPS address');return u;
}
function assertKeys(data,keys){return data&&typeof data==='object'&&!Array.isArray(data)&&Object.keys(data).length===keys.length&&keys.every(k=>Object.hasOwn(data,k))}
export function createNeHubNusClient({brokerOrigin,issuerOrigin,appId,callbackUrl,ca,cert,key,maxObjectBytes,timeoutMs=10_000}={}){
 const broker=httpsUrl(brokerOrigin),issuer=httpsUrl(issuerOrigin);httpsUrl(callbackUrl,false);
 if(typeof appId!=='string'||!/^[-a-zA-Z0-9_.]{2,96}$/.test(appId)||
   ![ca,cert,key].every(x=>(typeof x==='string'||Buffer.isBuffer(x))&&x.length>0)||
   !Number.isSafeInteger(maxObjectBytes)||maxObjectBytes<1||maxObjectBytes>1024**3-1||
   !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60_000)throw TypeError('Incomplete private broker configuration');
 // Load the supplied CA only. Keep Node's regular DNS/IP certificate validation on every connection.
 const ctx=createSecureContext({ca,cert,key,minVersion:'TLSv1.2'});
 const agent=new Agent({secureContext:ctx,rejectUnauthorized:true,minVersion:'TLSv1.2',keepAlive:true,maxSockets:12,maxFreeSockets:2});
 let closed=false;
 async function exchange(action,bearer,arg,bytes){
  if(closed)throw fail();
  const headers={...bearer&&{authorization:'Bearer '+bearer},'x-ne-client-id':appId,'x-ne-issuer':issuer.origin,'x-ne-callback':callbackUrl,'content-length':bytes?.length??0};
  const read=action==='get'||catalogBlob.has(action),empty=action==='discard'||catalogVoid.has(action);
  if(arg.operationId)headers['x-ne-operation-id']=arg.operationId;
  if(catalogMeta.has(action))headers['x-ne-release-exact']=Buffer.from(JSON.stringify(arg.release),'utf8').toString('base64url');
  if(arg.target)headers['x-ne-release-dependency']=arg.target;
  if(read)headers['x-ne-ref']=arg.ref;
  if(bytes){headers['content-type']='application/octet-stream';headers['x-ne-sha256']=arg.sha256}
  const bound=read?maxObjectBytes:4096;
  const timeout=AbortSignal.timeout(timeoutMs),signal=arg.signal?AbortSignal.any([timeout,arg.signal]):timeout;
  try{
   const {status,body,type}=await new Promise((resolve,reject)=>{
    const req=request(new URL('/internal/ne-hub/nus/'+action,broker),{method:'POST',agent,headers,signal,maxHeaderSize:8192},res=>{
      res.on('error',()=>reject(fail()));const status=res.statusCode,type=(res.headers['content-type']||'').split(';')[0].trim().toLowerCase();
      if(status!==(empty?204:200)){res.destroy();return reject(fail(errors[status]))}
      if(Number(res.headers['content-length']??0)>bound||res.headers['content-encoding']){res.destroy();return reject(fail())}
      let n=0;const chunks=[];res.on('data',b=>{n+=b.length;if(n>bound){res.destroy();return reject(fail())}chunks.push(b)});
      res.on('end',()=>res.complete?resolve({status,type,body:Buffer.concat(chunks,n)}):reject(fail()));
    });
    req.on('error',()=>reject(fail()));req.end(bytes);
   });
   if(empty){if(status!==204||body.length)throw fail();return}
   if(read){if(type!=='application/octet-stream'||body.length<1)throw fail();return body}
   if(type!=='application/json')throw fail();
   const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
   if(catalogBools[action]){
    const k=catalogBools[action];if(!assertKeys(data,[k])||typeof data[k]!=='boolean')throw fail();
    return data[k];
   }
   if(action==='quota'){
    if(!assertKeys(data,['availableBytes','maxFileBytes'])||!Number.isSafeInteger(data.availableBytes)||data.availableBytes<0||
       !Number.isSafeInteger(data.maxFileBytes)||data.maxFileBytes<=0||data.maxFileBytes>maxObjectBytes)throw fail();
   }else if(!assertKeys(data,['ref','size','sha256'])||!uuid(data.ref)||data.size!==bytes.length||data.sha256!==arg.sha256)throw fail();
   return data;
  }catch(e){if(Object.values(errors).includes(e?.code))throw fail(e.code);throw fail()}
 }
 function gated(action,arg,bearer,subject){
  const isOwner=['quota','put','get','discard','catalog-put','catalog-own-read','catalog-discard'].includes(action);
  if(!arg||isOwner&&arg.owner!==subject)throw fail('NUS_DENIED');
  if(!['quota','catalog-reviewer','catalog-health'].includes(action)&&!uuid(arg.operationId)||
     (action==='get'||catalogBlob.has(action))&&!uuid(arg.ref)||
     ['catalog-review-read','catalog-public-read'].includes(action)&&!uuid(arg.target))throw fail('NUS_INVALID');
  if(catalogMeta.has(action)){
   const r=arg.release;
   if(!assertKeys(r,['root','version','parent','size','digest'])||!uuid(r.root)||r.parent!==null&&!uuid(r.parent)||!hash(r.digest)||
      typeof r.version!=='string'||!r.version||r.version.length>64||!Number.isSafeInteger(r.size)||r.size<1)throw fail('NUS_INVALID');
  }
  let bytes;
  if(action==='put'||action==='catalog-put'){
   if(!(arg.bytes instanceof Uint8Array)||!arg.bytes.length||!hash(arg.sha256))throw fail('NUS_INVALID');
   if(arg.bytes.length>maxObjectBytes)throw fail('NUS_QUOTA');
   bytes=Buffer.from(arg.bytes);if(createHash('sha256').update(bytes).digest('hex')!==arg.sha256)throw fail('NUS_INVALID');
  }
  return exchange(action,bearer,arg,bytes);
 }
 return Object.freeze({
  close(){closed=true;agent.destroy()},
  forGrant(bearer,subject){
   if(!token(bearer)||!uuid(subject))throw fail('NUS_DENIED');
   const invoke=(action,allowed)=>async arg=>{
    if(!arg||Object.keys(arg).some(k=>!['owner','signal',...allowed].includes(k)))throw fail('NUS_INVALID');
    return gated(action,arg,bearer,subject);
   };
   return Object.freeze({quota:invoke('quota',[]),put:invoke('put',['operationId','bytes','sha256']),
    get:invoke('get',['operationId','ref']),discard:invoke('discard',['operationId']),
    catalogPut:invoke('catalog-put',['operationId','bytes','sha256','release']),
    catalogGet:invoke('catalog-own-read',['operationId','ref']),catalogDiscard:invoke('catalog-discard',['operationId']),
    isReviewer:invoke('catalog-reviewer',[]),
    catalogReview:invoke('catalog-review-read',['operationId','ref','target','release']),
    catalogPublish:invoke('catalog-publish',['operationId','release']),
    catalogReject:invoke('catalog-reject',['operationId','release'])});
  },
  catalogHealth:()=>gated('catalog-health',{}),
  catalogStatus:arg=>gated('catalog-status',arg),
  catalogRead:arg=>gated('catalog-public-read',arg)
 });
}
