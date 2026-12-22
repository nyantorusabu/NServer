// This module owns only the ranking index, verified inputs and short-lived play receipts.
// Published state is rechecked by the host's version registry, not mirrored from a client.
import {createHash,randomUUID} from 'node:crypto';
import {REPLAY_JUDGE_VERSION,NOTE_REPLAY_JUDGE_VERSION,replayChartDigest} from '../web/replay.mjs';
import {mapContentHash} from '../web/map-hash.mjs';
import {SCORE_PUBLIC_AUDIENCE} from '../web/score-submission.mjs';
import {validMapHash,validPlayTicket,validRankRevision} from '../web/map-score-submission.mjs';
import {fail} from './handler.mjs';
import {overviewDifferences,overviewKey,unpackOverview} from './overview.mjs';

export const MAX_CHART_BYTES=10_000_000;
const MAX_TICKET_AGE=6*60*60*1000;
const encode=new TextEncoder();
const validActor=id=>Number.isSafeInteger(id)&&id>0;
const sessionBinding=id=>createHash('sha256').update('ne013-play-session/v2\0').update(id).digest('hex');
const sessionIdOK=id=>typeof id==='string'&&id.length>0&&id.length<=256;
const ordinalOK=n=>Number.isSafeInteger(n)&&n>=0&&n<=32767;
const itemVersionOK=v=>typeof v==='string'&&v.length>0&&v.length<=64&&v===v.trim()&&v!=='.'&&v!=='..'&&!/[\\/\x00-\x1f\x7f]/.test(v);
const validSource=s=>validRankRevision(s?.itemId)&&itemVersionOK(s?.itemVersion)&&ordinalOK(s?.ordinal)&&
  validRankRevision(s?.assetRevision)&&validMapHash(s?.audioDigest)&&['rlmap','rlpack'].includes(s?.format);
export const readLocator=r=>({revisionId:r.revision_id,itemId:r.item_id,itemVersion:r.item_version,ordinal:r.ordinal,
  assetRevision:r.asset_revision,chartDigest:r.chart_digest,audioDigest:r.audio_digest});
const sourceLocator=r=>({...readLocator(r),mapHash:r.map_hash,format:r.format,judgeVersion:r.judge_version});
const NOTE_RECEIPT_BASE=2**52;
const versionOK=v=>v===REPLAY_JUDGE_VERSION||v===NOTE_REPLAY_JUDGE_VERSION;
const titleOf=s=>typeof s==='string'?s.replace(/[\u0000-\u001F\u007F]/g,' ').trim():'';
const showSource=(revision,title)=>title?{format:revision.format,workId:revision.item_id,
  version:revision.item_version,title,ordinal:revision.ordinal}:null;
function publicReceipt(id,mode){
  if(!Number.isSafeInteger(id)||id<1||id>=NOTE_RECEIPT_BASE)throw new Error('Ranking receipt capacity exceeded');
  return id+(mode===NOTE_REPLAY_JUDGE_VERSION?NOTE_RECEIPT_BASE:0);
}
const rankOrder='score DESC,just_percent DESC,id ASC';
const asChartJson=chart=>JSON.stringify(chart,(_,v)=>Object.is(v,-0)?JSON.rawJSON('-0'):v);
function transaction(db,body,{write=true}={}){
  db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
  try{const result=body();db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}
}

