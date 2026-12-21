import {bytesOf,crc32,modEntryName,storedZip} from './beatmap-archive.mjs';

const MiB=1024*1024,maxManifest=16*MiB,maxNotes=250000,maxMods=128,maxArchive=64*MiB;
const sourceLimit=language=>language==='sprite3'?8*MiB:512*1024;
const languages=new Set(['sprite3','hikkaku-ts','rustlaser-ts']);
const modSuffix=language=>language==='sprite3'?'sprite3':'ts';
const recordingId=/^[0-9a-f]{32}\.(?:mp3|wav)$/,glyphId=/^[0-9a-f]{32}\.png$/;
const encoder=new TextEncoder();
const check=(ok,reason)=>{if(!ok)throw Error('.rlmap: '+reason);};
const own=(o,k)=>Object.hasOwn(o,k);
const isObj=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const boundedText=(text,max=16384)=>typeof text==='string'&&text.length<=max;
const finite=(n,limit)=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=limit;
const list=(a,max=maxNotes)=>Array.isArray(a)&&a.length<=max;
const int=(n,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const missing='必要な音源またはフォント画像がありません。';
const unsafeKeys=new Set(['__proto__','prototype','constructor']);

// Keep native extension data losslessly as inert JSON; reject non-JSON values instead of silently dropping them.
function toJson(value){
 let items=0;
 const seen=new Set();
 function write(node,depth){
  check(depth<=32&&++items<=3_000_000,'追加データが大きすぎます。');
  if(node===null||typeof node==='boolean'||typeof node==='string')return JSON.stringify(node);
  if(typeof node==='number'){
   check(Number.isFinite(node),'数値が不正です。');
   return Object.is(node,-0)?'-0':JSON.stringify(node);
  }
  check(node&&typeof node==='object'&&!seen.has(node),'保存できない追加データがあります。');
  seen.add(node);
  let json;
  if(Array.isArray(node)){
   check(Object.keys(node).length===node.length,'配列に保存できない追加データがあります。');
   json='['+Array.from(node,x=>write(x,depth+1)).join(',')+']';
  }else{
   check([null,Object.prototype].includes(Object.getPrototypeOf(node))&&!Object.getOwnPropertySymbols(node).length,'保存できない追加データがあります。');
   json='{'+Object.entries(node).map(([key,child])=>{
    check(!unsafeKeys.has(key),'追加データの名前が不正です。');
    return JSON.stringify(key)+':'+write(child,depth+1);
   }).join(',')+'}';
  }
  seen.delete(node);
  return json;
 }
 return write(value,0);
}

function validateChart(chart){
 check(isObj(chart)&&boundedText(chart.title)&&chart.title.trim()&&boundedText(chart.difficulty)&&boundedText(chart.level)&&
  finite(chart.bpm,1000)&&chart.bpm>0&&finite(chart.offset,120000)&&int(chart.songRow,maxNotes)&&
  !own(chart,'originalId')&&!own(chart,'catalogueRevision'),'譜面の基本情報が不正です。');
 for(const key of ['sortTitle','sortDifficulty'])if(own(chart,key))check(boundedText(chart[key]),'譜面の名前が不正です。');
 check(list(chart.notes)&&list(chart.edges)&&int(chart.missingLinks,maxNotes),'ノーツ情報が不正です。');
 let links=0;
 for(const note of chart.notes){
  check(isObj(note)&&finite(note.beat,10000)&&finite(note.lane,1e6)&&finite(note.height,1e6)&&finite(note.width,1e6)&&
   note.width>0&&int(note.id)&&list(note.links)&&note.links.every(x=>finite(x,Number.MAX_SAFE_INTEGER)),'ノーツが不正です。');
  links+=note.links.length;
 }
 check(links<=maxNotes&&chart.edges.every(pair=>list(pair,2)&&pair.length===2&&pair.every(i=>int(i,chart.notes.length-1))),'リンクが不正です。');
 for(const [key,bound,positive] of [['tempo',1000,true],['speed',1e100,false]]){
  check(list(chart[key])&&chart[key].every(row=>list(row,2)&&row.length===2&&finite(row[0],10000)&&
   finite(row[1],bound)&&(!positive||row[1]>0)),'テンポ・速度データが不正です。');
 }
 for(const key of ['colors','camera','guides'])check(list(chart[key])&&chart[key].every(row=>list(row,2048)&&
  row.every(value=>boundedText(value,4096))),'イベントデータが不正です。');
}

function validateManifest(manifest){
 check(isObj(manifest)&&manifest.kind==='rustlaser-map'&&manifest.version===2,'未対応の書式です。');
 const {title,charts,embeddedAudio,glyphs,mods,assets}=manifest;
 const modSources=manifest.modSources??[];
 check(boundedText(title)&&title.trim()&&list(charts,4096)&&charts.length&&isObj(embeddedAudio)&&list(glyphs,3500)&&
  list(mods,256)&&mods.every(x=>boundedText(x,512))&&isObj(assets),'内容が不正です。');
 for(const chart of charts)validateChart(chart);
 check(list(modSources,maxMods),'Modソースの件数が不正です。');
 const sourceIds=new Set(),perChart=new Map();
 let totalSize=0;
 for(const [i,source] of modSources.entries()){
  check(isObj(source)&&int(source.chartIndex,charts.length-1)&&boundedText(source.id,128)&&source.id.trim()&&!sourceIds.has(source.chartIndex+':'+source.id)&&
   boundedText(source.name,512)&&source.name.trim()&&languages.has(source.language)&&
   source.entry==='mod-'+i+'.'+modSuffix(source.language)&&int(source.size,sourceLimit(source.language))&&source.size>0&&
   int(source.crc32,0xffffffff),'Modソースの情報が不正です。');
  sourceIds.add(source.chartIndex+':'+source.id);
  const scope=perChart.get(source.chartIndex)??{count:0,size:0};
  scope.count++;scope.size+=source.size;perChart.set(source.chartIndex,scope);totalSize+=source.size;
  check(scope.count<=24&&scope.size<=8*MiB,'1譜面のModソースが上限を超えています。');
 }
 const byRow=new Set(charts.map(c=>String(c.songRow))),references=new Set(),seenGlyphs=new Set();
 for(const [row,id] of Object.entries(embeddedAudio)){
  check(byRow.has(row)&&typeof id==='string'&&recordingId.test(id),'音源の参照が不正です。');references.add(id);
 }
 for(const row of glyphs){
  check(list(row,4)&&row.length===4&&typeof row[0]==='string'&&Array.from(row[0]).length===1&&!seenGlyphs.has(row[0])&&
   typeof row[1]==='string'&&glyphId.test(row[1])&&row.slice(2).every(v=>v===null||finite(v,1e6)),'フォントの参照が不正です。');
  seenGlyphs.add(row[0]);references.add(row[1]);
 }
 check(references.size<=320&&Object.keys(assets).length===references.size,'添付データの件数が不正です。');
 for(const id of references){
  const meta=assets[id];
  check(isObj(meta)&&int(meta.size,glyphId.test(id)?32768:maxArchive)&&meta.size>0&&int(meta.crc32,0xffffffff),missing);
  totalSize+=meta.size;
 }
 check(totalSize<=maxArchive,'添付データが64 MBを超えています。');
 // Validate structured extra chart data and keys, not just the fields used by this build.
 toJson(manifest);
 return references;
}

function validGlyph(bytes){
 if(bytes.byteLength<24||bytes.byteLength>32768)return false;
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),w=d.getUint32(16),h=d.getUint32(20);
 return d.getUint32(0)===0x89504e47&&d.getUint32(4)===0x0d0a1a0a&&d.getUint32(8)===13&&
  d.getUint32(12)===0x49484452&&w>0&&w<=64&&h>0&&h<=64;
}

