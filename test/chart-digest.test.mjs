import assert from 'node:assert/strict';
import {test} from 'node:test';
import {noteLayoutDigest} from '../catalog/format/chart-digest.mjs';
import {parseRows} from '../catalog/format/charts.mjs';
import {parseMapDiscovery} from '../catalog/format/map-discovery.mjs';

const revision='ab'.repeat(32);
const rows=[
 '#red:Echo/120/0','*Easy/2','0/1/0/1/null','*Hard/8','1/1/0/1/null','*Placeholder/99',
 '#blue:Echo/120/0','*Expert/12','2/3/0/1/null',
 '#Last Song/120/0','*Beginner/-','3/2/0/1/null',
];
const hex=/^[0-9a-f]{16}$/;

test('note layout digest matches the Pages client definition on the fixture charts',()=>{
 const charts=parseRows(rows,{includeEmpty:true});
 assert.deepEqual(charts.filter(c=>c.notes.length).map(c=>noteLayoutDigest(c)),[
  '0a4078ed5654141f','ccc8304c9f6e2f8e','4a31e7d5398b412f','393ea837ac8ab20d',
 ]);
 assert.equal(noteLayoutDigest({notes:[{}]}),'3c6a5cda55946258');
 assert.equal(noteLayoutDigest({notes:[]}),'741638a55c383843');
 assert.equal(noteLayoutDigest({}),null);
 assert.equal(noteLayoutDigest(null),null);
 for(const chart of charts)if(chart.notes.length)assert.match(noteLayoutDigest(chart),hex);
});

test('note layout digest ignores row order, note ids, BPM, offset and tempo, but not a moved note',()=>{
 const x=parseRows(['#T/120/0','*A/1','0/1/0/1/3','2/2/0/1/null','4/3/0/1/null'])[0];
 const reordered=parseRows(['#T/120/0','*A/1','4/3/0/1/null','2/2/0/1/null','0/1/0/1/1'])[0];
 const retimed=parseRows(['#T/200/500','*A/1','0/1/0/1/3','2/2/0/1/null','4/3/0/1/null','0/150/180'])[0];
 const moved=parseRows(['#T/120/0','*A/1','0/1/0/1/3','2/4/0/1/null','4/3/0/1/null'])[0];
 assert.equal(noteLayoutDigest(x),'f0f04c06d12615c0');
 assert.equal(noteLayoutDigest(reordered),noteLayoutDigest(x));
 assert.equal(noteLayoutDigest(retimed),noteLayoutDigest(x));
 assert.notEqual(noteLayoutDigest(moved),noteLayoutDigest(x));
 const renumbered={notes:[
  {beat:0,lane:1,height:0,width:1,id:101,links:[102]},
  {beat:2,lane:2,height:0,width:1,id:102,links:[]}]};
 const numbered={notes:[
  {beat:0,lane:1,height:0,width:1,id:10,links:[11]},
  {beat:2,lane:2,height:0,width:1,id:11,links:[]}]};
 assert.equal(noteLayoutDigest(renumbered),'ebb2b131be039a47');
 assert.equal(noteLayoutDigest(numbered),noteLayoutDigest(renumbered));
});

test('discovery attaches the digest to every parsed difficulty and to none for NDNT',()=>{
 const scratch={targets:[
  {isStage:true,lists:{reChart:['譜面データ/charts',rows]}},
  {name:'main',lists:{}},
 ]};
 const maps=parseMapDiscovery({format:'scratch',source:scratch,revision});
 assert.equal(maps.length,3);
 for(const map of maps)for(const d of map.difficulties)assert.match(d.chartDigest,hex);
 assert.deepEqual(maps[0].difficulties.map(d=>d.chartDigest),['0a4078ed5654141f','ccc8304c9f6e2f8e']);
 const ndnt=Buffer.from(JSON.stringify({formatVersion:1,
  metadata:{format:'nodenote_chart',chartId:'opaque-source-ID',title:'NDNT'},
  chartOffsetMs:0,bpmCurve:[{startBeat:'-Infinity',endBeat:'Infinity',startBpm:120,endBpm:120,interpolation:'STEP'}],
  difficulties:[{name:'EASY',level:'3',nodes:[{id:1,beat:0,x:0,tags:[{name:'notes'}]}],links:[]}]}));
 const ndntMaps=parseMapDiscovery({format:'ndnt',source:ndnt,revision});
 assert.equal(ndntMaps.length,1);
 assert.equal(ndntMaps[0].difficulties.length,1);
 assert.equal('chartDigest' in ndntMaps[0].difficulties[0],false);
});
