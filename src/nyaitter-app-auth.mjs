import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';

// Exact NyaitterAuth 12e88124 wire. This is not a generic OAuth URL proxy or an NUS credential issuer.
const SCOPE=Object.freeze(['profile:read','continuous_access']);
const NAMESPACE='/server/api/nyaitter-auth/';
const FLOW='__Host-ne-flow',SESSION='__Host-ne-session';
const FLOW_MS=10*60*1000, SESSION_MS=60*60*1000;
const start='/api/auth/nyaitter/start',startGame='/api/auth/nyaitter/start-game',callback='/api/auth/nyaitter/callback',logout='/api/auth/nyaitter/logout';
const requestId=/^req_[0-9a-f]{48}$/,codeFormat=/^authcode_[0-9a-f]{64}$/,nyToken=/^nyauth_[0-9a-f]{32}_[0-9a-f]{64}$/;
const opaque=/^[A-Za-z0-9_-]{43}$/;
const bytes=()=>randomBytes(32).toString('base64url');
const hash=value=>createHash('sha256').update(value).digest('hex');
const exact=(v,w)=>typeof v==='string'&&typeof w==='string'&&v.length===w.length&&timingSafeEqual(Buffer.from(v),Buffer.from(w));
const deny=()=>new Error('Nyaitter authorization not available');
const noCache={'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'};
const json=(status,data)=>Response.json(data,{status,headers:noCache});
const cookie=(name,value,maxAge)=>name+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+maxAge;
const stable=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const loss=[400,401,403,404,423];

function exactHttps(input,{originOnly=true}={}){
 const u=new URL(input);
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||
    (originOnly?input!==u.origin:input!==u.href))throw new Error('Configure exact HTTPS Nyaitter and Ne origins');
 return u;
}
function cookieValue(request,name){
 const values=(request.headers.get('cookie')??'').split(';').map(v=>v.trim())
  .filter(v=>v.startsWith(name+'=')).map(v=>v.slice(name.length+1));
 return values.length===1&&opaque.test(values[0])?values[0]:null;
}
async function noBody(request){
 if(request.headers.has('transfer-encoding')||Number(request.headers.get('content-length')??0)!==0)return false;
 if(!request.body)return true;
 const reader=request.body.getReader();
 try{
  const first=await reader.read();if(!first.done){void reader.cancel();return false}return true;
 }finally{reader.releaseLock()}
}
function projection(value){
 const {id,name}=value??{};
 if(!Number.isSafeInteger(id)||id<=0||typeof name!=='string'||!name.trim()||name.length>128||/[\x00-\x1f\x7f]/.test(name))throw deny();
 return {id:String(id),actorId:id,displayName:name};
}
async function boundedJson(response){
 const max=256*1024,n=Number(response.headers.get('content-length')??0);
 if(n>max||!response.body)throw deny();
 const reader=response.body.getReader(),chunks=[];let total=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;
  total+=value.length;if(total>max){void reader.cancel();throw deny()}chunks.push(value);
 }}finally{reader.releaseLock()}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,total)));
}
function appPermission(raw){
 // Only product grants issued by the trusted Ne:Server policy, never profile attributes or Nyaitter broad scopes.
 return {roles:Array.isArray(raw?.roles)&&raw.roles.includes('catalog:review')?['catalog:review']:[],
  scopes:Array.isArray(raw?.scopes)&&raw.scopes.includes('nelaser:score:submit')?['nelaser:score:submit']:[]};
}