export async function writeNativeMap({title,charts,embeddedAudio={},glyphs=[],mods=[],files=new Map(),modSources=[]}){
 const assets=Object.create(null),entries=[];
 let totalSize=0;
 for(const [id,file] of files){
  check(typeof id==='string'&&(glyphId.test(id)||recordingId.test(id)),'添付ファイル名が不正です。');
  const size=file?.size??file?.byteLength;
  check(int(size,glyphId.test(id)?32768:maxArchive)&&size>0&&(totalSize+=size)<=maxArchive,'添付データのサイズが不正です。');
  const bytes=await bytesOf(file);
  check(!glyphId.test(id)||validGlyph(bytes),'フォント画像が不正です。');
  assets[id]={size:bytes.byteLength,crc32:crc32(bytes)};entries.push([id,bytes]);
 }
 const sources=[];
 check(list(modSources,maxMods),'Modソースの件数が不正です。');
 for(const [i,source] of modSources.entries()){
  check(isObj(source)&&languages.has(source.language),'Modの言語が不正です。');
  const {id,name,language}=source,chartIndex=source.chartIndex??(charts.length===1?0:null),entry='mod-'+i+'.'+modSuffix(language);
  const size=source.bytes?.size??source.bytes?.byteLength;
  check(int(size,sourceLimit(language))&&size>0&&(totalSize+=size)<=maxArchive,'Modソースが大きすぎるか空です。');
  const bytes=await bytesOf(source.bytes);
  sources.push({id,name,language,chartIndex,entry,size:bytes.byteLength,crc32:crc32(bytes)});
  entries.push([entry,bytes]);
 }
 const manifest={kind:'rustlaser-map',version:2,title,charts,embeddedAudio,glyphs,mods,assets,modSources:sources};
 validateManifest(manifest);
 const bytes=encoder.encode(toJson(manifest));
 check(bytes.byteLength<=maxManifest,'譜面データが16 MBを超えています。');
 return storedZip([['rustlaser.json',bytes],...entries],{type:'application/octet-stream'});
}

export async function readNativeMap(file,readMember,readNames){
 const json=await readMember(file,'rustlaser.json',maxManifest);
 check(json,'.rlmap v2の目次がありません。');
 let manifest;
 try{manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await json.arrayBuffer()));}
 catch{throw Error('.rlmap v2の譜面データが不正です。');}
 const references=validateManifest(manifest),nativeMods=manifest.modSources??[];
 const listed=await readNames(file),expected=new Set(['rustlaser.json',...references,...nativeMods.map(m=>m.entry)]);
 check(listed.length===expected.size&&listed.every(name=>expected.has(name)),'添付ファイル一覧が一致しません。');
 for(const id of references){
  const glyph=glyphId.test(id),data=await readMember(file,id,manifest.assets[id].size);
  check(data&&data.size===manifest.assets[id].size,missing);
  const bytes=new Uint8Array(await data.arrayBuffer());
  check(crc32(bytes)===manifest.assets[id].crc32&&(!glyph||validGlyph(bytes)),'添付データが破損しています。');
 }
 const {title,charts,glyphs,mods,embeddedAudio}=manifest;
 for(const source of nativeMods){
  const fileEntry=modEntryName.test(source.entry)?await readMember(file,source.entry,source.size):null;
  check(fileEntry&&fileEntry.size===source.size,'必要なModソースがありません。');
  check(crc32(new Uint8Array(await fileEntry.arrayBuffer()))===source.crc32,'Modソースが破損しています。');
 }
 return {title,charts,glyphs,mods,nativeMods,embeddedAudio,invalidAudio:[],nativeArchive:true};
}
