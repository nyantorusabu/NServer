import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {canonicalOrigin} from '../src/app.mjs';

test('production binary without operator config fails closed and does not echo secrets',()=>{
 const {status,stdout,stderr}=spawnSync(process.execPath,[fileURLToPath(new URL('../src/start.mjs',import.meta.url))],{
  env:{NSERVER_PROVIDER:'/private/synthetic-unavailable.mjs',NSERVER_JUDGE_SHA256:'not-a-printable-secret'},encoding:'utf8',timeout:10000});
 assert.equal(status,1);assert.equal(stdout,'');assert.match(stderr,/did not start/);
 assert.doesNotMatch(stderr,/synthetic-unavailable|not-a-printable-secret/);
});
test('public host is exact HTTPS, only test API accepts explicit loopback',()=>{
 assert.equal(canonicalOrigin('https://game.nyaitter.jp').host,'game.nyaitter.jp');
 for(const s of ['http://game.nyaitter.jp','https://game.nyaitter.jp/','https://name@example.com','http://127.0.0.1:9000'])
  assert.throws(()=>canonicalOrigin(s),/exact HTTPS/);
});
