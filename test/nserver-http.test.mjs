import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createNServer} from '../src/app.mjs';
import {pinnedJudgeModule} from '../score-service/handler.mjs';
import {makeFixtureNus} from './fixtures/nus.mjs';
import {fixtureChart,fixtureMedia,fixtureTone,videoId} from './fixtures/ndnt-media.mjs';
import {writeNativeMap} from '../catalog/format/native-map.mjs';
import {parseRows} from '../catalog/format/charts.mjs';
import {inspectPackageZip,readPackageZipMember} from '../catalog/format/package-zip.mjs';
import {REPLAY_JUDGE_VERSION} from '../web/replay.mjs';

const wasm=process.env.NSERVER_TEST_JUDGE_WASM;
const baseline='ecc85b71e054d51da5bb3fdcc5e0ed388b5f91a60fad8a1fc8f2c7aea48e7b0f';
const sha=b=>createHash('sha256').update(b).digest('hex');
const capabilities=['nyaitter-authenticated-session','nus-private-binary-app','reviewed-distribution','approved-audio'];
const account=(i,roles=[])=>({id:String(i),actorId:i,displayName:'QA '+i,sessionId:randomUUID(),scopes:['nelaser:score:submit'],roles});
const wave=()=>{const n=32000,b=Buffer.alloc(44+n);b.write('RIFF');b.writeUInt32LE(n+36,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);
 b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n,40);return b;};
const native=async(label='Fixture')=>writeNativeMap({title:label,charts:parseRows(['#'+label+'/120/0','*HARD/5','1/1/0/1/null','2/2/0/1/null']),
 embeddedAudio:{0:'0'.repeat(32)+'.wav'},files:new Map([['0'.repeat(32)+'.wav',wave()]])});
const startBody=loc=>({assetRevision:loc.assetRevision,chartDigest:loc.chartDigest,audioDigest:loc.audioDigest});
const hub='/api/hub/catalog';
const boards='/api/v1/scoreboards';

