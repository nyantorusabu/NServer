import {SCORE_SUBMISSION_ROUTE,SCORE_PUBLIC_AUDIENCE,SCORE_SUBMISSION_MAX_BYTES,submissionReplay} from './score-submission.mjs';
import {rankSource} from './rank-source.mjs';
import {REPLAY_JUDGE_VERSION,NOTE_REPLAY_JUDGE_VERSION} from './replay.mjs';
export const MAP_SCORE_START_ROUTE='/api/v1/ranked-play';
export const MAP_SCORE_SCHEMA='nelaser-map-score-submission/v2';
export const validMapHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const validRankRevision=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
export const validPlayTicket=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);

export function rankReleaseSelection(x){
 if(!x||typeof x!=='object'||Object.keys(x).length!==3||!validPlayTicket(x.itemId)||
    typeof x.itemVersion!=='string'||x.itemVersion.length<1||x.itemVersion.length>64||x.itemVersion.trim()!==x.itemVersion||
    x.itemVersion==='.'||x.itemVersion==='..'||/[\\/\u0000-\u001f\u007f]/.test(x.itemVersion)||
    !Number.isSafeInteger(x.ordinal)||x.ordinal<0||x.ordinal>32767)return null;
 return {itemId:x.itemId,itemVersion:x.itemVersion,ordinal:x.ordinal};
}
export async function uploadMapScore(replay,{configured=false,publishReplay=false,mapHash,revisionId,playTicket,overview,replayJudgeVersion,fetcher,signal}={}) {
  if(!configured||typeof fetcher!=='function')return {ok:false,code:'not_configured'};
  const wire=submissionReplay(replay,{allowNote:replayJudgeVersion===NOTE_REPLAY_JUDGE_VERSION});
  if(!wire||replayJudgeVersion!==undefined&&wire.judgeVersion!==replayJudgeVersion)return {ok:false,code:'replay_required_or_unsupported'};
  if(publishReplay!==true)return {ok:false,code:'public_replay_not_selected'};
  if(!validMapHash(mapHash)||!validRankRevision(revisionId)||!validPlayTicket(playTicket))return {ok:false,code:'chart_revision_unavailable'};
  if(!overview||['title','author','difficulty'].some(k=>typeof overview[k]!=='string'||overview[k].length>1024))return {ok:false,code:'invalid_overview'};
  const body=JSON.stringify({schema:MAP_SCORE_SCHEMA,audience:SCORE_PUBLIC_AUDIENCE,mapHash,revisionId,playTicket,
    overview:{title:overview.title,author:overview.author,difficulty:overview.difficulty},replay:wire});
  if(new TextEncoder().encode(body).length>SCORE_SUBMISSION_MAX_BYTES)return {ok:false,code:'submission_too_large'};
  try{
    const response=await fetcher(SCORE_SUBMISSION_ROUTE,{method:'POST',body,signal});
    const result=await response.json();
    if((response.status===200||response.status===201)&&result?.ok===true&&validMapHash(result.mapHash)&&result.mapHash===mapHash&&
       Number.isSafeInteger(result.submissionId)&&result.submissionId>0)return {ok:true,mapHash,submissionId:result.submissionId};
    return {ok:false,code:typeof result?.code==='string'?result.code:'submission_failed'};
  }catch{return {ok:false,code:signal?.aborted?'cancelled':'submission_unavailable'};}
}

// Called only from an ordinary eligible playable start in a host that enables
// the route. The three public content IDs are not account proof or authority.
export async function beginMapScore(fingerprint,{noteTouch,allowNote=false,fetcher,signal}={}){
  const {assetRevision,chartDigest,audioDigest,release}=fingerprint??{};
  const selected=release===undefined?null:rankReleaseSelection(release);
  if(release!==undefined&&!selected||typeof noteTouch!=='boolean'||noteTouch&&allowNote!==true||typeof fetcher!=='function'||![assetRevision,chartDigest,audioDigest].every(validMapHash))return null;
  try{
    const response=await fetcher(MAP_SCORE_START_ROUTE,{method:'POST',body:JSON.stringify({assetRevision,chartDigest,audioDigest,...selected&&{release:selected},...noteTouch&&{judgeVersion:NOTE_REPLAY_JUDGE_VERSION}}),signal});
    if(response.status!==201)return null;
    const data=await response.json(),r=data?.revision;
    const mode=data?.replayJudgeVersion??REPLAY_JUDGE_VERSION;
    if(mode!==(noteTouch?NOTE_REPLAY_JUDGE_VERSION:REPLAY_JUDGE_VERSION))return null;
    if(!validMapHash(data?.mapHash)||!validRankRevision(data?.revisionId)||!validPlayTicket(data?.playTicket)||
       !r||r.revisionId!==data.revisionId||r.assetRevision!==assetRevision||r.chartDigest!==chartDigest||r.audioDigest!==audioDigest||
       !Number.isSafeInteger(r.ordinal)||r.ordinal<0||!validRankRevision(r.itemId)||typeof r.itemVersion!=='string'||!r.itemVersion||
       !Number.isSafeInteger(data.expiresAt)||data.expiresAt<=0)return null;
    if(selected&&!Object.keys(selected).every(key=>r[key]===selected[key]))return null;
    const source=rankSource(data.source,r);
    return {...data,source:source??undefined,replayJudgeVersion:mode};
  }catch{return null;}
}
export const exactScoreRevision=(a,b)=>!!a&&!!b&&
  ['revisionId','itemId','itemVersion','ordinal','assetRevision','chartDigest','audioDigest'].every(k=>a[k]===b[k]);
