import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {parseRows,readRustLaserMap} from '../catalog/format/charts.mjs';
import {writeNativeMap} from '../catalog/format/native-map.mjs';
import {readBeatmapPackage} from '../catalog/format/package-formats.mjs';
import {crc32} from '../catalog/format/beatmap-archive.mjs';
import {
 MAP_DISCOVERY_LIMITS,MapDiscoveryError,inspectNodenoteDiscovery,mapDiscoveryIdentity,parseMapDiscovery,projectMapDiscovery,supportsMapDiscovery,
} from '../catalog/format/map-discovery.mjs';

const revision='ab'.repeat(32),nextRevision='cd'.repeat(32);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const rows=[
 '#red:Echo/120/0','*Easy/2','0/1/0/1/null','*Hard/8','1/1/0/1/null','*Placeholder/99',
 '#blue:Echo/120/0','*Expert/12','2/3/0/1/null',
 '#Last Song/120/0','*Beginner/-','3/2/0/1/null',
];
const scratch=rows=>({targets:[
 {isStage:true,lists:{reChart:['譜面データ/charts',rows]}},
 {name:'main',lists:{older:['songsdata',['#Wrong List/120/0','*A/1','1/1/0/1/null']]}},
 {name:'MUSIC',sounds:[{name:'red:Echo',md5ext:'0'.repeat(32)+'.mp3',data:'must never be opened'}]},
 {name:'MOD-hidden',scripts:[{source:'not to be evaluated'}]},
]});
const choice=(ordinal,name,level,chartDigest)=>({ordinal,name,level,...(chartDigest?{chartDigest}:{})});
const expectCode=code=>e=>e instanceof MapDiscoveryError&&e.code===code;

test('Scratch group boundaries preserve same name/timing, chapter order and canonical choice ordinals',()=>{
 const actual=parseMapDiscovery({format:'sb3',source:scratch(rows),revision});
 assert.deepEqual(actual,[
  {mapId:'row:0',position:0,sourceRow:0,title:'Echo',difficulties:[choice(0,'Easy','2','0a4078ed5654141f'),choice(1,'Hard','8','ccc8304c9f6e2f8e')]},
  {mapId:'row:6',position:1,sourceRow:6,title:'Echo',difficulties:[choice(2,'Expert','12','4a31e7d5398b412f')]},
  {mapId:'row:9',position:2,sourceRow:9,title:'Last Song',difficulties:[choice(3,'Beginner','-','393ea837ac8ab20d')]},
 ]);
 assert.equal(mapDiscoveryIdentity(revision,actual[1].mapId),revision+'/row:6');
 assert.notEqual(mapDiscoveryIdentity(revision,actual[1].mapId),mapDiscoveryIdentity(nextRevision,actual[1].mapId));
 assert.deepEqual(parseMapDiscovery({format:'scratch',source:scratch(rows),revision:nextRevision}),actual);
 assert.throws(()=>mapDiscoveryIdentity(revision,'row:06'),expectCode('INVALID'));
 assert.throws(()=>mapDiscoveryIdentity(revision,'row:6\n'),expectCode('INVALID'));
 // Older Scratch fallback uses the actual main list, not a view guess.
 const fallback={targets:[{isStage:true},{name:'main',variables:{clock:['Editor-TIM',0]},lists:{old:['songsdata',rows]}}]};
 assert.deepEqual(parseMapDiscovery({format:'scratch',source:fallback,revision}),actual);
});

test('real RLMap parser retains authored grouping and canonical ordinals past an empty difficulty',async()=>{
 const archive=await writeNativeMap({title:'Overall Work Name',charts:parseRows(rows,{includeEmpty:true})});
 const raw=new Uint8Array(await archive.arrayBuffer());
 const parsed=await readRustLaserMap(new File([raw],'native.rlmap'));
 const projected=projectMapDiscovery({format:'rlmap',parsed,revision:sha(raw)});
 assert.deepEqual(projected.map(m=>[m.mapId,m.title,m.difficulties.map(c=>c.ordinal)]),[
  ['row:0','Echo',[0,1]],['row:6','Echo',[3]],['row:9','Last Song',[4]],
 ]);
});

