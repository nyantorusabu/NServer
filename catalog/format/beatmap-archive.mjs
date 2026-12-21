// Stored ZIP32 (no compressor/runtime dependency), deterministic ordering and real CRC-32.
const encoder=new TextEncoder(),limit=64*1024*1024;
const table=Uint32Array.from({length:256},(_,i)=>{
 for(let bit=0;bit<8;bit++)i=(i>>>1)^((i&1)?0xedb88320:0);
 return i>>>0;
});
export function crc32(bytes){
 let value=0xffffffff;
 for(let i=0;i<bytes.byteLength;i++)value=(value>>>8)^table[(value^bytes[i])&255];
 return (value^0xffffffff)>>>0;
}
export const modEntryName=/^mod-[0-9]{1,3}\.(?:sprite3|ts)$/;
export const assetName=/^[0-9a-f]{32}\.(?:mp3|wav|png|svg)$/;
export function bytesOf(value){
 if(value instanceof Uint8Array)return Promise.resolve(value);
 if(value instanceof ArrayBuffer)return Promise.resolve(new Uint8Array(value));
 if(value instanceof Blob)return value.arrayBuffer().then(b=>new Uint8Array(b));
 throw Error('ファイルのデータがありません。');
}
export async function storedZip(entries,{type='application/zip',profile='scratch'}={}){
 const allowed=profile==='nodenote'?key=>['chart.ndnt','audio.m4a','bundle.json'].includes(key):profile==='scratch'?key=>/^(?:project\.json|rustlaser\.json)$/.test(key)||assetName.test(key)||modEntryName.test(key):()=>false;
 if(!Array.isArray(entries)||!entries.length||entries.length>4096)throw Error('書き出すファイル数が上限を超えました。');
 const local=[],directory=[],seen=new Set();
 let offset=0,dirLength=0;
 for(const [key,input] of entries){
  if(typeof key!=='string'||!allowed(key)||seen.has(key))
   throw Error('書き出すファイル名が不正です。');
  seen.add(key);
  const name=encoder.encode(key),size=input?.byteLength??input?.size;
  if(!Number.isSafeInteger(size)||size<=0||offset+dirLength+size+2*name.length+98>limit)
   throw Error('書き出しファイルが64 MBを超えています。');
  const data=await bytesOf(input),check=crc32(data),a=new Uint8Array(30),b=new Uint8Array(46);
  const h=new DataView(a.buffer),c=new DataView(b.buffer);
  h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(12,33,true);
  h.setUint32(14,check,true);h.setUint32(18,size,true);h.setUint32(22,size,true);h.setUint16(26,name.length,true);
  c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(14,33,true);
  c.setUint32(16,check,true);c.setUint32(20,size,true);c.setUint32(24,size,true);c.setUint16(28,name.length,true);
  c.setUint32(42,offset,true);
  local.push(a,name,data);directory.push(b,name);
  offset+=a.length+name.length+size;dirLength+=b.length+name.length;
 }
 const tail=new Uint8Array(22),end=new DataView(tail.buffer);
 end.setUint32(0,0x06054b50,true);end.setUint16(8,entries.length,true);end.setUint16(10,entries.length,true);
 end.setUint32(12,dirLength,true);end.setUint32(16,offset,true);
 return new Blob([...local,...directory,tail],{type});
}
