"""Actual local Hub and Game pages; simulated identities, no mocked DOM or game clock."""
import asyncio
import hashlib
import os
import re
import sys
from urllib.parse import urlsplit, unquote

from playwright.async_api import async_playwright, expect

GAME, API = "https://game.nyaitter.jp", "https://ne-api.nyaitter.jp"
PORT, ENGINE = sys.argv[1:]
TITLE = 'Publication '+ENGINE
VERSION = '1.0'
UUID = re.compile(r'^[a-f0-9-]{36}$')

async def main():
    async with async_playwright() as p:
        proxy={"server":"http://127.0.0.1:"+PORT}
        browser=await (p.webkit.launch(executable_path=os.environ["QA_WEBKIT_PATH"],proxy=proxy) if ENGINE=="webkit" else
                       p.chromium.launch(executable_path=os.environ["QA_BROWSER_PATH"],proxy=proxy,args=["--disable-quic"]))
        ctx=await browser.new_context(viewport={"width":393,"height":851},has_touch=True,reduced_motion="reduce",ignore_https_errors=True,accept_downloads=True)
        blocked,errors,posts=[],[],[]
        async def restrict(route):
            u=urlsplit(route.request.url)
            if (u.scheme=="https" and u.netloc in ("ne-api.nyaitter.jp","game.nyaitter.jp")) or route.request.url.startswith("blob:"+GAME+"/"):
                return await route.continue_()
            blocked.append(u.scheme+":"+u.netloc);await route.abort()
        await ctx.route("**/*",restrict)
        async def actor(n=None):
            await ctx.clear_cookies()
            if n: await ctx.add_cookies([{"name":"qa","value":str(n),"url":API,"secure":True,"httpOnly":True,"sameSite":"Strict"}])
        page=await ctx.new_page()
        def log(req):
            path=urlsplit(req.url).path
            if req.method=="POST" and path.startswith(('/api/hub/catalog','/api/v1/score-submissions')):posts.append(path)
        page.on("request",log);page.on("pageerror",lambda e:errors.append(str(e)))
        page.set_default_timeout(12_000)
        btn=lambda text:page.get_by_role("button",name=text,exact=not isinstance(text,re.Pattern))
        async def phase(name):
            try:await page.wait_for_function("(name)=>document.body.dataset.phase===name",arg=name)
            except Exception:
                print("Expected",name,"actual",await page.locator('body').get_attribute("data-phase"),await page.locator('#status').text_content(),errors,flush=True)
                raise
        async def origin_file(path,name):
            data=await page.evaluate('async path=>{const r=await fetch(path,{cache:"no-store"});if(!r.ok)throw Error(r.status);return Array.from(new Uint8Array(await r.arrayBuffer()));}',path)
            return {"name":name,"mimeType":"application/octet-stream","buffer":bytes(data)}
        await page.goto(GAME+"/play/013/__fixture-seed")
        await page.evaluate("""async()=>{
          const [{default:entries},{cataloguePlan},{approvedAudio},{audioDownloadKey,rememberDownloaded}]=await Promise.all(
           ['./original-index.mjs','./prepared-assets.mjs','./original-audio.mjs','./download-cache.mjs'].map(p=>import(p)));
          const tone=await (await fetch('./__fixture-tone.wav')).arrayBuffer();
          for(const asset of cataloguePlan(entries,approvedAudio).recordings.keys())
            await rememberDownloaded(audioDownloadKey(asset),tone);
        }""")
        game=GAME+'/play/013/'
        await page.goto(game)
        await expect(btn("PRESS START")).to_be_enabled(timeout=35_000)
        await btn("PRESS START").click();await phase("packs")
        await btn("Manage Package").click()
        await page.locator("#project").set_input_files(await origin_file("/__fixture-direct.rlmap","local.rlmap"))
        await phase("songs")
        await page.locator("#picker-edit").click()
        await btn(re.compile(r"^Local Direct Proof")).click();await phase("difficulty")
        await btn(re.compile(r"^HARD(?: |$)",re.I)).click();await phase("editor")
        menu=page.locator("[data-editor-export] summary")
        await menu.click()
        async with page.expect_download() as local:
            await btn("Ne:Laser (.rlmap)").click()
        localpath=await (await local.value).path()
        local_digest=hashlib.sha256(localpath.read_bytes()).hexdigest()
        await menu.click()
        await btn("Ne:Hub に投稿").click()
        await expect(page.locator("[data-hub-status]")).to_contain_text("ログインしてください")
        assert not posts
        await actor(11)
        await btn("Ne:Hub に投稿").click()
        await expect(page.locator("[data-hub-actor]")).to_contain_text("Fixture 11")
        await page.locator("[data-hub-field=title]").fill(TITLE+' Editor')
        await page.locator("[data-hub-field=license]").fill("Synthetic rights")
        await expect(btn("この内容で審査に送る")).to_be_disabled()
        await page.locator("[data-hub-rights]").check()
        await actor(13)
        await btn("この内容で審査に送る").click()
        await expect(page.locator("[data-hub-status]")).to_contain_text("アカウントが変わりました")
        assert not posts
        await actor(11)
        await btn("Ne:Hub に投稿").click()
        await page.locator("[data-hub-field=title]").fill(TITLE+' Editor')
        await page.locator("[data-hub-field=license]").fill("Synthetic rights")
        await page.locator("[data-hub-rights]").check()
        await btn("この内容で審査に送る").click()
        await expect(page.locator("[data-hub-status]")).to_contain_text("まだ公開されていません")
        route=await page.locator("[data-hub-receipt]").get_attribute("href")
        editor_id=route.split('/')[-3]
        assert UUID.fullmatch(editor_id),route
        print(ENGINE,"editor local .rlmap same bytes; signed-out and changed account cause no upload, pending is explicit",flush=True)
        async def submit_hub(kind,name,fixture):
            await page.goto(GAME+'/#/'+kind+'/upload')
            await page.locator('input[name=file]').set_input_files(fixture)
            await page.locator('input[name=title]').fill(name)
            await page.locator('input[name=version]').fill(VERSION)
            await page.locator('input[name=license]').fill("Synthetic fixture rights")
            await page.locator('input[name=rightsConfirmed]').check()
            await btn('審査に提出').click()
            await expect(page.get_by_text('審査待ちです',exact=True)).to_be_visible()
            return (await page.get_by_role('link',name='提出した作品を確認').get_attribute('href')).split('/')[-1]
        pack=await origin_file("/__fixture-candidate.rlpack","review.rlpack")
        pack_id=await submit_hub('maps',TITLE+' Ranked',pack)
        plugin_id=await submit_hub('plugins',TITLE+' Plugin',{
            "name":"example.js","mimeType":"application/javascript","buffer":b"throw Error('PLUGIN_MUST_NOT_EXECUTE');\n"})
        await actor()
        await page.goto(GAME+'/#/maps?q='+TITLE.replace(' ','%20'))
        await expect(page.get_by_text(TITLE+' Editor',exact=True)).to_have_count(0)
        locked=await page.evaluate('path=>fetch(path,{credentials:"omit"}).then(r=>r.status)',API+'/api/hub/catalog/'+editor_id+'/versions/1.0/file')
        assert locked==404
        await actor(12)
        await page.goto(GAME+'/#/account/review')
        for title,item in [(TITLE+' Editor',editor_id),(TITLE+' Ranked',pack_id),(TITLE+' Plugin',plugin_id)]:
            card=page.locator('[data-review-card]').filter(has=page.get_by_role('link',name=title,exact=True))
            await expect(card).to_be_visible()
            if item==editor_id:
                async with page.expect_download() as proof: await card.get_by_role('link',name='審査用ファイルを保存').click()
                binary=(await (await proof.value).path()).read_bytes()
                assert hashlib.sha256(binary).hexdigest()==local_digest
            await card.locator('textarea[name=notes]').fill("Reviewed synthetic files; no third-party data")
            await card.get_by_role('button',name='この版を公開').click()
            await expect(card.get_by_role('status')).to_contain_text('両方を確認してください')
            await card.locator('input[name=distribution]').check()
            await card.locator('input[name=content]').check()
            await card.get_by_role('button',name='この版を公開').click()
            await expect(card.get_by_role('status')).to_contain_text('この版を公開しました')
        m=await page.evaluate('async data=>{const r=await fetch("/__fixture-register",{method:"POST",body:JSON.stringify(data)});if(!r.ok)throw Error(r.status);return r.json();}',{"id":pack_id,"version":VERSION})
        map_hash=m["mapHash"]
        await actor(11)
        await page.goto(GAME+'/#/maps/item/'+pack_id+'/v/1.0')
        await expect(page.get_by_text('ランキングを見る')).to_be_visible()
        await page.goto(GAME+'/#/plugins/item/'+plugin_id)
        await expect(page.get_by_text('Hub 上では実行しません。',exact=False)).to_be_visible()
        await page.locator('#rate select').select_option('4')
        await btn('評価を保存').click()
        await expect(page.get_by_text('あなたの評価（4 / 5）を保存しました。')).to_be_visible()
        if ENGINE=="webkit": await page.evaluate('localStorage.setItem("rustlaser-touch-layout","note")')
        await page.goto(game)
        await expect(btn("PRESS START")).to_be_enabled(timeout=35_000)
        await btn("PRESS START").click();await phase("packs")
        await btn("Manage Package").click();await btn("譜面を探す").click()
        await page.get_by_role('textbox',name='譜面を検索').fill(TITLE+' Ranked')
        await btn('Ranked Pack Track').click();await phase("difficulty")
        await btn(re.compile(r"^HARD(?: |$)",re.I)).click();await phase("playing")
        # Ordinary browser input on the unmodified production clock; we don't alter the audio or judge clock.
        await asyncio.sleep(.2)
        await page.keyboard.press('d')
        await phase("ended")
        center=btn('スコアとリプレイをゲームとNe:Hubに公開')
        await expect(center).to_be_visible()
        await expect(page.locator('#result-source')).to_have_text('Pack：'+TITLE+' Ranked（版 1.0）')
        async with page.expect_request(lambda req:req.method=="POST" and req.url.endswith("/api/v1/score-submissions")) as sent:
            await center.dblclick()
        payload=(await sent.value).post_data_json
        assert any(f[2] & 1 for f in payload["replay"]["frames"])
        assert payload["replay"]["judgeVersion"]==("ne013-judge-note-v2" if ENGINE=="webkit" else "ne013-judge-v1")
        await expect(page.locator('#results [role=status]').filter(has_text='公開済み')).to_be_visible()
        assert posts.count('/api/v1/score-submissions')==1,posts
        await page.goto(GAME+'/#/scores/board/'+map_hash+('?judge=note' if ENGINE=="webkit" else ''))
        await expect(page.get_by_text('Pack：'+TITLE+' Ranked（版 1.0）')).to_be_visible()
        await page.get_by_role('link',name='リプレイ',exact=True).click()
        await expect(page.get_by_role('heading',name='ノート方式の入力記録' if ENGINE=="webkit" else '4レーンの入力記録')).to_be_visible()
        await page.get_by_role('button',name='再生',exact=True).click()
        await expect(page.get_by_role('button',name=re.compile('一時停止|もう一度再生'))).to_be_visible()
        assert not errors and not blocked,(errors,blocked)
        print(ENGINE,"real editor/Hub review roles, exact attachment, Map/Pack/Plugin, real result one POST with replay and source",flush=True)
        await browser.close()

asyncio.run(main())
