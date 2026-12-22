import {REPLAY_JUDGE_VERSION,NOTE_REPLAY_JUDGE_VERSION,replayChartDigest} from '../web/replay.mjs';
import {mapContentHash} from '../web/map-hash.mjs';
import {SCORE_SUBMISSION_ROUTE,SCORE_PUBLIC_AUDIENCE,SCORE_SUBMISSION_MAX_BYTES,submissionReplay,validRankedChartId} from '../web/score-submission.mjs';
import {MAP_SCORE_SCHEMA,MAP_SCORE_START_ROUTE,validMapHash,validRankRevision,validPlayTicket,rankReleaseSelection} from '../web/map-score-submission.mjs';
import {SCORE_WRITE_SCOPE,reply,Invalid,fail,keys,boundedJson,validateScoreReplay,isPinnedJudge,supportsReplayJudge,rejudge,digest} from './handler.mjs';
import {snapshotOverview,overviewFields,unpackOverview} from './overview.mjs';

const BOARD='/api/v1/scoreboards';
const pageSize=url=>{
  const rawLimit=url.searchParams.get('limit')??'20',rawOffset=url.searchParams.get('offset')??'0';
  if(!/^[1-9]\d?$/.test(rawLimit)||+rawLimit>50||!/^\d{1,6}$/.test(rawOffset))fail(400,'invalid_page');
  return [+rawLimit,+rawOffset];
};
const encoder=new TextEncoder();
const validActor=id=>Number.isSafeInteger(id)&&id>0;
const validSession=id=>typeof id==='string'&&id.length>0&&id.length<=256;

async function verifyReplay(judgeModule,r,revision){
  if(r.chartDigest!==revision.chart_digest)fail(422,'chart_revision_unavailable');
  const chart=JSON.parse(revision.chart_json);
  if(await replayChartDigest(chart)!==revision.chart_digest||await mapContentHash(chart)!==revision.map_hash)
    fail(422,'chart_revision_unavailable');
  const summary=rejudge(judgeModule,chart,r);
  const wire=submissionReplay(r,{allowNote:true});
  wire.result=summary;
  const replayJson=JSON.stringify(wire),replayDigest=await digest(encoder.encode(replayJson));
  return {summary,replayJson,replayDigest,chartDigest:r.chartDigest};
}

