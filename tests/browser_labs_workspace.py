#!/usr/bin/env python3
"""Exercise local verification, failure localization and input freshness in Chromium."""
import argparse
import functools
import http.server
import json
from pathlib import Path
import platform
import re
import statistics
import threading
from playwright.sync_api import sync_playwright, expect
from browser_site_design import QuietHandler


def run(root, output):
    root = root.resolve()
    output.mkdir(parents=True, exist_ok=True)
    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(root))
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = f"http://127.0.0.1:{server.server_port}"
    errors = []
    requests = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=["--disable-webgl"])
            context = browser.new_context(
                accept_downloads=True, reduced_motion="reduce", service_workers="block"
            )
            context.add_init_script(
                "Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async v=>window.copied=v}})"
            )

            def route(r):
                requests.append(
                    {
                        "method": r.request.method,
                        "url": r.request.url,
                        "body": r.request.post_data,
                    }
                )
                if r.request.url.startswith(origin + "/") and r.request.method == "GET":
                    r.continue_()
                else:
                    errors.append("Unexpected network request " + r.request.url)
                    r.abort()

            context.route("**/*", route)
            page = context.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(origin + "/labs/")
            page.wait_for_selector("body[data-workspace-ready=true]")
            expect(page.locator("#outcome-state")).to_have_attribute(
                "data-state", "idle"
            )
            assert not any(
                "/artifacts/" in r["url"] or "three" in r["url"] for r in requests
            )

            def done(verdict):
                expect(page.locator("#outcome-state")).to_have_attribute(
                    "data-state", verdict, timeout=30000
                )
                assert page.evaluate(
                    "document.documentElement.scrollWidth<=innerWidth"
                ), verdict

            def click(id, verdict):
                page.locator("#" + id).click()
                done(verdict)

            def finding(id):
                return page.locator(f'[data-check="{id}"]')

            click("run-example", "accepted")
            expect(page.locator(".branch-node")).to_have_count(4)
            expect(page.locator(".check-row")).to_have_count(13)
            page.locator(".branch-node").last.focus()
            page.keyboard.press("Enter")
            assert (
                "Branch identifier" in page.locator("#inspector-content").inner_text()
            )
            timings = page.evaluate(
                """() => {const nodes=[...document.querySelectorAll('.branch-node')],times=[];
              for(let i=0;i<40;i++){const n=nodes[i%nodes.length],start=performance.now();n.click();
                if(document.querySelector('#inspector-title').textContent!==n.querySelector('.node-label').textContent)throw Error('Inspector mismatch');
                times.push(performance.now()-start);}return times;}"""
            )
            assert sorted(timings)[37] < 100, timings
            for width in (320, 390, 768, 1440):
                page.set_viewport_size({"width": width, "height": 1000})
                assert page.evaluate(
                    "document.documentElement.scrollWidth<=innerWidth"
                ), width
                page.screenshot(
                    path=str(output / f"rootprint-{width}.png"), full_page=True
                )
            page.locator("#list-view").click()
            expect(page.locator(".object-row:visible")).to_have_count(4)
            page.locator(".object-row").last.focus()
            page.keyboard.press("Enter")
            page.locator("#map-view").click()
            page.set_viewport_size({"width": 320, "height": 1000})
            click("rebuild-core", "accepted")
            expect(page.locator("#mutation-detail")).to_contain_text(
                "unchanged core content retains its identity"
            )
            click("mutate-core", "rejected")
            assert "Expected" in page.locator("#inspector-content").inner_text()
            assert "Observed" in page.locator("#inspector-content").inner_text()
            click("rebuild-core", "rejected")
            expect(finding("lineage")).to_contain_text("pass")
            expect(finding("expected")).to_contain_text("fail")
            click("restore-example", "accepted")
            click("mutate-meaning", "accepted")
            expect(page.locator("#outcome-title")).to_contain_text(
                "optional evidence failed"
            )
            page.locator("#require-meaning").check()
            done("idle")
            expect(page.locator("#export-report")).to_be_disabled()
            click("verify-button", "rejected")
            click("restore-example", "accepted")
            page.locator("#require-receipt").check()
            done("idle")
            click("verify-button", "incomplete")
            page.locator("#require-receipt").uncheck()
            click("verify-button", "accepted")

            def download(id, name):
                with page.expect_download() as d:
                    page.locator("#" + id).click()
                target = output / name
                d.value.save_as(target)
                return json.loads(target.read_text())

            report = download("export-report", "report.json")
            package = download("export-package", "rerun.json")
            assert report["outcome"] == "accepted" and report["verifier"][
                "id"
            ].startswith("sha256:")
            assert all(x["sha256"].startswith("sha256:") for x in report["inputs"])
            assert len(package["files"]) == 2
            click("clear-workspace", "idle")
            click("run-example", "accepted")
            page.locator("#artifact-input").set_input_files(output / "report.json")
            done("incomplete")
            expect(page.locator("#outcome-title")).to_contain_text(
                "does not perform fresh"
            )
            expect(page.locator(".branch-node")).to_have_count(0)
            expect(page.locator(".check-row")).to_have_count(0)
            page.locator("#artifact-input").set_input_files(output / "rerun.json")
            done("idle")
            click("verify-button", "accepted")
            # A result from a superseded worker must never restore a stale pass.
            page.evaluate(
                """() => {const Native=window.Worker;window.Worker=class extends Native {
              addEventListener(...a){return super.addEventListener(...a)}
              set onmessage(fn){super.onmessage=e=>setTimeout(()=>fn(e),200)}
            }}"""
            )
            page.locator("#verify-button").click()
            page.locator("#expected-identity").fill("sha256:" + "0" * 64)
            page.wait_for_timeout(450)
            done("idle")
            expect(page.locator("#export-report")).to_be_disabled()
            page.reload()
            page.wait_for_selector("body[data-workspace-ready=true]")
            # Cancellation during fixture acquisition aborts the request and retains no success.
            page.evaluate(
                """() => {const native=window.fetch;window.fetch=async (...args)=>{
              const response=await native(...args);await new Promise(r=>setTimeout(r,400));return response;
            };window.restoreFetch=()=>window.fetch=native;}"""
            )
            page.locator("#run-example").click()
            done("running")
            click("cancel-run", "cancelled")
            page.evaluate("window.restoreFetch()")
            page.wait_for_timeout(500)
            done("cancelled")
            # Duplicate JSON keys and excessive nesting are controlled parsing failures.
            for content in (
                b'{"schema":"x","schema":"y"}',
                ("[" * 70 + "0" + "]" * 70).encode(),
            ):
                page.locator("#artifact-input").set_input_files(
                    {
                        "name": "invalid.json",
                        "mimeType": "application/json",
                        "buffer": content,
                    }
                )
                done("idle")
                click("verify-button", "rejected")
            # Acquisition checks file size before reading its contents.
            page.evaluate(
                """() => {const f=new File([new Uint8Array(2*1024*1024+1)],'oversized.json');
              f.arrayBuffer=()=>{window.oversizedRead=true;throw Error('Must not read')};
              const d=new DataTransfer();d.items.add(f);const input=document.querySelector('#artifact-input');
              input.files=d.files;input.dispatchEvent(new Event('change'));}"""
            )
            done("incomplete")
            assert page.evaluate("window.oversizedRead!==true")
            # A delayed file acquisition cannot repopulate a cleared workspace.
            page.evaluate(
                """() => {const f=new File(['{}'],'delayed.json');
              f.arrayBuffer=()=>new Promise(resolve=>setTimeout(()=>resolve(new TextEncoder().encode('{}').buffer),250));
              const d=new DataTransfer();d.items.add(f);const input=document.querySelector('#artifact-input');
              input.files=d.files;input.dispatchEvent(new Event('change'));}"""
            )
            click("clear-workspace", "idle")
            page.wait_for_timeout(350)
            expect(page.locator("#selected-input")).to_contain_text("No input loaded")
            page.locator("#observation-open").click()
            expect(page.locator("#observation-dialog")).to_be_visible()
            private = "https://private.invalid/never-fetch-this-label"
            page.locator("#observation-input").fill(private)
            page.locator("#record-observation").click()
            expect(page.locator("#observation-result")).to_contain_text(
                "Observation recorded locally"
            )
            page.locator("#observation-input").fill(private + "-changed")
            expect(page.locator("#observation-result")).to_be_empty()
            page.keyboard.press("Escape")
            page.locator("#share-view").click()
            assert page.evaluate("window.copied") == origin + "/labs/?mode=rootprint"
            assert not any("private.invalid" in r["url"] for r in requests)
            for mode, verdict in [
                ("pha", "accepted"),
                ("sfcs", "accepted"),
                ("constant", "accepted"),
                ("affine", "accepted"),
                ("sparse", "accepted"),
                ("committed", "accepted"),
            ]:
                page.locator(f"#instruments [data-mode={mode}]").click()
                click("run-example", verdict)
                if mode == "pha":
                    expect(page.locator(".branch-node")).to_have_count(1)
                if mode in ("sparse", "committed"):
                    assert (
                        "replay" in page.locator("#format-help").inner_text().lower()
                        or mode == "sparse"
                    )
            page.locator("#artifact-input").set_input_files(
                [
                    root / "artifacts/rootprint-valid.json",
                    root / "artifacts/luminous-valid.json",
                ]
            )
            expect(
                page.locator("#instruments [data-mode=rootprint]")
            ).to_have_attribute("aria-pressed", "true")
            click("verify-button", "accepted")
            # Context is explicitly requested and no artifact is included in its URL.
            assert not page.locator("#world-content iframe").count()
            page.locator("#world-open").click()
            expect(page.locator("#world-content iframe")).to_have_attribute(
                "src", "/labs/map/?instrument=geographic-context-v1"
            )
            frame = page.frame_locator("#world-content iframe")
            expect(frame.locator("body")).to_have_attribute(
                "data-map-ready", "true", timeout=30000
            )
            expect(frame.locator("h1")).to_have_text("MFENX Geographic Context")
            expect(frame.locator('.map-footer a[href="/labs/"]')).not_to_be_visible()
            frame.locator("#map-search").fill("Tokyo")
            frame.locator("#search-results button").first.click()
            expect(frame.locator("#selection-title")).to_have_text("Tokyo")
            with page.expect_download() as embedded_download:
                frame.locator("#export-view").click()
            embedded_file = output / "embedded-map-view.json"
            embedded_download.value.save_as(embedded_file)
            embedded_record = json.loads(embedded_file.read_text())
            assert (
                embedded_record["schema"] == "mfenx/map-view/v1"
                and embedded_record["selection"]["name"] == "Tokyo"
            )
            assert not any(
                key in embedded_record
                for key in ["artifact", "receipt", "rootprint", "policy"]
            )
            with context.expect_page() as opened:
                frame.locator("#full-map").click()
            full_map = opened.value
            full_map.on("pageerror", lambda e: errors.append(str(e)))
            full_map.wait_for_selector("body[data-map-ready=true]")
            expect(full_map).to_have_url(origin + "/labs/map/")
            expect(full_map.locator("h1")).to_have_text("MFENX Geographic Context")
            expect(full_map.locator('.map-footer a[href="/labs/"]')).to_be_visible()
            assert full_map.evaluate("window.opener===null")
            full_map.close()
            page.goto("about:blank", wait_until="load")
            context.unroute_all(behavior="ignoreErrors")
            page.keyboard.press("Escape")
            context.close()
            browser.close()
            assert not errors, errors
            result = {
                "browser": p.chromium.name,
                "platform": platform.platform(),
                "fixture": "published four-branch Rootprint",
                "selection_samples_ms": timings,
                "selection_p95_ms": sorted(timings)[37],
                "requests": len(requests),
                "non_get_requests": sum(r["method"] != "GET" for r in requests),
                "page_errors": errors,
                "webgl": "disabled",
                "human_comprehension_study": "not performed",
            }
            (output / "browser-evidence.json").write_text(
                json.dumps(result, indent=2) + "\n"
            )
            print(
                "PASS: scoped verification, mutations, reconstruction, policy freshness, cancellation, rerun/report imports, six instrument paths, four widths, keyboard inspection and local-only network handling"
            )
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path("public"))
    parser.add_argument("--output", type=Path, default=Path("/tmp/mfenx-labs-browser"))
    a = parser.parse_args()
    run(a.root, a.output)
