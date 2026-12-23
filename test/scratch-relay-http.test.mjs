import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createNServer} from '../src/app.mjs';
import {openCatalog} from '../catalog/catalog.mjs';
import {pinnedJudgeModule} from '../score-service/handler.mjs';
import {makeFixtureNus} from './fixtures/nus.mjs';
import {writeNativeMap} from '../catalog/format/native-map.mjs';
import {parseRows} from '../catalog/format/charts.mjs';
import {fixtureChart,fixtureMedia,videoId} from './fixtures/ndnt-media.mjs';
import {ORIGINAL_PROJECT,ORIGINAL_SHA256} from '../src/scratch-relay.mjs';

const G='https://game.nyaitter.jp',RELAY='/api/relay/scratch',SEARCH='/api/relay/maps',CAT='/api/hub/catalog';
const sha=(b,algorithm='sha256')=>createHash(algorithm).update(b).digest('hex');
const officialHosts=['api.scratch.mit.edu','projects.scratch.mit.edu','assets.scratch.mit.edu','uploads.scratch.mit.edu'];
const give=(res,status,type,value)=>{res.writeHead(status,{'content-type':type});res.end(value)};
const json=(res,status,v)=>give(res,status,'application/json',JSON.stringify(v));
const knownAsset=Buffer.from([0x52,0x49,0x46,0x46,0,1,2,3,0x57,0x41,0x56,0x45]),assetName=sha(knownAsset,'md5')+'.wav';
const otherAsset='f'.repeat(32)+'.svg';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAcAAAAHCAYAAADEUlfTAAAAEklEQVR4nGNISPz/HxdmGFKSACDThpDU55HcAAAAAElFTkSuQmCC','base64');
const projectToken='fixture-public-short-project-token';
const scratchJson=(title,more=[])=>({targets:[{isStage:true,costumes:[{name:'Fixture',md5ext:assetName}],sounds:[],
 lists:{chart:['譜面データ/charts',['#'+title+'/120/0','*Hard/5','1/1/0/1/null',...more]]}}],meta:{vm:'fixture'}});
const source=scratchJson('Fixture project raw');
const directJson=Buffer.from(JSON.stringify(source,null,2)+'\n');
const actor=(i,roles=[])=>({id:String(i),actorId:i,sessionId:randomUUID(),displayName:'Persona '+i,roles,scopes:[]});
const ok=async(r,status=200)=>{assert.equal(r.status,status,await r.clone().text());return r};
const body=async(r,status=200)=>(await ok(r,status)).json();
const browser=async handler=>{const server=createServer(handler).listen(0,'127.0.0.1');await once(server,'listening');
 return [server,'http://127.0.0.1:'+server.address().port];};