export function createMapScoreService({gameOrigin,authenticate,authorizeRead,judgeModule,store,withCurrentReleases,enableNoteJudge=false}={}){
  const writeConfigured=!!gameOrigin&&typeof authenticate==='function'&&isPinnedJudge(judgeModule)&&!!store;
  const noteReady=enableNoteJudge===true&&supportsReplayJudge(judgeModule,NOTE_REPLAY_JUDGE_VERSION);
  const ensureMode=mode=>{
    if(mode!==REPLAY_JUDGE_VERSION&&mode!==NOTE_REPLAY_JUDGE_VERSION)fail(422,'unsupported_judge');
    if(mode===NOTE_REPLAY_JUDGE_VERSION&&!noteReady)fail(503,'judge_unavailable');
    return mode;
  };
  const readConfigured=typeof authorizeRead==='function'&&!!store;
  async function verifiedSession(request){
    const auth=await authenticate(request);
    if(!validActor(auth?.actorId)||!validSession(auth?.sessionId))fail(401,'sign_in_required');
    if(!Array.isArray(auth.scopes)||!auth.scopes.includes(SCORE_WRITE_SCOPE))fail(403,'score_scope_required');
    return auth;
  }
  const live=(criteria,fn)=>withCurrentReleases?withCurrentReleases(store.sourceCandidates(criteria),fn):fn();
  const readAllowed=async request=>readConfigured&&!!(await authorizeRead(request));
  return {
    get ready(){return writeConfigured&&readConfigured;},
    // Internal integration seam, not a mounted route. Call from the trusted, exact-version
    // play startup flow after resolving the actual distribution source. No local recording is sent.
    async beginRankedPlay(request,revisionId,replayJudgeVersion=REPLAY_JUDGE_VERSION){
      if(!writeConfigured)fail(503,'not_configured');
      if(request.headers.get('origin')!==gameOrigin)fail(403,'origin_not_allowed');
      const auth=await verifiedSession(request);
      const play=await live({revisionId},()=>store.beginRankedPlay({actorId:auth.actorId,sessionId:auth.sessionId,revisionId,replayJudgeVersion:ensureMode(replayJudgeVersion)}));
      if(!play)fail(404,'not_found');
      return play;
    },
    // Public catalog seam. Use the calling request and don't infer publication from hash existence.
    async boardState({mapHashes,request}){
      if(!readConfigured)fail(503,'not_configured');
      if(!await readAllowed(request))return [];
      return live({mapHashes},()=>[...store.boardState(mapHashes)]);
    },
    async fetch(request){
      const url=new URL(request.url), p=url.pathname;
      const target=p===MAP_SCORE_START_ROUTE||p===SCORE_SUBMISSION_ROUTE||p===BOARD||p.startsWith(BOARD+'/');
      if(!target)return reply(404,{code:'not_found'});
      try{
        if(p===MAP_SCORE_START_ROUTE){
          if(request.method!=='POST')fail(405,'post_required');
          if(!writeConfigured)fail(503,'not_configured');
          if(request.headers.get('origin')!==gameOrigin)fail(403,'origin_not_allowed');
          const {actorId,sessionId}=await verifiedSession(request);
          const fingerprint=await boundedJson(request,768);
          const fields=['assetRevision','chartDigest','audioDigest'];
          const explicit=Object.hasOwn(fingerprint??{},'judgeVersion');
          const hasRelease=Object.hasOwn(fingerprint??{},'release'),release=hasRelease?rankReleaseSelection(fingerprint.release):null;
          if(!keys(fingerprint,[...fields,...explicit?['judgeVersion']:[],...hasRelease?['release']:[]])||
             !fields.every(f=>validMapHash(fingerprint[f]))||hasRelease&&!release)
            fail(422,'chart_revision_unavailable');
          const replayJudgeVersion=ensureMode(explicit?fingerprint.judgeVersion:REPLAY_JUDGE_VERSION);
          const play=await live({fingerprint,release},()=>store.beginRankedPlay({actorId,sessionId,fingerprint,release,replayJudgeVersion}));
          if(!play)fail(404,'chart_revision_unavailable');
          return reply(201,play);
        }
        if(p===SCORE_SUBMISSION_ROUTE){
          if(request.method!=='POST')fail(405,'post_required');
          if(!writeConfigured)fail(503,'not_configured');
          if(request.headers.get('origin')!==gameOrigin)fail(403,'origin_not_allowed');
          const {actorId,sessionId}=await verifiedSession(request);
          const b=await boundedJson(request);
          if(!b?.replay)fail(422,'replay_required');
          if(!keys(b,['schema','audience','mapHash','revisionId','playTicket','overview','replay'])||
             b.schema!==MAP_SCORE_SCHEMA||b.audience!==SCORE_PUBLIC_AUDIENCE||!validMapHash(b.mapHash)||
             !validRankRevision(b.revisionId)||!validPlayTicket(b.playTicket))fail(422,'unsupported_submission');
          if(!keys(b.overview,overviewFields)||overviewFields.some(k=>typeof b.overview[k]!=='string'||b.overview[k].length>1024))
            fail(422,'invalid_overview');
          const replayJudgeVersion=ensureMode(b.replay.judgeVersion);
          const r=validateScoreReplay(b.replay,{allowNote:noteReady}), play={actorId,sessionId,revisionId:b.revisionId,playTicket:b.playTicket,replayJudgeVersion};
          if(!store.checkedPlay(play))fail(422,'chart_revision_unavailable');
          const revision=await live({revisionId:b.revisionId},()=>store.visibleRevision(b.revisionId));
          if(!revision||revision.map_hash!==b.mapHash)fail(422,'chart_revision_unavailable');
          const verified=await verifyReplay(judgeModule,r,revision);
          const {id,created}=await live({revisionId:b.revisionId},()=>store.commitVerified({...play,...verified,mapHash:b.mapHash,overview:snapshotOverview(b.overview)}));
          return reply(created?201:200,{ok:true,mapHash:b.mapHash,submissionId:id});
        }
        if(request.method!=='GET')fail(405,'get_required');
        if(!readConfigured)fail(503,'not_configured');
        if(!await readAllowed(request))fail(403,'view_not_allowed');
        const [limit,offset]=pageSize(url);
        const page=(rows,key,extra={})=>reply(200,{...extra,[key]:rows.slice(0,limit),nextOffset:rows.length>limit?offset+limit:null});
        const judges=url.searchParams.getAll('judge');
        if(judges.length>1||judges.length&&judges[0]!=='note'&&judges[0]!=='lane')fail(400,'invalid_judge');
        const mode=judges[0]==='note'?NOTE_REPLAY_JUDGE_VERSION:REPLAY_JUDGE_VERSION;
        if(p===BOARD){ensureMode(mode);return page(await live({},()=>store.boards(limit+1,offset,mode)),'scoreboards',
          mode===NOTE_REPLAY_JUDGE_VERSION?{replayJudgeVersion:mode}:{});}
        const path=p.slice(BOARD.length+1).split('/');
        const [mapHash,route,id,read]=path;
        if(!validMapHash(mapHash)||route!=='entries')fail(404,'not_found');
        if(path.length===2){
          ensureMode(mode);const data=await live({mapHashes:[mapHash]},()=>store.entries(mapHash,limit+1,offset,mode));
          if(!data)fail(404,'not_found');
          return page(data.entries,'entries',{mapHash,rankedChartId:mapHash,overview:data.overview,...mode===NOTE_REPLAY_JUDGE_VERSION&&{replayJudgeVersion:mode},
            ...noteReady&&{replayJudgeVersions:[REPLAY_JUDGE_VERSION,NOTE_REPLAY_JUDGE_VERSION]}});
        }
        if(path.length!==4||read!=='replay'||!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(+id))fail(404,'not_found');
        if(judges.length)fail(400,'invalid_judge');
        const data=await live({mapHashes:[mapHash]},()=>store.replay(mapHash,+id));
        if(!data)fail(404,'not_found');
        return reply(200,data);
      }catch(e){
        if(e instanceof Invalid)return reply(e.status,{code:e.message});
        return reply(503,{code:p===SCORE_SUBMISSION_ROUTE?'submission_unavailable':'board_unavailable'});
      }
    }
  };
}

