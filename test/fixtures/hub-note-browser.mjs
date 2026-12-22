// Actual Hub files reading the same run's real Ne:Server loopback index.
// No production network or synthetic HTTP receipts categorically.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
const mime={'.mjs':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.svg':'image/svg+xml'};
export async function exerciseHubBrowser(d,{mapHash,noteId,laneId}){
 const root=resolve(process.env.NSERVER_TEST_HUB_BROWSER);
 const {chromium,webkit}=await import(pathToFileURL(resolve(process.env.RELASER_BROWSER_DEPS,'playwright-core/index.mjs')));
 const browserPaths=[['Chromium',chromium,process.env.RELASER_CHROMIUM_PATH],['WPE WebKit',webkit,process.env.RELASER_WEBKIT_PATH]];
 const server=createServer(async (req,res)=>{
  try{
   const p=new URL(req.url,'http://127.0.0.1');
   if(p.pathname.startsWith('/api/v1/scoreboards')){
    const r=await d.req(req.url);
    res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));return;
   }
   const path=resolve(root,'.'+(p.pathname==='/'?'/index.html':p.pathname));
   if(!path.startsWith(root+sep))throw Error('invalid path');
   const bytes=await readFile(path);
   res.writeHead(200,{'content-type':mime[extname(path)]??'application/octet-stream'}).end(bytes);
  }catch{res.writeHead(404).end();}
 }).listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port,b=origin+'/#/scores/board/'+mapHash;
 try{
  for(const [name,engine,executablePath] of browserPaths){
   assert.ok(executablePath,name+' explicit runner required');
   const browser=await engine.launch({executablePath});
   try{
    const page=await browser.newPage({viewport:{width:393,height:851},reducedMotion:'reduce'});
    page.setDefaultTimeout(4000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
    await page.goto(b,{waitUntil:'domcontentloaded'});
    const mode=page.locator('#score-modes');
    await mode.getByRole('link',{name:'レーン',exact:true}).waitFor();
    assert.equal(await mode.getByRole('link',{name:'レーン',exact:true}).getAttribute('aria-current'),'page');
    await page.getByRole('link',{name:/Pack：Reviewed Pack A/}).waitFor();
    assert.equal(await page.getByRole('link',{name:/Pack：Reviewed Pack B/}).count(),0);
    await mode.getByRole('link',{name:'ノート',exact:true}).click();
    await page.getByRole('link',{name:/Pack：Reviewed Pack B/}).waitFor();
    assert.match(page.url(),/\?judge=note$/);
    assert.equal(await mode.getByRole('link',{name:'ノート',exact:true}).getAttribute('aria-current'),'page');
    const pack=page.locator('article.entry',{hasText:'Reviewed Pack B'});
    const replay=pack.getByRole('link',{name:'リプレイ',exact:true});
    assert.ok((await replay.getAttribute('href')).endsWith('/'+noteId));
    await replay.click();await page.getByRole('heading',{name:'ノート方式の入力記録',exact:true}).waitFor();
    await page.getByRole('button',{name:'次のフレーム',exact:true}).click();
    assert.equal(await page.locator('[data-note]').textContent(),'#1');
    assert.ok(await page.getByRole('link',{name:/Pack：Reviewed Pack B/}).isVisible());
    await page.getByRole('link',{name:'スコア一覧',exact:true}).click();
    await mode.getByRole('link',{name:'レーン',exact:true}).click();
    const lane=page.locator('a[href$="/'+laneId+'"]');
    await lane.waitFor();
    await page.getByRole('link',{name:/Pack：Reviewed Pack B/}).waitFor({state:'detached'});
    assert.equal(await mode.getByRole('link',{name:'レーン',exact:true}).getAttribute('aria-current'),'page');
    assert.ok((await lane.getAttribute('href')).endsWith('/'+laneId));
    await lane.click();await page.getByRole('heading',{name:'4レーンの入力記録',exact:true}).waitFor();
    assert.equal(await page.locator('[data-note]').count(),0);
    assert.deepEqual(errors,[]);
    console.log(name+': live loopback Hub Lane/Note switching, exact reviewed Pack source and Note input frames; no browser JS errors.');
   }finally{await browser.close();}
  }
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
}
