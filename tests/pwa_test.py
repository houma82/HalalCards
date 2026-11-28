# Browser test of the PWA: service worker, offline start, update banner.
# Setup: mkdir -p /tmp/site && cp -r web /tmp/site/Leekha && (cd /tmp/site && python3 -m http.server 8765 &)
# Needs: pip playwright + chromium. It bumps and restores VERSION in /tmp/site/Leekha/sw.js.
import asyncio
from playwright.async_api import async_playwright
URL='http://localhost:8765/Leekha/'
SW='/tmp/site/Leekha/sw.js'
async def main():
    t=open(SW).read(); open(SW,'w').write(t.replace('leekha-v2','leekha-v1'))
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width':390,'height':844})
        pg = await ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL)
        await pg.wait_for_function("navigator.serviceWorker.controller !== null || (navigator.serviceWorker.ready && false) || true")
        await pg.evaluate("navigator.serviceWorker.ready")
        for _ in range(40):
            n = await pg.evaluate("caches.keys().then(async k=>k.length? (await (await caches.open(k[0])).keys()).length : 0)")
            if n >= 8: break
            await pg.wait_for_timeout(250)
        print('caches:', await pg.evaluate("caches.keys().then(async k=>{const c=await caches.open(k[0]); return k[0]+' '+(await c.keys()).length})"))
        await ctx.set_offline(True)
        await pg.reload(); await pg.wait_for_timeout(1200)
        print('offline ok:', repr(await pg.inner_text('#fatal')), len(await pg.query_selector_all('#hand .card')))
        await ctx.set_offline(False)
        t=open(SW).read(); open(SW,'w').write(t.replace('leekha-v1','leekha-v2'))
        await pg.reload()
        await pg.wait_for_selector('#banner:not([hidden])', timeout=10000)
        print('banner:', await pg.inner_text('#banner'))
        async with pg.expect_navigation(timeout=10000):
            await pg.click('#banner button')
        await pg.wait_for_timeout(1500)
        print('after update:', await pg.evaluate("caches.keys()"), 'cards', len(await pg.query_selector_all('#hand .card')))
        print('errors', errs)
        await b.close()
    t=open(SW).read(); open(SW,'w').write(t.replace('leekha-v2','leekha-v1'))
asyncio.run(main())
