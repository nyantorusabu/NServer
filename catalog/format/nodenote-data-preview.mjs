// Offline interchange prototype. Does not acquire media or invoke the game.
const EPS=1e-6;
const CENTERS=[-1.5,-.5,.5,1.5];
const WORK_LIMIT=250_000;
const finite=(v,message)=>{if(!Number.isFinite(v))throw Error(message);return v;};
const need=(ok,message)=>{if(!ok)throw Error(message);};
const endBeat=v=>v==='-Infinity'?-Infinity:v==='Infinity'?Infinity:finite(v,'Invalid segment boundary');
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);

export function nodenoteLaneMask(x0,x1=x0){
 const low=Math.min(x0,x1),high=Math.max(x0,x1);
 return CENTERS.reduce((mask,c,k)=>mask|((high>=c-.75-EPS&&low<=c+.75+EPS)?1<<k:0),0);
}

// Integrate seconds per beat, not BPM. LINEAR slopes are defined in beat space.
export function nodenoteClock(curve,offsetMs){
 finite(offsetMs,'Invalid chart offset');
 need(Array.isArray(curve)&&curve.length>0&&curve.length<=4096,'Invalid BPM segments');
 const segments=curve.map((row,i)=>{
  need(record(row),'Invalid BPM segment');
  const a=endBeat(row.startBeat),b=endBeat(row.endBeat),u=finite(row.startBpm,'Invalid BPM'),v=finite(row.endBpm,'Invalid BPM');
  need(a<b&&u>0&&v>0,'Invalid BPM segment');
  need(i===0||endBeat(curve[i-1].endBeat)===a,'Discontinuous BPM segments');
  need(row.interpolation==='STEP'||row.interpolation==='LINEAR','Unsupported BPM interpolation');
  const linear=row.interpolation==='LINEAR'&&v!==u;
  need(!linear||Number.isFinite(a)&&Number.isFinite(b),'Unbounded linear BPM segment');
  return {a,b,u,v,slope:linear?(v-u)/(b-a):0};
 });
 need(segments[0].a<=0&&segments.at(-1).b>=0,'BPM curve excludes beat zero');
 const elapsed=(s,lo,hi)=>{
  const db=hi-lo;
  if(!db)return 0;
  if(!s.slope)return db*60/s.u;
  const base=s.u+s.slope*(lo-s.a);
  return 60*Math.log1p(s.slope*db/base)/s.slope;
 };
 const first=segments[0],last=segments.at(-1);
 const indexAt=beat=>{
  let lo=0,hi=segments.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(segments[mid].b<=beat)lo=mid+1;else hi=mid;}
  return Math.min(lo,segments.length-1);
 };
 const middle=indexAt(0);
 const anchors=segments.map(()=>null);
 anchors[middle]={beat:0,seconds:0};
 const fromAnchor=(i,beat)=>{
  const {beat:at,seconds}=anchors[i],s=segments[i];
  return seconds+(beat<at?-elapsed(s,beat,at):elapsed(s,at,beat));
 };
 for(let i=middle+1;i<segments.length;i++){
  const beat=segments[i].a;anchors[i]={beat,seconds:fromAnchor(i-1,beat)};
 }
 for(let i=middle-1;i>=0;i--){
  const beat=segments[i].b;anchors[i]={beat,seconds:fromAnchor(i+1,beat)};
 }
 return beat=>{
  finite(beat,'Invalid beat');
  const seconds=beat<first.a?fromAnchor(0,first.a)+(beat-first.a)*60/first.u
   :beat>=last.b?fromAnchor(segments.length-1,last.b)+(beat-last.b)*60/last.v
   :fromAnchor(indexAt(beat),beat);
  return finite(seconds*1000+offsetMs,'Unrepresentable chart time');
 };

}

function tags(row){
 const result=row.tags??[];
 need(Array.isArray(result)&&result.length<=64&&result.every(tag=>record(tag)&&typeof tag.name==='string'),
  'Invalid tags');
 return result;
}
const isNote=ts=>ts.some(t=>t.name==='notes');
const asPoint=(node,clock)=>({id:node.id,beat:node.beat,x:node.x,lane:node.x+2.5,ms:clock(node.beat)});
const list=(a,name)=>{need(Array.isArray(a)&&a.length<=WORK_LIMIT,'Invalid '+name);return a;};

export function previewNodenoteData(chart){
 need(record(chart)&&chart.formatVersion===1&&chart.metadata?.format==='nodenote_chart','Unsupported .ndnt version');
 const clock=nodenoteClock(chart.bpmCurve,chart.chartOffsetMs),unknownTags=new Set(),names=new Set();
 let objects=0;
 const difficulties=list(chart.difficulties,'difficulties').map(d=>{
  need(record(d)&&typeof d.name==='string'&&d.name.trim()&&!names.has(d.name),'Invalid difficulty name');
  names.add(d.name);
  const nodes=list(d.nodes,'nodes'),links=list(d.links,'links');
  objects+=nodes.length+links.length;
  need(objects<=WORK_LIMIT,'Chart exceeds preview object limit');
  const points=new Map(),metadata=new Map(),connected=new Set(),ids=new Set();
  const collect=ts=>ts.filter(t=>t.name!=='notes').forEach(t=>unknownTags.add(t.name));
  let end=-Infinity;
  for(const node of nodes){
   need(record(node)&&Number.isSafeInteger(node.id)&&!points.has(node.id),'Invalid or duplicate node ID');
   need(Number.isFinite(node.x)&&Math.abs(node.x)<=2,'Node outside playfield');
   const ts=tags(node),p=asPoint(node,clock);collect(ts);
   points.set(node.id,p);metadata.set(node.id,ts);end=Math.max(end,p.ms);
  }
  const taps=[],holds=[],lines=[],dots=[];
  for(const link of links){
   need(record(link)&&Number.isSafeInteger(link.id)&&!ids.has(link.id),'Invalid or duplicate link ID');
   ids.add(link.id);
   let from=points.get(link.from),to=points.get(link.to);
   need(from&&to&&from!==to,'Link has an invalid endpoint');
   connected.add(from.id);connected.add(to.id);
   if(from.beat>to.beat)[from,to]=[to,from];
   const ts=tags(link);collect(ts);
   if(isNote(ts)){
    const beats=to.beat-from.beat,span=Math.abs(from.x-to.x)>EPS;
    const same=beats<=EPS;
    holds.push({id:link.id,from,to,kind:same?'same-beat':span?'diagonal':'vertical',
     lenient:span||beats<=.25+EPS});
   }else if(!ts.length)lines.push({id:link.id,from,to});
  }
  for(const p of points.values()){
   const ts=metadata.get(p.id);
   if(isNote(ts))taps.push({...p,laneMask:nodenoteLaneMask(p.x)});
   else if(!ts.length&&!connected.has(p.id))dots.push(p);
  }
  taps.sort((a,b)=>a.ms-b.ms);holds.sort((a,b)=>a.from.ms-b.from.ms);
  return {name:d.name,author:d.author,level:d.level,endMs:points.size?end:clock(0),taps,holds,lines,dots};
 });
 return {sourceId:chart.metadata.chartId,beatZeroMs:clock(0),difficulties,unknownTags:[...unknownTags].sort()};
}
