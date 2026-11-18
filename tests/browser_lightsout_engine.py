#!/usr/bin/env python3
"""Authenticate the engine publication and exercise scoped measurements and retries."""
import argparse
import functools
import http.server
import json
from pathlib import Path
import threading
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright
from browser_site_design import QuietHandler


def run(root, chromium, output):
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(QuietHandler,directory=str(root.resolve())))
    thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    origin=f'http://127.0.0.1:{server.server_port}'
    errors=[];outside=[]
    try:
      with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=chromium,headless=True)
        context=browser.new_context(service_workers='block',reduced_motion='reduce')
        def local(route):
            request=route.request
            if urlsplit(request.url).netloc==urlsplit(origin).netloc:
                assert request.method=='GET',request.method
                route.continue_()
            else:
                outside.append(request.url);route.abort()
        context.route('**/*',local)
        page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(origin+'/lightsout/')
        expect(page.locator('#engine-update')).to_have_attribute('data-state','verified',timeout=30000)
        expect(page.locator('#v019-customer')).to_have_text('45')
        for width in (320,390,768,1440):
            page.set_viewport_size({'width':width,'height':1000})
            for view in ('chain','ntt'):
                page.select_option('#v019-view',view)
                if view=='chain':
                    for lanes in ('1','4'):
                        page.select_option('#v019-lanes',lanes)
                        for scope in ('accepted_ns','replay_ns'):
                            page.select_option('#v019-chain-metric',scope)
                            expect(page.locator('#v019-before')).not_to_have_text('Not measured')
                            expect(page.locator('#v019-after')).not_to_have_text('—')
                    expect(page.locator('#v019-original-macs')).to_have_text('2,097,152')
                    expect(page.locator('#v019-optimized-macs')).to_have_text('2,048')
                else:
                    for length in ('1024','1048576'):
                        page.select_option('#v019-ntt-length',length)
                        page.select_option('#v019-ntt-metric','checker_ns')
                        if length=='1048576':
                            expect(page.locator('#v019-before')).to_have_text('Not measured')
                            expect(page.locator('#v019-before-meter')).to_be_hidden()
                        else: expect(page.locator('#v019-before-meter')).to_be_visible()
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),width
            page.select_option('#v019-view','chain')
            page.locator('#engine-update').scroll_into_view_if_needed()
            if output:
                output.mkdir(parents=True,exist_ok=True)
                page.screenshot(path=str(output/f'lightsout-engine-{width}.png'))
        for filename in ('record.json','record.json.sig','rewrite.json'):
            path=origin+'/lightsout/evidence/engine-v0.1.9/'+filename
            original=(root/'lightsout/evidence/engine-v0.1.9'/filename).read_bytes()
            changed=(original[:-1]+b'X') if filename.endswith('.sig') else original.replace(b'1024',b'1025',1)+b' '
            page.route(path,lambda route,_request,changed=changed:route.fulfill(body=changed,content_type='application/json'))
            page.locator('#v019-retry').click()
            expect(page.locator('#v019-content')).to_be_hidden()
            expect(page.locator('#engine-update')).to_have_attribute('data-state','rejected')
            page.unroute(path)
            page.locator('#v019-retry').click()
            expect(page.locator('#engine-update')).to_have_attribute('data-state','verified')
        path=origin+'/lightsout/evidence/engine-v0.1.9/chain.json'
        page.route(path,lambda route:route.fulfill(status=503,body='unavailable'))
        page.locator('#v019-retry').focus();page.keyboard.press('Enter')
        expect(page.locator('#engine-update')).to_have_attribute('data-state','rejected')
        expect(page.locator('#v019-content')).to_be_hidden()
        page.unroute(path)
        page.locator('#v019-retry').click()
        expect(page.locator('#engine-update')).to_have_attribute('data-state','verified')
        assert page.evaluate('localStorage.length + sessionStorage.length')==0
        # A held response during reauthentication must immediately hide old data.
        page.evaluate("""() => {const old=window.fetchBytes;window.fetchBytes=async (...args)=>{const value=await old(...args);if(String(args[0]).endsWith('chain.json')){window.__held=true;await new Promise(r=>window.__release=r);}return value;};}""")
        page.locator('#v019-retry').click();page.wait_for_function('() => window.__held === true')
        expect(page.locator('#v019-content')).to_be_hidden()
        expect(page.locator('#v019-retry')).to_be_disabled()
        page.evaluate('window.__release()')
        expect(page.locator('#engine-update')).to_have_attribute('data-state','verified')
        page.goto(origin+'/lightsout/engine-notes.html')
        expect(page.locator('h1')).to_contain_text('Methods')
        assert not errors,errors
        assert not outside,outside
        browser.close()
        print('PASS engine signature/attachment failures, 45 recorded effects, all measurement controls, four widths, retry/held responses, keyboard use, no persistence or external requests')
    finally:
        server.shutdown();server.server_close();thread.join(timeout=5)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,default=Path('public'))
    parser.add_argument('--chromium')
    parser.add_argument('--output',type=Path)
    args=parser.parse_args();run(args.root,args.chromium,args.output)
