import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createNyaitterAppAuth} from '../src/nyaitter-app-auth.mjs';
import {nodeHttp} from '../catalog/http.mjs';
import {withOriginPolicy} from '../src/origin-policy.mjs';

const api='https://ne-api.nyaitter.jp', app='https://game.nyaitter.jp', issuer='https://api.nyaitter.jp', consent='https://nyaitter.jp/';
const stem='/api/auth/nyaitter/', callback=api+stem+'callback';
const grant=['profile:read','continuous_access'],registered='ne-hub-qa';
const id='req_'+'a'.repeat(48),code='authcode_'+'b'.repeat(64),bearer='nyauth_'+'c'.repeat(32)+'_'+'d'.repeat(64);
const appSecret='synthetic-test-only-fixture-credential';
const cookies=r=>r.headers.getSetCookie();
const pair=c=>c.split(';')[0];
const secure=c=>{assert.match(c,/^__Host-ne-/);assert.match(c,/; Path=\/; Secure; HttpOnly; SameSite=Lax;/);assert.doesNotMatch(c,/domain=/i);};
const serverOrigin=async handler=>{const s=createServer(handler).listen(0,'127.0.0.1');await once(s,'listening');return [s,'http://127.0.0.1:'+s.address().port]};
const reply=(res,status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
async function wire(t){
 let upstreamStatus=200,infoActor=83,tokenScopes=grant,infoScopes=grant,recognizedApp=registered,frontRedirect=consent+'#nyaitter-auth?request_id='+id;
 let now=1797890000000,current=null,tokenUses=0,infoUses=0;
 const [provider,remote]=await serverOrigin(async(req,res)=>{
  const chunks=[];for await(const c of req)chunks.push(c);
  const body=chunks.length?JSON.parse(Buffer.concat(chunks)):null;
  if(req.url==='/server/api/nyaitter-auth/initiate'){
   assert.equal(req.method,'POST');
   assert.deepEqual(Object.keys(body).sort(),['api_token','app_id','code_challenge','code_challenge_method','name','redirect_uri','scopes','state']);
   assert.deepEqual([body.app_id,body.api_token,body.redirect_uri,body.scopes,body.code_challenge_method],[registered,appSecret,callback,grant,'S256']);
   assert.match(body.code_challenge,/^[A-Za-z0-9_-]{43}$/);
   current=body;
   return reply(res,200,{success:true,request_id:id,auth_url:frontRedirect});
  }
  if(req.url==='/server/api/nyaitter-auth/token'){
   tokenUses++;
   assert.equal(req.method,'POST');assert.equal(body.app_id,registered);assert.equal(body.api_token,appSecret);
   assert.equal(body.code,code);assert.equal(body.redirect_uri,callback);
   assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'),current.code_challenge);
   return reply(res,200,{success:true,user:{id:83,name:'Fixture author'},granted_scopes:tokenScopes,token_type:'Bearer',access_token:bearer});
  }
  assert.equal(req.url,'/server/api/nyaitter-auth/userinfo');assert.equal(req.method,'GET');assert.equal(req.headers.authorization,'Bearer '+bearer);
  infoUses++;
  return reply(res,upstreamStatus,{success:true,user:{id:infoActor,name:'Fixture author'},scopes:infoScopes,app_id:recognizedApp});
 });
 const auth=createNyaitterAppAuth({apiOrigin:api,appOrigin:app,issuerOrigin:issuer,consentBase:consent,appId:registered,
  apiToken:appSecret,now:()=>now,fetcher:(u,opt)=>{assert.equal(new URL(u).origin,issuer);assert.equal(opt.redirect,'error');return fetch(remote+new URL(u).pathname,opt)}});
 const [server,origin]=await serverOrigin(nodeHttp(withOriginPolicy(async req=>{
  if(new URL(req.url).pathname.startsWith(stem))return auth.handle(req);
  if(new URL(req.url).pathname==='/api/hub/session'){
   try{const user=await auth.authenticate(req);return Response.json({user});}
   catch{return Response.json({error:{code:'AUTH_UNAVAILABLE'}},{status:503});}
  }
  return new Response(null,{status:404});
 },{apiOrigin:api,appOrigin:app}),api));
 t.after(async()=>{for(const s of [server,provider]){s.closeAllConnections();await new Promise(r=>s.close(r));}});
 const req=(path,init={})=>fetch(origin+path,{...init,redirect:'manual'});
 const start=()=>req(stem+'start',{method:'POST',headers:{origin:app}});
 const finalize=(cookieValue,p={})=>req(stem+'callback?'+new URLSearchParams({state:current.state,token:code,code,...p}),{headers:{cookie:cookieValue}});
 const open=async()=>{const r=await start();assert.equal(r.status,200,await r.clone().text());return pair(cookies(r)[0]);};
 const login=async()=>{const r=await finalize(await open());assert.equal(r.status,303);assert.equal(r.headers.get('location'),app+'/');assert.equal(cookies(r).length,2);return pair(cookies(r)[1]);};
 const session=c=>req('/api/hub/session',{headers:{origin:app,cookie:c}});
 return {auth,req,start,finalize,open,login,session,get tokenUses(){return tokenUses},get infoUses(){return infoUses},
  set infoActor(v){infoActor=v},set tokenScopes(v){tokenScopes=v},set infoScopes(v){infoScopes=v},set recognizedApp(v){recognizedApp=v},set upstreamStatus(v){upstreamStatus=v},
  set frontRedirect(v){frontRedirect=v},move:delta=>now+=delta};
}
test('Nyaitter exact scoped PKCE consent, fixed return, separate host cookies and live revoke',async t=>{
 const d=await wire(t);
 const blocked=await d.req(stem+'start',{method:'POST',headers:{origin:'https://elsewhere.nyaitter.jp'}});
 assert.equal(blocked.status,403);assert.equal(cookies(blocked).length,0);
 const body=await d.req(stem+'start',{method:'POST',headers:{origin:app,'content-type':'application/json'},body:'{"next":"https://elsewhere.nyaitter.jp"}'});
 assert.equal(body.status,403);assert.equal(cookies(body).length,0);
 const entry=await d.start();assert.equal(entry.status,200);
 assert.deepEqual(await entry.json(),{authUrl:consent+'#nyaitter-auth?request_id='+id});
 assert.equal(entry.headers.get('access-control-allow-origin'),app);
 assert.equal(entry.headers.get('cache-control'),'private, no-store');
 secure(cookies(entry)[0]);
 const flow=pair(cookies(entry)[0]);
 const success=await d.finalize(flow);
 assert.equal(success.status,303);
 assert.equal(success.headers.get('location'),app+'/');
 assert.equal(success.headers.get('access-control-allow-origin'),null);
 assert.equal(await success.text(),'');
 assert.equal(cookies(success).length,2);
 cookies(success).forEach(secure);
 assert.match(cookies(success)[0],/Max-Age=0$/);
 const session=pair(cookies(success)[1]);
 assert.ok(!session.includes(bearer));
 const exactResponse=await d.session(session),{user}=await exactResponse.json();
 assert.equal(user.actorId,83);assert.equal(user.id,'83');assert.deepEqual(user.roles,[]);assert.deepEqual(user.scopes,[]);
 assert.match(exactResponse.headers.get('cache-control'),/no-store/);
 const repeat=await d.finalize(flow);assert.equal(cookies(repeat).length,0);assert.equal(d.tokenUses,1);
 d.upstreamStatus=503;assert.equal((await d.session(session)).status,503);
 d.upstreamStatus=200;assert.ok((await (await d.session(session)).json()).user); // timeout/unavailable never authorizes via stale cache
 d.upstreamStatus=423;assert.deepEqual(await (await d.session(session)).json(),{user:null});
 d.upstreamStatus=200;assert.deepEqual(await (await d.session(session)).json(),{user:null}); // revoked local capability not resurrected
});
test('deny app/scope downgrade, invalid consent, expired or wrong flow; reject explicit logout from other origins',async t=>{
 const d=await wire(t);
 d.frontRedirect='https://unknown.invalid/#nyaitter-auth?request_id='+id;
 assert.equal((await d.start()).status,503);
 d.frontRedirect=consent+'#nyaitter-auth?request_id='+id;
 let f=await d.open(),r=await d.finalize(f,{state:'x'.repeat(43)});
 assert.equal(r.status,303);assert.equal(cookies(r).length,0);assert.equal(d.tokenUses,0);
 d.move(601_000);r=await d.finalize(f);assert.equal(d.tokenUses,0);
 d.tokenScopes=['profile:read'];
 r=await d.finalize(await d.open());assert.equal(cookies(r).length,1);assert.equal(d.infoUses,0);
 d.tokenScopes=grant;d.recognizedApp='not-this-app';
 r=await d.finalize(await d.open());assert.equal(cookies(r).length,1);
 d.recognizedApp=registered;
 let session=await d.login();
 d.infoScopes=['profile:read'];assert.deepEqual(await (await d.session(session)).json(),{user:null});
 d.infoScopes=grant;session=await d.login();
 d.infoScopes=[...grant,'storage:access'];assert.deepEqual(await (await d.session(session)).json(),{user:null});
 d.infoScopes=grant;
 session=await d.login();
 const foreign=await d.req(stem+'logout',{method:'POST',headers:{origin:'https://elsewhere.nyaitter.jp',cookie:session}});
 assert.equal(foreign.status,403);assert.ok((await (await d.session(session)).json()).user);
 const done=await d.req(stem+'logout',{method:'POST',headers:{origin:app,cookie:session}});
 assert.equal(done.status,200);assert.match(cookies(done)[0],/Max-Age=0$/);assert.deepEqual(await (await d.session(session)).json(),{user:null});
 session=await d.login();d.move(3_601_000);assert.deepEqual(await (await d.session(session)).json(),{user:null});
});

test('mounted Game start stores the fixed game return in the existing single-use flow',async t=>{
 const d=await wire(t),path=stem+'start-game',fixed=app+'/play/013/#account';
 const entry=()=>d.req(path,{method:'POST',headers:{origin:app}});
 const cross=await d.req(path,{method:'OPTIONS',headers:{origin:app,'access-control-request-method':'POST'}});
 assert.equal(cross.status,204);
 const bad=await d.req(path+'?redirect=https://invalid.example',{method:'POST',headers:{origin:app}});
 assert.equal(bad.status,400);
 const c=async()=>pair(cookies(await entry())[0]);
 const flow=await c(),success=await d.finalize(flow);
 assert.equal(success.headers.get('location'),fixed);assert.equal(cookies(success).length,2);
 assert.equal((await d.finalize(flow)).headers.get('location'),app+'/');
 const refused=await d.finalize(await c(),{error:'access_denied',next:'https://invalid.example'});
 assert.equal(refused.headers.get('location'),fixed);assert.equal(cookies(refused).length,1);
 const hub=await d.finalize(await d.open());assert.equal(hub.headers.get('location'),app+'/');
});

test('profile login exposes no storage capability or review permission',async t=>{
 const d=await wire(t),cookie=await d.login();
 const {user}=await (await d.session(cookie)).json();
 assert.deepEqual(Object.keys(d.auth).sort(),['authenticate','handle']);
 assert.deepEqual(user.scopes,[]);assert.deepEqual(user.roles,[]);
 assert.equal(JSON.stringify(user).includes(bearer),false);
});

test('reject a broader token grant before userinfo or session creation',async t=>{
 const d=await wire(t);
 d.tokenScopes=[...grant,'storage:access'];
 const r=await d.finalize(await d.open());
 assert.equal(r.status,303);assert.equal(d.tokenUses,1);assert.equal(d.infoUses,0);
 assert.equal(cookies(r).length,1);assert.match(cookies(r)[0],/^__Host-ne-flow=.*Max-Age=0$/);
});

test('an account change blocks login and permanently invalidates a live session',async t=>{
 const d=await wire(t);
 d.infoActor=84;
 assert.equal(cookies(await d.finalize(await d.open())).length,1);
 d.infoActor=83;
 const cookie=await d.login();
 d.infoActor=84;
 assert.deepEqual(await (await d.session(cookie)).json(),{user:null});
 d.infoActor=83;
 assert.deepEqual(await (await d.session(cookie)).json(),{user:null});
});
