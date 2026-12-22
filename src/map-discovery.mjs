import {randomUUID} from 'node:crypto';
import {normalizeMapText} from './map-search-text.mjs';
import {discoveryHeaders,relayUUID} from './scratch-relay.mjs';

// This model owns discovery text, source/game filters, sorting, search cursors and Recent.
const cmp=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
const tie=(a,b)=>cmp(a.sort,b.sort)||cmp(a.item.source,b.item.source)||cmp(String(a.item.id),String(b.item.id));
const fail=(status,code,message,metadata)=>Response.json({error:{code,message},...metadata},{status,headers:discoveryHeaders});
const bad=()=>fail(400,'RELAY_BAD_PARAMETERS','検索語、出典、ゲーム、またはページ指定を確認してください。');
const expired=()=>fail(409,'RELAY_CURSOR_EXPIRED','一覧が更新されました。検索の最初から再読み込みしてください。');
const formats=new Set(['rlmap','rlpack','ndnt']), maxLocal=4000, maxResident=20_000;
export const DISCOVERY_ROUTE='/api/relay/maps';
export const RECENT_ROUTE=DISCOVERY_ROUTE+'/recent';
export const DETAIL_ROUTE=DISCOVERY_ROUTE+'/detail';
const validMapKey=v=>typeof v==='string'&&/^(?:row|pack|ndnt):[0-9]{1,12}$/.test(v);
const validRevision=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sameWork=(a,b)=>a.item.source===b.item.source&&a.item.id===b.item.id;
const byPosition=(a,b)=>sameWork(a,b)?a.item.position-b.item.position:tie(a,b);
function score(fields,q){
 if(!q)return 0;
 if(fields.some(f=>f===q))return 0;
 if(fields.some(f=>f.startsWith(q)))return 1;
 const terms=q.split(/\s+/u),tokens=new Set(fields.flatMap(t=>t.split(/[^\p{L}\p{N}]+/u)));
 if(terms.every(w=>tokens.has(w)))return 2;
 return terms.every(w=>fields.some(f=>f.includes(w)))?3:4;
}
function mapRelevance(title,parentFields,query){
 const direct=score(title?[normalizeMapText(title)]:[],query);
 return direct<4?direct:Math.max(2,score(parentFields,query));
}
function mapFields({source,id,revision,mapKey,version}){
 const params=new URLSearchParams({source,id:String(id),revision,mapKey,...(version?{version}:{})});
 return {key:[source,id,revision,mapKey].join(':'),mapUrl:DETAIL_ROUTE+'?'+params.toString()};
}
function byRating(a,b){
 const x=a.item.rating,y=b.item.rating;
 if(!x||!y)return Number(!x)-Number(!y)||byPosition(a,b);
 return y.average-x.average||y.count-x.count||byPosition(a,b);
}
function byLatest(a,b){
 const x=a.item.publishedAt,y=b.item.publishedAt;
 if(!x||!y)return Number(!x)-Number(!y)||byPosition(a,b);
 return cmp(y,x)||byPosition(a,b);
}
function sortPopular(items){
 // Counts are not comparable across platforms, or natively per-Map. Rank distinct parent works
 // within each source, without letting a large pack inflate either the denominator or its score.
 const bySource=new Map();
 for(const e of items){
  if(!e.item.popularity)continue;
  const source=e.item.source,group=bySource.get(source)??new Map();
  group.set(e.item.id,e.item.popularity.value);bySource.set(source,group);
 }
 const rank=new Map();
 for(const [source,group] of bySource){
  const sorted=[...group].sort((a,b)=>b[1]-a[1]||cmp(String(a[0]),String(b[0])));
  let r=0;
  sorted.forEach(([id,value],i)=>{if(i&&value!==sorted[i-1][1])r=i;rank.set(source+':'+id,r);});
 }
 return items.sort((a,b)=>{
  const ar=rank.get(a.item.source+':'+a.item.id),br=rank.get(b.item.source+':'+b.item.id);
  if(ar===undefined||br===undefined)return Number(ar===undefined)-Number(br===undefined)||byPosition(a,b);
  return ar*bySource.get(b.item.source).size-br*bySource.get(a.item.source).size||byPosition(a,b);
 });
}
function neCard(row){
 if(!relayUUID.test(row.root_id)||!formats.has(row.format)||!validMapKey(row.map_key)||!validRevision(row.digest))throw Error('Invalid published Map index');
 const id=row.root_id,detailUrl='/api/hub/catalog/'+id,count=Number(row.rating_count??0);
 const publishedAt=Number.isSafeInteger(row.first_published)&&row.first_published>0?new Date(row.first_published).toISOString():null;
 const mapTitle=row.map_title||null,title=mapTitle??row.title,difficulties=JSON.parse(row.difficulties);
 const {key,mapUrl}=mapFields({source:'ne',id,revision:row.digest,mapKey:row.map_key,version:row.version});
 return {sort:normalizeMapText(title),mapTitle,item:{key,mapUrl,source:'ne',id,title,author:row.author,game:row.format==='ndnt'?'nodenote':'nelaser',
  thumbnail:null,detailUrl,downloadUrl:detailUrl+'/versions/'+encodeURIComponent(row.version)+'/file',format:row.format,version:row.version,
  mapKey:row.map_key,revision:row.digest,position:row.position,sourceRow:row.source_row,difficulties,
  parentTitle:row.title,titleSource:mapTitle?'map':'parent',
  publishedAt,publishedAtScope:'work',popularity:{value:count,metric:'ne_ratings_count',scope:'work'},
  rating:count?{average:Number(row.rating_average),count,scope:'work'}:null},
  fields:[row.title_key,normalizeMapText(row.author),normalizeMapText(row.description),...difficulties.map(d=>normalizeMapText(d.name??''))]};
}
function scratchCards(x,query=''){
 return x.quick.maps.map(m=>{
  const mapTitle=m.title||null,title=mapTitle??x.card.title;
  const fields=[...x.fields,...m.difficulties.map(d=>normalizeMapText(d.name??''))];
  const relevancy=mapRelevance(mapTitle,fields,query);
  const detailUrl='/api/relay/scratch/projects/'+x.card.id;
  const {key,mapUrl}=mapFields({source:'scratch',id:x.card.id,revision:x.quick.revision,mapKey:m.mapId});
  return {sort:normalizeMapText(title),relevancy,item:{...x.card,key,mapUrl,title,game:'relaser',source:'scratch',
   rating:null,detailUrl,parentTitle:x.card.title,titleSource:mapTitle?'map':'parent',mapKey:m.mapId,position:m.position,
   sourceRow:m.sourceRow,difficulties:m.difficulties,revision:x.quick.revision,publishedAtScope:'project',analysisStatus:x.quick.state,
   popularity:x.card.popularity?{...x.card.popularity,scope:'project'}:null}};
 }).filter(e=>e.relevancy<4);
}
export function createMapDiscovery({db,scratch,authorizeCatalogRead,authorizeRelease,now=Date.now}){
 const feeds=new Map(),saved=new Map(),cursorTtl=10*60*1000,maxCursors=1024;
 let resCount=0;
 db.exec('CREATE INDEX IF NOT EXISTS relay_work_first_publication ON work_versions(root_id,published_at) WHERE published_at IS NOT NULL');
 function discardFeed(id){const feed=feeds.get(id);if(!feed)return;feeds.delete(id);resCount-=feed.rows.length;}
 function prune(){
  const clock=now();
  for(const [id,feed] of feeds)if(clock>=feed.until)discardFeed(id);
  for(const [key,state] of saved)if(!feeds.has(state.feedId))saved.delete(key);
 }
 const projection=`SELECT i.id,i.owner,i.size,v.root_id,i.title,i.title_key,i.author,i.description,i.version,i.format,i.digest,
  m.map_key,m.position,m.source_row,m.title AS map_title,m.difficulties,
  (SELECT MIN(earlier.published_at) FROM work_versions earlier WHERE earlier.root_id=v.root_id AND earlier.published_at IS NOT NULL) AS first_published,
  (SELECT COUNT(*) FROM ratings r WHERE r.item=v.root_id) AS rating_count,
  (SELECT AVG(r.stars) FROM ratings r WHERE r.item=v.root_id) AS rating_average
  FROM items i JOIN work_versions v ON v.item_id=i.id JOIN item_discovery_maps m ON m.item=i.id
  WHERE i.status='published' AND i.kind='map'`;
 const active=" EXISTS(SELECT 1 FROM work_heads h WHERE h.root_id=v.root_id AND h.item_id=i.id)";
 function neCoverage(){
  const row=db.prepare(`SELECT COUNT(*) AS total,
   COALESCE(SUM(CASE WHEN s.state='indexed' THEN 1 ELSE 0 END),0) AS indexed,
   COALESCE(SUM(CASE WHEN s.state='unsupported' THEN 1 ELSE 0 END),0) AS unsupported
   FROM work_heads h JOIN items i ON i.id=h.item_id LEFT JOIN item_discovery_state s ON s.item=i.id
   WHERE i.status='published' AND i.kind='map'`).get();
  return {total:row.total,indexed:row.indexed,unsupported:row.unsupported,backlog:row.total-row.indexed-row.unsupported};
 }
 function liveNe(query,game){
  if(game==='relaser')return [];
  const params=[],clauses=[active];
  if(game==='nodenote')clauses.push("i.format='ndnt'");
  if(game==='nelaser')clauses.push("i.format IN ('rlmap','rlpack')");
  if(query){
   const words=[...new Set(query.split(/\s+/u))];
   for(const term of words){
    if(Array.from(term).length<3){clauses.push('instr(m.search,?)>0');params.push(term)}
    else{clauses.push('m.rowid IN (SELECT rowid FROM discovery_fts WHERE discovery_fts MATCH ?)');params.push('"'+term.replaceAll('"','""')+'"')}
   }
  }
  return db.prepare(projection+(clauses.length?' AND '+clauses.join(' AND '):'')+' ORDER BY v.root_id,m.position LIMIT ?').all(...params,maxLocal+1);
 }
 const liveByMaps=maps=>maps.length?new Map(db.prepare(projection+' AND '+active+
  ' AND (v.root_id,m.map_key,i.version) IN (VALUES '+maps.map(()=> '(?,?,?)').join(',')+')')
  .all(...maps.flatMap(m=>[m.id,m.mapKey,m.version])).map(row=>{const card=neCard(row);return [card.item.key,{card,row}]})):new Map();
 function createFeed({query,source,game,sort,limit,kind},snapshot){
  const list=[];
  if(source!=='ne'&&['all','relaser'].includes(game)){
   for(const row of snapshot?.projects??[])list.push(...scratchCards(row,query));
  }
  if(source!=='scratch'){
   const entries=liveNe(query,game);
   if(entries.length>maxLocal)return null;
   for(const raw of entries){
    const entry=neCard(raw),relevancy=mapRelevance(entry.mapTitle,entry.fields,query);
    if(relevancy<4)list.push({...entry,relevancy});
   }
  }
  if(sort==='popular')sortPopular(list);
  else list.sort(sort==='latest'?byLatest:sort==='rating'?byRating:(a,b)=>a.relevancy-b.relevancy||tie(a,b));
  const rows=list.map(e=>e.item.source==='ne'?{source:'ne',id:e.item.id,key:e.item.key,mapKey:e.item.mapKey,version:e.item.version}:e.item);
  return {id:randomUUID(),query,source,game,sort,limit,kind,rows,
   indexUpdatedAt:snapshot?new Date(snapshot.time).toISOString():scratch.state().indexUpdatedAt,until:now()+cursorTtl};
 }
 async function releaseVisible(row,request){
  if(!row||await authorizeRelease({source:{itemId:row.root_id,itemVersion:row.version,format:row.format,
    assetRevision:row.digest,operationId:row.id,owner:row.owner,size:row.size},operation:'read',request})!==true)return false;
  return db.prepare("SELECT 1 FROM items WHERE id=? AND status='published'").get(row.id)!==undefined;
 }
 async function page(req,feed,start,fresh){
  const {rows,limit,source,query,game}=feed;
  let index=start;const items=[];
  while(index<rows.length&&items.length<limit){
   // Recheck public Ne rows on every page, including any withdrawal after a feed was built.
   const batch=rows.slice(index,index+Math.min(96,Math.max(limit*2,16)));
   const real=liveByMaps(batch.filter(x=>x.source==='ne'));
   for(const candidate of batch){
    index++;
    if(candidate.source==='scratch')items.push(candidate);
    else{
     const live=real.get(candidate.key),item=live?.card.item;
     if(item?.version===candidate.version&&(game==='all'||item.game===game)&&mapRelevance(live.card.mapTitle,live.card.fields,query)<4&&await releaseVisible(live.row,req))
      items.push(item);
    }
    if(items.length>=limit)break;
   }
  }
  const nextCursor=index<rows.length?randomUUID():null;
  if(nextCursor){
   if(fresh){
    feeds.set(feed.id,feed);resCount+=rows.length;
    while((feeds.size>32||resCount>maxResident)&&feeds.size>1)discardFeed(feeds.keys().next().value);
   }
   saved.set(nextCursor,{feedId:feed.id,index});
   prune();
   while(saved.size>maxCursors)saved.delete(saved.keys().next().value);
  }
  if(source!=='scratch'&&await authorizeCatalogRead(req)!==true)return fail(403,'FORBIDDEN','Ne:Hubの閲覧権限がありません。');
  const {indexUpdatedAt}=feed;
  return Response.json({items,nextCursor,indexUpdatedAt,scratchIndex:{...scratch.state(),indexUpdatedAt},neIndex:source==='scratch'?null:neCoverage()},{headers:discoveryHeaders});
 }
 return async req=>{
  if(req.method!=='GET')return fail(405,'RELAY_METHOD_NOT_ALLOWED','この操作には対応していません。');
  const url=new URL(req.url),recent=url.pathname===RECENT_ROUTE;
  if(url.pathname===DETAIL_ROUTE){
   const p=url.searchParams,fields=['source','id','mapKey','revision','version'];
   if([...p.keys()].some(k=>!fields.includes(k))||fields.some(k=>p.getAll(k).length>1))return bad();
   const source=p.get('source'),id=p.get('id'),mapKey=p.get('mapKey'),revision=p.get('revision'),version=p.get('version');
   if(!validMapKey(mapKey)||!validRevision(revision))return bad();
   try{
    let item;
    if(source==='scratch'){
     if(version!==null||!/^[1-9][0-9]{0,14}$/.test(id??''))return bad();
     const snap=scratch.snapshot();
     if(!snap)return fail(503,'RELAY_INDEX_UNAVAILABLE','公式スタジオの索引を準備できていません。');
     const record=snap.projects.find(e=>e.card.id===Number(id)&&e.quick.revision===revision);
     item=record&&scratchCards(record).find(e=>e.item.mapKey===mapKey)?.item;
    }else if(source==='ne'){
     if(!relayUUID.test(id??'')||typeof version!=='string'||version.length<1||version.length>64)return bad();
     if(await authorizeCatalogRead(req)!==true)return fail(403,'FORBIDDEN','Ne:Hubの閲覧権限がありません。');
     const row=db.prepare(projection+' AND v.root_id=? AND i.version=? AND i.digest=? AND m.map_key=?')
      .get(id,version,revision,mapKey);
     item=await releaseVisible(row,req)?neCard(row).item:null;
    }else return bad();
    if(!item)return fail(404,'RELAY_MAP_NOT_FOUND','公開中の指定Map・版が見つかりません。');
    return Response.json({item},{headers:discoveryHeaders});
   }catch{return fail(503,'RELAY_UPSTREAM_UNAVAILABLE','現在、譜面を取得できません。');}
  }
  const params=url.searchParams,fields=['source','game','cursor','limit',...(recent?['order']:['sort','q'])];
  if([...params.keys()].some(k=>!fields.includes(k))||fields.some(k=>params.getAll(k).length>1))return bad();
  const source=params.get('source')??'all',game=params.get('game')??'all',q=params.get('q')??'',cursor=params.get('cursor');
  const rawLimit=params.get('limit')??'24',sort=recent?params.get('order')??'latest':params.get('sort')??'relevance';
  if(!['all','scratch','ne'].includes(source)||!['all','relaser','nelaser','nodenote'].includes(game)||
    !(recent?['latest','popular']:['relevance','rating']).includes(sort)||Array.from(q).length>120||
    /[\u0000-\u001f\u007f\ufffd]/u.test(q)||!/^[1-9]\d?$/.test(rawLimit)||Number(rawLimit)>48||
    cursor!==null&&!relayUUID.test(cursor))return bad();
  const limit=Number(rawLimit),query=normalizeMapText(q).replace(/\s+/gu,' '),kind=recent?'recent':'search';
  const spec={query,source,game,sort,limit,kind};
  prune();
  const previous=cursor?saved.get(cursor):null,feed=previous&&feeds.get(previous.feedId);
  if(cursor&&(!feed||Object.entries(spec).some(([k,v])=>feed[k]!==v)))return expired();
  try{
   if(source!=='scratch'&&await authorizeCatalogRead(req)!==true)return fail(403,'FORBIDDEN','Ne:Hubの閲覧権限がありません。');
   if(feed)return await page(req,feed,previous.index,false);
   const needsScratch=source!=='ne'&&['all','relaser'].includes(game),snapshot=needsScratch?scratch.snapshot():null;
   if(needsScratch&&!snapshot)return fail(503,'RELAY_INDEX_UNAVAILABLE','公式スタジオの一覧を準備できていません。',
    {scratchIndex:scratch.state(),indexUpdatedAt:null});
   const created=createFeed(spec,snapshot);
   if(!created)return fail(503,'RELAY_INDEX_LIMIT','完全な譜面一覧を用意できません。検索語または出典を絞ってください。');
   return await page(req,created,0,true);
  }catch{return fail(503,'RELAY_UPSTREAM_UNAVAILABLE','現在、譜面一覧を取得できません。');}
 };
}