function fixtureZIP(entries){
 // Build an ordinary stored ZIP solely for testing declared Pack boundaries.
 // Runtime imports the existing production archive reader, not this fixture.
 let at=0;const data=[],directory=[];
 for(const [path,raw] of entries){
  const name=Buffer.from(path),a=Buffer.alloc(30),b=Buffer.alloc(46);
  a.writeUInt32LE(0x04034b50);a.writeUInt16LE(20,4);a.writeUInt32LE(crc32(raw),14);
  a.writeUInt32LE(raw.length,18);a.writeUInt32LE(raw.length,22);a.writeUInt16LE(name.length,26);
  b.writeUInt32LE(0x02014b50);b.writeUInt16LE(20,4);b.writeUInt16LE(20,6);
  b.writeUInt32LE(crc32(raw),16);b.writeUInt32LE(raw.length,20);b.writeUInt32LE(raw.length,24);
  b.writeUInt16LE(name.length,28);b.writeUInt32LE(at,42);
  data.push(a,name,raw);directory.push(b,name);at+=a.length+name.length+raw.length;
 }
 const dir=Buffer.concat(directory),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(dir.length,12);end.writeUInt32LE(at,16);
 return Buffer.concat([...data,dir,end]);
}

test('real Pack v1 and its legacy alias keep equal-named inner members separate in manifest order',async()=>{
 const part=async difficulty=>new Uint8Array(await (await writeNativeMap({
  title:'Same Member Name',charts:parseRows(['#Equal Name/120/0',`*${difficulty}/8`,'1/1/0/1/null']),
 })).arrayBuffer());
 const raw=fixtureZIP([
  ['package.json',Buffer.from(JSON.stringify({kind:'rustlaser-package',version:1,title:'Container',maps:['second.rlmap','first.rlmap']}))],
  ['first.rlmap',await part('EXPERT')],['second.rlmap',await part('HARD')],
 ]);
 for(const format of ['rlpack','rmpack']){
  const parsed=await readBeatmapPackage(new File([raw],'fixture.'+format));
  const actual=parseMapDiscovery({format,source:parsed,revision:sha(raw)});
  assert.deepEqual(actual,[
   {mapId:'pack:0',position:0,sourceRow:0,title:'Equal Name',difficulties:[choice(0,'HARD','8','ccc8304c9f6e2f8e')]},
   {mapId:'pack:1',position:1,sourceRow:1,title:'Equal Name',difficulties:[choice(1,'EXPERT','8','ccc8304c9f6e2f8e')]},
  ]);
 }
});

test('legacy chart.txt ZIP projects siblings by real song header and never decodes its companion assets',async()=>{
 const raw=fixtureZIP([
  ['chart.txt',Buffer.from(['#One/120/0','*Hard/8','2/3/0/1/null','*Extra/9','3/1/0/1/null','#Two/120/0','*Easy/1','4/1/0/1/null'].join('\r\n'))],
  ['One.wav',Buffer.from('inert test recording placeholder')],['Two.wav',Buffer.from('also not audio')],
 ]);
 const parsed=await readBeatmapPackage(new File([raw],'fixture.zip'));
 const projected=projectMapDiscovery({format:'zip',parsed,revision:sha(raw)});
 assert.deepEqual(projected.map(m=>[m.mapId,m.difficulties.map(c=>c.ordinal)]),[['row:0',[0,1]],['row:5',[2]]]);
 assert.equal(JSON.stringify(projected).includes('One.wav'),false);
});

function ndnt({title,levels=[3,'25+',null],decorative=false}={}){
 return Buffer.from(JSON.stringify({
  formatVersion:1,metadata:{format:'nodenote_chart',chartId:'opaque-source-ID',title,
   thumbnail:{url:'https://example.invalid/should-not-be-read'}},
  chartOffsetMs:0,bpmCurve:[{startBeat:'-Infinity',endBeat:'Infinity',startBpm:120,endBpm:120,interpolation:'STEP'}],
  difficulties:levels.map((level,i)=>({name:['EASY','EXPERT','UNKNOWN'][i]??'LEVEL '+i,level,
   nodes:[{id:1,beat:i,x:0,tags:decorative?[]:[{name:'notes'}]}],links:[]})),
 }));
}

test('approved NDNT parser yields one Map with actual names/levels, optional title, and no network or thumbnail',()=>{
 for(const title of [undefined,'NODENOTE title']){
  const source=ndnt({title});
  const out=parseMapDiscovery({format:'ndnt',source,revision:sha(source)});
  assert.deepEqual(out,[{mapId:'ndnt:0',position:0,sourceRow:null,title:title??null,
   difficulties:[choice(0,'EASY','3'),choice(1,'EXPERT','25+'),choice(2,'UNKNOWN',null)]}]);
 }
 const combined=inspectNodenoteDiscovery({source:ndnt(),revision});
 assert.equal(combined.inspection.chartId,'opaque-source-ID');
 assert.equal(combined.maps[0].mapId,'ndnt:0');
 assert.deepEqual(parseMapDiscovery({format:'ndnt',source:ndnt({decorative:true}),revision}),[]);
 const invalid=JSON.parse(ndnt().toString());
 invalid.difficulties[0].links=[{id:1,from:1,to:90,tags:[{name:'notes'}]}];
 assert.throws(()=>parseMapDiscovery({format:'ndnt',source:Buffer.from(JSON.stringify(invalid)),revision}),expectCode('INVALID'));
});

