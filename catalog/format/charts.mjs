import {readNativeMap} from './native-map.mjs';

const MAX_FILE = 64 * 1024 * 1024;
const MAX_ROWS = 250_000;

const MAX_MANIFEST = 16 * 1024 * 1024;
const decoder = new TextDecoder();
const safeAudioName = name => typeof name==='string' && /^[0-9a-f]{32}\.(wav|mp3)$/i.test(name);
const safeGlyphName = name => typeof name==='string' && /^[0-9a-f]{32}\.png$/.test(name);
const scratchDirectory = new WeakMap();
const knownMember = /^(?:project\.json|sprite\.json|rustlaser\.json|mod-[0-9]{1,3}\.(?:sprite3|ts)|[0-9a-f]{32}\.(?:wav|mp3|png|svg|jpe?g|gif|bmp))$/i;

export async function projectText(file) {
  if (file.size > MAX_FILE) throw Error('ファイルが 64 MB を超えています。');
  const suffix=file.name.toLowerCase();
  const archive=suffix.endsWith('.sb3')?'SB3':suffix.endsWith('.sprite3')?'Sprite3':null;
  if (!archive) return file.text();
  const manifest=archive==='SB3'?'project.json':'sprite.json';
  const entry=await readScratchMember(file,manifest,MAX_MANIFEST,archive);
  if (!entry) throw Error(archive+' に対応する '+manifest+' が見つかりません。');
  return entry.text();
}

// Store directory metadata on the Blob, not on a global file name or a member ID.
async function indexScratchZip(file,archive) {
  if(file.size < 22 || file.size > MAX_FILE)throw Error(archive+' を読み込めません。');
  const tailStart=Math.max(0,file.size-65557);
  const tail=new DataView(await file.slice(tailStart).arrayBuffer());
  let end=tail.byteLength-22;
  while(end>=0 && (tail.getUint32(end,true)!==0x06054b50 ||
    end+22+tail.getUint16(end+20,true)!==tail.byteLength))end--;
  if(end<0)throw Error(archive+' の目次が見つかりません。');
  const count=tail.getUint16(end+10,true), dirLen=tail.getUint32(end+12,true), dirStart=tail.getUint32(end+16,true);
  if(tail.getUint16(end+4,true)||tail.getUint16(end+6,true)||tail.getUint16(end+8,true)!==count||
    dirStart+dirLen!==tailStart+end || dirLen>MAX_MANIFEST)throw Error(archive+' の目次が不正です。');
  const d=new DataView(await file.slice(dirStart,dirStart+dirLen).arrayBuffer());
  const members=new Map();
  for(let i=0,p=0;i<count;i++){
    if(p+46>d.byteLength||d.getUint32(p,true)!==0x02014b50)throw Error(archive+' の目次が不正です。');
    const nameLen=d.getUint16(p+28,true), next=p+46+nameLen+d.getUint16(p+30,true)+d.getUint16(p+32,true);
    if(next>d.byteLength)throw Error(archive+' の目次が不正です。');
    // A known entry name is at most 37 bytes. Do not decode arbitrary long paths.
    if(nameLen<=37){
      const name=decoder.decode(new Uint8Array(d.buffer,p+46,nameLen));
      if(knownMember.test(name))members.set(name,members.has(name)?null:{
        len:d.getUint32(p+20,true),raw:d.getUint32(p+24,true),local:d.getUint32(p+42,true),
        method:d.getUint16(p+10,true),flags:d.getUint16(p+8,true),
      });
    }
    p=next;
  }
  return {dirStart,members,count};
}

// Only the requested member is extracted, and never before its bounds checks pass.
async function readScratchMember(file,name,limit,archive,packedLimit=MAX_FILE) {
  let index=scratchDirectory.get(file);
  if(!index){index=indexScratchZip(file,archive);scratchDirectory.set(file,index);}
  const {dirStart,members}=await index;
  const member=members.get(name);
  if(member===null)throw Error(archive+' に同名のファイルが複数あります。');
  if(!member)return null;
  const {len,raw,local,method,flags}=member;
  const invalid=()=>Error(archive+' の '+name+' が不正です。');
  if(raw>limit || len>packedLimit || local+30>dirStart || (flags&1) || (method!==0&&method!==8))throw invalid();
  const header=new DataView(await file.slice(local,local+30).arrayBuffer());
  if(header.getUint32(0,true)!==0x04034b50 || header.getUint16(8,true)!==method || header.getUint16(6,true)!==flags)throw invalid();
  const nameLen=header.getUint16(26,true);
  const start=local+30+nameLen+header.getUint16(28,true);
  if(start+len>dirStart || nameLen!==name.length ||
    await file.slice(local+30,local+30+nameLen).text()!==name)throw invalid();
  const data=file.slice(start,start+len);
  if(method===0){if(len!==raw)throw invalid();return data;}
  const reader=data.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  let size=0;
  const chunks=[];
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>raw){await reader.cancel();throw invalid();}
    chunks.push(value);
  }
  if(size!==raw)throw invalid();
  return new Blob(chunks);
}

