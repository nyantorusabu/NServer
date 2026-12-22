// Local Ne:Server boundary only. Not mounted by the shipped game/Pages Worker.
import {REPLAY_JUDGE_VERSION,NOTE_REPLAY_JUDGE_VERSION,replayTouchTargetsFit,applyReplayInputs,validateReplay,replayChartDigest,loadReplayJudger,replayJudgementSummary,replayResultsMatch,replayReachedResult} from '../web/replay.mjs';
import {createJustPercentTracker} from '../web/just-percent.mjs';
import {SCORE_SUBMISSION_ROUTE as ROUTE,SCORE_SUBMISSION_SCHEMA as SCHEMA,
  SCORE_SUBMISSION_MAX_BYTES as MAX,SCORE_SUBMISSION_MAX_FRAMES as MAX_FRAMES,submissionReplay,validRankedChartId,SCORE_PUBLIC_AUDIENCE} from '../web/score-submission.mjs';

export const SCORE_WRITE_SCOPE='nelaser:score:submit';
export const reply=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
export class Invalid extends Error {constructor(status,code){super(code);this.status=status;}}
export function fail(status,code){throw new Invalid(status,code);}
export function keys(value,list){return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===list.length&&list.every(k=>Object.hasOwn(value,k));}
export async function boundedJson(request,limit=MAX) {
  if(!Number.isSafeInteger(limit)||limit<1||limit>MAX)throw Error('Invalid body size budget');
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')??''))fail(415,'json_required');
  if(request.headers.has('content-encoding'))fail(415,'unsupported_encoding');
  const n=request.headers.get('content-length');
  if(n!==null && (!/^\d+$/.test(n)||Number(n)>limit))fail(413,'submission_too_large');
  const reader=request.body?.getReader();if(!reader)fail(422,'replay_required');
  let bytes=new Uint8Array(4096),count=0;
  try{for(;;){
    const {done,value}=await reader.read();if(done)break;
    const size=count+value.byteLength;
    if(size>limit){void reader.cancel().catch(()=>{});fail(413,'submission_too_large');}
    if(size>bytes.length){const larger=new Uint8Array(Math.min(limit,Math.max(size,bytes.length*2)));
      larger.set(bytes.subarray(0,count));bytes=larger;}
    bytes.set(value,count);count=size;
  }}finally{reader.releaseLock();}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,count)));}catch{fail(400,'invalid_json');}
}
function wireReplay(body) {
  if(!body?.replay)fail(422,'replay_required');
  if(!keys(body,['schema','audience','rankedChartId','replay'])||body.audience!==SCORE_PUBLIC_AUDIENCE||
     body.schema!==SCHEMA||!validRankedChartId(body.rankedChartId))fail(422,'unsupported_submission');
  return validateScoreReplay(body.replay);
}
export function validateScoreReplay(r,{allowNote=false}={}) {
  if(!r)fail(422,'replay_required');
  if(!keys(r,['kind','version','judgeVersion','chartDigest','options','frames','pauses','result'])||
    !keys(r.options,['inputOffsetMs','skipMs','skipBeforeMs','sfxOffsetMs'])||
    !keys(r.result,['score','rank','counts','justPercent']))fail(422,'unsupported_submission');
  if(r.judgeVersion!==REPLAY_JUDGE_VERSION&&!(allowNote&&r.judgeVersion===NOTE_REPLAY_JUDGE_VERSION))fail(422,'unsupported_judge');
  if(!Array.isArray(r.frames)||!r.frames.length||r.frames.length>MAX_FRAMES||
     !Array.isArray(r.pauses)||r.pauses.length>2048||!validateReplay(r))fail(422,'invalid_replay');
  return r;
}
const pinnedModules=new WeakMap();
const noteABI=['touch_note_candidate','touch_link_active','touch_note_press','touch_link_cover','judge_touch_frame'];
export async function pinnedJudgeModule(bytes,sha256) {
  if(!/^[0-9a-f]{64}$/.test(sha256)||await digest(bytes)!==sha256)throw new Error('trusted judge build mismatch');
  const module=await WebAssembly.compile(bytes);
  const fn=new Set(WebAssembly.Module.exports(module).filter(x=>x.kind==='function').map(x=>x.name));
  pinnedModules.set(module,noteABI.every(name=>fn.has(name)));return module;
}
export const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
export const isPinnedJudge=module=>pinnedModules.has(module);
export const supportsReplayJudge=(module,judge)=>pinnedModules.has(module)&&(judge===REPLAY_JUDGE_VERSION||
  judge===NOTE_REPLAY_JUDGE_VERSION&&pinnedModules.get(module));