export function createNyaitterAppAuth({apiOrigin,appOrigin,issuerOrigin,consentBase,appId,apiToken,
 grantFor=async()=>null,fetcher=globalThis.fetch,now=Date.now,bindPrivateNus,catalogReviewers=false}={}){
 if(typeof catalogReviewers!=='boolean'||catalogReviewers&&!bindPrivateNus)throw TypeError('Invalid catalog authority');
 if(bindPrivateNus!==undefined && typeof bindPrivateNus!=='function')throw TypeError('Invalid server-side NUS integration');
 const scoped=Boolean(bindPrivateNus),requested=scoped?[...SCOPE,'app-storage:ne-hub']:SCOPE;
 const strictlyScoped=scopes=>Array.isArray(scopes)&&scopes.length===requested.length&&requested.every(s=>scopes.includes(s));
 const host=exactHttps(apiOrigin),front=exactHttps(appOrigin),issuer=exactHttps(issuerOrigin);
 const consent=exactHttps(consentBase,{originOnly:false});
 const returnUrl=front.origin+'/',gameReturn=front.origin+'/play/013/#account',callbackUrl=host.origin+callback;
 const gameMounted=front.origin==='https://game.nyaitter.jp'&&host.origin==='https://ne-api.nyaitter.jp';
 if(typeof appId!=='string'||! /^[A-Za-z0-9][A-Za-z0-9_.-]{1,95}$/.test(appId)||/^nyaitter(?:[-_]login)?$/i.test(appId)||
    typeof apiToken!=='string'||apiToken.length<16||apiToken.length>512||apiToken!==apiToken.trim()||apiToken==='nyaitter_login_token'||
    typeof grantFor!=='function'||typeof fetcher!=='function')throw new Error('Registered app configuration is required');
 // Intentionally volatile, one-process session provider. No bearer cookie, credential DB dump or fixture override.
 const flows=new Map(),sessions=new Map(),inflight=new Map();
 const sweep=(index)=>{const t=now();for(const [k,v] of index)if(v.expiresAt<=t)index.delete(k)};
 const responseAt=async(path,{method='GET',body,bearer,signal}={})=>{
  const timeout=AbortSignal.timeout(10_000);
  const headers={accept:'application/json',...(body?{'content-type':'application/json'}:{}),...(bearer?{authorization:'Bearer '+bearer}:{})};
  return fetcher(issuer.origin+NAMESPACE+path,{method,headers,redirect:'error',cache:'no-store',
   ...(body?{body:JSON.stringify(body)}:{}),signal:signal?AbortSignal.any([signal,timeout]):timeout});
 };
 function validatedConsent(payload){
  if(payload?.success!==true||!requestId.test(payload.request_id))throw deny();
  const correct=new URL(consent.href);correct.hash='#nyaitter-auth?request_id='+payload.request_id;
  if(payload.auth_url!==correct.href)throw deny();
  return correct.href;
 }
 async function userinfo(bearer){
  const upstream=await responseAt('userinfo',{bearer});
  if(loss.includes(upstream.status))return null;
  if(!upstream.ok)throw deny();
  const data=await boundedJson(upstream);
  if(data?.success!==true||data.app_id!==appId||!strictlyScoped(data.scopes))return null;
  const user=projection(data.user);
  if(scoped){if(!stable(data.subject))return null;user.id=data.subject}return user;
 }
 function issued(body,cookies){
  const headers=new Headers(noCache);
  for(const c of cookies)headers.append('set-cookie',c);
  if(typeof body==='string'){headers.set('location',body);return new Response(null,{status:303,headers})}
  return Response.json(body,{status:200,headers});
 }
 async function initiate(req,destination){
  // This click accepts no client-selected app, state, callback, provider, scope or return.
  if(req.method!=='POST'||req.headers.get('origin')!==front.origin||!await noBody(req))return json(403,{error:{code:'START_NOT_ALLOWED'}});
  sweep(flows);
  const previous=cookieValue(req,FLOW);
  if(previous)flows.delete(hash(previous));
  if(flows.size>=1024)return json(429,{error:{code:'FLOW_CAPACITY'}});
  const verifier=bytes(),state=bytes(),handle=bytes(),key=hash(handle),expiresAt=now()+FLOW_MS;
  flows.set(key,{verifier,state,destination,expiresAt});
  try{
   const upstream=await responseAt('initiate',{method:'POST',signal:req.signal,body:{
    app_id:appId,api_token:apiToken,name:'Ne:Hub',redirect_uri:callbackUrl,state,scopes:[...requested],
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'
   }});
   if(!upstream.ok)throw deny();
   const target=validatedConsent(await boundedJson(upstream));
   req.signal.throwIfAborted();
   return issued({authUrl:target},[cookie(FLOW,handle,FLOW_MS/1000)]);
  }catch{flows.delete(key);return json(503,{error:{code:'NYAITTER_UNAVAILABLE'}})}
 }
 async function complete(req,url){
  if(req.method!=='GET'||req.headers.has('origin')&&req.headers.get('origin')!==front.origin)return json(403,{error:{code:'CALLBACK_NOT_ALLOWED'}});
  const clear=cookie(FLOW,'',0),params=url.searchParams,h=cookieValue(req,FLOW);
  const found=h?flows.get(hash(h)):null;
  if(!found||found.expiresAt<=now()||params.getAll('state').length!==1||!opaque.test(params.get('state')??'')||!exact(found.state,params.get('state')))
   return issued(returnUrl,[]);
  // The exact start route selects the destination, never the callback or a client URL.
  const destination=found.destination;
  // Consume our flow before touching the upstream one-time code.
  flows.delete(hash(h));
  if([...params.keys()].some(k=>!['state','code','token','error'].includes(k))||params.has('error')||
     ['token','code'].some(k=>params.getAll(k).length>1))return issued(destination,[clear]);
  const code=params.get('code')??params.get('token');
  if(!codeFormat.test(code??'')||params.has('token')&&params.get('token')!==code)return issued(destination,[clear]);
  try{
   sweep(sessions);
   if(sessions.size>=4096)throw deny();
   const upstream=await responseAt('token',{method:'POST',signal:req.signal,body:{
    app_id:appId,api_token:apiToken,redirect_uri:callbackUrl,code,code_verifier:found.verifier
   }});
   if(!upstream.ok)throw deny();
   const token=await boundedJson(upstream);
   if(token?.success!==true||!strictlyScoped(token.granted_scopes)||token.token_type!=='Bearer'||!nyToken.test(token.access_token??''))
    return issued(destination,[clear]);
   const approved=projection(token.user),live=await userinfo(token.access_token);
   if(!live||live.actorId!==approved.actorId||scoped&&(!stable(token.subject)||live.id!==token.subject))return issued(destination,[clear]);
   req.signal.throwIfAborted();
   const previous=cookieValue(req,SESSION);
   if(previous)sessions.delete(hash(previous));
   const handle=bytes(),sessionId=bytes();
   sessions.set(hash(handle),{bearer:token.access_token,sessionId,userId:live.id,actorId:live.actorId,expiresAt:now()+SESSION_MS});
   // Neither the code, app token nor bearer is allowed in callback redirects/responses.
   return issued(destination,[clear,cookie(SESSION,handle,SESSION_MS/1000)]);
  }catch{return issued(destination,[clear])}
 }
 async function authenticate(request){
  const handle=cookieValue(request,SESSION);
  if(!handle)return null;
  const key=hash(handle),session=sessions.get(key);
  if(!session||session.expiresAt<=now()){sessions.delete(key);return null}
  let work=inflight.get(key);
  if(!work){work=userinfo(session.bearer).finally(()=>inflight.delete(key));inflight.set(key,work);}
  // Concurrent callers may share one in-flight revalidation; completed outcomes are never cached.
  const fresh=await work;
  if(!fresh||fresh.id!==session.userId||fresh.actorId!==session.actorId||sessions.get(key)!==session||session.expiresAt<=now()){
   sessions.delete(key);return null;
  }
  const rights=appPermission(await grantFor({actorId:fresh.actorId,id:fresh.id,sessionId:session.sessionId,request}));
  if(catalogReviewers){
   const p=new URL(request.url).pathname;
   const checks=p==='/api/hub/session'||p==='/api/hub/review-queue'||p.startsWith('/api/hub/catalog/');
   rights.roles=checks&&await bindPrivateNus(session.bearer,fresh.id).isReviewer({})?['catalog:review']:[];
  }
  if(sessions.get(key)!==session||session.expiresAt<=now())return null;
  return {...fresh,...rights,sessionId:session.sessionId};
 }
 // Scoped provider passes only a per-request, limited NUS port: bearer never enters app/session JSON or SQLite.
 async function privateGrant(request,fn){
  // Bind without re-fetching userinfo here; the settings route authenticates every request
  // and the remote binary service validates this grant at each operation, including cleanup.
  const h=cookieValue(request,SESSION),current=h?sessions.get(hash(h)):null;
  if(!current||current.expiresAt<=now())throw Object.assign(new Error('NUS_DENIED'),{code:'NUS_DENIED'});
  return fn(bindPrivateNus(current.bearer,current.userId));
 }
 return Object.freeze({authenticate,...(scoped?{usesStableSubject:true,usesHubStorageScope:true,privateGrant,withPrivateNus:async(request,fn)=>{
   try{return await privateGrant(request,fn)}catch(e){if(e?.code==='NUS_DENIED')return json(401,{error:{code:'LOGIN_REQUIRED'}});throw e}
  }}:{}),async handle(request){
  const url=new URL(request.url);
  if(url.origin!==host.origin)return json(403,{error:{code:'BAD_ORIGIN'}});
  if(url.pathname===start||url.pathname===startGame){
   if(url.pathname===startGame&&!gameMounted)return json(404,{error:{code:'AUTH_UNAVAILABLE'}});
   if(url.search)return json(400,{error:{code:'UNSUPPORTED_PARAMETERS'}});
   return initiate(request,url.pathname===startGame?gameReturn:returnUrl);
  }
  if(url.pathname===callback)return complete(request,url);
  if(url.pathname===logout){
   if(request.method!=='POST'||request.headers.get('origin')!==front.origin||url.search||!await noBody(request))return json(403,{error:{code:'LOGOUT_NOT_ALLOWED'}});
   const h=cookieValue(request,SESSION);if(h)sessions.delete(hash(h));
   const f=cookieValue(request,FLOW);if(f)flows.delete(hash(f));
   return issued({ok:true},[cookie(SESSION,'',0),cookie(FLOW,'',0)]);
  }
  return json(404,{error:{code:'NOT_FOUND'}});
 }});
}
