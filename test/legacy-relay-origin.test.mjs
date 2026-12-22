import test from 'node:test';
import assert from 'node:assert/strict';
import {withOriginPolicy} from '../src/origin-policy.mjs';
const apiOrigin='https://ne-api.nyaitter.jp',appOrigin='https://game.nyaitter.jp',legacy='https://013.nyaitter.jp';
const handler=withOriginPolicy(()=>new Response('ok'),{apiOrigin,appOrigin});
const ask=(path,method='GET',headers={})=>handler(new Request(apiOrigin+path,{method,headers:{origin:legacy,...headers}}));
const sound='/api/relay/scratch/projects/388537072/assets/55f806f84774057868313f0b7f7ee00f.mp3';
test('013 receives only anonymous relay reads',async()=>{
 for(const path of [sound,'/api/relay/maps','/api/relay/maps/recent','/api/relay/maps/detail']){
  const response=await ask(path);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('access-control-allow-origin'),legacy);
  assert.equal(response.headers.has('access-control-allow-credentials'),false);
  assert.match(response.headers.get('vary'),/Origin/);
  assert.equal((await ask(path,'OPTIONS',{'access-control-request-method':'GET'})).status,204);
  assert.equal((await ask(path,'OPTIONS',{'access-control-request-method':'POST'})).status,403);
  assert.equal((await ask(path,'POST')).status,403);
  for(const headers of [{cookie:'session=test'},{authorization:'Bearer test'},{origin:legacy+'.example.org'}])
   assert.equal((await ask(path,'GET',headers)).status,403);
 }
});
test('013 has no access to private APIs and the Hub retains its own access',async()=>{
 for(const path of ['/api/hub/session','/api/hub/settings','/api/hub/catalog','/api/v1/scoreboards','/api/auth/nyaitter/start']){
  assert.equal((await ask(path)).status,403);
  const hub=await ask(path,'GET',{origin:appOrigin});
  assert.equal(hub.headers.get('access-control-allow-origin'),appOrigin);
  assert.equal(hub.headers.get('access-control-allow-credentials'),'true');
 }
});
