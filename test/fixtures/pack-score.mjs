// Tiny synthetic ZIP32 Pack generator for score provenance tests only.
import {crc32} from '../../catalog/format/beatmap-archive.mjs';
export function fixturePack(nativeMapBytes,embeddedTitle){
 const rows=[['package.json',Buffer.from(JSON.stringify({kind:'rustlaser-package',version:1,title:embeddedTitle,maps:['shared.rlmap']}))],
  ['shared.rlmap',Buffer.from(nativeMapBytes)]],local=[],directory=[];let offset=0,toc=0;
 for(const [key,data] of rows){
  const name=Buffer.from(key),a=Buffer.alloc(30),b=Buffer.alloc(46),checksum=crc32(data);
  a.writeUInt32LE(0x04034b50);a.writeUInt16LE(20,4);a.writeUInt32LE(checksum,14);
  a.writeUInt32LE(data.length,18);a.writeUInt32LE(data.length,22);a.writeUInt16LE(name.length,26);
  b.writeUInt32LE(0x02014b50);b.writeUInt16LE(20,4);b.writeUInt16LE(20,6);b.writeUInt32LE(checksum,16);
  b.writeUInt32LE(data.length,20);b.writeUInt32LE(data.length,24);b.writeUInt16LE(name.length,28);b.writeUInt32LE(offset,42);
  local.push(a,name,data);directory.push(b,name);offset+=a.length+name.length+data.length;toc+=b.length+name.length;
 }
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(rows.length,8);end.writeUInt16LE(rows.length,10);
 end.writeUInt32LE(toc,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,...directory,end]);
}
