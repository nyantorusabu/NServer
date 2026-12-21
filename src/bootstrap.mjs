import {readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedJudgeModule} from '../score-service/handler.mjs';
import {APP_NAMESPACE,canonicalOrigin,createNServer} from './app.mjs';

function settings(env){
 const origin=canonicalOrigin(env.NSERVER_ORIGIN).origin,appOrigin=canonicalOrigin(env.NSERVER_APP_ORIGIN??origin).origin;
 const dbPath=env.NSERVER_INDEX,judgePath=env.NSERVER_JUDGE_WASM,providerFile=env.NSERVER_PROVIDER;
 const pin=env.NSERVER_JUDGE_SHA256,port=Number(env.NSERVER_PORT??7041);
 if(![dbPath,judgePath,providerFile].every(v=>typeof v==='string'&&isAbsolute(v))||
    !/^[a-f0-9]{64}$/.test(pin??'')||!Number.isSafeInteger(port)||port<1024||port>65535)
  throw new Error('Explicit absolute index, provider and pinned judge configuration required');
 return {origin,appOrigin,dbPath,judgePath,providerFile,pin,port};
}
export async function loadProduction(env=process.env){
 const config=settings(env);
 const {createNServerProvider}=await import(pathToFileURL(config.providerFile));
 if(typeof createNServerProvider!=='function')throw new Error('Production integration module is required');
 const provider=await createNServerProvider({origin:config.origin,appOrigin:config.appOrigin,application:APP_NAMESPACE});
 // Explicit trust requirement for the externally installed provider. Not a credentials fallback.
 if(provider?.kind!=='nyaitter-production')throw new Error('Production provider required');
 const judgeModule=await pinnedJudgeModule(await readFile(config.judgePath),config.pin);
 const app=await createNServer({origin:config.origin,appOrigin:config.appOrigin,dbPath:config.dbPath,provider,judgeModule});
 return {app,port:config.port};
}