async function driver(t,{appOrigin,nyaitterOAuth}={}){
 assert.ok(wasm,'Set NSERVER_TEST_JUDGE_WASM to the verified local Ne:Laser WASM; no substitute is bundled.');
 const bytes=await readFile(wasm),judge=await pinnedJudgeModule(bytes,baseline);
 const dir=await mkdtemp(join(tmpdir(),'nserver-loopback-')),index=join(dir,'index.sqlite');
 const nus=makeFixtureNus(join(dir,'synthetic-remote.sqlite'));
 let mounted;const server=createServer((req,res)=>mounted.server(req,res)).listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 const actors={creator:account(11),reviewer:account(12,['catalog:review']),player:account(13)};
 const tokens=Object.fromEntries(Object.keys(actors).map(k=>[k,randomUUID()]));
 const state={ready:true,downloads:true,rank:true,video:true,previewReads:true,invocations:0};
 const provider={nyaitterOAuth,
  ready:async({application})=>({ready:state.ready,application,capabilities}),
  authenticate:async req=>{if(nyaitterOAuth)assert.fail('Legacy provider must not be an auth fallback');const pair=Object.entries(tokens).find(([,v])=>req.headers.get('cookie')==='fixture='+v);return pair?actors[pair[0]]:null;},
  authorizeCatalogRead:async()=>true,authorizeScoreRead:async()=>state.previewReads,
  authorizeRelease:async()=>state.downloads,isRankRevisionAllowed:()=>state.rank,
  authorizeVideo:async({videoId:requested,owner})=>state.video&&requested===videoId&&owner===actors.creator.id,
  acquireNodenoteAudio:async({videoId:requested})=>{state.invocations++;return fixtureMedia(requested);},nus:nus.api
 };
 let retained;
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));retained?.close();nus.close();await rm(dir,{recursive:true,force:true})});
 const wire=opts=>createNServer({origin,appOrigin,dbPath:index,provider,judgeModule:judge,allowLoopback:true,...opts});
 await assert.rejects(wire({provider:undefined}),/provider interface/);await assert.rejects(access(index));
 state.ready=false;await assert.rejects(wire(),/readiness/);await assert.rejects(access(index));state.ready=true;
 mounted=retained=await wire();
 const req=(p,opt={},actor)=>fetch(origin+p,{...opt,headers:{...(opt.method?{origin:appOrigin??origin}:{}),...(actor?{cookie:'fixture='+tokens[actor]}:{}),...opt.headers}});
 const json=async(r,status)=>{const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;};
 const api=(p,method,obj,actor)=>req(p,{method,headers:{'content-type':'application/json'},body:JSON.stringify(obj)},actor);
 const upload=async(file,{title='Work',version='1.0',video,path=''}={})=>{
  const f=new FormData();for(const [k,v] of Object.entries({kind:'map',title,version,description:'','license':'Synthetic original material',rightsConfirmed:'true'}))f.set(k,v);
  f.set('file',file);if(path)f.set('baseVersion','1.0');if(video!==undefined)f.set('youtubeVideoId',video);
  return req(hub+path,{method:'POST',body:f},'creator');
 };
 const review=(url,decision='publish')=>api(url+'/review','POST',{decision,distributionReviewed:true,contentReviewed:true,notes:'Synthetic consent verified'},'reviewer');
 return {req,api,json,upload,review,state,nus,origin,actors,get app(){return mounted;},async reopen(){retained.close();mounted=retained=await wire();}};
}
test('NServer production composition on actual loopback: exact public bytes register rating, score and replay',async t=>{
 const d=await driver(t),{req,api,json,upload,review,state}=d;
 assert.deepEqual(await json(await req('/readyz'),200),{ready:true});
 state.ready=false;assert.deepEqual(await json(await req('/readyz'),503),{ready:false});state.ready=true;
 assert.equal((await req('/api/v1/old-legacy')).status,404);
 assert.equal((await req('/api/v1/ranked-play',{method:'OPTIONS'})).headers.has('access-control-allow-origin'),false);
 const recording=await native(),file=new File([recording],'map.rlmap');
 const {item}=await json(await upload(file),201),root=hub+'/'+item.id;
 assert.equal((await req(root)).status,404);
 assert.equal((await req(item.downloadUrl)).status,404);
 await assert.rejects(d.app.registerCatalogRevision({itemId:item.id,itemVersion:'1.0',ordinal:0}),/not available/);
 state.downloads=false;assert.equal((await review(root)).status,403);state.downloads=true;
 await json(await review(root),200);
 assert.deepEqual((await json(await req(root),200)).item.rankedMaps,[]);
 const loc=await d.app.registerCatalogRevision({itemId:item.id,itemVersion:'1.0',ordinal:0});
 assert.equal(loc.assetRevision,sha(new Uint8Array(await recording.arrayBuffer())));
 assert.equal(loc.audioDigest,sha(wave()));
 assert.equal((await d.app.registerCatalogRevision({itemId:item.id,itemVersion:'1.0',ordinal:0})).revisionId,loc.revisionId);
 assert.equal((await json(await req(root),200)).item.rankedMaps[0].mapHash,loc.mapHash);
 assert.equal((await req('/api/v1/ranked-play',{method:'POST',headers:{origin:'https://bad.invalid','content-type':'application/json'},body:JSON.stringify(startBody(loc))},'player')).status,403);
 const ticket=await json(await api('/api/v1/ranked-play','POST',startBody(loc),'player'),201);
 assert.equal(ticket.revisionId,loc.revisionId);
 const replay={kind:'nelaser-replay',version:1,judgeVersion:REPLAY_JUDGE_VERSION,chartDigest:loc.chartDigest,
  options:{inputOffsetMs:0,skipMs:0,skipBeforeMs:null,sfxOffsetMs:0},
  frames:[[-5000,0,0],[500,1,1],[700,0,0],[1000,2,2],[1300,0,0],[1600,0,0]],pauses:[],
  result:{score:1000000,rank:'AJ',counts:[2,0,0],justPercent:100}};
 const score={schema:'nelaser-map-score-submission/v2',audience:'public-score-and-replay',mapHash:loc.mapHash,revisionId:loc.revisionId,
  playTicket:ticket.playTicket,overview:{title:'Fixture',author:'QA 11',difficulty:'HARD'},replay};
 const receipt=await json(await api('/api/v1/score-submissions','POST',score,'player'),201);
 assert.equal((await json(await api('/api/v1/score-submissions','POST',score,'player'),200)).submissionId,receipt.submissionId);
 const board=boards+'/'+loc.mapHash+'/entries', exactReplay=board+'/'+receipt.submissionId+'/replay';
 assert.equal((await json(await req(board),200)).entries[0].score,1000000);
 assert.deepEqual((await json(await req(exactReplay),200)).replay,replay);
 assert.equal((await json(await api(root+'/rating','PUT',{stars:4},'player'),200)).rating.count,1);
 await d.reopen();assert.equal((await json(await req(board),200)).entries[0].submissionId,receipt.submissionId);
 state.previewReads=false;assert.equal((await req(board)).status,403);assert.deepEqual((await json(await req(root),200)).item.rankedMaps,[]);state.previewReads=true;
 state.downloads=false;assert.equal((await req(item.downloadUrl)).status,404);state.downloads=true;
 state.rank=false;assert.equal((await req(exactReplay)).status,404);state.rank=true;
 await json(await review(root,'reject'),200);
 assert.equal((await req(item.downloadUrl)).status,404);assert.equal((await req(exactReplay)).status,404);
 assert.equal((await api('/api/v1/ranked-play','POST',startBody(loc),'player')).status,404);
});
test('NODENOTE approved-only acquisition composes with versioned NUS and remains unranked',async t=>{
 const {req,json,upload,review,state,nus,app}=await driver(t);
 const bytes=fixtureChart(),file=new File([bytes],'chart.ndnt');
 state.video=false;
 assert.equal((await json(await upload(file,{video:videoId}),422)).error.code,'NDNT_AUDIO_UNAVAILABLE');
 assert.equal(state.invocations,0);assert.equal(nus.count(),0);state.video=true;
 const {item}=await json(await upload(file,{video:videoId}),201);
 assert.equal(state.invocations,1);
 await json(await review(hub+'/'+item.id),200);
 const details=(await json(await req(hub+'/'+item.id),200)).item;
 assert.equal(details.nodenotePlayback.youtubeVideoId,videoId);
 assert.equal(details.nodenotePlayback.neLaser.status,'not_configured');
 assert.deepEqual(details.rankedMaps,[]);
 const r=await req(item.downloadUrl);assert.equal(r.status,200);
 const zip=new Blob([await r.arrayBuffer()]);
 assert.deepEqual([...await inspectPackageZip(zip)].map(e=>e[0]),['chart.ndnt','audio.m4a','bundle.json']);
 assert.deepEqual(Buffer.from(await (await readPackageZipMember(zip,'chart.ndnt')).arrayBuffer()),bytes);
 assert.deepEqual(Buffer.from(await (await readPackageZipMember(zip,'audio.m4a')).arrayBuffer()),fixtureTone());
 await assert.rejects(app.registerCatalogRevision({itemId:item.id,itemVersion:'1.0',ordinal:0}),/not available/);
});

