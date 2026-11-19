#!/usr/bin/env python3
"""Exercise the geographic disclosure, focus, isolation, readiness and recovery."""
import argparse
import functools
import http.server
from pathlib import Path
import threading
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect
from browser_site_design import QuietHandler

def run(root, chromium, output):
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(QuietHandler,directory=str(root.resolve())))
    thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    origin=f'http://127.0.0.1:{server.server_port}'
    errors=[];requests=[]
    try:
      with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=chromium,headless=True)
        context=browser.new_context(service_workers='block',reduced_motion='reduce')
        def local(route):
            request=route.request;requests.append(request.url)
            if urlsplit(request.url).netloc==urlsplit(origin).netloc and request.method=='GET':route.continue_()
            else:errors.append(request.method+' '+request.url);route.abort()
        context.route('**/*',local)
        page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(origin+'/labs/',wait_until='domcontentloaded')
        trigger=page.locator('#world-open');dialog=page.locator('#world-dialog')
        expect(trigger).to_have_accessible_name('MFENX Geographic Context')
        expect(trigger.locator('img')).to_have_attribute('src','/labs/geographic-context-mark.svg')
        expect(trigger).to_contain_text('Geographic Context')
        assert not any('/labs/map/' in url for url in requests), 'Map must be acquired only when requested'
        assert page.locator('#world-content iframe').count()==0
        page.locator('#run-example').click()
        expect(page.locator('#outcome-state')).to_have_attribute('data-state','accepted',timeout=30000)
        outcome=page.locator('#outcome-state').inner_text()
        for width in [320,390,768,1440]:
            page.set_viewport_size({'width':width,'height':1050})
            trigger.focus();page.keyboard.press('Enter')
            expect(dialog).to_be_visible()
            expect(trigger).to_have_attribute('aria-expanded','true')
            expect(dialog).to_have_attribute('data-context-state','ready',timeout=30000)
            expect(page.locator('#context-loading')).to_be_hidden()
            expect(page.locator('#context-close')).to_be_focused()
            frame=page.frame_locator('#world-content iframe')
            expect(frame.locator('h1')).to_have_text('MFENX Geographic Context')
            frame.locator('#map-search').fill('Tokyo')
            frame.locator('#search-results button').first.click()
            expect(frame.locator('#selection-title')).to_have_text('Tokyo')
            assert page.evaluate('() => document.documentElement.scrollWidth <= innerWidth')
            box=dialog.bounding_box();assert box['x']>=0 and box['x']+box['width']<=width+1
            if output:
                output.mkdir(parents=True,exist_ok=True)
                page.screenshot(path=str(output/f'geographic-open-{width}.png'))
            frame.locator('#map-canvas').focus();page.keyboard.press('Escape')
            expect(dialog).not_to_be_visible()
            expect(trigger).to_be_focused()
            expect(trigger).to_have_attribute('aria-expanded','false')
            assert page.locator('#outcome-state').inner_text()==outcome
            if output:page.screenshot(path=str(output/f'geographic-entry-{width}.png'))
        # Reopening retains the same instrument and selected place.
        page.evaluate('() => window.__geographicFrame=document.querySelector("#world-content iframe")')
        trigger.click();expect(dialog).to_be_visible()
        assert page.evaluate('() => window.__geographicFrame === document.querySelector("#world-content iframe")')
        frame=page.frame_locator('#world-content iframe')
        expect(frame.locator('#selection-title')).to_have_text('Tokyo')
        # Escape dismisses search results first, then the instrument.
        frame.locator('#map-search').fill('Paris')
        expect(frame.locator('#search-results')).to_be_visible()
        frame.locator('#map-search').press('Escape')
        expect(frame.locator('#search-results')).to_be_hidden();expect(dialog).to_be_visible()
        frame.locator('#map-search').press('Escape');expect(dialog).not_to_be_visible()
        # Ready messages from the parent or an unrelated window cannot satisfy loading.
        context.route('**/labs/map/map.mjs*',lambda route:route.fulfill(status=503,body='unavailable'))
        page.reload(wait_until='domcontentloaded');trigger.click()
        page.evaluate('() => window.postMessage({type:"mfenx.geographic-context/state",status:"ready"},location.origin)')
        expect(page.locator('#context-loading')).to_be_visible()
        expect(page.locator('#world-content iframe')).to_have_attribute('inert','')
        expect(dialog).to_have_attribute('data-context-state','waiting',timeout=16000)
        expect(page.locator('#context-retry')).to_be_visible()
        context.unroute('**/labs/map/map.mjs*')
        page.locator('#context-retry').click()
        expect(dialog).to_have_attribute('data-context-state','ready',timeout=30000)
        expect(page.locator('#context-loading')).to_be_hidden()
        page.locator('#context-close').click();expect(trigger).to_be_focused()
        # A right button click does not reopen the disclosure or change verification.
        trigger.click(button='right');expect(dialog).not_to_be_visible()
        # An earlier cached document still uses its established disclosure path.
        legacy=(Path(__file__).parent/'fixtures/geographic-context-workspace-v1.html').read_text()
        page.route(origin+'/labs/',lambda route:route.fulfill(body=legacy,content_type='text/html'))
        page.goto(origin+'/labs/',wait_until='domcontentloaded')
        page.locator('#world-open').click()
        expect(page.locator('#world-dialog')).to_be_visible()
        expect(page.locator('#world-content iframe')).to_have_attribute('src','/labs/map/')
        legacy_frame=page.frame_locator('#world-content iframe')
        expect(legacy_frame.locator('body')).to_have_attribute('data-map-ready','true',timeout=30000)
        page.locator('#world-dialog form button').click()
        expect(page.locator('#world-dialog')).not_to_be_visible()
        assert not errors,errors
        context.close();browser.close()
        print('PASS geographic icon/visible label, lazy acquisition, four widths, keyboard focus, iframe Escape, preserved selection and verification, forged-message rejection, timeout and retry')
    finally:
        server.shutdown();server.server_close();thread.join(timeout=5)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,default=Path('public'))
    parser.add_argument('--chromium')
    parser.add_argument('--output',type=Path)
    args=parser.parse_args();run(args.root,args.chromium,args.output)
