// Standalone, anonymous Ne:Server relay for the Pages frontend.
// The full service owns accounts, submissions and storage in a separate DB.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {nodeHttp} from '../catalog/http.mjs';
import {openCatalog} from '../catalog/catalog.mjs';
import {createScratchRelay,isScratchRelayPath} from './scratch-relay.mjs';
import {createMapDiscovery,DISCOVERY_ROUTE,RECENT_ROUTE,DETAIL_ROUTE} from './map-discovery.mjs';
import {withOriginPolicy} from './origin-policy.mjs';

const apiOrigin='https://ne-api.nyaitter.jp',appOrigin='https://game.nyaitter.jp';
const db=openCatalog('/var/lib/ne-relay/public-index.sqlite');
const pinnedOriginal=await readFile('/opt/ne-relay/original.json');
const scratch=createScratchRelay({db,pinnedOriginal});
const discovery=createMapDiscovery({db,scratch,authorizeCatalogRead:()=>false,authorizeRelease:()=>false});
const handle=withOriginPolicy(async req=>{
 const url=new URL(req.url),p=url.pathname;
 if(!['GET','OPTIONS'].includes(req.method))return new Response(null,{status:405});
 if(isScratchRelayPath(p))return scratch.handle(req);
 if([DISCOVERY_ROUTE,RECENT_ROUTE,DETAIL_ROUTE].includes(p)){
  if(url.searchParams.getAll('source').length<=1&&(url.searchParams.get('source')??'all')==='all'){
   url.searchParams.set('source','scratch');
   return discovery(new Request(url,{signal:req.signal}));
  }
  if(url.searchParams.get('source')==='ne')return Response.json({error:{code:'CATALOG_UNAVAILABLE'}},{status:503});
  return discovery(req);
 }
 return new Response(null,{status:404});
},{apiOrigin,appOrigin});
const server=createServer(nodeHttp(handle,apiOrigin));
server.headersTimeout=15000;server.requestTimeout=30000;
server.listen(7041,'127.0.0.1');
await once(server,'listening');
const stop=()=>server.close(()=>{scratch.close();db.close()});
process.once('SIGTERM',stop);process.once('SIGINT',stop);
