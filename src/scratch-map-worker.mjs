// Dedicated CPU/time/memory boundary for untrusted public Scratch chart text.
// This never imports the game runtime, assets, Scratch VM or a project script.
import {parentPort,workerData} from 'node:worker_threads';
import {parseMapDiscovery,MapDiscoveryError} from '../catalog/format/map-discovery.mjs';
try{
 const {bytes,revision}=workerData,source=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 parentPort.postMessage({maps:parseMapDiscovery({format:'scratch',source,revision})});
}catch(error){
 parentPort.postMessage({invalid:error instanceof MapDiscoveryError||error instanceof SyntaxError});
}
