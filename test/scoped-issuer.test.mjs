import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {createNyaitterAppAuth} from '../src/nyaitter-app-auth.mjs';
const api='https://api.fixture.invalid',owner='https://app.fixture.invalid',issuer='https://issuer.fixture.invalid',consent='https://client.fixture.invalid/',route='/api/auth/nyaitter/',callback=api+route+'callback';
const appId='ne-fixture',id='req_'+'a'.repeat(48),code='authcode_'+'b'.repeat(64),access='nyauth_'+'c'.repeat(32)+'_'+'d'.repeat(64),scopes=['profile:read','continuous_access','app-storage:ne-hub'];
const request=(path,method='GET',cookie)=>new Request(api+path,{method,headers:{origin:owner,...(cookie?{cookie}:{})}});
const pair=c=>c.split(';')[0];
function fixture(){
 let state='',bound=0,live=0;
 const x={issue:randomUUID(),info:null,actor:2,infoActor:2,tokenScopes:scopes,infoScopes:scopes,infoApp:appId,valid:true};x.info=x.issue;
 const auth=createNyaitterAppAuth({apiOrigin:api,appOrigin:owner,issuerOrigin:issuer,consentBase:consent,appId,apiToken:'test-only-for-contract',
  bindPrivateNus(b,s){assert.equal(b,access);assert.equal(s,x.issue);bound++;return {quota:()=>7}},fetcher:async(url,opt)=>{
   const u=new URL(url),p=u.pathname.split('/').pop();assert.equal(u.origin,issuer);assert.equal(opt.redirect,'error');
   if(p==='initiate'){const d=JSON.parse(opt.body);assert.deepEqual(d.scopes,scopes);assert.equal(d.redirect_uri,callback);state=d.state;return Response.json({success:true,request_id:id,auth_url:consent+'#nyaitter-auth?request_id='+id})}
   if(p==='token'){const d=JSON.parse(opt.body);assert.equal(d.code,code);return Response.json({success:true,access_token:access,token_type:'Bearer',granted_scopes:x.tokenScopes,subject:x.issue,user:{name:'Fixture name',id:x.actor}})}
   assert.equal(p,'userinfo');assert.equal(opt.headers.authorization,'Bearer '+access);live++;return x.valid?Response.json({success:true,user:{name:'Fixture name',id:x.infoActor},app_id:x.infoApp,subject:x.info,scopes:x.infoScopes}):new Response(null,{status:401});
  }});
 return {x,auth,get bound(){return bound},get live(){return live},async login(){
  const r=await auth.handle(request(route+'start','POST'));assert.equal(r.status,200);const f=r.headers.getSetCookie();assert.equal(f.length,1);
  const done=await auth.handle(request(route+'callback?'+new URLSearchParams({code,state}),'GET',pair(f[0])));
  assert.equal(done.status,303);assert.equal(done.headers.get('location'),owner+'/');return done.headers.getSetCookie().slice(1).map(pair)[0];
 }};
}
test('dedicated consent requires matching issued and live opaque subjects, numeric actor, app and exact 3 scopes',async()=>{
 for(const update of [x=>x.info=randomUUID(),x=>x.issue=x.info=String(x.actor),x=>x.infoActor=3,x=>x.infoApp='another-app',x=>x.tokenScopes=scopes.slice(0,2),x=>x.infoScopes=[...scopes,'storage:access']]){
  const f=fixture();update(f.x);assert.equal(await f.login(),undefined);assert.equal(f.bound,0);
 }
});
test('stable principal and single-request NUS authority never enter the client projection; next request sees revocation',async()=>{
 const f=fixture(),h=await f.login();assert.ok(h);const req=request('/api/hub/settings','GET',h);
 assert.equal(f.auth.usesHubStorageScope,true);const a=await f.auth.authenticate(req);assert.equal(a.id,f.x.issue);assert.equal(a.actorId,2);assert.ok(!JSON.stringify(a).includes(access));
 const before=f.live;const v=await f.auth.withPrivateNus(req,p=>p.quota());assert.equal(v,7);assert.equal(f.bound,1);assert.equal(f.live,before);
 f.x.valid=false;assert.equal(await f.auth.authenticate(req),null);assert.equal((await f.auth.withPrivateNus(req,()=>assert.fail())).status,401);
});
test('retired actor ID, reissued subject and scope loss retire the local session even with identical display name',async()=>{
 for(const update of [x=>x.info=randomUUID(),x=>x.infoActor=3,x=>x.infoScopes=scopes.slice(0,2)]){
  const f=fixture(),h=await f.login();update(f.x);assert.equal(await f.auth.authenticate(request('/api/hub/settings','GET',h)),null);
  assert.equal((await f.auth.withPrivateNus(request('/api/hub/settings','GET',h),()=>assert.fail())).status,401);assert.equal(f.bound,0);
 }
});
