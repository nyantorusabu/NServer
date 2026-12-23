import {groupSongs,parseProject,scratchChartRows} from './charts.mjs';
import {noteLayoutDigest} from './chart-digest.mjs';
import {inspectNodenoteChart,nodenoteMapMaxBytes} from './nodenote-audio-bundle.mjs';

// Recognition / input contracts, not playback or publication capabilities.
export const MAP_DISCOVERY_FORMATS=Object.freeze({
 scratch:'scratch-json',sb3:'scratch-json',rlmap:'parsed-map',
 rmpack:'parsed-package',rlpack:'parsed-package',zip:'parsed-legacy-package',ndnt:'ndnt-bytes',
});
export const MAP_DISCOVERY_LIMITS=Object.freeze({maps:512,difficultiesPerMap:128,charts:4096,textUnits:512*1024});
const {maps:maxMaps,difficultiesPerMap:maxChoices,charts:maxCharts,textUnits:maxText}=MAP_DISCOVERY_LIMITS;
const maxRow=250_000,maxScratchUnits=16*1024*1024,maxTextField=16384;
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const rowIndex=n=>Number.isSafeInteger(n)&&n>=0&&n<=maxRow;
const revisionOk=v=>typeof v==='string'&&v.length===64&&/^[0-9a-f]{64}$/.test(v);
const knownSelector=/^(?:row|pack):(?:0|[1-9][0-9]{0,5})$|^ndnt:0$/;

export class MapDiscoveryError extends Error{
 constructor(code,message){
  super(message);
  this.name='MapDiscoveryError';this.code=code;
 }
}
function fail(code,message){throw new MapDiscoveryError(code,message);}
const requireRevision=v=>{if(!revisionOk(v))fail('REVISION','Use the verified source revision SHA-256.');};

export function supportsMapDiscovery(format){
 return typeof format==='string'&&Object.hasOwn(MAP_DISCOVERY_FORMATS,format);
}

// Scope row selectors to the verified immutable source bytes, not to a display
// title or a ranking identity. The caller must additionally scope public lookup
// to an authorized work/version; multiple works may publish identical bytes.
export function mapDiscoveryIdentity(revision,mapId){
 requireRevision(revision);
 if(typeof mapId!=='string'||knownSelector.exec(mapId)?.[0]!==mapId||mapId!=='ndnt:0'&&!rowIndex(Number(mapId.split(':')[1])))
  fail('INVALID','Invalid authored Map selector.');
 return revision+'/'+mapId;
}

function collector(){
 let stored=0;
 return value=>{
  if(value==null)return null;
  if(typeof value==='number'&&Number.isFinite(value))value=String(value);
  if(typeof value!=='string')fail('INVALID','Invalid Map display metadata.');
  if(value.length>maxTextField||(stored+=value.length)>maxText)fail('BOUNDS','Map discovery labels exceed their bounds.');
  // Text, not markup. Preserve the actual words and aliases; strip control
  // and bidi override characters rather than interpreting authored metadata.
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim()||null;
 };
}

function boundCharts(charts){
 if(!Array.isArray(charts))fail('INVALID','Expected canonical chart metadata.');
 if(charts.length>maxCharts)fail('BOUNDS','Too many charts in this source.');
}

// Project already-decoded canonical charts. This does not inspect or open
// recordings, costumes, nested archives, URLs, Mods or ranked snapshots.
export function projectMapDiscovery(options={}){
 if(!record(options))fail('INVALID','Expected Map discovery inputs.');
 const {format,parsed,revision}=options;
 if(!supportsMapDiscovery(format))return [];
 requireRevision(revision);
 if(format==='ndnt')fail('INVALID','Supply original NDNT bytes to parseMapDiscovery.');
 if(!record(parsed))fail('INVALID','Expected canonical parser output.');
 const charts=parsed.charts;
 boundCharts(charts);
 const packed=format==='rmpack'||format==='rlpack';
 if(packed&&parsed.packageFormat!=='rmpack'||format==='zip'&&parsed.packageFormat!=='legacy')
  fail('INVALID','Package metadata does not match the declared format.');
 const display=collector(),ordinals=new Map(),playable=[];
 for(const [ordinal,chart] of charts.entries()){
  if(!record(chart)||!rowIndex(chart.songRow)||!Array.isArray(chart.notes))
   fail('INVALID','Canonical chart is missing its authored source row.');
  // Current native v1 Pack has one canonical chart per embedded file. In
  // particular, adjacent members with identical titles never share a selector.
  if(packed&&chart.songRow!==ordinal)fail('INVALID','Pack member order does not match the canonical member row.');
  if(!chart.notes.length)continue;
  if(ordinals.has(chart))fail('INVALID','Duplicate canonical chart object.');
  ordinals.set(chart,ordinal);playable.push(chart);
 }
 const grouped=groupSongs(playable);
 if(grouped.length>maxMaps)fail('BOUNDS','Too many distinct Maps in this source.');
 return grouped.map((song,position)=>{
  const sourceRow=song.charts[0].songRow;
  if(song.charts.length>maxChoices)fail('BOUNDS','Too many difficulties for one Map.');
  return {mapId:(packed?'pack:':'row:')+sourceRow,position,sourceRow,title:display(song.title),
   difficulties:song.charts.map(chart=>{
    // One playable-layout fingerprint per difficulty, computed from the exact
    // canonical chart. The Pages client merges store-search rows by this
    // value; it is 16 lowercase hex, or absent when it could not be formed.
    const digest=noteLayoutDigest(chart);
    const choice={ordinal:ordinals.get(chart),name:display(chart.difficulty),level:display(chart.level)};
    if(typeof digest==='string'&&/^[0-9a-f]{16}$/.test(digest))choice.chartDigest=digest;
    return choice;
   })};
 });
}

