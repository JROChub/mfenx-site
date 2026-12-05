"""Run the Lights Out evidence verifier against a loopback HTTP origin."""
import argparse
from collections import Counter
from email.utils import formatdate, parsedate_to_datetime
from functools import partial
from hashlib import sha256
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from threading import Event, Lock, Thread
from time import monotonic, sleep, time
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from browser_site_design import QuietHandler

SUMMARY = 'evidence/v0.1.6/summary.json'
SIGNATURE = 'evidence/v0.1.6/SHA256SUMS.sig'
V1 = 'release-v1/acceptance.json'
V2 = 'release/acceptance.json'


class Trial:
    def __init__(self, name):
        self.name = name
        self.started = monotonic()
        self.reads = []
        self.counts = Counter()
        self.active = self.peak = 0
        self.resume = Event()

    def reply(self, path, attempt):
        if self.name == 'independent' and attempt <= 2:
            if path == SUMMARY:
                return 503, '1'
            if path == V1:
                return 429, formatdate(int(time()) + 2, usegmt=True)
            if path == V2:
                return 503, None
        if self.name == 'exhausted' and path == SUMMARY:
            return 503, '0'
        if self.name == 'over-budget' and path == SUMMARY:
            return 429, '120'
        if self.name == 'slow-body' and path == SUMMARY and attempt == 1:
            return 503, '2'
        if self.name == 'missing' and path == SUMMARY:
            return 404, None
        return 200, None


class Handler(QuietHandler):
    def do_GET(self):
        path = urlsplit(self.path).path.removeprefix('/lightsout/')
        if not path.startswith(('release/', 'release-v1/', 'evidence/')):
            return super().do_GET()
        source = Path(self.translate_path(self.path))
        if not source.is_file():
            return super().do_GET()
        body = source.read_bytes()
        with self.server.lock:
            trial = self.server.trial
            trial.active += 1
            trial.peak = max(trial.peak, trial.active)
            trial.counts[path] += 1
            status, retry = trial.reply(path, trial.counts[path])
            trial.reads.append(dict(path=path, at=monotonic()-trial.started, epoch=time(),
                                    status=status, retry_after=retry))
        try:
            if (trial.name, path) in (('digest', SUMMARY), ('signature', SIGNATURE)):
                body = body[:-1] + bytes([body[-1] ^ 1])
            if status != 200:
                body = b'unavailable'
            self.send_response(status)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(body)))
            if retry is not None:
                self.send_header('Retry-After', retry)
            self.end_headers()
            # Keep bodies in flight after sending headers. This measures the read
            # limit even when the browser can already resolve its fetch promise.
            self.wfile.write(body[:1])
            if status == 200:
                if trial.name == 'slow-body' and path == SUMMARY:
                    trial.resume.wait(20)
                else:
                    sleep(.035)
            self.wfile.write(body[1:])
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with self.server.lock:
                trial.active -= 1


def run(root, chromium, output):
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(root.resolve())))
    server.lock = Lock()
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = f'http://127.0.0.1:{server.server_port}'
    results, errors, outside = {}, [], []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=chromium)
            context = browser.new_context(service_workers='block')
            def local(route):
                if urlsplit(route.request.url).netloc == urlsplit(origin).netloc:
                    route.continue_()
                else:
                    outside.append(route.request.url)
                    route.abort()
            context.route('**/*', local)
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            verdict = page.locator('#release-verdict')
            retry = page.locator('#rerun-verification')
            states = {'pass': 'PASS', 'unavailable': 'UNAVAILABLE', 'fail': 'REJECTED'}
            for name, state, message in [
                    ('clean', 'pass', 'match their pinned'),
                    ('independent', 'pass', 'match their pinned'),
                    ('exhausted', 'unavailable', 'HTTP 503'),
                    ('over-budget', 'unavailable', 'HTTP 429'),
                    ('missing', 'unavailable', 'HTTP 404'),
                    ('digest', 'fail', 'scientific evidence file changed: summary.json'),
                    ('signature', 'fail', 'scientific evidence signature changed'),
                    ('slow-body', 'unavailable', 'read deadline'),
                    ('recovered', 'pass', 'match their pinned')]:
                trial = Trial(name)
                with server.lock:
                    server.trial = trial
                if name in ('clean', 'independent'):
                    page.goto(origin+'/lightsout/')
                else:
                    retry.click()
                    expect(retry).to_be_disabled()
                    expect(verdict).to_have_text('CHECKING')
                    expect(page.locator('#verification-copy')).to_have_text('Checking published records…')
                    expect(page.locator('#scientific-suite-total')).to_have_text('—')
                expect(page.locator('#verification-status')).to_have_attribute('data-state', state, timeout=23000)
                elapsed = monotonic() - trial.started
                trial.resume.set()
                expect(verdict).to_have_text(states[state])
                expect(retry).to_be_enabled()
                expect(page.locator('#verification-copy')).to_contain_text(message)
                if state == 'pass':
                    expect(page.locator('#scientific-suite-total')).not_to_have_text('—')
                else:
                    expect(page.locator('[data-scientific-values]').first).to_be_hidden()
                    expect(page.locator('#release-speedup')).to_have_text('—')
                    expect(page.locator('#capture-footer')).to_have_text('release evidence '+('unavailable' if state=='unavailable' else 'rejected'))
                if name == 'clean':
                    expect(page.locator('#engine-update')).to_have_attribute('data-state','verified')
                    assert all(trial.counts[p] == 1 for p in (SUMMARY, V1, V2))
                if name == 'independent':
                    for path in (SUMMARY, V1, V2):
                        rows = [r for r in trial.reads if r['path'] == path]
                        assert len(rows) == 3 and rows[-1]['status'] == 200, rows
                        for first, following in zip(rows, rows[1:]):
                            wait = following['at'] - first['at']
                            if path == SUMMARY:
                                assert wait >= .95, rows
                            if path == V1:
                                assert following['epoch'] >= parsedate_to_datetime(first['retry_after']).timestamp()-.05, rows
                    assert len(trial.counts) >= 48
                if name in ('exhausted','over-budget','missing','digest','signature'):
                    target = SIGNATURE if name == 'signature' else SUMMARY
                    assert trial.counts[target] == (3 if name == 'exhausted' else 1), trial.counts
                if name == 'over-budget':
                    assert elapsed < 10
                if name == 'slow-body':
                    rows = [r for r in trial.reads if r['path']==SUMMARY]
                    assert len(rows)==2 and 1.95 <= rows[1]['at']-rows[0]['at']
                    assert 14 <= elapsed - rows[0]['at'] < 17, (rows, elapsed)
                assert 1 <= trial.peak <= 4, (name, trial.peak)
                results[name] = dict(state=state, label=states[state], seconds=round(elapsed,3),
                                     diagnostic=page.locator('#verification-copy').inner_text(),
                                     peak=trial.peak, reads=list(trial.reads))
            assert not errors and not outside, (errors,outside)
            receipt = dict(browser=browser.version, javascript_sha256=sha256((root/'lightsout/lightsout.js').read_bytes()).hexdigest(),
                           page_errors=errors, outside=outside, trials=results)
            if output:
                output.write_text(json.dumps(receipt,indent=2)+'\n')
            print('PASS', ', '.join(results))
            browser.close()
    finally:
        server.trial.resume.set()
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path('public'))
    parser.add_argument('--chromium')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    run(args.root, args.chromium, args.output)
