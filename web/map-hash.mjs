// One canonical projection of a decoded Ne:013 difficulty for Ne:Server,
// the Hub catalog and ranking. Not a package/file ID, replay revision,
// authentication proof or client-supplied authority.
export const MAP_HASH_SCHEMA='ne013-playable-map-v1';
const MAX=250_000;
const real=(x,abs)=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=abs;
// Rust's marker sort uses total_cmp. JSON alone erases the sign of zero;
// retain that when we normalize, rather than merge different equal-beat order.
const number=x=>Object.is(x,-0)?'-0':x;
const total=(a,b)=>a===b?(Object.is(a,b)?0:Object.is(a,-0)?-1:1):a-b;
const list=(v,max=MAX)=>Array.isArray(v)&&v.length<=max;

export function canonicalMapContent(chart,{hasMods=false}={}){
 if(!chart||hasMods||chart.modReferences?.length||!real(chart.bpm,1000)||chart.bpm<=0||
    !real(chart.offset,120000)||!list(chart.notes)||!chart.notes.length||!list(chart.edges)||!list(chart.tempo))return null;
 const notes=[];
 for(const n of chart.notes){
  if(!n||!real(n.beat,10000)||!real(n.lane,1e6)||!real(n.height,1e6)||!real(n.width,1e6)||n.width<=0||!list(n.links))return null;
  // Source note/index ordering and reference presence are significant even
  // when multiple notes share a beat or an original link target was missing.
  notes.push([number(n.beat),number(n.lane),number(n.height),number(n.width),Boolean(n.links.length)]);
 }
 const edges=[];
 for(const e of chart.edges){
  if(!list(e,2)||e.length!==2||!e.every(i=>Number.isSafeInteger(i)&&i>=0&&i<notes.length))return null;
  edges.push([e[0],e[1]]);
 }
 // This is the same stable sort used by the tempo integral. Equal beats
 // keep source order; reordering markers at distinct beats is only syntax.
 const tempo=[];
 for(const row of chart.tempo){
  if(!list(row,2)||row.length!==2||!real(row[0],10000)||!real(row[1],1000)||row[1]<=0)return null;
  tempo.push([row[0],row[1]]);
 }
 tempo.sort((a,b)=>total(a[0],b[0]));
 // Presentation metadata, sound and rendering-only events remain bound to
 // the exact replay variant, not to the playable note/tempo identity.
 return [MAP_HASH_SCHEMA,number(chart.bpm),number(chart.offset),tempo.map(r=>r.map(number)),notes,edges];
}
export async function mapContentHash(chart,subtle=globalThis.crypto?.subtle,options){
 const canonical=canonicalMapContent(chart,options);
 if(!canonical)return null;
 if(!subtle)throw new Error('Map content hashing is unavailable');
 const hash=await subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical)));
 return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}
