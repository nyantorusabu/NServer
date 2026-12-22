"""Exercise Ne:Laser through the actual loopback HTTPS Ne:Server; never synthesize browser responses."""
import asyncio
import os
import re
import sys
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

GAME = "https://game.nyaitter.jp"
API = "https://ne-api.nyaitter.jp"
PROXY_PORT, ENGINE = sys.argv[1:]
WAV = os.environ["NSERVER_TEST_REL_ASSET"]
GLYPH = os.environ["NSERVER_TEST_REL_GLYPH"]
FILE = os.environ["NSERVER_TEST_REL_FILE"]
NDNT = os.environ.get("NSERVER_TEST_NDNT_PATH","")

async def main():
    async with async_playwright() as p:
        proxy = {"server": "http://127.0.0.1:"+PROXY_PORT}
        browser = (await p.webkit.launch(executable_path=os.environ["QA_WEBKIT_PATH"],proxy=proxy) if ENGINE=="webkit" else
            await p.chromium.launch(executable_path=os.environ["QA_BROWSER_PATH"],args=["--disable-quic"],proxy=proxy))
        view = await browser.new_context(viewport={"width": 393, "height": 851}, has_touch=True,
                                         reduced_motion="reduce", ignore_https_errors=True)
        seen, unexpected, errors = [], [], []
        async def restrict(route):
            dest = urlsplit(route.request.url)
            if (dest.scheme == "https" and dest.netloc in ("game.nyaitter.jp", "ne-api.nyaitter.jp")) or route.request.url.startswith("blob:"+GAME+"/"):
                return await route.continue_()
            unexpected.append(dest.scheme+":"+dest.netloc)
            await route.abort()
        await view.route("**/*", restrict)
        await view.add_init_script("""(()=>{
          const Native=globalThis.AudioContext??globalThis.webkitAudioContext;
          if(!Native)return;
          const instances=[], srcs=[];
          const source = Native.prototype.createBufferSource;
          Native.prototype.createBufferSource=function(){
            const node=source.call(this),row={when:null,duration:null,ended:false};
            const play=node.start;
            node.start=function(...args){row.when=args[0];row.duration=node.buffer?.duration??null;return Reflect.apply(play,this,args);};
            node.addEventListener('ended',()=>row.ended=true);srcs.push(row);return node;
          };
          class Observable extends Native {constructor(...args){super(...args);instances.push(this);}}
          if(globalThis.AudioContext)globalThis.AudioContext=Observable;
          else globalThis.webkitAudioContext=Observable;
          globalThis.audioClockDiagnostics=()=>({
            visibility:document.visibilityState, phase:document.body.dataset.phase,
            time:performance.now(),
            audio:instances.map(a=>({state:a.state,now:a.currentTime,output:a.getOutputTimestamp?.()})),
            source:srcs.filter(row=>row.duration>.5).slice(-3),
            meter:document.querySelector('#play-score')?.textContent,
            status:document.querySelector('#status')?.textContent,
          });
        })()""")
        page = await view.new_page()
        page.set_default_timeout(14_000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("response", lambda r: seen.append((r.url, r.status)))
        btn = lambda name: page.get_by_role("button", name=name, exact=True)
        async def phase(name):
            try:
                await page.wait_for_function("(x)=>document.body.dataset.phase===x", arg=name)
            except Exception:
                print("Phase",name, "visible status",await page.locator("#nyaddon [role=status]").all_text_contents(),
                    "responses",[(urlsplit(url).path,status) for url,status in seen if url.startswith(API)],
                    "errors",errors,"blocked",unexpected,flush=True)
                raise
        async def search():
            await btn("Manage Package").click()
            await btn("譜面を探す").click()
            await expect(page.get_by_role("heading", name="譜面を探す", exact=True)).to_be_visible()
        async def back():
            await page.keyboard.press("Escape")
            await phase("songs")
            await btn("Package一覧に戻る").click()
            await phase("packs")
        # No original recordings in the environment: seed only the private QA profile's
        # built-in download cache with a new tone. Searched tracks are NOT preseeded.
        await page.goto(GAME+"/play/013/__fixture-seed")
        seeded = await page.evaluate("""async()=>{
          const {default:entries}=await import('./original-index.mjs');
          const {cataloguePlan}=await import('./prepared-assets.mjs');
          const {approvedAudio}=await import('./original-audio.mjs');
          const {audioDownloadKey,rememberDownloaded}=await import('./download-cache.mjs');
          const bytes=await (await fetch('./__fixture-tone.wav')).arrayBuffer();
          const recordings=cataloguePlan(entries,approvedAudio).recordings;
          for(const asset of recordings.keys())await rememberDownloaded(audioDownloadKey(asset),bytes);
          return recordings.size;
        }""")
        assert seeded > 10, seeded
        await page.goto(GAME+"/play/013/", wait_until="domcontentloaded")
        await expect(btn("PRESS START")).to_be_enabled(timeout=35_000)
        await btn("PRESS START").click()
        await phase("packs")
        await search()
        await expect(btn("Scratch 猫 後半")).to_be_visible()
        if os.environ.get("NSERVER_TEST_RELAY_COVERAGE") == "1" and os.environ.get("QA_NDNT_BROWSER_AFTER") != "yes":
            await expect(btn("Unrated NDNT fixture")).to_have_attribute("aria-description", re.compile("難易度 HARD —"))
            await expect(page.locator("#nyaddon [role=status]")).to_contain_text("Ne:Hub全体：未索引 1件")
            await expect(page.locator("#nyaddon [role=status]")).not_to_contain_text("すべての譜面")
            print("PASS: real nullable NDNT difficulty shows HARD —, exact legacy work counts as backlog, no full-coverage claim.",flush=True)
        assert any(url.startswith(API+"/api/relay/maps/recent?") and status==200 for url, status in seen)
        field=page.get_by_role("textbox",name="譜面を検索",exact=True)
        await field.fill("猫 後半")
        await expect(btn("Scratch 先頭")).to_have_count(0)
        await expect(btn("Ne Hub 猫 後半")).to_be_visible()
        await btn("Ne Hub 猫 後半").click()
        await phase("difficulty")
        await expect(btn("EXPERTSECOND 09")).to_be_visible()
        await expect(btn("ONLYFIRST 01")).to_have_count(0)
        assert (API+FILE,200) in seen
        await back()
        await search()
        await btn("Scratch 猫 後半").click()
        await phase("difficulty")
        await expect(btn("ONLYSECOND 06")).to_be_visible()
        await expect(btn("ONLYFIRST 01")).to_have_count(0)
        assert (API+"/api/relay/scratch/projects/321/assets/"+WAV,200) in seen
        assert (API+"/api/relay/scratch/projects/321/assets/"+GLYPH,200) in seen
        await btn("ONLYSECOND 06").click()
        await phase("playing")
        samples=[]
        for _ in range(8):
            samples.append(await page.evaluate("audioClockDiagnostics()"))
            if samples[-1]["phase"]=="ended":break
            await asyncio.sleep(.8)
        print(ENGINE, "real clock samples:", samples, flush=True)
        await phase("ended")
        await expect(page.locator("#result-miss")).to_have_text("1")
        assert not errors,errors
        assert not unexpected,unexpected
        print("PASS: actual "+ENGINE+" + loopback TLS Game/NeServer, real API JSON and attachment, server-owned mixed Search/Recent, exact second Map of each source, Scratch scoped and digest-verified WAV/PNG, 3s new recording through game Result. Built-in boot audio only used preseeded synthetic tone.",flush=True)
        if NDNT:
            item_id=NDNT.split('/')[4]
            version=NDNT.split('/')[-1]
            await page.goto(GAME+"/#/maps/item/"+item_id+"/v/"+version)
            yt=page.get_by_role("link",name="NODENOTEでプレイ")
            await expect(yt).to_have_attribute("href","https://www.youtube.com/watch?v=Fixture_001")
            await expect(yt).to_have_attribute("target","_blank")
            assert not any(url.startswith("https://www.youtube.com/") for url,status in seen)
            game=page.get_by_role("link",name="Ne:Laserでプレイ")
            launch=await game.get_attribute("href")
            assert launch==GAME+"/play/013/#ndnt="+item_id+"&version="+version,launch
            await game.click();await phase("difficulty")
            await expect(page.get_by_role("button",name=re.compile(r"^HARD"))).to_be_visible()
            await page.get_by_role("button",name=re.compile(r"^HARD")).click()
            await phase("playing")
            await phase("ended")
            assert (API+NDNT+'/file',200) in seen
            assert any(x["duration"] and abs(x["duration"]-2.1)<.048 for x in (await page.evaluate("audioClockDiagnostics()"))["source"])
            assert not errors and not unexpected
            await page.goto(GAME+"/")
            assert await page.evaluate("fetch('/__fixture-withdraw',{method:'POST'}).then(r=>r.ok)")
            await page.goto(launch)
            await expect(page.locator('#status')).to_contain_text('読み込めません')
            await phase("title")
            assert (API+NDNT,404) in seen
            print("PASS: actual "+ENGINE+" Hub official YouTube link without contacting it; same immutable version pressed through real AAC decode and result; server withdrawal refuses fresh deep link.",flush=True)
        await browser.close()

asyncio.run(main())