export function rejudge(module,chart,r) {
  if(!isPinnedJudge(module))throw new Error('unpinned judge');
  if(!supportsReplayJudge(module,r.judgeVersion))fail(503,'judge_unavailable');
  if(!replayTouchTargetsFit(r,chart))fail(422,'invalid_exact_targets');

  // Never reuse mutable judgment state between players. Options for timing/audio have
  // already been applied to recorded judgment times: do not subtract them again.
  if((chart.modReferences??[]).length)fail(422,'unsupported_ranked_chart');
  const w=new WebAssembly.Instance(module).exports;
  const opt=r.options, skip=opt.skipMs;
  if(opt.skipBeforeMs!==(skip>0?chart.offset+skip:null))fail(422,'inconsistent_skip');
  loadReplayJudger(w,chart,null);
  if(skip>0 && w.skip_before(opt.skipBeforeMs)!==0)fail(422,'partial_chart');
  let end=0;
  for(let i=0;i<chart.notes.length;i++)end=Math.max(end,w.note_time(i));
  const tracker=createJustPercentTracker(w.miss_window_ms());

  let complete=false;
  for(let i=0;i<r.frames.length;i++){
    const [t,held,pressed,notes,links]=r.frames[i];
    applyReplayInputs(w,t,held,pressed,notes?{notes,links}:undefined);
    for(let j=0,n=w.judgment_count();j<n;j++)tracker.add(w.judgment_kind(j),w.judgment_error_ms(j));
    if(replayReachedResult(w,t,end)){
      if(i!==r.frames.length-1)fail(422,'frames_after_result');
      complete=true;
    }
  }
  const summary=replayJudgementSummary(w,tracker.percent());
  if(!complete||!w.chart_combo()||summary.counts.reduce((a,b)=>a+b,0)!==w.chart_combo())fail(422,'incomplete_play');
  if(!replayResultsMatch(summary,r.result))fail(422,'score_mismatch');
  return summary;
}

/** Trusted seams: authenticate authenticates THIS request (not game-local state),
 * resolves actor/scopes for this service; lookupChart reads the ranked registry;
 * store.putOnce commits the score and replay together. No account or endpoint defaults. */
export function createScoreHandler({gameOrigin,authenticate,lookupChart,judgeModule,store}={}) {
  return async request=>{
    if(new URL(request.url).pathname!==ROUTE)return reply(404,{code:'not_found'});
    if(request.method!=='POST')return reply(405,{code:'post_required'});
    if(!gameOrigin||typeof authenticate!=='function'||typeof lookupChart!=='function'||
        !pinnedModules.has(judgeModule)||typeof store?.putOnce!=='function')return reply(503,{code:'not_configured'});
    try{
      if(request.headers.get('origin')!==gameOrigin)fail(403,'origin_not_allowed');
      const auth=await authenticate(request);
      if(!Number.isSafeInteger(auth?.actorId)||auth.actorId<=0)fail(401,'sign_in_required');
      if(!Array.isArray(auth.scopes)||!auth.scopes.includes(SCORE_WRITE_SCOPE))fail(403,'score_scope_required');
      const body=await boundedJson(request), r=wireReplay(body);
      const entry=await lookupChart(body.rankedChartId,r.chartDigest);
      if(!entry||entry.public!==true||entry.engine!=='ne013'||entry.chartId!==body.rankedChartId||entry.judgeVersion!==REPLAY_JUDGE_VERSION||
        entry.digest!==r.chartDigest||await replayChartDigest(entry.chart)!==r.chartDigest)fail(422,'chart_revision_unavailable');
      const summary=rejudge(judgeModule,entry.chart,r);
      const wire=submissionReplay(r);wire.result=summary;
      const replayJson=JSON.stringify(wire);
      const {id,created}=await store.putOnce({actorId:auth.actorId,chartId:entry.chartId,chartDigest:entry.digest,
        judgeVersion:REPLAY_JUDGE_VERSION,replayDigest:await digest(new TextEncoder().encode(replayJson)),replayJson,summary,audience:body.audience});
      if(!Number.isSafeInteger(id)||id<=0)throw new Error('unavailable receipt');
      return reply(created?201:200,{ok:true,submissionId:id});
    }catch(error){
      if(error instanceof Invalid)return reply(error.status,{code:error.message});
      return reply(503,{code:'submission_unavailable'});
    }
  };
}
