import {previewNodenoteData,nodenoteClock} from './nodenote-data-preview.mjs';

// An explicit conversion to Ne:Laser timing, not a NODENOTE VM.
// Decorative data and renderer events stay in the downloadable original .ndnt.
export function ndntCharts(input,title){
 const data=previewNodenoteData(input);
 const clock=nodenoteClock(input.bpmCurve,input.chartOffsetMs),offset=clock(0);
 const bpm=60/(clock(1e-3)-offset);
 if(!Number.isFinite(bpm)||bpm<20||bpm>999||Math.abs(offset)>2*3600*1000||
    data.difficulties.length>128)throw Error('Unsupported NODENOTE timing');
 const authored=input.metadata.title;
 const safeTitle=typeof title==='string'&&title.trim()?title.trim().slice(0,160):
  typeof authored==='string'&&authored.trim()?authored.trim().slice(0,160):'NODENOTE';
 let total=0;
 const charts=[];
 for(const d of data.difficulties){
  if(!d.taps.length&&!d.holds.length)continue;
  const points=new Map(),edges=[],heads=new Set(),tails=new Set();
  const touch=p=>{
   if(!Number.isFinite(p.ms)||p.ms<-30_000||p.ms>2*3600*1000||p.lane<.5||p.lane>4.5)throw Error('Unsupported NODENOTE note position');
   if(!points.has(p.id))points.set(p.id,p);
  };
  d.taps.forEach(touch);
  for(const hold of d.holds){
   touch(hold.from);touch(hold.to);
   if(hold.kind==='same-beat'){continue;} // simultaneous endcaps become two taps
   if(hold.to.ms<=hold.from.ms||heads.has(hold.from.id)||tails.has(hold.to.id))throw Error('Unsupported branching hold');
   heads.add(hold.from.id);tails.add(hold.to.id);edges.push([hold.from.id,hold.to.id]);
  }
  if((total+=points.size)>250_000)throw Error('Too many notes');
  const ordered=Array.from(points.values()).sort((a,b)=>a.ms-b.ms||a.id-b.id),byId=new Map();
  const notes=ordered.map((p,index)=>{
   byId.set(p.id,index);
   return {beat:(p.ms-offset)*bpm/60_000,lane:p.lane,width:1.5,height:0,id:index,links:[]};
  });
  const graph=edges.map(([a,b])=>{
   const from=byId.get(a),to=byId.get(b);notes[from].links.push(to);return [from,to];
  });
  const name=String(d.name).trim().slice(0,160),level=typeof d.level==='number'&&Number.isFinite(d.level)||typeof d.level==='string'?String(d.level).slice(0,16):'—';
  if(!name||charts.some(c=>c.difficulty===name))throw Error('Invalid difficulty label');
  charts.push({title:safeTitle,sortTitle:safeTitle,author:typeof d.author==='string'?d.author.slice(0,160):'',difficulty:name,sortDifficulty:name,level,
   songRow:0,bpm,offset,tempo:[],speed:[],camera:[],colors:[],guides:[],modReferences:[],notes,edges:graph,missingLinks:0});
 }
 if(!charts.length)throw Error('There are no convertible notes');
 return {charts,beatZeroMs:offset,lastEventMs:Math.max(0,...data.difficulties.map(d=>d.endMs)),title:safeTitle};
}