const shut=s=>{s.closeAllConnections();return new Promise(r=>s.close(r))};
test('composed NeServer: durable unified discovery and pinned read-only Scratch relay', {timeout:90000}, async t=>{
 const dir=await mkdtemp(join(tmpdir(),'relay-fixture-')),index=join(dir,'index.sqlite'),nus=makeFixtureNus(join(dir,'nus-fixture.sqlite'));
 const testWasm=await readFile(process.env.NSERVER_TEST_RELAY_WASM??process.env.NSERVER_TEST_JUDGE_WASM);
 const judgeModule=await pinnedJudgeModule(testWasm,'c444148ead947ad25ffe60594a62468831465e5b4eff1d8fefc66bbaa026efcc');
 const pinned=process.env.NSERVER_TEST_PINNED_ORIGINAL?await readFile(process.env.NSERVER_TEST_PINNED_ORIGINAL):undefined;
 let calls=[],modified=false,pageFailure=false,badAsset=false,badMeta=false,refuseMedia=false,throttleAssets=false,allowNe=true,current;
 let now=Date.parse('2026-12-06T12:00:00Z');
 let rows=Array.from({length:43},(_,i)=>({
  id:3000+i,title:i===42?'【音ゲー】ＮＯＤＥ - 超検索':i===5?'Fixture Beta':'音ゲー: ' + (i<29?'20 Songs ':'Later ') + String(i).padStart(2,'0'),
  username:'Fixture_'+i,creator_id:104+i,
  ...(i===5?{history:{shared:'2025-12-22T00:00:00Z'},stats:{loves:120}}:{})}));
 const [fixture,remote]=await browser((req,res)=>{
  const u=new URL(req.url,remote),[,host,...rest]=u.pathname.split('/'),p='/'+rest.join('/');
  assert.ok(officialHosts.includes(host));
  assert.equal(req.method,'GET');
  assert.equal(req.headers.cookie,undefined);assert.equal(req.headers.authorization,undefined);
  calls.push({host,path:p,offset:u.searchParams.get('offset')});
  if(host==='api.scratch.mit.edu'&&p==='/studios/26812335/projects'){
   const offset=Number(u.searchParams.get('offset'));assert.equal(u.searchParams.get('limit'),'40');
   return pageFailure&&offset>0?json(res,503,{}):json(res,200,rows.slice(offset,offset+40));
  }
  if(host==='api.scratch.mit.edu'&&/^\/projects\/\d+$/.test(p)){
   const id=Number(p.split('/').at(-1)),row=rows.find(r=>r.id===id);
   if(!row&&![777,778,ORIGINAL_PROJECT].includes(id))return json(res,404,{});
   const visible=id!==778&&!(badMeta&&id===777);
   return json(res,200,{id,public:visible,visibility:visible?'visible':'notvisible',is_published:visible,
    project_token:projectToken,author:{id:row?.creator_id??345},
    history:{shared:id===3005?'2025-12-22T00:00:00Z':id===3001?'2024-01-01T00:00:00Z':null,modified:modified&&id===3005?'2026-12-05T01:00:00Z':'2026-12-05T00:00:00Z'},
    stats:id===3000?{loves:3}:id===3005?{loves:120}:{}});
  }
  if(host==='projects.scratch.mit.edu'){
   assert.equal(u.searchParams.get('token'),projectToken);
   const id=Number(p.split('/').at(-1));
   const row=rows.find(r=>r.id===id);
   const selected=id===3005?(modified?'Fixture Beta Edited':'Fixture Beta'):id===3042?'ＮＯＤＥ - 超検索':row?.title.replace(/^音ゲー: /,'');
   const project=selected?Buffer.from(JSON.stringify(scratchJson(selected,id===3005?
    ['#Fixture Beta/120/0','*Expert/12','2/1/0/1/null']:[]))):directJson;
   return give(res,200,'application/octet-stream',id===ORIGINAL_PROJECT&&pinned?pinned:project);
  }
  if(host==='assets.scratch.mit.edu'){
   if(throttleAssets){res.setHeader('retry-after','10');return json(res,429,{});}
   if(p==='/internalapi/asset/'+assetName+'/get')return give(res,200,'application/octet-stream',badAsset?Buffer.from([0]):knownAsset);
   return json(res,404,{});
  }
  if(host==='uploads.scratch.mit.edu'&&/^\/get_image\/(?:user|project)\/\d+_(?:240x180|32x32)\.png$/.test(p)){
   return refuseMedia?give(res,200,'image/svg+xml','<svg/>'):give(res,200,'image/png',png);
  }
  return json(res,404,{});
 });
 const [listener,origin]=await browser((req,res)=>current.server(req,res));
 const creator=actor(11),rev=actor(12,['catalog:review']),star1=actor(13),star2=actor(14);
 const all=[creator,rev,star1,star2];
 const provider={ready:async({application})=>({ready:true,application,capabilities:['nyaitter-authenticated-session',
  'nus-private-binary-app','reviewed-distribution','approved-audio']}),
  authenticate:async req=>all.find(u=>req.headers.get('cookie')==='fixture='+u.id),
  authorizeCatalogRead:async()=>allowNe,authorizeScoreRead:async()=>false,authorizeRelease:async()=>true,
  isRankRevisionAllowed:()=>false,authorizeVideo:async c=>c.videoId===videoId,acquireNodenoteAudio:async c=>fixtureMedia(c.videoId),nus:nus.api};
 const fresh=()=>createNServer({origin,appOrigin:G,dbPath:index,provider,judgeModule,allowLoopback:true,now:()=>now,
  scratchRelay:{startRefresh:false,pinnedOriginal:pinned,fetcher:async(target,opts)=>{
   const u=new URL(target);
   assert.ok(officialHosts.includes(u.host));assert.equal(u.protocol,'https:');
   assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
   return fetch(remote+'/'+u.host+u.pathname+u.search,opts);
  }}});
 t.after(async()=>{await shut(listener);await shut(fixture);current?.close();nus.close();await rm(dir,{recursive:true,force:true});});
 current=await fresh();
 const req=(path,opt={},u)=>fetch(origin+path,{...opt,headers:{origin:G,...(u?{cookie:'fixture='+u.id}:{}),...opt.headers}});
 const qs=(root,params={})=>root+'?'+new URLSearchParams(params);
 const lookup=params=>req(qs(SEARCH,params));
 const recent=params=>req(qs(SEARCH+'/recent',params));
 const post=(path,document,u)=>req(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(document)},u);
 const publish=(id,version='1',decision='publish')=>post(CAT+'/'+id+'/versions/'+version+'/review',
  {notes:'Fixture review',decision,distributionReviewed:true,contentReviewed:true},rev);
 const upload=async(title,{format='rlmap',version='1',prior}={})=>{
  const file=format==='rlmap'?await writeNativeMap({title,charts:parseRows(['#'+title+'/120/0','*HARD/5','1/1/0/1/null'])}):
   format==='ndnt'?fixtureChart():Buffer.from('/* Fixture plugin only */');
  const f=new FormData();
  for(const [k,v] of Object.entries({title,kind:format==='js'?'plugin':'map',description:'Recorded fixture description',version,license:'Fixture rights',rightsConfirmed:'true'}))f.set(k,v);
  if(format==='ndnt')f.set('youtubeVideoId',videoId);
  if(prior)f.set('baseVersion','1');
  f.set('file',new File([file],'chart.'+format));
  return (await body(await req(prior?CAT+'/'+prior+'/versions':CAT,{method:'POST',body:f},creator),201)).item;
 };
 const rate=(id,stars,u)=>req(CAT+'/'+id+'/rating',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({stars})},u);
 let neA,neB,neD,cursor;
 await t.test('cold browser search never scrapes; complete indexed studio and bound stored continuation',async()=>{
  const cold=await body(await lookup({source:'all'}),503);assert.equal(cold.scratchIndex.state,'unavailable');
  assert.deepEqual((await body(await lookup({source:'ne'}))).items,[]);assert.equal(calls.length,0);
  const before=calls.length;await current.refreshScratchDiscovery();
  assert.deepEqual(calls.filter(x=>x.path.includes('/studios/')).map(x=>x.offset),['0','40','0']);
  assert.ok(calls.length-before<=3+2*rows.length);
  assert.ok(calls.slice(before).every(c=>c.host!=='assets.scratch.mit.edu'));
  const a=await body(await req(qs(RELAY+'/studio',{q:'２０ ＳＯＮＧＳ',offset:'0'})));
  assert.equal(a.projects.length,24);assert.equal(a.nextOffset,24);
  const b=await body(await req(qs(RELAY+'/studio',{q:'20 songs',offset:24,snapshot:a.snapshot})));
  assert.equal(b.projects.length,4);assert.equal(b.exhausted,true);
  await ok(await req(qs(RELAY+'/studio',{q:'changed',offset:24,snapshot:a.snapshot})),409);
  const match=await body(await lookup({source:'scratch',game:'relaser',q:'ＮＯＤＥ'}));
  assert.equal(match.items[0].title,'ＮＯＤＥ - 超検索');assert.equal(match.items[0].id,3042);
  assert.match(match.items[0].key,/^scratch:3042:[a-f0-9]{64}:row:0$/);assert.equal(match.items[0].avatar,RELAY+'/avatars/146');
  const frozen=await body(await lookup({source:'scratch',q:'20 songs',limit:1}));cursor=frozen.nextCursor;
  await ok(await lookup({source:'all',q:'20 songs',limit:1,cursor}),409);
  await ok(await lookup({source:'scratch',game:'relaser',q:'20 songs',limit:1,cursor}),409);
  await ok(await lookup({source:'scratch',sort:'rating',q:'20 songs',limit:1,cursor}),409);
  await ok(await lookup({source:'scratch',q:'20 songs',limit:24,cursor}),409);
  const callCount=calls.length;
  current.close();current=await fresh();
  const reopened=await body(await lookup({source:'scratch',q:'NODE'}));
  assert.equal(reopened.items[0].id,3042);assert.equal(calls.length,callCount);
  await ok(await req(qs(RELAY+'/studio',{q:'20 songs',offset:24,snapshot:a.snapshot})),409);
  await ok(await lookup({source:'scratch',q:'20 songs',limit:1,cursor}),409);
 });
 await t.test('shared Map search; real publication and ratings; live withdrawal is not revived by cursor',async()=>{
  neA=await upload('Fixture Alpha');neB=await upload('Fixture Beta');neD=await upload('Fixture Node',{format:'ndnt'});
  const never=await upload('Fixture Private');
  const plugin=await upload('Fixture Plugin',{format:'js'});
  for(const item of [neA,neB,neD,plugin])await ok(await publish(item.id));
  await ok(await rate(neA.id,4,star1));await ok(await rate(neA.id,4,star2));await ok(await rate(neB.id,5,star1));
  const match=await body(await lookup({source:'all',q:'fixture beta'}));
  assert.equal(match.items[0].key.startsWith('ne:'+neB.id+':'),true);
  assert.equal(match.items[1].key.startsWith('scratch:3005:'),true);
  assert.notEqual(match.items[1].key,match.items[2].key);
  assert.equal(match.items[1].mapKey,'row:0');assert.equal(match.items[2].mapKey,'row:3');
  assert.deepEqual(match.items[2].difficulties,[{ordinal:1,name:'Expert',level:'12',chartDigest:'e76ad6d7da729415'}]);
  assert.equal((await body(await req(match.items[2].mapUrl))).item.key,match.items[2].key);
  assert.equal(match.items[0].downloadUrl,CAT+'/'+neB.id+'/versions/1/file');
  assert.equal(match.items[1].rating,null);
  const filtered=await body(await lookup({source:'ne',game:'nodenote',q:'fixture'}));
  assert.deepEqual(filtered.items.map(x=>x.id),[neD.id]);
  assert.equal(filtered.items[0].mapKey,'ndnt:0');
  // Emulate an older published release whose search metadata predates this migration.
  const legacy=openCatalog(index);
  for(const id of [neD.id,neB.id]){
   legacy.prepare('DELETE FROM item_discovery_maps WHERE item=?').run(id);
   legacy.prepare('DELETE FROM item_discovery_state WHERE item=?').run(id);
  }
  legacy.close();
  const omitted=await body(await lookup({source:'ne',game:'nodenote'}));
  assert.deepEqual(omitted.items,[]);assert.equal(omitted.neIndex.backlog,2);
  assert.deepEqual(await current.backfillMapDiscovery({itemId:neD.id,itemVersion:'1'}),{state:'indexed',maps:1});
  assert.deepEqual(await current.backfillMapDiscovery({itemId:neB.id,itemVersion:'1'}),{state:'indexed',maps:1});
  assert.deepEqual(await current.backfillMapDiscovery({itemId:never.id,itemVersion:'1'}),{state:'not_found'});
  assert.equal((await body(await lookup({source:'ne',game:'nodenote'}))).items[0].mapKey,'ndnt:0');
  const rated=await body(await lookup({source:'all',sort:'rating',q:'fixture'}));
  assert.deepEqual(rated.items.slice(0,2).map(x=>x.rating),[{average:5,count:1,scope:'work'},{average:4,count:2,scope:'work'}]);
  assert.ok(!rated.items.some(x=>[never.id,plugin.id].includes(x.id)));
  const first=await body(await lookup({source:'ne',q:'fixture',limit:1,sort:'rating'}));
  assert.equal(first.items[0].id,neB.id);
  await ok(await publish(neA.id,'1','reject'));
  const next=await body(await lookup({source:'ne',q:'fixture',limit:1,sort:'rating',cursor:first.nextCursor}));
  assert.equal(next.items[0].id,neD.id);
  allowNe=false;await ok(await lookup({source:'all',q:'fixture'}),403);await ok(await lookup({source:'scratch',q:'NODE'}));allowNe=true;
 });
 await t.test('Recent uses actual shared/published dates and separate relative public popularity',async()=>{
  const moved=await upload('Fixture Beta',{format:'rlmap',version:'2',prior:neB.id});
  now+=60_000;await ok(await publish(moved.id,'2'));
  const latest=await body(await recent({source:'all',order:'latest',limit:10}));
  const known=latest.items.find(x=>x.source==='scratch'&&x.id===3005);
  assert.equal(known.publishedAt,'2025-12-22T00:00:00.000Z');
  assert.equal(latest.items.find(x=>x.id===neB.id).publishedAt,'2026-12-06T12:00:00.000Z');
  assert.ok(latest.items.every(x=>x.publishedAt===null||x.publishedAt!=='2026-12-05T00:00:00.000Z'));
  const top=await body(await recent({order:'popular',limit:4}));
  assert.equal(top.items[0].popularity.value,1);
  assert.equal(top.items[1].popularity.value,120);
  assert.equal(top.items[0].popularity.metric,'ne_ratings_count');assert.equal(top.items[1].popularity.metric,'scratch_loves');
  assert.equal(top.items[1].rating,null);assert.equal(top.items[1].popularity.scope,'project');assert.ok(top.scratchIndex.coverage.publishedAt>0);
  const c=(await body(await recent({order:'popular',limit:1}))).nextCursor;
  await ok(await recent({order:'latest',limit:1,cursor:c}),409);
  await ok(await lookup({limit:1,cursor:c}),409);
 });
 await t.test('cold and failed refresh do not scrape via HTTP or replace last good index with a partial scan',async()=>{
  pageFailure=true;now+=3601_000;
  await assert.rejects(current.refreshScratchDiscovery(),e=>e?.code==='RELAY_UPSTREAM_UNAVAILABLE');
  let before=calls.length;
  const stable=await body(await lookup({source:'scratch',q:'NODE'}));
  assert.equal(stable.items[0].id,3042);assert.equal(stable.scratchIndex.state,'stale');assert.equal(calls.length,before);
  const aged=await body(await req(qs(RELAY+'/studio',{q:'20 songs'})));
  const agedNext=await body(await req(qs(RELAY+'/studio',{q:'20 songs',offset:24,snapshot:aged.snapshot})));
  assert.equal(agedNext.projects.length,4);assert.equal(calls.length,before);
  current.close();current=await fresh();
  assert.equal((await body(await lookup({source:'scratch',q:'NODE'}))).scratchIndex.state,'stale');
  assert.equal(calls.length,before);
  const oldCards=(await body(await lookup({source:'scratch',q:'Fixture Beta'}))).items;
  pageFailure=false;rows=rows.slice(0,-1);modified=true;const delta=calls.length;await current.refreshScratchDiscovery();
  assert.deepEqual(calls.slice(delta).filter(x=>x.host==='projects.scratch.mit.edu').map(x=>x.path),['/3005']);
  await ok(await req(oldCards[0].mapUrl),404);
  const freshCards=(await body(await lookup({source:'scratch',q:'Fixture Beta'}))).items;
  assert.ok(freshCards.some(x=>x.title==='Fixture Beta Edited'&&x.revision!==oldCards[0].revision));

  assert.deepEqual((await body(await lookup({source:'scratch',q:'NODE'}))).items,[]);
 });
 await t.test('public metadata proof, exact raw JSON, declared assets, strict images and exact guest CORS',async()=>{
  const foreign=await req(RELAY+'/projects/777',{headers:{origin:'https://other.invalid'}});
  assert.equal(foreign.status,403);assert.equal(foreign.headers.get('access-control-allow-origin'),null);
  const before=calls.length;
  await ok(await req(RELAY+'/projects/777?target=https://any.invalid'),400);
  await ok(await req(RELAY+'/projects/777/assets/'+otherAsset),404);
  assert.ok(calls.slice(before).every(c=>c.host!=='assets.scratch.mit.edu'));
  const r=await ok(await req(RELAY+'/projects/777'));
  assert.deepEqual(Buffer.from(await r.arrayBuffer()),directJson);
  assert.equal(r.headers.get('access-control-allow-origin'),G);assert.equal(r.headers.get('access-control-allow-credentials'),null);
  const audio=await ok(await req(RELAY+'/projects/777/assets/'+assetName));
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()),knownAsset);assert.equal(audio.headers.get('content-type'),'application/octet-stream');
  assert.match(audio.headers.get('content-disposition'),/^attachment/);
  throttleAssets=true;await ok(await req(RELAY+'/projects/777/assets/'+assetName),503);throttleAssets=false;
  const throttled=calls.length;
  await ok(await req(RELAY+'/projects/777/assets/'+assetName),503);assert.equal(calls.length,throttled);
  now+=11_000;await ok(await req(RELAY+'/projects/777/assets/'+assetName));
  badAsset=true;await ok(await req(RELAY+'/projects/777/assets/'+assetName),503);badAsset=false;
  badMeta=true;now+=20_000;await ok(await req(RELAY+'/projects/777'),404);badMeta=false;
  await ok(await req(RELAY+'/projects/778'),404);
  await ok(await req(RELAY+'/avatars/99999999'),404);
  await ok(await req(RELAY+'/avatars/104'));await ok(await req(RELAY+'/thumbnails/3000'));
  refuseMedia=true;await ok(await req(RELAY+'/thumbnails/3000'),503);refuseMedia=false;
  if(pinned){
   const output=Buffer.from(await (await ok(await req(RELAY+'/projects/'+ORIGINAL_PROJECT))).arrayBuffer());
   assert.equal(sha(output),ORIGINAL_SHA256);
   assert.deepEqual(output,pinned);
   await ok(await req(RELAY+'/projects/'+ORIGINAL_PROJECT+'/assets/55f806f84774057868313f0b7f7ee00f.mp3'),404);
   assert.equal(calls.at(-1).host,'assets.scratch.mit.edu'); // enumerated exception forwarded as intended, fixture has no real audio
  }
 });
});
