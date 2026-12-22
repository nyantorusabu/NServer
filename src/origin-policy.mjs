import {isScratchRelayPath} from './scratch-relay.mjs';
import {DISCOVERY_ROUTE,RECENT_ROUTE,DETAIL_ROUTE} from './map-discovery.mjs';
import {GAME_SETTINGS} from './settings-store.mjs';
// The only cross-origin allowance. Only the configured frontend may access authenticated routes.
// API transport Host remains a separate setting. No reflection, wildcard, or header borrowing.
const work='[a-f0-9-]{36}',hash='[a-f0-9]{64}';
const revisionRule=new RegExp('^/api/hub/catalog/'+work+'/versions/[^/]+(?:/(file|review))?$');
const rootRule=new RegExp('^/api/hub/catalog/'+work+'(?:/(file|rating|review|versions))?$');
const rankRule=new RegExp('^/api/v1/scoreboards/'+hash+'/entries(?:/[1-9][0-9]*/replay)?$');
function supportedMethods(path){
 if(isScratchRelayPath(path)||path===DISCOVERY_ROUTE||path===RECENT_ROUTE||path===DETAIL_ROUTE)return ['GET'];
 if(path===GAME_SETTINGS)return ['GET','PUT'];
 if(['/api/hub/session','/api/hub/storage','/api/hub/review-queue','/api/v1/scoreboards'].includes(path)||rankRule.test(path))return ['GET'];
 if(['/api/auth/nyaitter/start','/api/auth/nyaitter/start-game','/api/auth/nyaitter/logout','/api/v1/ranked-play','/api/v1/score-submissions'].includes(path))return ['POST'];
 if(path==='/api/hub/catalog')return ['GET','POST'];
 const root=rootRule.exec(path);
 if(root)return root[1]==='versions'?['GET','POST']:root[1]==='rating'?['GET','PUT']:root[1]==='review'?['POST']:['GET'];
 const version=revisionRule.exec(path);
 if(version)return version[1]==='review'?['POST']:['GET'];
 return null;
}
const reject=code=>Response.json({error:{code,message:'この送信元や操作は許可されていません。'}},{status:403,headers:{
 'cache-control':'private, no-store','vary':'Origin','x-content-type-options':'nosniff'}});
export function withOriginPolicy(core,{apiOrigin,appOrigin}){
 if(apiOrigin===appOrigin)return core; // same-origin: business handlers protect mutations
 return async request=>{
  const p=new URL(request.url).pathname,methods=supportedMethods(p),caller=request.headers.get('origin');
  // The existing 013 Pages frontend reads public relay data without a session.
  // Never extend this exception to settings, OAuth, ranked scores or writes.
  const legacy=apiOrigin==='https://ne-api.nyaitter.jp'&&appOrigin==='https://game.nyaitter.jp'&&
   caller==='https://013.nyaitter.jp'&&(isScratchRelayPath(p)||[DISCOVERY_ROUTE,RECENT_ROUTE,DETAIL_ROUTE].includes(p));
  if(legacy&&(!['GET','OPTIONS'].includes(request.method)||request.headers.has('cookie')||request.headers.has('authorization')))
   return reject('ORIGIN_NOT_ALLOWED');
  const allowedOrigin=legacy?'https://013.nyaitter.jp':appOrigin;
  const credentials=!legacy&&!isScratchRelayPath(p);
  if(!methods)return core(request); // no preflight invitation for unspecified routes
  if(caller!==null&&caller!==allowedOrigin)return reject('ORIGIN_NOT_ALLOWED');
  if(request.method==='OPTIONS'){
   const requested=request.headers.get('access-control-request-method');
   const requestHeaders=(request.headers.get('access-control-request-headers')??'').split(',').map(v=>v.trim().toLowerCase()).filter(Boolean);
   if(caller!==allowedOrigin||!methods.includes(requested)||requestHeaders.some(v=>v!=='content-type')||(requested==='GET'&&requestHeaders.length>0))return reject('PREFLIGHT_NOT_ALLOWED');
   const headers={'access-control-allow-origin':allowedOrigin,...(credentials?{'access-control-allow-credentials':'true'}:{}),
    'access-control-allow-methods':methods.join(', '),'cache-control':'private, no-store',
    'vary':'Origin, Access-Control-Request-Method, Access-Control-Request-Headers'};
   if(requestHeaders.length)headers['access-control-allow-headers']='content-type';
   return new Response(null,{status:204,headers});
  }
  // Reads with no Origin (navigation/authorized server reads) pass trusted provider gates.
  // Business handlers still check exact Origin for mutations; preflight does not authorize data.
  const response=await core(request);
  const headers=new Headers(response.headers);
  headers.append('vary','Origin');
  headers.set('cache-control','private, no-store');
  if(caller===allowedOrigin){
   headers.set('access-control-allow-origin',allowedOrigin);
   if(credentials)headers.set('access-control-allow-credentials','true');
   if(response.headers.has('content-disposition'))headers.set('access-control-expose-headers','Content-Disposition');
  }
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
 };
}
