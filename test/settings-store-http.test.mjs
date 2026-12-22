import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createSettingsStore,GAME_SETTINGS} from '../src/settings-store.mjs';
const front='https://game.nyaitter.jp', A=randomUUID(), B=randomUUID();
const normal=v=>{if(!v||Object.keys(v).some(k=>k!=='offset')||typeof v.offset!=='string')throw Error('unknown setting');return {offset:v.offset}};
async function setup(t,enabled=true){
 const db=new DatabaseSync(':memory:'), blobs=new Map(), flags={},sessions=new Map([['alice',{id:A,sessionId:'a'}],['bob',{id:B,sessionId:'b'}]]);
 const nus={
 async put({owner,operationId,bytes,sha256}){if(flags.quota)throw Object.assign(Error(),{code:'NUS_QUOTA'});let ref=randomUUID();blobs.set(operationId,{ref,owner,bytes:Uint8Array.from(bytes)});if(flags.failAfter)throw Error('lost acknowledgement');return {ref,size:bytes.length,sha256}},
 async get({owner,operationId,ref}){let r=blobs.get(operationId);if(!r||r.owner!==owner||r.ref!==ref)throw Error('missing');if(flags.onRead)await flags.onRead();return flags.corrupt?Buffer.from([1]):r.bytes},
 async discard({owner,operationId}){if(flags.cleanupFails)throw Error('temporary outage');if(blobs.get(operationId)?.owner===owner)blobs.delete(operationId)}
 };
 const settings=createSettingsStore({db,nus,origin:front,enabled,authenticate:async req=>sessions.get(req.headers.get('cookie'))||null,normalizeNeSettings:normal,
  isNusSubject:v=>typeof v==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v),
  reply:(status,value)=>Response.json(value,{status,headers:{'cache-control':'private, no-store'}})});
 const node=createServer(async(req,res)=>{try{
  if(req.url.split('?')[0]!==GAME_SETTINGS){res.writeHead(404).end();return}
  const rq=new Request(front+req.url,{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:req,duplex:'half'})});
  const response=await settings.handle(rq);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch{res.writeHead(500).end()}});
 node.listen(0,'127.0.0.1');await once(node,'listening');
 t.after(async()=>{await new Promise(re=>node.close(re));db.close()});
 const base='http://127.0.0.1:'+node.address().port+GAME_SETTINGS;
 const call=async(cookie,method='GET',data,overrides={})=>{
  const res=await fetch(base+(overrides.search??''),{method,headers:{origin:front,'content-type':'application/json',...(cookie?{cookie}:{}),...overrides.headers},body:data===undefined?undefined:JSON.stringify(data)});
  return {s:res.status,j:await res.json(),h:res.headers};
 };
 return {db,blobs,flags,sessions,settings,call,put:(who,id,rev,value)=>call(who,'PUT',{expectedSubject:id,expectedRevision:rev,settings:{offset:value}})};
}
test('HTTP: anonymous denied, revisions subject-bound, no writable owner, actual blob in NUS only',async t=>{
 const {call,put,blobs,db}=await setup(t);
 assert.equal((await call('')).s,401);
 assert.deepEqual((await call('alice')).j,{subject:A,revision:null,settings:null});
 assert.equal((await put('bob',A,null,'14')).s,409);
 const first=await put('alice',A,null,'14');assert.equal(first.s,200);const rev=first.j.revision;
 const read=await call('alice');assert.deepEqual(read.j,{subject:A,revision:rev,settings:{offset:'14'}});assert.match(read.h.get('cache-control'),/no-store/);
 assert.deepEqual((await call('bob')).j,{subject:B,revision:null,settings:null});
 assert.equal((await put('alice',A,null,'1')).s,409);
 const second=await put('alice',A,rev,'2');assert.equal(second.s,200);assert.notEqual(second.j.revision,rev);
 assert.equal(blobs.has(rev),false);assert.equal(blobs.size,1);
 assert.deepEqual(JSON.parse(Buffer.from(blobs.get(second.j.revision).bytes)),{version:1,settings:{offset:'2'}});
 assert.deepEqual(db.prepare('PRAGMA table_info(ne_game_settings)').all().map(x=>x.name),['owner','revision','object_ref','size','digest']);
 assert.equal((await call('alice','GET',undefined,{search:'?owner='+B})).s,400);
 assert.equal((await call('alice','PUT',{expectedRevision:second.j.revision,settings:{offset:'3'}})).s,400);
 assert.equal((await call('alice','PUT',{expectedRevision:second.j.revision,expectedSubject:A,settings:{token:'blocked'}})).s,400);
 assert.equal((await call('alice','PUT',{expectedRevision:null,expectedSubject:A,settings:{offset:'z'.repeat(17000)}})).s,413);
 assert.equal((await call('alice','PUT',{}, {headers:{origin:'https://different.test'}})).s,403);
 assert.equal((await call('alice','PUT',{}, {headers:{'content-type':'text/plain'}})).s,415);
});
test('HTTP: a pending owner cannot race a second writer; another owner continues',async t=>{
 const {flags,call,put}=await setup(t);let arrived,release;
 const entered=new Promise(r=>arrived=r),hold=new Promise(r=>release=r);
 flags.onRead=async()=>{delete flags.onRead;arrived();await hold};
 const inFlight=put('alice',A,null,'1');try{await entered;const second=await put('alice',A,null,'2');assert.equal(second.s,409);assert.equal(second.j.error.code,'SETTINGS_BUSY');assert.equal((await put('bob',B,null,'3')).s,200)}finally{release()}
 assert.equal((await inFlight).s,200);assert.equal((await call('alice')).j.settings.offset,'1');assert.equal((await call('bob')).j.settings.offset,'3');
});
test('HTTP: failed PUT, corrupt read, full quota, interrupted cleanup and failed-ack recovery preserve old revision',async t=>{
 const {db,flags,blobs,settings,call,put}=await setup(t);const old=(await put('alice',A,null,'1')).j.revision;
 flags.quota=true;assert.equal((await put('alice',A,old,'2')).s,413);delete flags.quota;
 flags.failAfter=flags.cleanupFails=true;assert.equal((await put('alice',A,old,'2')).s,503);
 assert.equal(blobs.size,2);assert.equal((await call('alice')).j.revision,old);
 assert.equal(db.prepare('select count(*) n from ne_game_settings_jobs').get().n,1);
 await assert.rejects(settings.recover({writersQuiesced:false}),/Stop/);assert.deepEqual(await settings.recover({writersQuiesced:true}),{recovered:0,remaining:1});
 delete flags.cleanupFails;delete flags.failAfter;assert.deepEqual(await settings.recover({writersQuiesced:true}),{recovered:1,remaining:0});
 assert.equal(blobs.size,1);assert.ok(blobs.has(old));flags.corrupt=true;assert.equal((await call('alice')).s,503);delete flags.corrupt;
 assert.deepEqual((await call('alice')).j,{subject:A,revision:old,settings:{offset:'1'}});
});
test('HTTP: revoke or switch account during asynchronous NUS I/O never commits or returns old-account values',async t=>{
 const {flags,sessions,blobs,call,put}=await setup(t);const old=(await put('alice',A,null,'1')).j.revision;
 flags.onRead=async()=>{delete flags.onRead;sessions.delete('alice')};assert.equal((await put('alice',A,old,'2')).s,401);
 assert.equal(blobs.size,1);assert.ok(blobs.has(old));sessions.set('alice',{id:A,sessionId:'a2'});
 flags.onRead=async()=>{delete flags.onRead;sessions.set('alice',{id:B,sessionId:'b'})};const invalidated=await call('alice');
 assert.equal(invalidated.s,409);assert.equal('settings' in invalidated.j,false);assert.equal((await call('alice')).j.subject,B);
});
test('HTTP: unavailable unless identity and application storage ports are enabled',async t=>{const {call}=await setup(t,false);assert.equal((await call('alice')).s,503)});
