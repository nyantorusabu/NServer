import {spawn} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {NdntBundleError,nodenoteMediaType,nodenoteWatchUrl,nodenoteMapMaxBytes} from './format/nodenote-audio-bundle.mjs';

const noAudio=()=>new NdntBundleError(422,'NDNT_AUDIO_UNAVAILABLE','制限なく取得できる許可済みの公開音源がありません。');
const refused=()=>new NdntBundleError(422,'NDNT_AUDIO_NOT_APPROVED','この動画の音源を取得・配布できることを確認できません。');
const tooLong=()=>new NdntBundleError(504,'NDNT_AUDIO_TIMEOUT','音源の取得が時間内に完了しませんでした。');
const tooLarge=()=>new NdntBundleError(413,'TOO_LARGE','楽曲を含むZIPがMapまたはアプリ領域の上限を超えます。');

function collectProcess(executable,args,{cwd,signal,maxBytes,requireQuietStderr=false}){
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(signal.reason);return}
  const child=spawn(executable,args,{cwd,shell:false,stdio:['ignore','pipe',requireQuietStderr?'pipe':'ignore'],
   env:{PATH:'/usr/bin:/bin',HOME:cwd,XDG_CONFIG_HOME:cwd,XDG_CACHE_HOME:cwd,TMPDIR:cwd,LANG:'C',LC_ALL:'C'}});
  const chunks=[];
  let size=0,failure;
  const stop=e=>{failure??=e;child.kill('SIGKILL')};
  const abort=()=>stop(signal.reason);
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  child.on('error',()=>stop(noAudio()));
  child.stdout.on('error',()=>stop(noAudio()));
  child.stderr?.on('error',()=>stop(noAudio()));
  child.stderr?.on('data',()=>stop(noAudio()));
  child.stdout.on('data',chunk=>{
   if(failure)return;
   size+=chunk.length;
   if(size>maxBytes){stop(tooLarge());return}
   chunks.push(chunk);
  });
  child.once('close',code=>{
   signal.removeEventListener('abort',abort);
   if(failure||code!==0||!size){reject(failure??noAudio());return}
   resolve(Buffer.concat(chunks,size));
  });
 });
}
function abortable(promise,signal){
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(signal.reason);
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
 });
}

function downloadArgs(videoId,bytes){
 return [
  '--ignore-config','--no-plugin-dirs','--no-js-runtimes','--no-remote-components','--no-cache-dir',
  '--use-extractors','youtube','--no-playlist','--default-search','error','--proxy','',
  '--socket-timeout','8','--retries','0','--fragment-retries','0','--extractor-retries','0',
  '--match-filter','availability = public & age_limit = 0 & live_status = not_live',
  '--format','bestaudio[ext=m4a][acodec^=mp4a][protocol=https][has_drm=false]',
  '--max-filesize',String(bytes),'--quiet','--no-progress','--output','-','--',nodenoteWatchUrl(videoId),
 ];
}

async function readAacDuration({bytes,probePath,cwd,signal,run}){
 if(bytes.length<20||bytes.subarray(4,8).toString()!=='ftyp')throw noAudio();
 const file=join(cwd,'audio.m4a');
 await writeFile(file,bytes,{flag:'wx',mode:0o600,signal});
 // Parsed only with the expected demuxer and no externally referenced tracks; video,
 // extra streams and empty packets do not pass as a valid audio file.
 const output=await run(probePath,[
  '-v','error','-protocol_whitelist','file','-f','mov','-enable_drefs','0','-use_absolute_path','0',
  '-count_packets','-show_entries','stream=codec_type,codec_name,start_time,duration,nb_frames,nb_read_packets','-of','json',file,
 ],{cwd,signal,maxBytes:16384,requireQuietStderr:true});
 let stream;
 try{
  const {streams}=JSON.parse(output.toString('utf8'));
  if(!Array.isArray(streams)||streams.length!==1)throw Error();
  [stream]=streams;
 }catch{throw noAudio()}
 const seconds=Number(stream.duration),start=Number(stream.start_time),packets=Number(stream.nb_read_packets);
 if(stream.codec_type!=='audio'||stream.codec_name!=='aac'||start!==0||
  !Number.isFinite(seconds)||seconds<=0||!Number.isSafeInteger(packets)||packets<=0||packets!==Number(stream.nb_frames))throw noAudio();
 return Math.ceil(seconds*1000);
}

// Deliberately not wired by default. Paths and authorization are operator settings,
// never request fields. authorizeVideo must check permission from the service and
// applicable rightsholders, not just whether a public watch URL exists.
export function createPublicNodenoteAudioAcquirer({
 enabled=false,ytDlpPath,probePath,authorizeVideo,timeoutMs=30_000,maxConcurrent=2,run=collectProcess,
}={}){
 if(enabled!==true)return undefined;
 if(!isAbsolute(ytDlpPath??'')||!isAbsolute(probePath??'')||typeof authorizeVideo!=='function'||typeof run!=='function'||
  !Number.isSafeInteger(timeoutMs)||timeoutMs<50||timeoutMs>60_000||
  !Number.isSafeInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>4)throw TypeError('Invalid public sound acquisition configuration');
 let active=0;
 return async({videoId,maxBytes,signal:parentSignal})=>{
  nodenoteWatchUrl(videoId);
  if(!Number.isSafeInteger(maxBytes)||maxBytes<=0||maxBytes>nodenoteMapMaxBytes)throw tooLarge();
  parentSignal?.throwIfAborted();
  if(active>=maxConcurrent)throw new NdntBundleError(503,'NDNT_AUDIO_BUSY','音源の取得が混み合っています。後でもう一度試してください。');
  const timeout=AbortSignal.timeout(timeoutMs),signal=parentSignal?AbortSignal.any([parentSignal,timeout]):timeout;
  active++;
  let cwd;
  try{
   if(await abortable(authorizeVideo({videoId,signal}),signal)!==true)throw refused();
   signal.throwIfAborted();
   cwd=await mkdtemp(join(tmpdir(),'ne-ndnt-'));
   const bytes=await run(ytDlpPath,downloadArgs(videoId,maxBytes),{cwd,signal,maxBytes});
   signal.throwIfAborted();
   if(!Buffer.isBuffer(bytes)||!bytes.length)throw noAudio();
   if(bytes.length>maxBytes)throw tooLarge();
   const durationMs=await readAacDuration({bytes,probePath,cwd,signal,run});
   signal.throwIfAborted();
   return {videoId,bytes,contentType:nodenoteMediaType,durationMs,timelineStartMs:0};
  }catch(e){
   parentSignal?.throwIfAborted();
   if(timeout.aborted)throw tooLong();
   if(e instanceof NdntBundleError)throw e;
   throw noAudio();
  }finally{
   try{if(cwd)await rm(cwd,{recursive:true,force:true})}finally{active--}
  }
 };
}