test('configured split origins protect API and constrain credentialed browser preflight',async t=>{
 const appOrigin='https://game.nyaitter.jp';
 const d=await driver(t,{appOrigin}),{req,api,upload,review,json}=d;
 const options=(path,method,headers='',origin=appOrigin)=>req(path,{method:'OPTIONS',headers:{origin,'access-control-request-method':method,'access-control-request-headers':headers}});
 const accepted=await options(hub,'POST','content-type');
 assert.equal(accepted.status,204);assert.equal(accepted.headers.get('access-control-allow-origin'),appOrigin);
 assert.equal(accepted.headers.get('access-control-allow-credentials'),'true');
 assert.equal(accepted.headers.get('access-control-allow-headers'),'content-type');
 assert.match(accepted.headers.get('vary'),/Origin/);
 for(const response of [await options(hub,'POST','authorization'),await options('/api/hub/session','POST'),await options(hub,'POST','',d.origin)]){
  assert.equal(response.status,403);assert.equal(response.headers.get('access-control-allow-origin'),null);
 }
 const sameSiteButNotApp=await req(hub,{headers:{origin:'https://unlisted.nyaitter.jp'}});
 assert.equal(sameSiteButNotApp.status,403);assert.equal(sameSiteButNotApp.headers.get('access-control-allow-credentials'),null);
 const session=await req('/api/hub/session',{headers:{origin:appOrigin}},'creator');
 assert.equal(session.headers.get('access-control-allow-origin'),appOrigin);
 assert.equal(session.headers.get('cache-control'),'private, no-store');assert.equal((await json(session,200)).user.id,'11');
 const {item}=await json(await upload(new File([await native()],'chart.rlmap'),{title:'Split origin'}),201);
 await json(await review(hub+'/'+item.id),200);
 const file=await req(item.downloadUrl,{headers:{origin:appOrigin}});
 assert.equal(file.status,200);assert.equal(file.headers.get('access-control-expose-headers'),'Content-Disposition');
 const denied=await req(hub+'/'+item.id+'/rating',{method:'PUT',headers:{origin:d.origin,'content-type':'application/json'},body:'{"stars":5}'},'player');
 assert.equal(denied.status,403);assert.equal(denied.headers.get('access-control-allow-origin'),null);
 const rating=await json(await api(hub+'/'+item.id+'/rating','PUT',{stars:4},'player'),200);
 assert.deepEqual(rating.rating,{average:4,count:1});
 const noAuth=await req(hub,{headers:{origin:appOrigin}});
 assert.equal(noAuth.status,200);assert.equal(noAuth.headers.get('vary'),'Origin');assert.equal(noAuth.headers.get('access-control-allow-origin'),appOrigin);
});

test('NServer mounts only configured OAuth entrypoints and never falls back after logout/revocation',async t=>{
 const appOrigin='https://game.nyaitter.jp';
 const hits=[];
 const nyaitterOAuth={
  async authenticate(){return null;},
  async handle(request){hits.push(new URL(request.url).pathname);return Response.json({ok:true});}
 };
 const {req,json}=await driver(t,{appOrigin,nyaitterOAuth});
 const bare=await json(await req('/api/hub/session',{headers:{origin:appOrigin}},'creator'),200);
 assert.deepEqual(bare,{user:null});
 const action=await req('/api/auth/nyaitter/start',{method:'POST'});
 assert.equal(action.status,200);assert.equal(action.headers.get('access-control-allow-origin'),appOrigin);
 const other=await req('/api/auth/nyaitter/unknown',{method:'POST'});
 assert.equal(other.status,404);assert.deepEqual(hits,['/api/auth/nyaitter/start']);
});
