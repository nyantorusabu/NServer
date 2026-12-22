import {storedZip} from './beatmap-archive.mjs';
import {ndntCharts} from './ndnt-playable.mjs';
import {previewNodenoteData} from './nodenote-data-preview.mjs';

export const nodenoteMapMaxBytes=10_000_000;
export const nodenoteMediaType='audio/mp4';
export class NdntBundleError extends Error {
 constructor(status,code,message){super(message);this.name='NdntBundleError';this.status=status;this.code=code}
}
const invalidChart=()=>new NdntBundleError(422,'INVALID_FILE','NODENOTEの譜面データとして読み取れません。');
const tooLarge=()=>new NdntBundleError(413,'TOO_LARGE','楽曲を含むZIPがMapまたはアプリ領域の上限を超えます。');
const videoIdRe=/^[A-Za-z0-9_-]{11}$/;
export const validYoutubeId=id=>typeof id==='string'&&id.length===11&&videoIdRe.test(id);
export function nodenoteWatchUrl(id){
 if(!validYoutubeId(id))throw new NdntBundleError(422,'NDNT_VIDEO_ID','譜面に有効なYouTube動画IDがありません。');
 return 'https://www.youtube.com/watch?v='+id;
}

export function inspectNodenoteChart(bytes){
 if(!(bytes instanceof Uint8Array)||!bytes.length)throw invalidChart();
 if(bytes.length>nodenoteMapMaxBytes)throw tooLarge();
 try{
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  const view=previewNodenoteData(data);
  if(!view.difficulties.length)throw Error();
  let lastEventMs=0;
  for(const difficulty of view.difficulties)lastEventMs=Math.max(lastEventMs,difficulty.endMs);
  let gameReady=false;
  try{gameReady=ndntCharts(data).charts.length>0}catch{} // A valid NDNT need not convert to Ne:Laser.
  return Object.freeze({chartId:view.sourceId,beatZeroMs:view.beatZeroMs,lastEventMs,gameReady});
 }catch{throw invalidChart()}
}

const fixedNames=['chart.ndnt','audio.m4a','bundle.json'];
const zipOverhead=22+fixedNames.reduce((sum,name)=>sum+30+46+name.length*2,0);
function m4aHeader(bytes){
 return bytes instanceof Uint8Array&&bytes.length>=20&&bytes[4]===102&&bytes[5]===116&&bytes[6]===121&&bytes[7]===112;
}

// bytes and chart are internal; chart MUST have been parsed from exactly bytes by
// inspectNodenoteChart at this request's input boundary. Acquisition receives no raw upload.
export async function bundleNodenoteUpload({bytes,chart,videoId,nusLimit,rightsConfirmed,acquireAudio,signal}){
 if(rightsConfirmed!==true)throw new NdntBundleError(422,'RIGHTS_REQUIRED','譜面と楽曲を取得・配布できることを確認してください。');
 if(!Number.isSafeInteger(nusLimit)||nusLimit<0)throw new NdntBundleError(503,'STORAGE_UNAVAILABLE','アプリ領域の容量を確認できません。');
 if(!(bytes instanceof Uint8Array)||!bytes.length||!chart)throw invalidChart();
 const maxBytes=Math.min(nusLimit,nodenoteMapMaxBytes),maxAudioBytes=maxBytes-bytes.length-zipOverhead;
 if(maxAudioBytes<=0)throw tooLarge();
 nodenoteWatchUrl(videoId); // Validate the ID even when the adapter is not configured.
 if(typeof acquireAudio!=='function')throw new NdntBundleError(503,'NDNT_AUDIO_UNAVAILABLE','公開音源の取得は現在利用できません。');
 signal?.throwIfAborted();
 let media;
 try{media=await acquireAudio({videoId,maxBytes:maxAudioBytes,signal})}catch(e){
  signal?.throwIfAborted();
  if(e instanceof NdntBundleError)throw e;
  throw new NdntBundleError(422,'NDNT_AUDIO_UNAVAILABLE','この動画から利用条件を満たす音源を取得できませんでした。');
 }
 signal?.throwIfAborted();
 if(media?.bytes?.byteLength>maxAudioBytes)throw tooLarge();
 // This is not a general-purpose audio parser: the acquisition adapter must also
 // probe/decode source duration and record exact time origin before returning.
 if(media?.videoId!==videoId||media.contentType!==nodenoteMediaType||media.timelineStartMs!==0||
  !m4aHeader(media.bytes)||!Number.isSafeInteger(media.durationMs)||media.durationMs<=0)
  throw new NdntBundleError(422,'NDNT_AUDIO_INVALID','動画と一致する再生可能な音源を確認できませんでした。');
 if(Math.ceil(chart.lastEventMs)>media.durationMs)
  throw new NdntBundleError(422,'NDNT_AUDIO_TOO_SHORT','音源が譜面の最後までありません。同期できる音源を使用してください。');
 const manifest={kind:'nodenote-audio-bundle',version:1,videoId,chartFile:fixedNames[0],audioFile:fixedNames[1],
  audioMime:nodenoteMediaType,audioStartMs:0,durationMs:media.durationMs,beatZeroMs:chart.beatZeroMs,lastEventMs:chart.lastEventMs};
 const manifestBytes=new TextEncoder().encode(JSON.stringify(manifest));
 const size=zipOverhead+bytes.length+media.bytes.length+manifestBytes.length;
 if(size>maxBytes)throw tooLarge();
 const zip=await storedZip([[fixedNames[0],bytes],[fixedNames[1],media.bytes],[fixedNames[2],manifestBytes]],{profile:'nodenote'});
 signal?.throwIfAborted();
 if(zip.size!==size)throw new NdntBundleError(503,'NDNT_BUNDLE_UNAVAILABLE','譜面と楽曲のZIPを作成できませんでした。');
 return {bytes:Buffer.from(await zip.arrayBuffer()),metadata:{youtubeVideoId:videoId,bundleVersion:1}};
}
