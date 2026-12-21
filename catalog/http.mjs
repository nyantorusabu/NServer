// Standard Request/Response bridge for Ne:Server or a loopback test. No standalone auth mode or public listen.
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
export function nodeHttp(handle,origin){
 return async (req,res)=>{
  const abort=new AbortController(),onClose=()=>{if(!res.writableFinished)abort.abort()};
  res.once('close',onClose);
  try{
  const url=new URL(req.url,origin);if(url.origin!==origin){res.writeHead(400);res.end();return}
  const request=new Request(url,{headers:req.headers,method:req.method,signal:abort.signal,...(['GET','HEAD'].includes(req.method)?{}:{body:Readable.toWeb(req),duplex:'half'})});
  const response=await handle(request),headers=Object.fromEntries(response.headers);
  const cookies=response.headers.getSetCookie();
  if(cookies.length)headers['set-cookie']=cookies;
  res.writeHead(response.status,headers);
  if(response.body)await pipeline(Readable.fromWeb(response.body),res);else res.end();
 }catch{if(!res.headersSent&&!res.destroyed)res.writeHead(500,{'cache-control':'no-store'});res.end()}finally{res.removeListener('close',onClose)}};
}