test('unknown formats and placeholder-only releases return no rows; corrupted known formats never fake success',()=>{
 assert.equal(supportsMapDiscovery('mod'),false);
 assert.equal(supportsMapDiscovery('rlpack'),true);
 assert.deepEqual(parseMapDiscovery({format:'sprite3',source:{},revision}),[]);
 assert.deepEqual(parseMapDiscovery({format:'scratch',source:{targets:[{isStage:true}]},revision}),[]);
 assert.deepEqual(parseMapDiscovery({format:'scratch',source:scratch(['#Only a draft/120/0','*EMPTY/0']),revision}),[]);
 assert.throws(()=>parseMapDiscovery({format:'ndnt',source:Buffer.from('not JSON'),revision}),expectCode('INVALID'));
 assert.throws(()=>projectMapDiscovery({format:'rlpack',parsed:{packageFormat:'legacy',charts:[]},revision}),expectCode('INVALID'));
 assert.throws(()=>projectMapDiscovery({format:'rlmap',parsed:{charts:[{title:'No authored row',notes:[{}]}]},revision}),expectCode('INVALID'));
 assert.throws(()=>parseMapDiscovery({format:'scratch',source:scratch(rows),revision:'v1'}),expectCode('REVISION'));
 assert.throws(()=>parseMapDiscovery(null),expectCode('INVALID'));
});

test('rejects abusive row, choice and aggregate text bounds without emitting partial or renamed Maps',()=>{
 const {maps,difficultiesPerMap,charts}=MAP_DISCOVERY_LIMITS;
 const c=songRow=>({songRow,title:'Same',difficulty:'D',level:'2',notes:[{}]});
 assert.throws(()=>projectMapDiscovery({format:'rlmap',parsed:{charts:Array.from({length:maps+1},(_,i)=>c(i))},revision}),expectCode('BOUNDS'));
 assert.throws(()=>projectMapDiscovery({format:'rlmap',parsed:{charts:Array.from({length:difficultiesPerMap+1},()=>c(1))},revision}),expectCode('BOUNDS'));
 assert.throws(()=>projectMapDiscovery({format:'rlmap',parsed:{charts:new Array(charts+1)},revision}),expectCode('BOUNDS'));
 const long='z'.repeat(16000);
 assert.throws(()=>projectMapDiscovery({format:'rlmap',parsed:{charts:Array.from({length:40},(_,i)=>({...c(i),title:long}))},revision}),expectCode('BOUNDS'));
 assert.throws(()=>parseMapDiscovery({format:'ndnt',source:ndnt({levels:new Array(difficultiesPerMap+1).fill(null)}),revision}),expectCode('BOUNDS'));
 const safe=projectMapDiscovery({format:'rlmap',parsed:{charts:[{...c(2),title:'A\u0000\u202e <literal>',level:null}]},revision});
 assert.deepEqual(safe,[{mapId:'row:2',position:0,sourceRow:2,title:'A   <literal>',difficulties:[choice(0,'D',null,'3c6a5cda55946258')]}]);
});


test('the projection does not access asset properties or attempt fetch',()=>{
 const saved=globalThis.fetch;
 globalThis.fetch=()=>{throw Error('discovery cannot send a request');};
 const forbidden={get(){throw Error('discovery cannot read attachments');}};
 try{
  const parsed={charts:[{songRow:7,title:'Chart',difficulty:'Easy',notes:[{}]}]};
  Object.defineProperty(parsed,'embeddedAudio',forbidden);
  Object.defineProperty(parsed,'mods',forbidden);
  Object.defineProperty(parsed.charts[0],'audioAsset',forbidden);
  assert.equal(projectMapDiscovery({format:'rlmap',parsed,revision})[0].mapId,'row:7');
  assert.equal(parseMapDiscovery({format:'ndnt',source:ndnt(),revision})[0].difficulties.length,3);
 }finally{globalThis.fetch=saved;}
});
