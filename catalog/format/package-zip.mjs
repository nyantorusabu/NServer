// A strictly flat archive reader for user-supplied Packages, independent from Scratch member names.
import {crc32} from './beatmap-archive.mjs';

export const packageByteLimit=64*1024*1024;
const directoryLimit=1024*1024,filesLimit=256;
const archives=new WeakMap(),scopedBounds=new WeakMap();
// Hub transport uses the uploader's effective NUS allowance for the compressed file,
// and the existing 128-map package contract times the per-Map bound for decoded entries.
export function bindHubPackageBounds(file,compressed,expanded){scopedBounds.set(file,{compressed,expanded});}
const invalid=message=>Error('Package ZIP: '+message);
const need=(valid,message)=>{if(!valid)throw invalid(message);};
function decodeName(raw,utf8){
 try{return new TextDecoder('utf-8',{fatal:true}).decode(raw);}
 catch{
  if(utf8)throw invalid('UTF-8のファイル名が不正です。');
  try{return new TextDecoder('shift_jis',{fatal:true}).decode(raw);}
  catch{throw invalid('ファイル名を読み込めません。');}
 }
}
export function safePackageEntry(name){
 return typeof name==='string'&&name.length>0&&name.length<=255&&name===name.trim()&&
  !/[\\/:\u0000-\u001f\u007f]/.test(name)&&name!=='.'&&name!=='..'&&!name.endsWith('.');
}
const sameBytes=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);

async function directory(file){
 need(file instanceof Blob&&file.size>=22&&file.size<=(scopedBounds.get(file)?.compressed??packageByteLimit),'ZIPのサイズが上限を超えています。');
 const tailStart=Math.max(0,file.size-65557),tail=new DataView(await file.slice(tailStart).arrayBuffer());
 let end=tail.byteLength-22;
 while(end>=0&&(tail.getUint32(end,true)!==0x06054b50||end+22+tail.getUint16(end+20,true)!==tail.byteLength))end--;
 need(end>=0,'目次がありません。');
 const count=tail.getUint16(end+10,true),length=tail.getUint32(end+12,true),offset=tail.getUint32(end+16,true);
 need(count>0&&count<=filesLimit&&tail.getUint16(end+4,true)===0&&tail.getUint16(end+6,true)===0&&
  tail.getUint16(end+8,true)===count&&length<=directoryLimit&&offset+length===tailStart+end,
 '分割ZIP、ZIP64、または目次が不正です。');
 const raw=await file.slice(offset,offset+length).arrayBuffer(),view=new DataView(raw),entries=new Map();
 let p=0,total=0;
 for(let i=0;i<count;i++){
  need(p+46<=length&&view.getUint32(p,true)===0x02014b50,'目次が不正です。');
  const nameLen=view.getUint16(p+28,true),extra=view.getUint16(p+30,true),comment=view.getUint16(p+32,true);
  const next=p+46+nameLen+extra+comment;
  need(nameLen>0&&nameLen<=1024&&next<=length&&view.getUint16(p+34,true)===0,'ファイル名または目次が不正です。');
  const flags=view.getUint16(p+8,true),method=view.getUint16(p+10,true),checksum=view.getUint32(p+16,true),
   packed=view.getUint32(p+20,true),size=view.getUint32(p+24,true),local=view.getUint32(p+42,true);
  // Permit only data descriptors, UTF-8, and DEFLATE compression-level bits. No encryption.
  need((flags&~(0x0808|(method===8?6:0)))===0&&(method===0||method===8)&&
   packed>0&&size>0&&(method!==0||packed===size)&&local<offset,'未対応の圧縮、空のファイル、または分割データです。');
  const mode=(view.getUint32(p+38,true)>>>16)&0xf000;
  need(mode===0||mode===0x8000,'ディレクトリやリンクは使用できません。');
  need((total+=size)<=(scopedBounds.get(file)?.expanded??packageByteLimit),'展開後のサイズが上限を超えています。');
  const bytes=new Uint8Array(raw,p+46,nameLen),rawName=decodeName(bytes,Boolean(flags&0x800));
  const name=rawName.normalize('NFC');
  need(safePackageEntry(name)&&!entries.has(name),'ファイル名が重複しているか、安全な名前ではありません。');
  entries.set(name,{name,rawName,bytes,flags,method,checksum,packed,size,local,offset});
  p=next;
 }
 need(p===length,'目次の件数が一致しません。');
 // Check all local header ranges before using any member, and disallow overlapping entries.
 const ranges=[];
 for(const item of entries.values()){
  const {local,packed,flags,method,bytes,checksum,size}=item;
  need(local+30+bytes.length<=offset,'ファイルの位置が不正です。');
  const h=await file.slice(local,local+30+bytes.length).arrayBuffer(),v=new DataView(h);
  need(v.getUint32(0,true)===0x04034b50&&v.getUint16(6,true)===flags&&v.getUint16(8,true)===method&&
   v.getUint16(26,true)===bytes.length&&sameBytes(new Uint8Array(h,30),bytes),'ファイルヘッダーが一致しません。');
  if(!(flags&8))need(v.getUint32(14,true)===checksum&&v.getUint32(18,true)===packed&&v.getUint32(22,true)===size,
   'ファイルのサイズが一致しません。');
  item.start=local+30+bytes.length+v.getUint16(28,true);
  let finish=item.start+packed;
  need(finish<=offset,'ファイルの圧縮データが不正です。');
  if(flags&8){
   const tail=new DataView(await file.slice(finish,Math.min(offset,finish+16)).arrayBuffer());
   const descriptor=tail.byteLength>=4&&tail.getUint32(0,true)===0x08074b50?4:0;
   need(tail.byteLength>=descriptor+12&&tail.getUint32(descriptor,true)===checksum&&
    tail.getUint32(descriptor+4,true)===packed&&tail.getUint32(descriptor+8,true)===size,'ファイルの終端が不正です。');
   finish+=descriptor+12;
  }
  ranges.push([local,finish]);
 }
 ranges.sort((a,b)=>a[0]-b[0]);
 need(ranges.every(([start],i)=>i===0||start>=ranges[i-1][1]),'ファイルの領域が重複しています。');
 return entries;
}

export function inspectPackageZip(file){
 if(!(file instanceof Blob))return Promise.reject(invalid('ZIPファイルがありません。'));
 let parsed=archives.get(file);
 if(!parsed){parsed=directory(file);archives.set(file,parsed);}
 return parsed;
}
export async function readPackageZipMember(file,name,{limit=packageByteLimit,signal}={}){
 signal?.throwIfAborted();
 const item=(await inspectPackageZip(file)).get(name);
 if(!item)return null;
 need(item.size<=limit,'ファイルサイズが上限を超えています。');
 const source=file.slice(item.start,item.start+item.packed);
 let result;
 if(item.method===0)result=new Uint8Array(await source.arrayBuffer());
 else{
  const reader=source.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  result=new Uint8Array(item.size);let pos=0;
  const abort=()=>{void reader.cancel().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try{
   signal?.throwIfAborted();
   for(;;){
    const {done,value}=await reader.read();signal?.throwIfAborted();if(done)break;
    if(pos+value.length>result.length){await reader.cancel();throw invalid('展開サイズが目次と一致しません。');}
    result.set(value,pos);pos+=value.length;
   }
   need(pos===result.length,'展開サイズが目次と一致しません。');
  }finally{signal?.removeEventListener('abort',abort);reader.releaseLock();}
 }
 signal?.throwIfAborted();
 need(crc32(result)===item.checksum,'ファイルが破損しています。');
 return new Blob([result]);
}
