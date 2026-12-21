import {parseRows,readRustLaserMap,readScratchAudio,readScratchGlyph,readNativeModMember} from './charts.mjs';
import {inspectPackageZip,readPackageZipMember,safePackageEntry} from './package-zip.mjs';

const chartBytes=16*1024*1024,manifestBytes=128*1024,maxMaps=128;
const extensions={wav:'audio/wav',mp3:'audio/mpeg',ogg:'audio/ogg',oga:'audio/ogg',opus:'audio/ogg',
 flac:'audio/flac',m4a:'audio/mp4',aac:'audio/aac',webm:'audio/webm',aiff:'audio/aiff',aif:'audio/aiff'};
const audioType=name=>{const ext=typeof name==='string'?name.toLowerCase().split('.').at(-1):null;return Object.hasOwn(extensions,ext)?extensions[ext]:null;};
const nesting=new WeakMap();
const rejected=message=>Error('Package: '+message);
const norm=name=>name.normalize('NFC');
const fileTitle=name=>name.replace(/\.(?:rmpack|zip)$/i,'')||'Package';

function decodeChart(text){
 const utf8=new TextDecoder('utf-8',{fatal:true});
 if(text[0]===0xff&&text[1]===0xfe)return new TextDecoder('utf-16le',{fatal:true}).decode(text);
 if(text[0]===0xfe&&text[1]===0xff)return new TextDecoder('utf-16be',{fatal:true}).decode(text);
 try{return utf8.decode(text);}
 catch{return new TextDecoder('shift_jis',{fatal:true}).decode(text);}
}
async function nestedMap(file,entry,signal){
 let maps=nesting.get(file);
 if(!maps){maps=new Map();nesting.set(file,maps);}
 let pending=maps.get(entry);
 if(!pending){
  // Only cache the last in-use files; bounded ZIP size alone cannot bound retained browser handles.
  if(maps.size>=4)maps.delete(maps.keys().next().value);
  pending=readPackageZipMember(file,entry,{signal}).then(blob=>blob?new File([blob],entry):null);
  maps.set(entry,pending);
  pending.catch(()=>{if(maps.get(entry)===pending)maps.delete(entry);});
 }
 signal?.throwIfAborted();
 const result=await pending;signal?.throwIfAborted();
 return result;
}
async function readRmpack(file,entries,{signal,readMap=readRustLaserMap}={}){
 const manifest=await readPackageZipMember(file,'package.json',{limit:manifestBytes,signal});
 let data;
 try{if(manifest)data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await manifest.arrayBuffer()));}
 catch{throw rejected('package.jsonを読み込めません。');}
 if(data?.kind!=='rustlaser-package'||data.version!==1||typeof data.title!=='string'||!data.title.trim()||
  data.title.length>16384||!Array.isArray(data.maps)||!data.maps.length||data.maps.length>maxMaps)
  throw rejected('対応する.rmpack v1ではありません。');
 const mapNames=data.maps,exact=new Set(mapNames);
 if(!mapNames.every(name=>safePackageEntry(name)&&norm(name)===name&&/\.rlmap$/i.test(name))||
  exact.size!==mapNames.length||entries.size!==exact.size+1||mapNames.some(name=>!entries.has(name)))
  throw rejected('Mapのファイル一覧が不正です。');
 const charts=[],maps=[];
 let notes=0;
 for(const [index,name] of mapNames.entries()){
  signal?.throwIfAborted();
  const nested=await nestedMap(file,name,signal),map=await readMap(nested);
  if(map.charts.length!==1||(notes+=map.charts[0].notes.length)>250000)
   throw rejected('1つのMapに1つの譜面が必要です。譜面の上限も確認してください。');
  const [{songRow,...chart}]=map.charts,member=map.embeddedAudio?.[songRow];
  const media=member?{kind:'map',entry:name,member}:null;
  charts.push({...chart,songRow:index});
  maps.push({entry:name,media,glyphs:map.glyphs??[],modSources:map.nativeMods??[]});
 }
 return {title:data.title,charts,maps,packageFormat:'rmpack',glyphs:[],mods:[],embeddedAudio:{}};
}
async function readLegacyZip(file,entries,{signal}={}){
 const chartEntry=await readPackageZipMember(file,'chart.txt',{limit:chartBytes,signal});
 if(!chartEntry)throw rejected('chart.txtがありません。');
 const audioByStem=new Map();
 for(const name of entries.keys()){
  if(name==='chart.txt')continue;
  if(!audioType(name))throw rejected('chart.txt と対応する音源だけを入れてください。');
  const stem=name.slice(0,name.lastIndexOf('.'));
  const items=audioByStem.get(stem)??[];
  items.push(name);audioByStem.set(stem,items);
 }
 let rows;
 try{rows=decodeChart(new Uint8Array(await chartEntry.arrayBuffer())).split(/\r\n|\r|\n/);}
 catch{throw rejected('chart.txtの文字コードを読み込めません。');}
 const charts=parseRows(rows,{preserveModReferences:true});
 if(!charts.length||charts.length>maxMaps)throw rejected('対応するMapの件数が不正です。');
 const assetOfSong=new Map(),songOfAsset=new Map(),maps=Object.create(null);
 for(const chart of charts){
  const key=chart.songRow;
  if(assetOfSong.has(key))continue; // sibling difficulties of one header naturally play one recording
  const raw=chart.sortTitle??chart.title,visible=chart.title;
  const candidates=[...new Set([...audioByStem.get(norm(raw))??[],...audioByStem.get(norm(visible))??[]])];
  if(candidates.length!==1)throw rejected(candidates.length?
   chart.title+' に一致する音源が複数あります。':chart.title+' の音源がありません。');
  const [name]=candidates;
  if(songOfAsset.has(name))throw rejected('別の曲に同じ音源名があり、対応を判定できません。');
  assetOfSong.set(key,name);songOfAsset.set(name,key);
  maps[key]={media:{kind:'legacy',entry:name},glyphs:[],modSources:[]};
 }
 const fileCount=[...audioByStem.values()].reduce((sum,rows)=>sum+rows.length,0);
 if(songOfAsset.size!==fileCount)throw rejected('対応する譜面がない音源があります。');
 return {title:fileTitle(file.name),charts,maps,packageFormat:'legacy',glyphs:[],mods:[],embeddedAudio:{}};
}
export async function readBeatmapPackage(file,options={}){
 const name=file?.name?.toLowerCase(),entries=await inspectPackageZip(file);
 if((name?.endsWith('.rmpack')||name?.endsWith('.rlpack')))return readRmpack(file,entries,options);
 if(name?.endsWith('.zip'))return readLegacyZip(file,entries,options);
 throw rejected('拡張子 .rmpack または .zip を選んでください。');
}
export async function readPackagedAudio(file,ref,signal){
 if(!file||!ref)return null;
 if(ref.kind==='map'){
  const map=await nestedMap(file,ref.entry,signal);
  return map?readScratchAudio(map,ref.member):null;
 }
 if(ref.kind==='legacy'&&audioType(ref.entry)){
  const blob=await readPackageZipMember(file,ref.entry,{signal});
  return blob?blob.slice(0,blob.size,audioType(ref.entry)):null;
 }
 return null;
}
export async function readPackagedGlyph(file,entry,id,signal){
 const map=file&&entry?await nestedMap(file,entry,signal):null;
 return map?readScratchGlyph(map,id):null;
}
export async function readPackagedMod(file,entry,id,signal){
 const map=file&&entry?await nestedMap(file,entry,signal):null;
 return map?readNativeModMember(map,id):null;
}

// Used for the existing local glyph renderer/Editor only after selecting one Map.
export async function readPackageMapArchive(file,entry,signal){
 if(!file||!safePackageEntry(entry)||!/\.rlmap$/i.test(entry))return null;
 return nestedMap(file,entry,signal);
}
