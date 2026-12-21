import {loadProduction} from './bootstrap.mjs';

let app;
try{
 const [command,...args]=process.argv.slice(2);
 if(!['register-version','recover-uploads','purge-tickets'].includes(command))throw Error('Invalid command');
 if(command==='register-version'&&(args.length!==3||!/^(0|[1-9][0-9]*)$/.test(args[2]))||command!=='register-version'&&args.length)throw Error('Invalid command arguments');
 if(command==='recover-uploads'&&process.env.NSERVER_WRITERS_STOPPED!=='yes')throw Error('Stop writers first');
 ({app}=await loadProduction());
 if(command==='register-version')console.log(JSON.stringify(await app.registerCatalogRevision({itemId:args[0],itemVersion:args[1],ordinal:Number(args[2])})));
 if(command==='recover-uploads')console.log(JSON.stringify(await app.reconcileCatalogWrites()));
 if(command==='purge-tickets')console.log(JSON.stringify({removed:app.purgeExpiredRankedTickets()}));
}catch{
 console.error('Ne:Server maintenance command failed. Confirm configuration, exact version or required maintenance window.');
 process.exitCode=1;
}finally{app?.close()}
