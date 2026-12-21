// Original test material only; never imported by runtime.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export const videoId='Fixture_001';
export const anotherId='Fixture_002';
export const durationMs=2100;
let tone;
export function fixtureTone(){
 if(!tone){
  const dir=mkdtempSync(join(tmpdir(),'ne-synthetic-aac-'));
  try{
   const file=join(dir,'audio.m4a');
   execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=600:sample_rate=48000:duration=2.1',
    '-vn','-c:a','aac','-b:a','64k','-movflags','+faststart',file],{stdio:'ignore',timeout:15000});
   tone=readFileSync(file);
  }finally{rmSync(dir,{recursive:true,force:true})}
 }
 return tone;
}
export function fixtureChart(id=anotherId){
 return Buffer.from(JSON.stringify({
  formatVersion:1,metadata:{format:'nodenote_chart',chartId:id,thumbnail:'https://untrusted.invalid/stays-in-ndnt'},
  chartOffsetMs:123,bpmCurve:[
   {startBeat:'-Infinity',endBeat:0,startBpm:120,endBpm:120,interpolation:'STEP'},
   {startBeat:0,endBeat:2,startBpm:120,endBpm:240,interpolation:'LINEAR'},
   {startBeat:2,endBeat:'Infinity',startBpm:240,endBpm:240,interpolation:'STEP'},
  ],
  difficulties:[{name:'HARD',nodes:[{id:1,beat:-1,x:0,tags:[{name:'notes'}]},
   {id:2,beat:2,x:0,tags:[{name:'notes'}]}],links:[]}],
 },null,2)+'\n');
}
export const fixtureMedia=id=>({videoId:id,bytes:fixtureTone(),contentType:'audio/mp4',timelineStartMs:0,durationMs});
