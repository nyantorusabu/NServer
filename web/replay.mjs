// Frame order and f64 time are part of this protocol. In particular, an
// empty frame changes the next link's half-frame window in the Rust judge.
export const REPLAY_VERSION=1;
export const REPLAY_JUDGE_VERSION='ne013-judge-v1';
export const MAX_REPLAY_FRAMES=250000;
const ranks=['F','C','B','A','S','SS','EX','AJ'];
const safe=(n,lo,hi)=>Number.isSafeInteger(n)&&n>=lo&&n<=hi;
const real=(n,lo,hi)=>Number.isFinite(n)&&n>=lo&&n<=hi;
const mask=n=>safe(n,0,15);
const time=n=>real(n,-900000,86400000);
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
function optionsValid(o){
 return o&&real(o.inputOffsetMs,-500,500)&&safe(o.skipMs,0,9999000)&&
  (o.skipMs===0?o.skipBeforeMs===null:time(o.skipBeforeMs))&&
  safe(o.sfxOffsetMs,-200,200);
}
function resultValid(r){
 return r&&safe(r.score,0,1000000)&&ranks.includes(r.rank)&&Array.isArray(r.counts)&&r.counts.length===3&&
  [0,1,2].every(i=>safe(r.counts[i],0,16777216))&&(r.justPercent===null||real(r.justPercent,0,100));
}
export function validateReplay(value){
 if(!value||value.kind!=='nelaser-replay'||value.version!==REPLAY_VERSION||
    value.judgeVersion!==REPLAY_JUDGE_VERSION||!digest(value.chartDigest)||!optionsValid(value.options)||
    !resultValid(value.result)||!Array.isArray(value.frames)||!safe(value.frames.length,1,MAX_REPLAY_FRAMES)||
    !Array.isArray(value.pauses)||value.pauses.length>value.frames.length)return false;
 for(const row of value.frames)if(!Array.isArray(row)||row.length!==3||!time(row[0])||!mask(row[1])||!mask(row[2]))return false;
 let previous=0;
 for(const row of value.pauses){
  if(!Array.isArray(row)||row.length!==2||!safe(row[0],previous,value.frames.length-1)||!time(row[1]))return false;
  previous=row[0]+1;
 }
 return true;
}

export async function replayChartDigest(chart, subtle=globalThis.crypto?.subtle){
 if(!subtle||!Array.isArray(chart?.notes))throw new Error('この環境ではリプレイ用の譜面を照合できません。');
 const data=[chart.bpm,chart.offset,chart.tempo??[],chart.speed??[],chart.camera??[],chart.colors??[],
  chart.guides??[],chart.notes.map(n=>[n.beat,n.lane,n.height??0,n.width,Boolean(n.links?.length)]),
  chart.edges??[],chart.modReferences??[]];
 const bytes=new TextEncoder().encode(JSON.stringify(data));
 return Array.from(new Uint8Array(await subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}

export function loadReplayJudger(wasm,chart,skipBeforeMs=null){
 wasm.configure(chart.bpm,chart.offset);
 for(const [beat,bpm] of chart.tempo??[])wasm.tempo(beat,bpm);
 for(const [beat,factor] of chart.speed??[])wasm.speed(beat,factor);
 chart.notes.forEach((n,i)=>{
  wasm.note(n.beat,n.lane,n.width);
  if(n.links?.length)wasm.mark_head(i);
 });
 for(const [from,to] of chart.edges??[])wasm.link(from,to);
 wasm.compile();
 if(skipBeforeMs!==null)wasm.skip_before(skipBeforeMs);
}

export function replayJudgementSummary(wasm,justPercent){
 return {score:wasm.score_points(0),rank:ranks[wasm.score_rank(0)],
  counts:[0,1,2].map(i=>wasm.stat(i)),justPercent};
}
export function replayResultsMatch(a,b){
 return resultValid(a)&&resultValid(b)&&a.score===b.score&&a.rank===b.rank&&
  a.counts.every((v,i)=>v===b.counts[i])&&a.justPercent===b.justPercent;
}
export function createReplayRecorder({chartDigest,options}){
 const frames=[],pauses=[];
 let live=digest(chartDigest)&&optionsValid(options);
 return {
  frame(ms,held,pressed){
   if(!live)return;
   if(frames.length>=MAX_REPLAY_FRAMES||!time(ms)||!mask(held)||!mask(pressed)){live=false;return;}
   frames.push([ms,held,pressed]);
  },
  pause(ms){
   if(!live||!time(ms))return;
   const last=pauses.at(-1);
   // Repeated pauses before another judging frame are one break in inputs.
   if(last?.[0]===frames.length)last[1]=ms;
   else pauses.push([frames.length,ms]);
  },
  finish(result){
   if(!live)return null;
   live=false;
   const replay={kind:'nelaser-replay',version:REPLAY_VERSION,judgeVersion:REPLAY_JUDGE_VERSION,
    chartDigest,options,frames,pauses,result};
   return validateReplay(replay)?replay:null;
  },
 };
}

export function createReplayPlayer(replay){
 if(!validateReplay(replay))throw new Error('このリプレイの形式は再生できません。');
 let index=0;
 return {
  get done(){return index===replay.frames.length;},
  get index(){return index;},
  advance(targetJudgeMs,apply){
   // If the source output clock stepped slightly backwards, preserve the
   // original invocation order. Do not sort or collapse equal timestamps.
   while(index<replay.frames.length&&replay.frames[index][0]<=targetJudgeMs){
    const [t,held,pressed]=replay.frames[index++];
    apply(t,held,pressed);
   }
  },
 };
}

export function replayReachedResult(wasm,t,endTime){
 return t>=endTime+550&&!wasm.has_pending_judgment_revisit();
}