export function createMapScoreStore(database,{isPublishedRevision,now=Date.now}={}){
  if(typeof isPublishedRevision!=='function')throw new Error('Published-source authority is required');
  database.exec('PRAGMA foreign_keys=ON');
  if(database.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw new Error('Foreign keys required');
  transaction(database,()=>{ database.exec(`
    CREATE TABLE IF NOT EXISTS ne_rank_revision_v2(
      revision_id TEXT PRIMARY KEY,item_id TEXT NOT NULL,item_version TEXT NOT NULL,
      ordinal INTEGER NOT NULL,format TEXT NOT NULL CHECK(format IN ('rlmap','rlpack')),
      asset_revision TEXT NOT NULL,audio_digest TEXT NOT NULL,chart_digest TEXT NOT NULL,
      map_hash TEXT NOT NULL,judge_version TEXT NOT NULL,chart_json TEXT NOT NULL,
      overview_key TEXT NOT NULL,UNIQUE(item_id,item_version,ordinal),
      UNIQUE(revision_id,map_hash,chart_digest,judge_version)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ne_rank_variant_map_v2 ON ne_rank_revision_v2(judge_version,map_hash,revision_id);
    CREATE INDEX IF NOT EXISTS ne_rank_exact_fingerprint_v2 ON ne_rank_revision_v2(judge_version,asset_revision,chart_digest,audio_digest);
    CREATE TABLE IF NOT EXISTS ne_rank_score_v2(
      id INTEGER PRIMARY KEY AUTOINCREMENT,actor_id INTEGER NOT NULL CHECK(actor_id>0),
      revision_id TEXT NOT NULL,map_hash TEXT NOT NULL,chart_digest TEXT NOT NULL,judge_version TEXT NOT NULL,
      legacy_v1_id INTEGER CHECK(legacy_v1_id>0),
      replay_digest TEXT NOT NULL,replay_json TEXT NOT NULL CHECK(json_valid(replay_json)),
      audience TEXT NOT NULL CHECK(audience IN ('public-score-and-replay','private')),
      overview_key TEXT NOT NULL,score INTEGER NOT NULL,rank TEXT NOT NULL,
      just_percent REAL NOT NULL,judgments TEXT NOT NULL,
      FOREIGN KEY(revision_id,map_hash,chart_digest,judge_version)
        REFERENCES ne_rank_revision_v2(revision_id,map_hash,chart_digest,judge_version),
      UNIQUE(actor_id,revision_id,replay_digest)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ne_rank_entries_map_v2
      ON ne_rank_score_v2(map_hash,judge_version,audience,score DESC,just_percent DESC,id);
    CREATE INDEX IF NOT EXISTS ne_rank_vote_actor_v2
      ON ne_rank_score_v2(map_hash,judge_version,audience,actor_id,id DESC);
    CREATE TABLE IF NOT EXISTS ne_rank_play_v2(
      ticket TEXT PRIMARY KEY,actor_id INTEGER NOT NULL,session_binding TEXT NOT NULL,
      revision_id TEXT NOT NULL REFERENCES ne_rank_revision_v2(revision_id),
      expires_at INTEGER NOT NULL,submission_id INTEGER REFERENCES ne_rank_score_v2(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ne_rank_ticket_expiry_v2 ON ne_rank_play_v2(expires_at);
    CREATE TABLE IF NOT EXISTS ne_rank_legacy_v2(
      v1_id INTEGER PRIMARY KEY,score_id INTEGER NOT NULL REFERENCES ne_rank_score_v2(id)
    ) STRICT;
  `);
  // Note tickets and scores are separate. Rollback Lane readers and writers
  // retain their original table names, rows, IDs and legacy migrations.
  database.exec(`
    CREATE TABLE IF NOT EXISTS ne_rank_note_score_v2(
      id INTEGER PRIMARY KEY AUTOINCREMENT,actor_id INTEGER NOT NULL CHECK(actor_id>0),
      revision_id TEXT NOT NULL,map_hash TEXT NOT NULL,chart_digest TEXT NOT NULL,judge_version TEXT NOT NULL,
      replay_digest TEXT NOT NULL,replay_json TEXT NOT NULL CHECK(json_valid(replay_json)),
      audience TEXT NOT NULL CHECK(audience IN ('public-score-and-replay','private')),
      overview_key TEXT NOT NULL,score INTEGER NOT NULL,rank TEXT NOT NULL,
      just_percent REAL NOT NULL,judgments TEXT NOT NULL,
      FOREIGN KEY(revision_id,map_hash,chart_digest,judge_version)
        REFERENCES ne_rank_revision_v2(revision_id,map_hash,chart_digest,judge_version),
      UNIQUE(actor_id,revision_id,replay_digest)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ne_rank_note_entries_map_v2
      ON ne_rank_note_score_v2(map_hash,judge_version,audience,score DESC,just_percent DESC,id);
    CREATE INDEX IF NOT EXISTS ne_rank_note_vote_actor_v2
      ON ne_rank_note_score_v2(map_hash,judge_version,audience,actor_id,id DESC);
    CREATE TABLE IF NOT EXISTS ne_rank_note_play_v2(
      ticket TEXT PRIMARY KEY,actor_id INTEGER NOT NULL,session_binding TEXT NOT NULL,
      revision_id TEXT NOT NULL REFERENCES ne_rank_revision_v2(revision_id),
      expires_at INTEGER NOT NULL,submission_id INTEGER REFERENCES ne_rank_note_score_v2(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ne_rank_note_ticket_expiry_v2 ON ne_rank_note_play_v2(expires_at);
    CREATE TABLE IF NOT EXISTS ne_rank_revision_source_v1(
      revision_id TEXT PRIMARY KEY REFERENCES ne_rank_revision_v2(revision_id),
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160)
    ) STRICT;
  `);
  for(const table of ['ne_rank_play_v2','ne_rank_score_v2','ne_rank_note_play_v2','ne_rank_note_score_v2']){
    if(!database.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name==='has_source'))
      database.exec('ALTER TABLE '+table+' ADD COLUMN has_source INTEGER NOT NULL DEFAULT 0 CHECK(has_source IN (0,1))');
  }
  });

  const variantMeta='revision_id,item_id,item_version,ordinal,format,asset_revision,audio_digest,chart_digest,map_hash,judge_version,overview_key';
  const q=sql=>database.prepare(sql);
  const variant=q('SELECT '+variantMeta+',chart_json FROM ne_rank_revision_v2 WHERE revision_id=?');
  const variantKey=q('SELECT '+variantMeta+' FROM ne_rank_revision_v2 WHERE item_id=? AND item_version=? AND ordinal=?');
  const mapVariants=q('SELECT '+variantMeta+' FROM ne_rank_revision_v2 WHERE judge_version=? AND map_hash=? ORDER BY revision_id');
  const allVariants=q('SELECT '+variantMeta+' FROM ne_rank_revision_v2 WHERE judge_version=? ORDER BY map_hash,revision_id');
  const exact=q('SELECT '+variantMeta+' FROM ne_rank_revision_v2 WHERE judge_version=? AND asset_revision=? AND chart_digest=? AND audio_digest=?');
  const addVariant=q('INSERT INTO ne_rank_revision_v2('+variantMeta+',chart_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const priorMigration=q('SELECT score_id FROM ne_rank_legacy_v2 WHERE v1_id=?');
  const recordMigration=q('INSERT INTO ne_rank_legacy_v2(v1_id,score_id) VALUES (?,?)');
  const sourceTitle=q('SELECT title FROM ne_rank_revision_source_v1 WHERE revision_id=?');
  const addTitle=q('INSERT INTO ne_rank_revision_source_v1(revision_id,title) VALUES (?,?)');
  const scope="map_hash=? AND judge_version=? AND audience=? AND revision_id IN (SELECT value FROM json_each(?))";
  const partition=(score,play,legacy)=>({
    ticket:q('SELECT * FROM '+play+' WHERE ticket=?'),
    issue:q('INSERT INTO '+play+'(ticket,actor_id,session_binding,revision_id,expires_at,has_source) VALUES (?,?,?,?,?,?)'),
    consume:q('UPDATE '+play+' SET submission_id=? WHERE ticket=? AND submission_id IS NULL'),
    expire:q('DELETE FROM '+play+' WHERE expires_at<=?'),
    duplicate:q('SELECT id,audience FROM '+score+' WHERE actor_id=? AND revision_id=? AND replay_digest=?'),
    receipt:q('SELECT id,replay_digest,audience FROM '+score+' WHERE id=?'),
    add:q('INSERT INTO '+score+'(actor_id,revision_id,map_hash,chart_digest,judge_version,'+
      (legacy?'legacy_v1_id,':'')+'replay_digest,replay_json,audience,overview_key,score,rank,just_percent,judgments,has_source) VALUES ('+
      Array.from({length:legacy?15:14},()=>'?').join(',')+') RETURNING id'),
    // Note votes cannot reorder the existing Lane board when a new input mode is enabled.
    winner:q(`WITH latest AS (SELECT overview_key,row_number() OVER(PARTITION BY actor_id ORDER BY
      ${legacy?'(legacy_v1_id IS NULL) DESC,coalesce(legacy_v1_id,id) DESC,':''} id DESC) n
      FROM ${score} WHERE ${scope})
      SELECT overview_key FROM latest WHERE n=1 GROUP BY overview_key ORDER BY count(*) DESC,overview_key COLLATE BINARY ASC LIMIT 1`),
    scores:q('SELECT id,revision_id,score,rank,just_percent,judgments,overview_key,has_source FROM '+score+' WHERE '+scope+' ORDER BY '+rankOrder+' LIMIT ? OFFSET ?'),
    replay:q('SELECT id,revision_id,replay_json,overview_key,has_source FROM '+score+' WHERE '+scope+' AND id=?')
  });
  const parts=new Map([[REPLAY_JUDGE_VERSION,partition('ne_rank_score_v2','ne_rank_play_v2',true)],
    [NOTE_REPLAY_JUDGE_VERSION,partition('ne_rank_note_score_v2','ne_rank_note_play_v2',false)]]);
  const dbUtf8=database.prepare('PRAGMA encoding').get().encoding;
  if(dbUtf8!=='UTF-8')throw new Error('UTF-8 database is needed for stable overview ties');

  const published=r=>{
    if(!r||r.judge_version!==REPLAY_JUDGE_VERSION)return false;
    const flag=isPublishedRevision(sourceLocator(r));
    if(typeof flag!=='boolean')throw new Error('Source must synchronously return authoritative publication status');
    return flag;
  };
  const scopeFor=(mapHash,variants)=>[mapHash,REPLAY_JUDGE_VERSION,SCORE_PUBLIC_AUDIENCE,JSON.stringify(variants.map(r=>r.revision_id))];
  const visible=mapHash=>mapVariants.all(REPLAY_JUDGE_VERSION,mapHash).filter(published);
  const baseOverview=(part,scope,variants)=>unpackOverview(part.winner.get(...scope)?.overview_key??variants[0].overview_key);
  const insert=(r,data,legacyId=null,hasSource=false)=>{
    const mode=data.replayJudgeVersion??REPLAY_JUDGE_VERSION,part=parts.get(mode);
    if(!part)fail(422,'unsupported_judge');
    const previous=part.duplicate.get(data.actorId,r.revision_id,data.replayDigest);
    if(previous){
      // Never upgrade a private record by replaying the same request.
      if(previous.audience!==SCORE_PUBLIC_AUDIENCE)fail(409,'submission_not_public');
      return {id:publicReceipt(previous.id,mode),localId:previous.id,created:false};
    }
    const row=part.add.get(data.actorId,r.revision_id,r.map_hash,r.chart_digest,r.judge_version,
      ...(mode===REPLAY_JUDGE_VERSION?[legacyId]:[]),data.replayDigest,
      data.replayJson,SCORE_PUBLIC_AUDIENCE,overviewKey(data.overview),data.summary.score,data.summary.rank,data.summary.justPercent,
      JSON.stringify(data.summary.counts),Number(hasSource));
    return {id:publicReceipt(row.id,mode),localId:row.id,created:true};
  };
  const readSnapshot=work=>transaction(database,work,{write:false});
  const checkedPlay=({actorId,sessionId,revisionId,playTicket,replayJudgeVersion=REPLAY_JUDGE_VERSION})=>{
    if(!validActor(actorId)||!sessionIdOK(sessionId)||!validPlayTicket(playTicket))return null;
    const t=parts.get(replayJudgeVersion)?.ticket.get(playTicket);
    return t&&t.actor_id===actorId&&t.session_binding===sessionBinding(sessionId)&&t.revision_id===revisionId&&t.expires_at>now()?t:null;
  };
  return {
    sourceCandidates({mapHashes,fingerprint,release,revisionId}={}){
      let rows;
      if(revisionId){const row=variant.get(revisionId);rows=row?[row]:[];}
      else if(fingerprint&&release){const row=variantKey.get(release.itemId,release.itemVersion,release.ordinal);rows=row?[row]:[];}
      else if(fingerprint)rows=exact.all(REPLAY_JUDGE_VERSION,fingerprint.assetRevision,fingerprint.chartDigest,fingerprint.audioDigest);
      else if(mapHashes)rows=[...new Set(mapHashes)].flatMap(h=>mapVariants.all(REPLAY_JUDGE_VERSION,h));
      else rows=allVariants.all(REPLAY_JUDGE_VERSION);
      return rows.map(sourceLocator);
    },
    async registerRevision(s){
      // Call only on trusted decoder/project registry output after distribution review.
      // Reject unsupported event/plugin formats upstream; supplied references are not a public route.
      if(!validRankRevision(s?.revisionId)||!validSource(s)||s.judgeVersion!==REPLAY_JUDGE_VERSION||
         s.engine!=='ne013'||s.approved!==true||!s.chart||s.hasMods!==false)throw new Error('Unapproved ranked revision');
      const source={...s,overview:overviewKey(s.overview)};
      const title=titleOf(s.catalogTitle);
      if(s.catalogTitle!==undefined&&(!title||title.length>160))throw new Error('Invalid registered release title');
      const chartJson=asChartJson(s.chart);
      if(!chartJson||encode.encode(chartJson).length>MAX_CHART_BYTES)throw new Error('Ranked chart too large');
      const chart=JSON.parse(chartJson);
      const mapHash=await mapContentHash(chart,undefined,{hasMods:source.hasMods});
      if(!mapHash||(source.mapHash!==undefined&&source.mapHash!==mapHash))throw new Error('Unrankable or unexpected Map content');
      const chartDigest=await replayChartDigest(chart);
      if(source.chartDigest!==undefined&&source.chartDigest!==chartDigest)throw new Error('Unexpected replay chart revision');
      const {revisionId,itemId,itemVersion,ordinal,format,assetRevision,audioDigest,judgeVersion,overview}=source;
      const params=[revisionId,itemId,itemVersion,ordinal,format,assetRevision,audioDigest,chartDigest,mapHash,judgeVersion,overview,chartJson];
      return transaction(database,()=>{
        const old=variant.get(revisionId),mapped=variantKey.get(itemId,itemVersion,ordinal);
        if(old||mapped){
          if(!old||Object.values(old).some((v,i)=>v!==params[i]))throw new Error('Ranked revision is immutable');
        }else addVariant.run(...params);
        if(title){
          const prior=sourceTitle.get(revisionId);
          if(prior&&prior.title!==title)throw new Error('Ranked source display is immutable');
          if(!prior)addTitle.run(revisionId,title);
        }
        return {mapHash,rankedChartId:mapHash,...readLocator(variant.get(revisionId))};
      });
    },
    beginRankedPlay({actorId,sessionId,revisionId,fingerprint,release,replayJudgeVersion=REPLAY_JUDGE_VERSION}){
      if(!versionOK(replayJudgeVersion))return null;
      if(!validActor(actorId)||!sessionIdOK(sessionId)||(!validRankRevision(revisionId)&&!fingerprint))return null;
      const expiry=now()+MAX_TICKET_AGE;
      return transaction(database,()=>{
        let r;
        if(fingerprint){
          if(release){
           // A public address specifies which licensed release to validate. Labels, account
           // ownership and product permission come only from the trusted resolved record.
           r=variantKey.get(release.itemId,release.itemVersion,release.ordinal);
           if(r?.judge_version!==REPLAY_JUDGE_VERSION||r.asset_revision!==fingerprint.assetRevision||
             r.chart_digest!==fingerprint.chartDigest||r.audio_digest!==fingerprint.audioDigest)return null;
          }else{
           const variants=exact.all(REPLAY_JUDGE_VERSION,fingerprint.assetRevision,fingerprint.chartDigest,fingerprint.audioDigest).filter(published);
           if(variants.length!==1)return null; // An unlabeled copy cannot invent its Pack.
           [r]=variants;
          }
        }else r=variant.get(revisionId);
        if(!published(r))return null;
        const playTicket=randomUUID();
        const source=showSource(r,sourceTitle.get(r.revision_id)?.title);
        parts.get(replayJudgeVersion).issue.run(playTicket,actorId,sessionBinding(sessionId),r.revision_id,expiry,Number(Boolean(source)));
        return {mapHash:r.map_hash,playTicket,expiresAt:expiry,revision:readLocator(r),revisionId:r.revision_id,
          replayJudgeVersion,...source&&{source}};

      });
    },
    purgeExpiredTickets(){return transaction(database,()=>[...parts.values()].reduce((n,part)=>n+Number(part.expire.run(now()).changes),0));},
    visibleRevision(revisionId){
      const r=validRankRevision(revisionId)?variant.get(revisionId):null;
      return published(r)?r:null;
    },
    checkedPlay,
    commitVerified(data){
      return transaction(database,()=>{
        const mode=data.replayJudgeVersion??REPLAY_JUDGE_VERSION,part=parts.get(mode);
        const play=checkedPlay(data), r=variant.get(data.revisionId);
        if(!part||!play||!published(r)||r.map_hash!==data.mapHash||r.chart_digest!==data.chartDigest)fail(422,'chart_revision_unavailable');
        if(play.submission_id!==null){
          const same=part.receipt.get(play.submission_id);
          if(same?.replay_digest!==data.replayDigest||same.audience!==SCORE_PUBLIC_AUDIENCE)fail(409,'play_already_submitted');
          return {id:publicReceipt(same.id,mode),created:false};
        }
        const result=insert(r,data,null,play.has_source===1);
        if(part.consume.run(result.localId,play.ticket).changes!==1)throw new Error('Ticket was already consumed');
        return {id:result.id,created:result.created};
      });
    },
    commitLegacy(data){
      return transaction(database,()=>{
        const r=variant.get(data.revisionId);
        if(!published(r)||r.map_hash!==data.mapHash||r.chart_digest!==data.chartDigest)fail(422,'chart_revision_unavailable');
        const prior=priorMigration.get(data.v1Id);
        if(prior)return {id:prior.score_id,created:false};
        const result=insert(r,{...data,replayJudgeVersion:REPLAY_JUDGE_VERSION},data.v1Id);
        recordMigration.run(data.v1Id,result.localId);
        return {id:result.id,created:result.created};
      });
    },
    boardState(mapHashes){
      if(!Array.isArray(mapHashes)||mapHashes.length>128||!mapHashes.every(validMapHash))throw new Error('Invalid hash set');
      return readSnapshot(()=>new Set([...new Set(mapHashes)].filter(h=>visible(h).length)));
    },
    boards(limit,offset,mode=REPLAY_JUDGE_VERSION){return readSnapshot(()=>{
      const part=parts.get(mode);if(!part)return [];
      const groups=new Map();
      for(const r of allVariants.all(REPLAY_JUDGE_VERSION)){
        if(!published(r))continue;
        let v=groups.get(r.map_hash);if(!v){v=[];groups.set(r.map_hash,v);}v.push(r);
      }
      return [...groups].slice(offset,offset+limit).map(([mapHash,v])=>{
        const overview=baseOverview(part,scopeFor(mapHash,v),v);
        return {mapHash,rankedChartId:mapHash,overview,title:overview.title,difficulty:overview.difficulty};
      });
    });},
    entries(mapHash,limit,offset,mode=REPLAY_JUDGE_VERSION){return readSnapshot(()=>{
      const part=parts.get(mode);if(!part)return null;
      const v=visible(mapHash);
      if(!v.length)return null;
      const scope=scopeFor(mapHash,v),overview=baseOverview(part,scope,v);
      const variants=new Map(v.map(r=>[r.revision_id,r]));
      const titles=new Map();
      return {overview,entries:part.scores.all(...scope,limit,offset).map((r,i)=>{
        if(r.has_source===1&&!titles.has(r.revision_id))titles.set(r.revision_id,sourceTitle.get(r.revision_id)?.title);
        const source=r.has_source===1&&showSource(variants.get(r.revision_id),titles.get(r.revision_id));
        return {submissionId:publicReceipt(r.id,mode),rankedChartId:mapHash,mapHash,position:offset+i+1,score:r.score,rank:r.rank,
          counts:JSON.parse(r.judgments),justPercent:r.just_percent,replayJudgeVersion:mode,
          overviewDifferences:overviewDifferences(overview,unpackOverview(r.overview_key)),...source&&{source}};
      })};
    });},
    replay(mapHash,submissionId){return readSnapshot(()=>{
      if(!Number.isSafeInteger(submissionId)||submissionId<1||submissionId===NOTE_RECEIPT_BASE)return null;
      const note=submissionId>NOTE_RECEIPT_BASE, mode=note?NOTE_REPLAY_JUDGE_VERSION:REPLAY_JUDGE_VERSION;
      const part=parts.get(mode),v=visible(mapHash);
      if(!v.length)return null;
      const scope=scopeFor(mapHash,v), r=part.replay.get(...scope,note?submissionId-NOTE_RECEIPT_BASE:submissionId);
      if(!r)return null;
      const overview=baseOverview(part,scope,v), revision=v.find(item=>item.revision_id===r.revision_id);
      const replay=JSON.parse(r.replay_json);
      if(replay.judgeVersion!==mode)return null;
      const source=r.has_source===1&&showSource(revision,sourceTitle.get(r.revision_id)?.title);
      return {mapHash,rankedChartId:mapHash,submissionId,overview,replayJudgeVersion:mode,
        overviewDifferences:overviewDifferences(overview,unpackOverview(r.overview_key)),revision:readLocator(revision),replay,...source&&{source}};
    });}
  };
}
