import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createServer} from 'node:https';
import {createServer as createProxy} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {extname,join,resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {createNServer} from '../../src/app.mjs';
import {makeFixtureNus} from '../fixtures/nus.mjs';
import {pinnedJudgeModule} from '../../score-service/handler.mjs';
import {writeNativeMap} from '../../catalog/format/native-map.mjs';
import {fixturePack} from '../fixtures/pack-score.mjs';
import {parseRows} from '../../catalog/format/charts.mjs';
import {nodeHttp} from '../../catalog/http.mjs';
import {openCatalog} from '../../catalog/catalog.mjs';
import {fixtureChart,fixtureMedia,videoId} from '../fixtures/ndnt-media.mjs';

const api='https://ne-api.nyaitter.jp',game='https://game.nyaitter.jp',hub='/api/hub/catalog';
const gameRoot=process.env.NSERVER_TEST_GAME_DIST&&resolve(process.env.NSERVER_TEST_GAME_DIST);
const worker=process.env.NSERVER_TEST_GAME_WORKER;
const coverage=process.env.NSERVER_TEST_RELAY_COVERAGE==='1';
const hubRoot=process.env.NSERVER_TEST_HUB_ROOT&&resolve(process.env.NSERVER_TEST_HUB_ROOT);
const pin='c444148ead947ad25ffe60594a62468831465e5b4eff1d8fefc66bbaa026efcc';
const md5=bytes=>createHash('md5').update(bytes).digest('hex');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAcAAAAHCAYAAADEUlfTAAAAEklEQVR4nGNISPz/HxdmGFKSACDThpDU55HcAAAAAElFTkSuQmCC','base64');
function tone(){
 const rate=16000,n=rate*3,raw=Buffer.alloc(44+n*2);
 raw.write('RIFF');raw.writeUInt32LE(raw.length-8,4);raw.write('WAVEfmt ',8);raw.writeUInt32LE(16,16);
 raw.writeUInt16LE(1,20);raw.writeUInt16LE(1,22);raw.writeUInt32LE(rate,24);raw.writeUInt32LE(rate*2,28);
 raw.writeUInt16LE(2,32);raw.writeUInt16LE(16,34);raw.write('data',36);raw.writeUInt32LE(n*2,40);
 for(let i=0;i<n;i++)raw.writeInt16LE(Math.round(1800*Math.sin(2*Math.PI*i*420/rate)),44+i*2);
 return raw;
}
const wav=tone(),asset=md5(wav)+'.wav',glyph=md5(png)+'.png';
const rows=(source)=>['#'+source+' 先頭/120/0','*ONLYFIRST/01','2/1/0/1/null',
 '#'+source+' 猫 後半/120/0','*ONLYSECOND/06','2/2/0/1/null','*EXPERTSECOND/09','4/3/0/1/null'];
const target=(overrides={})=>({costumes:[],sounds:[],...overrides});
const project=Buffer.from(JSON.stringify({targets:[
 target({isStage:true,lists:{chart:['譜面データ/charts',rows('Scratch')]}}),
 target({name:'main',costumes:[{name:'猫',md5ext:glyph,rotationCenterX:.5,rotationCenterY:.5}]}),
 target({name:'MUSIC',sounds:[{name:'Scratch 猫 後半',md5ext:asset}]}),
]}));
const officialHosts=new Set(['api.scratch.mit.edu','projects.scratch.mit.edu','assets.scratch.mit.edu','uploads.scratch.mit.edu']);
const actor=i=>({id:String(i),actorId:i,sessionId:'fixture'+i,displayName:'Fixture '+i,roles:i===12?['catalog:review']:[],scopes:i===11?['nelaser:score:submit']:[]});
const fileTypes={'.mjs':'text/javascript','.js':'text/javascript','.json':'application/json','.wasm':'application/wasm',
 '.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
const send=(res,status,type,body)=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store'});res.end(body)};
const local=async(tls,fn)=>{const l=createServer(tls,fn).listen(0,'127.0.0.1');await once(l,'listening');return l};
const close=l=>{l.closeAllConnections();return new Promise(r=>l.close(r));};
const port=l=>String(l.address().port);
const body=async(resp,status)=>{const r=await resp,v=await r.json();assert.equal(r.status,status,JSON.stringify(v));return v};

test('editor and Hub real publication, review, exact Map, console Result and Hub replay in both browsers',{skip:!gameRoot||!hubRoot,timeout:180_000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ne-browser-relay-')),nus=makeFixtureNus(join(dir,'nus.sqlite'));
 let server,ui,app,proxy;
 const connected=new Set();
 t.after(async()=>{for(const s of connected)s.destroy();if(proxy)await close(proxy);if(server)await close(server);if(ui)await close(ui);app?.close();nus.close();await rm(dir,{recursive:true,force:true});});
 const sign=spawnSync('bash',[fileURLToPath(new URL('../fixtures/nus-tls.sh',import.meta.url)),dir],{stdio:'ignore',timeout:20000});
 assert.equal(sign.status,0,sign.error?.message);
 const tls={cert:await readFile(join(dir,'server.pem')),key:await readFile(join(dir,'server.key'))};
 const requests=[],official=[],readPolicy=[];
 const studio=[{id:321,title:'Fixture Parent Container',username:'FixtureUser',creator_id:777,stats:{loves:23}},
  {id:322,title:'Unknown Date and Popularity',username:'EmptyOther',creator_id:778}];
 const fetcher=async(raw,init)=>{
  const url=new URL(raw),{host,protocol,pathname,searchParams}=url;
  assert.ok(officialHosts.has(host));assert.equal(protocol,'https:');
  assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');assert.equal(init.method,'GET');
  assert.deepEqual(Object.keys(init.headers),['accept']);
  official.push([host,pathname]);
  if(host==='api.scratch.mit.edu'&&pathname==='/studios/26812335/projects')
   return Response.json(studio.slice(Number(searchParams.get('offset')),Number(searchParams.get('offset'))+40));
  if(host==='api.scratch.mit.edu'&&['/projects/321','/projects/322'].includes(pathname)){
   const id=Number(pathname.split('/').at(-1));
   return Response.json({id,public:true,is_published:true,visibility:'visible',project_token:'synthetic-public-project',
    ...(id===321?{history:{shared:'2026-11-12T03:00:00Z'},stats:{loves:23}}:{})});
  }
  if(host==='projects.scratch.mit.edu'&&['/321','/322'].includes(pathname)){
   assert.equal(searchParams.get('token'),'synthetic-public-project');
   return new Response(pathname==='/321'?project:Buffer.from(JSON.stringify({targets:[target({isStage:true})]})),{headers:{'content-type':'application/json'}});
  }
  if(host==='assets.scratch.mit.edu'&&(pathname==='/internalapi/asset/'+asset+'/get'||pathname==='/internalapi/asset/'+glyph+'/get'))
   return new Response(pathname.includes(asset)?wav:png);
  if(host==='uploads.scratch.mit.edu'&&/^\/get_image\/(?:project|user)\/\d+_\d+x\d+\.png$/.test(pathname))
   return new Response(png,{headers:{'content-type':'image/png'}});
  return new Response(null,{status:404});
 };
 const judgeModule=await pinnedJudgeModule(await readFile(join(gameRoot,'rustlaser.wasm')),pin);
 app=await createNServer({origin:api,appOrigin:game,dbPath:join(dir,'index.sqlite'),judgeModule,requireNoteJudge:true,nodenoteGameBridge:!!hubRoot,
  scratchRelay:{fetcher,startRefresh:false},provider:{
   ready:async({application})=>({ready:true,application,capabilities:['nyaitter-authenticated-session','nus-private-binary-app','reviewed-distribution','approved-audio']}),
   authenticate:async req=>[11,12,13].filter(i=>req.headers.get('cookie')==='qa='+i).map(actor)[0],
   authorizeCatalogRead:()=>true,authorizeScoreRead:()=>true,
   authorizeRelease:({operation,source})=>{readPolicy.push([operation,source]);return ['read','publish','rank-source'].includes(operation);},
   authorizeVideo:a=>coverage&&a.videoId===videoId,acquireNodenoteAudio:({videoId:id})=>fixtureMedia(id),isRankRevisionAllowed:()=>true,nus:nus.api,
  }});
 server=await local(tls,(req,res)=>{
  requests.push({url:req.url,method:req.method,origin:req.headers.origin});
  app.server(req,res);
 });
 const mounted=worker?nodeHttp((await import(pathToFileURL(resolve(worker)))).default.fetch,game):null;
 ui=await local(tls,async (req,res)=>{
  const path=new URL(req.url,game).pathname;
  if(path==='/play/013/__fixture-seed')return send(res,200,'text/html','<!doctype html><body>Fixture only</body>');
  if(path==='/play/013/__fixture-tone.wav')return send(res,200,'audio/wav',wav);
  if(path==='/__fixture-direct.rlmap')return send(res,200,'application/octet-stream',await ownedMap);
  if(path==='/__fixture-candidate.rlpack')return send(res,200,'application/octet-stream',await ownedPack);
  if(path==='/__fixture-register'&&req.method==='POST'){
   const data=await new Promise(resolve=>{let s='';req.on('data',b=>{s+=b});req.on('end',()=>resolve(JSON.parse(s)));});
   const registration=await app.registerCatalogRevision({itemId:data.id,itemVersion:data.version,ordinal:0});
   return send(res,200,'application/json',JSON.stringify({mapHash:registration.mapHash}));
  }
  if(hubRoot&&!path.startsWith('/play/013/')){
   const file=resolve(hubRoot,path.slice(1)||'index.html');
   if(!file.startsWith(hubRoot+sep))return send(res,404,'text/plain','not found');
   try{return send(res,200,fileTypes[extname(file)]??'application/octet-stream',await readFile(file));}
   catch{return send(res,404,'text/plain','not found');}
  }
  if(mounted)return mounted(req,res);
  if(!path.startsWith('/play/013/'))return send(res,404,'text/plain','not found');
  const file=resolve(gameRoot,path.slice('/play/013/'.length)||'index.html');
  if(!file.startsWith(gameRoot+sep))return send(res,404,'text/plain','not found');
  try{return send(res,200,fileTypes[extname(file)]??'application/octet-stream',await readFile(file));}
  catch{return send(res,404,'text/plain','not found');}
 });
 await app.refreshScratchDiscovery();
 const call=(url,opts={},who)=>app.fetch(new Request(api+url,{...opts,headers:{origin:game,...(who?{cookie:'qa='+who}:{}),...opts.headers}}));
 const direct=await writeNativeMap({title:'Local Direct Proof',charts:parseRows(['#Local Direct Proof/120/0','*HARD/6','2/2/0/1/null']),
  embeddedAudio:{0:asset},files:new Map([[asset,wav]])});
 const packMap=await writeNativeMap({title:'Ranked Pack Track',charts:parseRows(['#Ranked Pack Track/120/0','*HARD/4','1/1/0/1/null','2/4/0/1/null']),
  embeddedAudio:{0:asset},files:new Map([[asset,wav]])});
 const ownedMap=Buffer.from(await direct.arrayBuffer());
 const ownedPack=await fixturePack(await packMap.arrayBuffer(),'Reviewed Browser Pack');
 proxy=createProxy((_req,res)=>{res.writeHead(403);res.end()});
 proxy.on('connect',(req,client,head)=>{
  const destinations={'game.nyaitter.jp:443':port(ui),'ne-api.nyaitter.jp:443':port(server)};
  const localPort=Object.hasOwn(destinations,req.url)?destinations[req.url]:null;
  if(!localPort){client.end('HTTP/1.1 403 Forbidden\r\n\r\n');return;}
  const upstream=connect(Number(localPort),'127.0.0.1',()=>{
   client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
   if(head.length)upstream.write(head);
   upstream.pipe(client);client.pipe(upstream);
  });
  for(const x of [client,upstream]){connected.add(x);x.on('close',()=>connected.delete(x));}
  client.on('error',()=>upstream.destroy());upstream.on('error',()=>client.destroy());
 });
 proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
 const script=fileURLToPath(new URL('./publication-game.py',import.meta.url));
 // Same candidate and real sockets in both browser engines.
 for(const engine of ['chromium','webkit']){
  if(engine==='webkit'&&!process.env.QA_WEBKIT_PATH)continue;
  const child=spawn(process.env.NSERVER_TEST_PYTHON??'python3',[script,port(proxy),engine],{
   stdio:['ignore','pipe','pipe'],env:{...process.env},
  });
  t.after(()=>{if(child.exitCode===null)child.kill('SIGTERM');});

  let log='';for(const f of [child.stdout,child.stderr])f.on('data',x=>{log+=x});
  const [status]=await once(child,'close');
  t.diagnostic(log.trim());assert.equal(status,0,log);
 }
 assert.equal(requests.filter(x=>x.url==='/api/v1/score-submissions'&&x.origin===game&&x.method==='POST').length,process.env.QA_WEBKIT_PATH?2:1,'exactly one real POST per browser, without counting preflight');
 assert.ok(readPolicy.some(([op])=>op==='publish'));

});
