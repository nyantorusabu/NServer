import {loadProduction} from './bootstrap.mjs';

let app;
try{
 const [command,...args]=process.argv.slice(2);
 if(!['register-version','backfill-discovery','refresh-ndnt-game','recover-uploads','recover-settings','purge-tickets'].includes(command))throw Error('Invalid command');
 if(command==='register-version'&&(args.length!==3||!/^(0|[1-9][0-9]*)$/.test(args[2]))||['backfill-discovery','refresh-ndnt-game'].includes(command)&&args.length!==2||!['register-version','backfill-discovery','refresh-ndnt-game'].includes(command)&&args.length)throw Error('Invalid command arguments');
 if(['recover-uploads','recover-settings'].includes(command)&&process.env.NSERVER_WRITERS_STOPPED!=='yes')throw Error('Stop writers first');
 ({app}=await loadProduction(process.env,{maintenance:true}));
 if(command==='refresh-ndnt-game')console.log(JSON.stringify(await app.refreshNodenoteGameReadiness({itemId:args[0],itemVersion:args[1],signal:AbortSignal.timeout(35_000)})));
 if(command==='backfill-discovery')console.log(JSON.stringify(await app.backfillMapDiscovery({itemId:args[0],itemVersion:args[1],signal:AbortSignal.timeout(35_000)})));
 if(command==='register-version')console.log(JSON.stringify(await app.registerCatalogRevision({itemId:args[0],itemVersion:args[1],ordinal:Number(args[2])})));
 if(command==='recover-settings')console.log(JSON.stringify(await app.reconcileGameSettings({writersQuiesced:true})));
 if(command==='recover-uploads')console.log(JSON.stringify(await app.reconcileCatalogWrites()));
 if(command==='purge-tickets')console.log(JSON.stringify({removed:app.purgeExpiredRankedTickets()}));
}catch{
 console.error('Ne:Server maintenance command failed. Confirm configuration, exact version or required maintenance window.');
 process.exitCode=1;
}finally{app?.close()}