function checkedScratch(source){
 if(!record(source)||!Array.isArray(source.targets))fail('INVALID','Expected Scratch project JSON.');
 if(source.targets.length>4096)fail('BOUNDS','Too many Scratch targets.');
 let scope;
 try{scope=scratchChartRows(source);}
 catch(error){
  // The search may index any Scratch project, not just Re:LASER.
  if(error.message==='Re:LASERのMapリストがありません。')return null;
  fail('BOUNDS','Scratch chart rows exceed their bounds.');
 }
 // Avoid feeding large decoded objects/lists straight to even a trusted parser.
 // This scans only the same selected chart rows, never scripts or assets.
 let units=0,heads=0;
 for(const cell of scope.rows){
  if(typeof cell!=='string')continue;
  if((units+=cell.length)>maxScratchUnits||cell.trimStart().startsWith('*')&&++heads>maxCharts)
   fail('BOUNDS','Scratch chart text or difficulty count exceeds its bounds.');
 }
 try{return parseProject(source);}
 catch{fail('INVALID','Re:LASER chart data could not be read.');}
}

export function inspectNodenoteDiscovery({source:bytes,revision}={}){
 requireRevision(revision);
 if(!(bytes instanceof Uint8Array)||!bytes.byteLength||typeof SharedArrayBuffer==='function'&&bytes.buffer instanceof SharedArrayBuffer)fail('INVALID','Expected original NDNT bytes.');
 if(bytes.byteLength>nodenoteMapMaxBytes)fail('BOUNDS','NDNT source exceeds its bounds.');
 let raw;
 try{raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
 catch{fail('INVALID','NDNT JSON could not be read.');}
 if(Array.isArray(raw?.difficulties)&&raw.difficulties.length>maxChoices)
  fail('BOUNDS','Too many difficulties for one NODENOTE Map.');
 // Apply the existing approved parser to the exact source first. Its return
 // value intentionally contains only timeline metadata, so keep reading
 // choices from this same immutable input (not a separately supplied list).
 let inspection;
 try{inspection=inspectNodenoteChart(bytes);}
 catch{fail('INVALID','NODENOTE chart data could not be read.');}
 const display=collector(),note=entry=>entry.tags?.some(tag=>tag.name==='notes')??false;
 const difficulties=[];
 for(const [ordinal,choice] of raw.difficulties.entries()){
  if(!choice.nodes.some(note)&&!choice.links.some(note))continue;
  // NODENOTE difficulties carry no chartDigest: their nodes are timeline
  // entries in a different shape, not canonical note rows. The Pages client
  // treats a missing digest as "do not merge", so these rows keep the
  // current unmerged behaviour instead of merging on a wrong key.
  difficulties.push({ordinal,name:display(choice.name),level:display(choice.level)});
 }
 const maps=difficulties.length?[{mapId:'ndnt:0',position:0,sourceRow:null,title:display(raw.metadata.title),difficulties}]:[];
 return {inspection,maps};
}

// Convenience pure entry point: Scratch *JSON* (already decoded), canonical
// Ne parser result, or original .ndnt Uint8Array. It does not open Archives,
// unwrap chart/audio bundles, download project JSON, or call the Scratch VM.
export function parseMapDiscovery(options={}){
 if(!record(options))fail('INVALID','Expected Map discovery inputs.');
 const {format,source,revision}=options;
 if(!supportsMapDiscovery(format))return [];
 requireRevision(revision);
 if(format==='ndnt')return inspectNodenoteDiscovery({source,revision}).maps;
 if(MAP_DISCOVERY_FORMATS[format]==='scratch-json'){
  const parsed=checkedScratch(source);
  return parsed?projectMapDiscovery({format,parsed,revision}):[];
 }
 return projectMapDiscovery({format,parsed:source,revision});
}