export async function readNativeModMember(file,name){
  if(typeof name!=='string'||!/^mod-[0-9]{1,3}\.(?:sprite3|ts)$/.test(name))return null;
  return readScratchMember(file,name,MAX_MANIFEST,'RLMAP Mod');
}

export async function readScratchExportMember(file,name,limit){
  if(typeof name!=='string'||!/^(?:project\.json|[0-9a-f]{32}\.(?:png|svg))$/.test(name))return null;
  return readScratchMember(file,name,Math.min(limit,MAX_MANIFEST),'Scratch template');
}

// These members are preserved as inert bytes for export, not drawn or run.
export async function readScratchSpriteAsset(file,name){
  if(typeof name!=='string'||!/^[0-9a-f]{32}\.(?:wav|mp3|png|svg|jpe?g|gif|bmp)$/i.test(name))return null;
  return readScratchMember(file,name,8*1024*1024,'Sprite3');
}

export async function readScratchGlyph(file,name){
  if(!safeGlyphName(name))return null;
  return readScratchMember(file,name,32*1024,'SB3',64*1024);
}

export async function readScratchAudio(file,name){
  if(!safeAudioName(name))return null;
  const entry=await readScratchMember(file,name,MAX_FILE,'SB3');
  if(!entry?.size)return null;
  return entry.slice(0,entry.size,name.toLowerCase().endsWith('.wav')?'audio/wav':'audio/mpeg');
}

export function scratchChartRows(project) {
  const stage=project?.targets?.find(x=>x?.isStage);
  const main=project?.targets?.find(x=>x?.name==='main');
  const modern=Object.values(stage?.lists??{}).find(x=>Array.isArray(x)&&x[0]==='譜面データ/charts');
  const list=modern??Object.values(main?.lists??{}).find(x=>Array.isArray(x)&&x[0]==='songsdata');
  const rows=list?.[1];
  if(!Array.isArray(rows))throw Error('Re:LASERのMapリストがありません。');
  if(rows.length>MAX_ROWS)throw Error('Mapの行数の上限を超えています。');
  return {rows,main,schema:modern?'stage/譜面データ/charts':'main/songsdata'};
}

export function parseProject(project,{preserveModReferences=true,includeEmpty=false}={}) {
  const {rows,main,schema}=scratchChartRows(project);
  const mods=project.targets.map(x=>x?.name).filter(n=>typeof n==='string' && /^MOD-/i.test(n));
  const variables=Object.values(main?.variables??{});
  const legacy=variables.some(x=>Array.isArray(x)&&x[0]==='Editor-TIM');
  const value=variables.find(x=>Array.isArray(x)&&x[0]==='%version')?.[1];
  const numericVersion=typeof value==='string'||typeof value==='number'?String(value).trim():'';
  const version=/^\d{1,3}(?:\.\d{1,3}){1,2}$/.test(numericVersion)?numericVersion:null;
  const eventWarnings={total:0,examples:[]};
  const charts=parseRows(rows,{legacy,preserveModReferences,includeEmpty,eventWarnings});
  const music=project.targets.find(x=>x?.name==='MUSIC');
  const sounds=music ? music.sounds : main?.sounds;
  const soundIndex=new Map(),declaredSounds=new Set();
  if(Array.isArray(sounds)){
    for(const sound of sounds){
      if(typeof sound?.name!=='string')continue;
      declaredSounds.add(sound.name);
      if(safeAudioName(sound.md5ext))soundIndex.set(sound.name,sound.md5ext);
    }
  }
  const embeddedAudio=Object.create(null),invalidAudio=new Set();
  for(const chart of charts){
    const row=rows[chart.songRow].trim();
    const name=row.slice(1,row.indexOf('/'));
    const member=soundIndex.get(name);
    if(member)embeddedAudio[chart.songRow]=member;
    else if(declaredSounds.has(name))invalidAudio.add(chart.songRow);
  }
  return {charts,mods,embeddedAudio,invalidAudio:[...invalidAudio],scratchSource:{
    schema,version,legacyHeightScale:legacy?2:1,soundTarget:music?'MUSIC':'main',eventWarnings
  }};
}

