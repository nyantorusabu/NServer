// Deterministic note-layout fingerprint (FNV-1a x2, 16 lowercase hex chars).
// This is a verbatim port of the Ne:Laser client's `noteLayoutHash`
// (NLaser web/play-records.mjs). The definition is shared on purpose: the
// Pages client keys its store-search dedup on this exact value, so any
// difference here breaks the dedup silently. Do not "improve" it here —
// change it only together with the client, and only with a version bump.
//
// It covers only playable note geometry and links (beat/lane/width/height/
// link targets), never BPM, offset, speed, camera, colour or guide events,
// or metadata. Order of rows and note ids do not matter: links are mapped
// to note positions. Returns null when the chart has no notes array.
export function noteLayoutDigest(chart){
 if(!Array.isArray(chart?.notes))return null;
 const round=v=>Math.round(Number(v)*1e6)/1e6;
 const positionKey=n=>`${round(n.beat)}|${round(n.lane)}|${round(n.width??1)}|${round(n.height??0)}`;
 const idToPosition=new Map();
 for(const note of chart.notes)if(Number.isFinite(Number(note?.id)))idToPosition.set(Number(note.id),positionKey(note));
 const layout=chart.notes.map(note=>({
  beat:round(note.beat),lane:round(note.lane),width:round(note.width??1),height:round(note.height??0),
  links:Array.isArray(note.links)?note.links.map(id=>idToPosition.get(Number(id))).filter(Boolean).sort():[],
 })).sort((a,b)=>a.beat-b.beat||a.lane-b.lane||a.width-b.width||a.height-b.height||
  (a.links[0]??'').localeCompare(b.links[0]??'')||a.links.length-b.links.length);
 const input=JSON.stringify(layout);
 let a=2166136261,b=33554467;
 for(let i=0;i<input.length;i++){
  const c=input.charCodeAt(i);
  a=Math.imul(a^c,16777619);b=Math.imul(b^c,2246822519);
 }
 return (a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0');
}
