import {createServer} from 'node:http';
import {once} from 'node:events';
import {loadProduction} from './bootstrap.mjs';

let app;
try{
 const boot=await loadProduction();
 app=boot.app;
 const server=createServer(boot.app.server);
 server.headersTimeout=30_000;
 server.requestTimeout=90_000;
 server.keepAliveTimeout=5_000;
 server.listen(boot.port,'127.0.0.1');
 await once(server,'listening');
 console.log('Ne:Server loopback listener ready.');
 const stop=()=>server.close(()=>app.close());
 process.once('SIGINT',stop);process.once('SIGTERM',stop);
}catch{
 try{app?.close()}catch{}
 // Never echo a provider error, its environment, paths, or credentials into operator logs.
 console.error('Ne:Server did not start. Check the production origin, provider readiness, index, and pinned judge configuration.');
 process.exitCode=1;
}