// RustLaser's own data-only .rlmap v1. This is not an upstream Re:LASER format.
export async function readRustLaserMap(file) {
  if (typeof file?.name!=='string'||!file.name.toLowerCase().endsWith('.rlmap'))
    throw Error('拡張子 .rlmap のファイルを選んでください。');
  if (!file.size||file.size>MAX_FILE)throw Error('64 MB以下の空でない .rlmap を選んでください。');
  const magic=typeof file.slice==='function'?new Uint8Array(await file.slice(0,4).arrayBuffer()):new Uint8Array(0);
  if(magic.length===4&&magic[0]===0x50&&magic[1]===0x4b&&magic[2]===3&&magic[3]===4)
    return readNativeMap(file,(archive,name,limit)=>readScratchMember(archive,name,limit,'RLMAP'),async archive=>{
      const {members,count}=await scratchDirectory.get(archive);
      if(count!==members.size||[...members.values()].some(member=>member===null))throw Error('.rlmapのファイル一覧が不正です。');
      return [...members.keys()];
    });
  if (file.size>MAX_MANIFEST)
    throw Error('16 MB以下の空でない .rlmap を選んでください。');
  let data;
  try {
    const json=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
    data=JSON.parse(json);
  } catch {throw Error('.rlmap をUTF-8のJSONとして読み込めません。');}
  if(data?.kind!=='rustlaser-map'||data.version!==1||!Array.isArray(data.project?.targets))
    throw Error('対応する .rlmap v1 ではありません。');
  const {charts,scratchSource}=parseProject(data.project,{includeEmpty:true});
  if(!charts.length)throw Error('対応する4キーMapがありません。');
  const title=(typeof data.title==='string'?data.title:file.name.slice(0,-6))
    .replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,180).replace(/[\uD800-\uDBFF]$/u,'')
    ||charts[0].title;
  // Local JSON has no archive members. Do not imply audio, costume or Mod support.
  return {title,charts,mods:[],embeddedAudio:Object.create(null),scratchSource};
}

function finite(x) { return (typeof x==='string'&&x.trim()!==''||typeof x==='number')&&Number.isFinite(Number(x)); }
const boundedBeat=x=>finite(x)&&Math.abs(Number(x))<=10000;
const normalizedWord=x=>typeof x==='string'?x.trim().toLowerCase():'';
const timeRange=(start,duration)=>boundedBeat(start)&&finite(duration)&&Number(duration)>=0&&
  Number(duration)<=1e6&&Number.isFinite(Number(start)+Number(duration));