// Offline maintenance only. Legacy aliases are inputs to a verified mapping, never public routes.
// The operator must attest that the exact chart AND old audio/asset identity are linked,
// not infer the link from a displayed title or from chartDigest alone.
export async function migrateLegacyScores(database,store,{judgeModule,mappings,limit=100,afterId=0}={}){
  if(!isPinnedJudge(judgeModule)||!Array.isArray(mappings)||!Number.isSafeInteger(limit)||limit<1||limit>1000||
    !Number.isSafeInteger(afterId)||afterId<0)throw new Error('Invalid maintenance configuration');
  const seen=new Map();
  for(const m of mappings){
    if(!validRankedChartId(m?.legacyChartId)||!validRankRevision(m.revisionId)||!validMapHash(m.chartDigest)||
       !validMapHash(m.audioDigest)||!validRankRevision(m.assetRevision))throw new Error('Explicit exact revision mapping required');
    const key=m.legacyChartId+'\n'+m.chartDigest;
    if(seen.has(key))throw new Error('Ambiguous legacy mapping');
    seen.set(key,m);
  }
  // Early prototype had no audience field. It was never public.
  const columns=database.prepare('PRAGMA table_info(ne_verified_play_v1)').all();
  if(!columns.some(c=>c.name==='audience'))return {scanned:0,migrated:0,reused:0,skipped:0,nextAfterId:null};
  const rows=database.prepare(`SELECT id,actor_id,chart_id,chart_digest,judge_version,replay_digest,replay_json
    FROM ne_verified_play_v1 WHERE id>? AND audience=? ORDER BY id LIMIT ?`).all(afterId,SCORE_PUBLIC_AUDIENCE,limit+1);
  const report={scanned:0,migrated:0,reused:0,skipped:0,nextAfterId:rows.length>limit?rows[limit-1].id:null};
  for(const old of rows.slice(0,limit)){
    report.scanned++;
    const m=seen.get(old.chart_id+'\n'+old.chart_digest);
    if(!m||old.judge_version!==REPLAY_JUDGE_VERSION||!validActor(old.actor_id)||
      typeof old.replay_json!=='string'||encoder.encode(old.replay_json).length>SCORE_SUBMISSION_MAX_BYTES){
      report.skipped++;continue;
    }
    const rev=store.visibleRevision(m.revisionId);
    if(!rev||rev.chart_digest!==m.chartDigest||rev.audio_digest!==m.audioDigest||rev.asset_revision!==m.assetRevision||
      await digest(encoder.encode(old.replay_json))!==old.replay_digest){report.skipped++;continue;}
    try{
      const replay=validateScoreReplay(JSON.parse(old.replay_json));
      const verified=await verifyReplay(judgeModule,replay,rev);
      const result=store.commitLegacy({...verified,v1Id:old.id,actorId:old.actor_id,revisionId:m.revisionId,
        mapHash:rev.map_hash,overview:unpackOverview(rev.overview_key)});
      if(result.created)report.migrated++;else report.reused++;
    }catch(e){if(!(e instanceof Invalid)&&!(e instanceof SyntaxError))throw e;report.skipped++;}
  }
  return report;
}
