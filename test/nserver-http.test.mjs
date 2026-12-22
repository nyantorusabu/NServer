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
import {REPLAY_JUDGE_VERSION,NOTE_REPLAY_JUDGE_VERSION} from '../web/replay.mjs';
import {fixturePack} from './fixtures/pack-score.mjs';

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

async function driver(t,{appOrigin,nyaitterOAuth,noteWasm,requireNoteJudge=false}={}){
 assert.ok(wasm,'Set NSERVER_TEST_JUDGE_WASM to the verified local Ne:Laser WASM; no substitute is bundled.');
 const bytes=await readFile(noteWasm??wasm);
 const judge=await pinnedJudgeModule(bytes,noteWasm?'c444148ead947ad25ffe60594a62468831465e5b4eff1d8fefc66bbaa026efcc':baseline);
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
 const wire=opts=>createNServer({origin,appOrigin,dbPath:index,provider,judgeModule:judge,allowLoopback:true,requireNoteJudge,...opts});
 await assert.rejects(wire({provider:undefined}),/provider interface/);await assert.rejects(access(index));
 state.ready=false;await assert.rejects(wire(),/readiness/);await assert.rejects(access(index));state.ready=true;
 mounted=retained=await wire();
 const req=(p,opt={},actor)=>fetch(origin+p,{...opt,headers:{...(opt.method?{origin:appOrigin??origin}:{}),...(actor?{cookie:'fixture='+tokens[actor]}:{}),...opt.headers}});
 const json=async(r,status)=>{const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;};
 const api=(p,method,obj,actor)=>req(p,{method,headers:{'content-type':'application/json'},body:JSON.stringify(obj)},actor);
 const upload=async(file,{title='Work',version='1.0',video,path='',expectedAccount}={})=>{
  const f=new FormData();for(const [k,v] of Object.entries({kind:'map',title,version,description:'','license':'Synthetic original material',rightsConfirmed:'true'}))f.set(k,v);
  f.set('file',file);if(path)f.set('baseVersion','1.0');if(video!==undefined)f.set('youtubeVideoId',video);if(expectedAccount!==undefined)f.set('expectedAccount',expectedAccount);
  return req(hub+path,{method:'POST',body:f},'creator');
 };
 const review=(url,decision='publish')=>api(url+'/review','POST',{decision,distributionReviewed:true,contentReviewed:true,notes:'Synthetic consent verified'},'reviewer');
 return {req,api,json,upload,review,state,nus,origin,actors,provider,index,wire,get app(){return mounted;},async reopen(opts){retained.close();mounted=retained=await wire(opts);}};
}
test('existing authenticated catalog checks confirmed viewed identity and creator cannot review',async t=>{
 const d=await driver(t),file=new File([await native('Account bound')],'bound.rlmap');
 const wrong=await d.json(await d.upload(file,{expectedAccount:'other-subject'}),409);
 assert.equal(wrong.error.code,'ACCOUNT_CHANGED');
 assert.equal((await d.req('/api/hub/review-queue',{},'creator')).status,403);
 const {item}=await d.json(await d.upload(file,{expectedAccount:d.actors.creator.id}),201);
 const review=await d.json(await d.req('/api/hub/review-queue',{},'reviewer'),200);
 assert.equal(review.items.length,1);assert.equal(review.items[0].id,item.id);
 assert.equal((await d.api(hub+'/'+item.id+'/review','POST',{decision:'publish'},'creator')).status,403);
});
test('equal Pack bytes do not invent provenance; only exact approved version resolves an explicit selection',async t=>{
 const d=await driver(t),raw=await native('Identical'),file=new File([fixturePack(await raw.arrayBuffer(),'Same bytes')],'same.rlpack');
 const publish=async title=>{
  const {item}=await d.json(await d.upload(file,{title}),201);
  await d.json(await d.review(hub+'/'+item.id),200);
  const loc=await d.app.registerCatalogRevision({itemId:item.id,itemVersion:'1.0',ordinal:0});return {item,loc};
 };
 const a=await publish('First Work'),b=await publish('Second Work');
 assert.equal(a.loc.mapHash,b.loc.mapHash);assert.equal(a.loc.assetRevision,b.loc.assetRevision);
 const start=(body)=>d.api('/api/v1/ranked-play','POST',body,'player');
 const fingerprints=startBody(a.loc);
 assert.equal((await start(fingerprints)).status,404);
 const release={itemId:b.item.id,itemVersion:'1.0',ordinal:0};
 const ticket=await d.json(await start({...fingerprints,release}),201);
 assert.equal(ticket.revision.itemId,b.item.id);
 assert.equal(ticket.source.title,'Second Work');
 for(const bad of [{...release,ordinal:1},{...release,itemVersion:'12.0'},{...release,itemId:'12345678-accd-11ff-acb1-d3e79e1c08cb'}])
  assert.equal((await start({...fingerprints,release:bad})).status,404);
 assert.equal((await start({...fingerprints,audioDigest:'a'.repeat(64),release})).status,404);
 await d.json(await d.review(hub+'/'+b.item.id+'/versions/1.0','reject'),200);
 assert.equal((await start({...fingerprints,release})).status,404);
 assert.equal((await d.json(await start(fingerprints),201)).source.title,'First Work');
});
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
 const {replay:_,...noReplay}=score;
 assert.equal((await json(await api('/api/v1/score-submissions','POST',noReplay,'player'),422)).code,'replay_required');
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

