// Deterministic byte delta, no archive code execution or dependency on renderer state.
// Stores a parent prefix and suffix and one middle insert. Offset fields are uint32.
const magic=Buffer.from('NHD1');
export function makeDelta(previous,next){
 if(![previous.length,next.length].every(n=>n>0&&n<=0xffffffff))throw Error('Invalid revision size');
 const n=Math.min(previous.length,next.length);
 let start=0,end=0;
 while(start<n&&previous[start]===next[start])start++;
 while(end<n-start&&previous[previous.length-1-end]===next[next.length-1-end])end++;
 const header=Buffer.alloc(16);magic.copy(header);header.writeUInt32LE(start,4);header.writeUInt32LE(end,8);header.writeUInt32LE(next.length,12);
 return Buffer.concat([header,next.subarray(start,next.length-end)]);
}
export function restoreDelta(previous,bytes,expected){
 const d=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.length);
 if(d.length<16||!d.subarray(0,4).equals(magic))throw Error('Invalid revision delta');
 const a=d.readUInt32LE(4),b=d.readUInt32LE(8),size=d.readUInt32LE(12);
 if(size!==expected||a+b>previous.length||a+b+d.length-16!==size)throw Error('Invalid revision delta bounds');
 return Buffer.concat([previous.subarray(0,a),d.subarray(16),previous.subarray(previous.length-b)],size);
}
