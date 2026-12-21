import {SCORE_SUBMISSION_ROUTE,SCORE_PUBLIC_AUDIENCE,SCORE_SUBMISSION_MAX_BYTES,submissionReplay} from './score-submission.mjs';
export const MAP_SCORE_START_ROUTE='/api/v1/ranked-play';
export const MAP_SCORE_SCHEMA='nelaser-map-score-submission/v2';
export const validMapHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const validRankRevision=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
export const validPlayTicket=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);

export async function uploadMapScore(replay,{configured=false,publishReplay=false,mapHash,revisionId,playTicket,overview,fetcher=globalThis.fetch,signal}={}) {
  if(!configured)return {ok:false,code:'not_configured'};
  const wire=submissionReplay(replay);
  if(!wire)return {ok:false,code:'replay_required_or_unsupported'};
  if(publishReplay!==true)return {ok:false,code:'public_replay_not_selected'};
  if(!validMapHash(mapHash)||!validRankRevision(revisionId)||!validPlayTicket(playTicket))return {ok:false,code:'chart_revision_unavailable'};
  if(!overview||['title','author','difficulty'].some(k=>typeof overview[k]!=='string'||overview[k].length>1024))return {ok:false,code:'invalid_overview'};
  const body=JSON.stringify({schema:MAP_SCORE_SCHEMA,audience:SCORE_PUBLIC_AUDIENCE,mapHash,revisionId,playTicket,
    overview:{title:overview.title,author:overview.author,difficulty:overview.difficulty},replay:wire});
  if(new TextEncoder().encode(body).length>SCORE_SUBMISSION_MAX_BYTES)return {ok:false,code:'submission_too_large'};
  try{
    const response=await fetcher(SCORE_SUBMISSION_ROUTE,{method:'POST',credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',
      headers:{'Content-Type':'application/json'},body,signal});
    const result=await response.json();
    if((response.status===200||response.status===201)&&result?.ok===true&&validMapHash(result.mapHash)&&result.mapHash===mapHash&&
       Number.isSafeInteger(result.submissionId)&&result.submissionId>0)return {ok:true,mapHash,submissionId:result.submissionId};
    return {ok:false,code:typeof result?.code==='string'?result.code:'submission_failed'};
  }catch{return {ok:false,code:signal?.aborted?'cancelled':'submission_unavailable'};}
}

// Called only from an ordinary eligible playable start in a host that enables
// the route. The three public content IDs are not account proof or authority.
export async function beginMapScore(fingerprint,{fetcher=globalThis.fetch,signal}={}){
  const {assetRevision,chartDigest,audioDigest}=fingerprint??{};
  if(![assetRevision,chartDigest,audioDigest].every(validMapHash))return null;
  try{
    const response=await fetcher(MAP_SCORE_START_ROUTE,{method:'POST',credentials:'same-origin',mode:'same-origin',
      redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({assetRevision,chartDigest,audioDigest}),signal});
    if(response.status!==201)return null;
    const data=await response.json(),r=data?.revision;
    if(!validMapHash(data?.mapHash)||!validRankRevision(data?.revisionId)||!validPlayTicket(data?.playTicket)||
       !r||r.revisionId!==data.revisionId||r.assetRevision!==assetRevision||r.chartDigest!==chartDigest||r.audioDigest!==audioDigest||
       !Number.isSafeInteger(r.ordinal)||r.ordinal<0||!validRankRevision(r.itemId)||typeof r.itemVersion!=='string'||!r.itemVersion||
       !Number.isSafeInteger(data.expiresAt)||data.expiresAt<=0)return null;
    return data;
  }catch{return null;}
}
export const exactScoreRevision=(a,b)=>!!a&&!!b&&
  ['revisionId','itemId','itemVersion','ordinal','assetRevision','chartDigest','audioDigest'].every(k=>a[k]===b[k]);