export function validCameraRow(row){
  if(!Array.isArray(row)||!timeRange(row[0],row[1]))return false;
  const mode=normalizedWord(row[2]),explicit=mode==='res'||mode==='abs';
  const values=row.slice(explicit?3:2);
  // Modern 2.17 retains full and shortened res offsets; bare res is valid.
  return values.length<=6&&(explicit||finite(values[0]))&&values.every(n=>explicit&&typeof n==='string'&&!n.trim()||finite(n)&&Math.abs(Number(n))<=1e100);
}
export function validColorRow(row){
  if(!Array.isArray(row)||!timeRange(row[0],row[1])||row.length<3||row.length>5)return false;
  return row.slice(2).every(v=>['null','clear','res'].includes(normalizedWord(v))||
    finite(v)&&Number(v)>=0&&Number(v)<=0xffffffff);
}
function eventIssue(report,row,kind,reason){
  if(!report)return;
  report.total++;
  if(report.examples.length<8)report.examples.push({row:row+1,kind,reason});
}
function originalLabel(op,displayKey,sortKey){
  const raw=op.slice(1),label=raw.split(':').at(-1);
  // Keep presentation unchanged. The original sort compares the raw list
  // cell (including color/decoration directives), not the rendered label.
  return raw===label?{[displayKey]:label}:{[displayKey]:label,[sortKey]:raw};
}
export function parseRows(rows,{legacy=false,preserveModReferences=true,includeEmpty=false,eventWarnings=null}={}) {
  const heightScale=legacy?2:1;
  if(rows.length>MAX_ROWS)throw Error('Mapの行数の上限を超えています。');
  let song=null,chart=null,head=0,guideLinks=0;
  const charts=[];
  for(let i=0;i<rows.length;i++){
    if(typeof rows[i]!=='string'||rows[i].length>4096)continue;
    const parts=rows[i].trim().split('/'), [op,a,b,c]=parts;
    if(op.startsWith('#')){
      song=finite(a)&&+a>0&&+a<=1000&&finite(b)&&Math.abs(+b)<=120000?{...originalLabel(op,'title','sortTitle'), bpm:+a, offset:+b, songRow:i}:null;
      chart=null;
    } else if(op.startsWith('*') && song) {
      chart={...song, ...originalLabel(op,'difficulty','sortDifficulty'), level:a??'', notes:[], tempo:[], speed:[], colors:[], camera:[], guides:[], edges:[], missingLinks:0};
      charts.push(chart); head=i; guideLinks=0;
    } else if(chart){
      const kind=normalizedWord(op);
      if(!kind)continue;
      if(kind==='mod'){
        // Original main x} → b; retains the ID separately from notes.
        // Keep it as data; loading a chart does not execute a Scratch Mod.
        if(a?.trim()&&a.length<=512){
          if(preserveModReferences){
            chart.modReferences??=[];
            if(chart.modReferences.length>=128)throw Error('譜面のMod参照数が上限を超えています。');
            chart.modReferences.push(a.trim());
          }
        }else eventIssue(eventWarnings,i,kind,'invalid');
        continue;
      }
      if(kind==='line'){
        // Keep one-based guide ordinals even if a guide point is malformed.
        const links=parts[4];
        if(links&&normalizedWord(links)!=='null')guideLinks+=links.split(',').length;
        if(guideLinks>MAX_ROWS)throw Error('ガイド線のリンク数が上限を超えています。');
        chart.guides.push(parts.slice(1));
        if(![a,b,c].every(boundedBeat))eventIssue(eventWarnings,i,kind,'invalid');
        continue;
      }
      if(kind==='cam'||kind==='col'){
        const cells=parts.slice(1),accept=kind==='cam'?validCameraRow:validColorRow;
        if(accept(cells))chart[kind==='cam'?'camera':'colors'].push(cells);
        else eventIssue(eventWarnings,i,kind,'invalid');
        continue;
      }
      if(kind==='bpm'||kind==='spd'){
        if(!boundedBeat(a)||!finite(b)||kind==='bpm'&&(+b<=0||+b>1000)){
          eventIssue(eventWarnings,i,kind,'invalid');continue;
        }
        // MS2Z integrates the full signed speed, including authored jump rates.
        if(kind==='spd'&&Math.abs(+b)>1e100)throw Error('Mapの速度値が対応範囲を超えています。');
        chart[kind==='spd'?'speed':'tempo'].push([+a,+b]);
        continue;
      }
      if(!finite(op)){
        eventIssue(eventWarnings,i,'unknown','unsupported');
        continue;
      }
      if(boundedBeat(op)&&boundedBeat(a)&&finite(b)&&finite(c)&&Math.abs(+a)<=1e6&&+c>0&&+c<=1e6&&Math.abs(+b*heightScale)<=1e6){
        chart.notes.push({beat:+op,lane:+a,height:+b*heightScale,width:+c,id:i-head,links:(parts[4]??'').toLowerCase()==='null'?[]:parts.slice(4).filter(finite).map(Number)});
      }
    }
  }
  for(const chart of charts){
    const map=new Map(chart.notes.map((n,i)=>[n.id,i]));
    chart.notes.forEach((n,i)=>{
      for(const id of n.links){
        const to=map.get(id);
        if(to===undefined){chart.missingLinks++;continue}
        chart.edges.push([i,to]);
      }
    });
  }
  return includeEmpty?charts:charts.filter(c=>c.notes.length);
}

// One menu entry per authored song header, in original order.
export function groupSongs(charts){
  const groups=new Map();
  for(const chart of charts){
    const key=chart.songRow??JSON.stringify([chart.title,chart.bpm,chart.offset]);
    if(!groups.has(key))groups.set(key,{title:chart.title,sortTitle:chart.sortTitle??chart.title,charts:[]});
    groups.get(key).charts.push(chart);
  }
  return [...groups.values()];
}

export function demo(){
  const rows=['#Prism Circuit/132/0','*PLAY/04'];
  const phrase=[[1,1],[2,2],[3,3],[3.5,4],[5,4],[6,3],[7,2],[7.5,1]];
  for(let bar=0;bar<7;bar++){
    const start=bar*8+4;
    if(bar===2||bar===5){
      const id=rows.length;
      rows.push(`${start}/1/0/1/${id}`,`${start+1}/2/20/1.4/${id+1}`,`${start+2}/3/35/1.4/${id+2}`,`${start+3}/4/5/1/null`);
      rows.push(`${start+5}/2/0/1/null`,`${start+6}/3/0/1/null`);
    } else for(const [t,k] of phrase)rows.push(`${start+t}/${k}/0/1/null`);
  }
  return parseRows(rows)[0];
}
