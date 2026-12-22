import {readFile,stat} from 'node:fs/promises';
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
 const flag=env.NSERVER_REQUIRE_NOTE_JUDGE??'0';
 if(flag!=='0'&&flag!=='1')throw new Error('NSERVER_REQUIRE_NOTE_JUDGE must be 0 or 1');
 const ndnt=env.NSERVER_NDNT_GAME_BRIDGE??'0';
 if(ndnt!=='0'&&ndnt!=='1')throw Error('NSERVER_NDNT_GAME_BRIDGE must be 0 or 1');
 return {origin,appOrigin,dbPath,judgePath,providerFile,pin,port,requireNoteJudge:flag==='1',nodenoteGameBridge:ndnt==='1'};
}
export async function loadProduction(env=process.env,{maintenance=false}={}){
 const config=settings(env);
 const {createNServerProvider}=await import(pathToFileURL(config.providerFile));
 if(typeof createNServerProvider!=='function')throw new Error('Production integration module is required');
 const provider=await createNServerProvider({origin:config.origin,appOrigin:config.appOrigin,application:APP_NAMESPACE});
 // Explicit trust requirement for the externally installed provider. Not a credentials fallback.
 if(provider?.kind!=='nyaitter-production')throw new Error('Production provider required');
 const judgeModule=await pinnedJudgeModule(await readFile(config.judgePath),config.pin);
 const scratchConfig=await scratchSettings(env);
 const scratchRelay=scratchConfig&&maintenance?{...scratchConfig,startRefresh:false}:scratchConfig;
 const app=await createNServer({origin:config.origin,appOrigin:config.appOrigin,dbPath:config.dbPath,provider,judgeModule,scratchRelay,nodenoteGameBridge:config.nodenoteGameBridge,requireNoteJudge:config.requireNoteJudge});
 return {app,port:config.port};
}

async function scratchSettings(env){
 const enabled=env.NSERVER_SCRATCH_RELAY,pinned=env.NSERVER_SCRATCH_ORIGINAL_FILE;
 if((enabled===undefined||enabled==='0')&&pinned===undefined)return undefined;
 if(enabled!=='1')throw Error('Explicit Scratch relay configuration is required');
 if(pinned===undefined)return {};
 if(!isAbsolute(pinned))throw Error('Pinned public Scratch source must be an absolute path');
 const fileInfo=await stat(pinned);
 if(!fileInfo.isFile()||!fileInfo.size||fileInfo.size>20*1_048_576)throw Error('Pinned public Scratch source invalid');
 return {pinnedOriginal:await readFile(pinned)};
}
