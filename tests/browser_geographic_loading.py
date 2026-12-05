"""Verify slow streaming acquisition without reloading or replacing the frame."""
import argparse
import functools
import http.server
from pathlib import Path
import threading
import time
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

class Handler(http.server.SimpleHTTPRequestHandler):
    geography_requests = 0
    def log_message(self, *_):
        pass
    def do_GET(self):
        if urlsplit(self.path).path != '/labs/map/countries.geojson':
            return super().do_GET()
        type(self).geography_requests += 1
        data=(Path(self.directory)/'labs/map/countries.geojson').read_bytes()
        self.send_response(200)
        self.send_header('Content-Type','application/geo+json')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        for start in range(0,len(data),65536):
            self.wfile.write(data[start:start+65536]);self.wfile.flush();time.sleep(.5)

def main(root, chromium):
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=str(root.resolve())))
    thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    errors=[]
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=chromium,args=['--no-sandbox'])
            page=browser.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{server.server_port}/labs/')
            page.locator('#world-open').click()
            expect(page.locator('#context-load-message')).to_contain_text('KiB read',timeout=10000)
            page.evaluate('window.retainedMap=document.querySelector("#world-content iframe")')
            page.locator('#context-close').click()
            page.locator('#world-open').click()
            assert page.evaluate('window.retainedMap===document.querySelector("#world-content iframe")')
            page.wait_for_timeout(12500)
            expect(page.locator('#world-dialog')).to_have_attribute('data-context-state','loading')
            expect(page.locator('#context-retry')).to_be_hidden()
            expect(page.locator('#world-dialog')).to_have_attribute('data-context-state','ready',timeout=25000)
            expect(page.locator('#context-loading')).to_be_hidden()
            frame=page.frame_locator('#world-content iframe')
            expect(frame.locator('body')).to_have_attribute('data-map-ready','true')
            frame.locator('#map-search').fill('Japan')
            frame.locator('#search-results button').first.click()
            expect(frame.locator('#selection-title')).to_contain_text('Japan')
            assert Handler.geography_requests==1
            assert not errors,errors
            browser.close()
            print('PASS: >12-second streaming acquisition remains loading while progress arrives; close/reopen retains one frame and one geographic request; verified map and search become usable without refresh')
    finally:
        server.shutdown();server.server_close();thread.join(5)

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--root',type=Path,required=True);p.add_argument('--chromium',default='/usr/bin/chromium');a=p.parse_args();main(a.root,a.chromium)
