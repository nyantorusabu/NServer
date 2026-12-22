import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {inspectNodenoteChart,bundleNodenoteUpload} from '../catalog/format/nodenote-audio-bundle.mjs';
import {fixtureChart,fixtureMedia,videoId} from './fixtures/ndnt-media.mjs';

const source=process.env.NSERVER_TEST_GAME;
const sha=b=>createHash('sha256').update(b).digest('hex');
const downloads=[];
test('same convertible NDNT code, verified official-ID/audio ZIP, and exact public version race', {skip:!source},async()=>{
 const load=name=>import(pathToFileURL(resolve(source,'web',name+'.mjs')).href);
 for(const file of ['ndnt-playable.mjs','nodenote-data-preview.mjs']){
  assert.deepEqual(await readFile(resolve(source,'web',file)),await readFile(new URL('../catalog/format/'+file,import.meta.url)));
 }
 const [{ndntCharts},{readNodenoteBundle,fetchNodenoteRelease},{ndntLaunchIntent,ndntGameHref}]=await Promise.all(
  ['ndnt-playable','ndnt-game','ndnt-launch'].map(load));
 let raw=fixtureChart(),chart=inspectNodenoteChart(raw);
 assert.equal(chart.gameReady,true);
 const measurement=ndntCharts(JSON.parse(raw),'Exact Map').charts[0];
 assert.deepEqual(measurement.notes.map(n=>Math.round(n.beat*60000/measurement.bpm+measurement.offset)),[-377,816]);
 assert.equal(measurement.camera.length,0);
 const {bytes}=await bundleNodenoteUpload({bytes:raw,chart,videoId,nusLimit:1_000_000,rightsConfirmed:true,acquireAudio:({videoId:id})=>fixtureMedia(id)});
 const parsed=await readNodenoteBundle(new File([bytes],'test.zip'),{videoId,title:'Exact Map'});
 assert.equal(parsed.packageFormat,'ndnt-audio-v1');
 assert.equal(parsed.charts[0].title,'Exact Map');
 assert.equal(parsed.maps[0].media.durationMs,2100);
 await assert.rejects(readNodenoteBundle(new File([bytes],'test.zip'),{videoId:'Fixture_099'}));
 const id='1f7f910a-87eb-4a33-9670-cf3a51af88b0',version='1.2',base='/api/hub/catalog/'+id+'/versions/'+version;
 const locator=ndntLaunchIntent(new URL(ndntGameHref(id,version)));
 assert.equal(locator.id,id);assert.equal(locator.version,version);
 assert.equal(ndntLaunchIntent(new URL('https://arbitrary.invalid/play/013/#ndnt='+id+'&version=1.2')),null);
 assert.equal(ndntLaunchIntent(new URL('https://game.nyaitter.jp/play/013/#ndnt='+id+'&version=1.2&url=evil')),false);
 let visits=0;
 const detail=(digest=sha(bytes))=>Response.json({item:{id,version,kind:'map',format:'ndnt',status:'published',
  title:'Exact Map',nodenotePlayback:{youtubeStatus:'available',youtubeVideoId:videoId,neLaser:{
   status:'available',bundleVersion:1,bundleDigest:digest,importUrl:base+'/file'}}}});
 const respond=async(uri,opts)=>{
  const u=new URL(uri);assert.equal(u.origin,'https://ne-api.nyaitter.jp');assert.equal(opts.redirect,'error');
  assert.equal(opts.credentials,'omit');
  downloads.push(u.pathname);
  if(u.pathname===base)return detail();
  if(u.pathname===base+'/file')return new Response(bytes,{headers:{'content-type':'application/octet-stream'}});
  assert.fail('Only the exact release routes are allowed');
 };
 assert.equal((await fetchNodenoteRelease(locator,{fetcher:respond})).parsed.charts[0].title,'Exact Map');
 assert.deepEqual(downloads,[base,base+'/file',base]);
 await assert.rejects(fetchNodenoteRelease(locator,{fetcher:(u,o)=>u.endsWith(base)&&++visits===2?new Response(null,{status:404}):respond(u,o)}));
 await assert.rejects(fetchNodenoteRelease(locator,{fetcher:(u,o)=>u.endsWith(base)?detail('a'.repeat(64)):respond(u,o)}));
});