test('the same new Game WASM preserves Lane and independently rejudges Note XY/hold through live HTTP', {skip:!process.env.NSERVER_TEST_NOTE_JUDGE_WASM||!process.env.NSERVER_TEST_GAME,timeout:25_000},async t=>{
 const {pathToFileURL}=await import('node:url'),source=process.env.NSERVER_TEST_GAME, noteWasm=process.env.NSERVER_TEST_NOTE_JUDGE_WASM;
 const mod=name=>import(pathToFileURL(join(source,'web',name+'.mjs')).href);
 const [game,touch,field,map,percent]=await Promise.all(['replay','note-touch','playfield','map-score-submission','just-percent'].map(mod));
 for(const name of ['replay','map-score-submission','score-submission'])
  assert.deepEqual(await readFile(join(source,'web',name+'.mjs')),await readFile(new URL('../web/'+name+'.mjs',import.meta.url)),'same shared wire source');
 const wasmBytes=await readFile(noteWasm),digest=sha(wasmBytes);
 assert.equal(digest,'c444148ead947ad25ffe60594a62468831465e5b4eff1d8fefc66bbaa026efcc');
 assert.equal(await (async()=>{try{
  await createNServer({origin:'http://127.0.0.1:3030',dbPath:':memory:',allowLoopback:true,provider:{},
   judgeModule:await pinnedJudgeModule(await readFile(wasm),baseline),requireNoteJudge:true});return false;
 }catch(e){return e.message.includes('Note judge');}})(),true);
 const d=await driver(t,{noteWasm,requireNoteJudge:true});
 const chart=parseRows(['#Exact fixture/120/0','*HARD/5','2/1/0/1/null','2/1/80/1/null','2/2/0/1/null',
    '3/3/50/1/5','4/4/90/1/null'])[0];
 const tone=wave(),audio='0'.repeat(32)+'.wav',raw=await writeNativeMap({title:'Exact fixture',charts:[chart],embeddedAudio:{0:audio},files:new Map([[audio,tone]])});
 const packageFor=async label=>fixturePack(await raw.arrayBuffer(),label);
 const register=async(label,version)=>{
  const bytes=await packageFor(label),{item}=await d.json(await d.upload(new File([bytes],'bundle.rlpack'),{title:label,version}),201);
  await d.json(await d.review(hub+'/'+item.id),200);
  const loc=await d.app.registerCatalogRevision({itemId:item.id,itemVersion:version,ordinal:0});
  assert.equal(loc.assetRevision,sha(bytes));assert.equal(loc.audioDigest,sha(tone));return {loc,item};
 };
 const a=await register('Reviewed Pack A','1.0'),b=await register('Reviewed Pack B','2.0');
 assert.equal(a.loc.mapHash,b.loc.mapHash);assert.equal(a.loc.chartDigest,b.loc.chartDigest);assert.notEqual(a.loc.assetRevision,b.loc.assetRevision);
 const pos=(v,n,z=0)=>v.point([field.laneX(n.lane),n.height*.75,z]).slice(0,2);
 const projection=field.cameraProjection([-14,130,-200,0,-15,16],480,360);
 const [ground,high,chord,head,tail]=chart.notes.map((n,index)=>({...n,index,time:n.beat*500}));
 const view={projection,unit:1,visible:[[ground,0],[high,0],[chord,0]],spans:[]};
 const choose=(pt,t)=>touch.pickProjectedNote(pt,view,t,133,()=>true,new Set());
 assert.equal(choose(pos(projection,high),1000),1);
 assert.equal(choose(pos(projection,ground),1000),0);
 const [hx]=pos(projection,high),[,gy]=pos(projection,ground);
 assert.notEqual(choose([hx,gy],1000),1,'same X at the wrong Y misses the raised note');
 view.spans=[[0,head,-60,tail,60]];
 const [x,y]=projection.point([field.laneX(3.5),.75*70,0]);
 const cover=(cx,cy)=>touch.coveredProjectedLinks([{clientX:cx,clientY:cy,note:3}],view,new Set([0]),{left:0,top:0,width:480,height:360},480,360);
 assert.deepEqual(cover(x,y),[0]);assert.deepEqual(cover(x,y+60),[]);
 const options={inputOffsetMs:0,skipMs:0,skipBeforeMs:null,sfxOffsetMs:0};
 const run=async(note,badCoverage=false)=>{
  const {instance}=await WebAssembly.instantiate(wasmBytes),w=instance.exports;
  game.loadReplayJudger(w,chart,null);
  const recorder=game.createReplayRecorder({chartDigest:b.loc.chartDigest,options,noteTouch:note});
  const tracker=percent.createJustPercentTracker(w.miss_window_ms());
  const play=(t,h,p,ns=[],ls=[])=>{
   const ids=note?{notes:ns,links:ls}:undefined;
   recorder.frame(t,h,p,ids);game.applyReplayInputs(w,t,h,p,ids);
   for(let i=0;i<w.judgment_count();i++)tracker.add(w.judgment_kind(i),w.judgment_error_ms(i));
  };
  play(-2000,0,0);play(1000,note?2:3,note?2:3,note?[choose(pos(projection,high),1000)]:[]);
  play(1150,0,0);play(1500,note?0:4,note?0:4,note?[3]:[]);
  for(let t=1520;t<=2000;t+=20)play(t,note?0:12,0,[],note&&!badCoverage?cover(x,y):[]);
  play(2600,0,0);
  return recorder.finish(game.replayJudgementSummary(w,tracker.percent()));
 };
 const laneReplay=await run(false),noteReplay=await run(true),noHold=await run(true,true);
 assert.deepEqual(laneReplay.result.counts,[5,0,0]);assert.deepEqual(noteReplay.result.counts,[4,0,1]);assert.ok(noHold.result.counts[2]>noteReplay.result.counts[2]);
 const send=(path,{method,body})=>d.req(path,{method,body,headers:{'content-type':'application/json'}},'player');
 const t1=await map.beginMapScore(startBody(a.loc),{noteTouch:false,fetcher:send});
 const t2=await map.beginMapScore(startBody(b.loc),{noteTouch:true,allowNote:true,fetcher:send});
 const t3=await map.beginMapScore(startBody(a.loc),{noteTouch:true,allowNote:true,fetcher:send});
 assert.equal(t2.replayJudgeVersion,NOTE_REPLAY_JUDGE_VERSION);assert.equal(t1.replayJudgeVersion,REPLAY_JUDGE_VERSION);
 const body=(play,replay)=>({schema:'nelaser-map-score-submission/v2',audience:'public-score-and-replay',mapHash:play.mapHash,
  revisionId:play.revisionId,playTicket:play.playTicket,overview:{title:'Same Map Title',author:'Fixture',difficulty:'HARD'},replay});
 assert.equal((await d.json(await d.api('/api/v1/score-submissions','POST',body(t1,noteReplay),'player'),422)).code,'chart_revision_unavailable');
 const invalid=structuredClone(noteReplay);invalid.frames[1][3]=[999];assert.equal((await d.json(await d.api('/api/v1/score-submissions','POST',body(t2,invalid),'player'),422)).code,'invalid_exact_targets');
 const wrong=structuredClone(noHold);wrong.result=noteReplay.result;
 assert.equal((await d.json(await d.api('/api/v1/score-submissions','POST',body(t2,wrong),'player'),422)).code,'score_mismatch');
 const submit=(ticket,replay)=>map.uploadMapScore(replay,{...ticket,configured:true,publishReplay:true,overview:{title:'Same Map Title',author:'Fixture',difficulty:'HARD'},fetcher:send});
 const success=[await submit(t1,laneReplay),await submit(t2,noteReplay),await submit(t3,noteReplay)];
 assert.ok(success.every(r=>r.ok),JSON.stringify(success));
 assert.equal((await submit(t2,noteReplay)).submissionId,success[1].submissionId);
 assert.ok(success[0].submissionId<2**52&&success[1].submissionId>2**52);
 const path=boards+'/'+a.loc.mapHash+'/entries', replayURL=(r)=>path+'/'+r.submissionId+'/replay';
 const norm=async(path)=>await d.json(await d.req(path),200);
 assert.deepEqual((await norm(path)).entries.map(x=>x.source.title),['Reviewed Pack A']);
 assert.deepEqual(new Set((await norm(path+'?judge=note')).entries.map(x=>x.source.version)),new Set(['1.0','2.0']));
 if(process.env.NSERVER_TEST_HUB_BROWSER){
  const {exerciseHubBrowser}=await import('./fixtures/hub-note-browser.mjs');
  await exerciseHubBrowser(d,{mapHash:a.loc.mapHash,noteId:success[1].submissionId,laneId:success[0].submissionId});
 }
 const receipt=await norm(replayURL(success[1]));
 assert.deepEqual(receipt.replay,noteReplay);assert.equal(receipt.source.title,'Reviewed Pack B');
 assert.equal(receipt.revision.audioDigest,sha(tone));assert.equal(receipt.revision.assetRevision,b.loc.assetRevision);
 await d.reopen({requireNoteJudge:false});
 assert.equal((await d.req(path+'?judge=note')).status,503);
 assert.equal((await norm(path)).entries[0].submissionId,success[0].submissionId);
 assert.equal((await norm(replayURL(success[1]))).replayJudgeVersion,NOTE_REPLAY_JUDGE_VERSION);
 const old=await import(pathToFileURL(join(process.env.NSERVER_TEST_LANE_SERVER,'src','app.mjs')).href);
 const legacyJudge=await (await import(pathToFileURL(join(process.env.NSERVER_TEST_LANE_SERVER,'score-service','handler.mjs')).href)).pinnedJudgeModule(await readFile(wasm),baseline);
 const rollback=await old.createNServer({origin:d.origin,dbPath:d.index,provider:d.provider,judgeModule:legacyJudge,allowLoopback:true});
 try{
   const req=p=>rollback.fetch(new Request(d.origin+p));
   assert.equal((await (await req(path)).json()).entries[0].submissionId,success[0].submissionId);
   assert.equal((await req(replayURL(success[1]))).status,404,'Note high receipt never resolves under the older Lane reader');
 }finally{rollback.close()}
 await d.reopen({requireNoteJudge:true});
 await d.json(await d.review(hub+'/'+b.item.id,'reject'),200);
 assert.equal((await d.req(replayURL(success[1]))).status,404);
 assert.deepEqual((await norm(path+'?judge=note')).entries.map(x=>x.source.title),['Reviewed Pack A']);
});
