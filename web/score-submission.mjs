// Result upload is opt-in. No account polling, network request or background synchronization
// occurs merely because a play finished, history is zero, or an account is linked.
import {replayCanSubmitScore} from './replay.mjs';
export const SCORE_SUBMISSION_ROUTE='/api/v1/score-submissions';
export const SCORE_PUBLIC_AUDIENCE='public-score-and-replay';
export const SCORE_SUBMISSION_SCHEMA='nelaser-score-submission/v1';
export const SCORE_SUBMISSION_MAX_BYTES=4*1024*1024;
export const SCORE_SUBMISSION_MAX_FRAMES=120_000;
const encoder=new TextEncoder();
// Immutable public leaderboard revision ID, never a private package locator.
export const validRankedChartId=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id);

// Project allowed game data only; local locator/record IDs, input device, user profile,
// session, mods, media, or other browser state must not travel with a score.
export function submissionReplay(replay,{allowNote=false}={}) {
  if(!replay || !Array.isArray(replay.frames) || !replay.frames.length ||
      replay.frames.length>SCORE_SUBMISSION_MAX_FRAMES || !replayCanSubmitScore(replay,{allowNote}))return null;
  const {kind,version,judgeVersion,chartDigest,options,frames,pauses,result}=replay;
  const {inputOffsetMs,skipMs,skipBeforeMs,sfxOffsetMs}=options;
  const {score,rank,counts,justPercent}=result;
  return {kind,version,judgeVersion,chartDigest,options:{inputOffsetMs,skipMs,skipBeforeMs,sfxOffsetMs},
    frames:frames.map(([t,h,p,notes,links])=>notes?[t,h,p,[...notes],[...links]]:[t,h,p]),pauses:pauses.map(([i,t])=>[i,t]),
    result:{score,rank,counts:[...counts],justPercent}};
}

export async function uploadReplayScore(replay,{publishReplay=false,rankedChartId,configured=false,fetcher=globalThis.fetch,signal}={}) {
  if(!configured)return {ok:false,code:'not_configured'};
  const wire=submissionReplay(replay);
  if(!wire)return {ok:false,code:'replay_required_or_unsupported'};
  if(!validRankedChartId(rankedChartId))return {ok:false,code:'chart_revision_unavailable'};
  if(publishReplay!==true)return {ok:false,code:'public_replay_not_selected'};
  const body=JSON.stringify({schema:SCORE_SUBMISSION_SCHEMA,audience:SCORE_PUBLIC_AUDIENCE,rankedChartId,replay:wire});
  if(encoder.encode(body).length>SCORE_SUBMISSION_MAX_BYTES)return {ok:false,code:'submission_too_large'};
  try{
    const r=await fetcher(SCORE_SUBMISSION_ROUTE,{method:'POST',credentials:'same-origin',mode:'same-origin',
      redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},body,signal});
    const outcome=await r.json();
    if((r.status===200||r.status===201)&&outcome?.ok===true&&Number.isSafeInteger(outcome.submissionId)&&outcome.submissionId>0)
      return {ok:true,submissionId:outcome.submissionId};
    return {ok:false,code:typeof outcome?.code==='string'?outcome.code:'submission_failed'};
  }catch{return {ok:false,code:signal?.aborted?'cancelled':'submission_unavailable'};}
}
