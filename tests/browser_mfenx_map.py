"""Exercise MFENX Geographic Context selection, projections, time, exports and local handling."""

import argparse
import functools
import http.server
import json
from pathlib import Path
import platform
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
                service_workers="block", reduced_motion="reduce", accept_downloads=True
            )

            def route(r):
                requests.append({"url": r.request.url, "method": r.request.method})
                if r.request.url.startswith(origin + "/") and r.request.method == "GET":
                    r.continue_()
                else:
                    errors.append(r.request.method + " " + r.request.url)
                    r.abort()

            context.route("**/*", route)
            page = context.new_page()
            page.set_viewport_size({"width": 1440, "height": 1100})
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(origin + "/labs/map/")
            page.wait_for_selector("body[data-map-ready=true]")
            assert page.evaluate("mfenxMap.snapshot().features") == 242
            expect(page.locator("h1")).to_have_text("MFENX Geographic Context")
            assert "earlier instrument" not in page.locator("body").inner_text().lower()
            assert not page.locator(
                "#portal-drawer,.proof-mode,#sfcs-orbit-panel,#verify-button"
            ).count()

            def map_pixels(target):
                box = target.locator("#map-canvas").bounding_box()
                return target.screenshot(
                    clip={
                        "x": box["x"] + 12,
                        "y": box["y"] + 70,
                        "width": box["width"] - 24,
                        "height": box["height"] - 190,
                    }
                )

            def fit():
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")

            def search(value, choice=0):
                page.locator("#map-search").fill(value)
                page.locator("#search-results button").nth(choice).click()

            search("Tokyo")
            expect(page.locator("#selection-title")).to_have_text("Tokyo")
            expect(page.locator("#selection-detail")).to_contain_text("Asia/Tokyo")
            page.wait_for_timeout(100)
            page.locator("#compare-place").select_option("nyc")
            expect(page.locator("#comparison-detail")).to_contain_text("New York")
            expect(page.locator("#comparison-detail")).to_contain_text(
                "Surface distance"
            )
            page.screenshot(path=str(output / "globe-tokyo-1440.png"), full_page=True)
            before = map_pixels(page)
            page.locator("#daylight-layer").uncheck()
            page.wait_for_timeout(60)
            assert map_pixels(page) != before
            page.locator("#daylight-layer").check()
            page.locator("#atlas-view").click()
            expect(page.locator("#atlas-view")).to_have_attribute(
                "aria-pressed", "true"
            )
            assert page.evaluate("mfenxMap.snapshot().projection") == "atlas"
            page.screenshot(path=str(output / "atlas-1440.png"), full_page=True)
            search("Brazil")
            expect(page.locator("#selection-title")).to_have_text("Brazil")
            expect(page.locator("#selection-detail")).to_contain_text("Choose a city")
            page.locator("#globe-view").click()
            page.locator("#map-canvas").focus()
            page.keyboard.press("Home")
            page.wait_for_timeout(60)
            base = page.evaluate("mfenxMap.snapshot().center")
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(60)
            assert page.evaluate("mfenxMap.snapshot().center") != base
            page.locator("#zoom-in").click()
            assert page.evaluate("mfenxMap.snapshot().zoom") > 1
            page.locator("#reset-view").click()
            canvas = page.locator("#map-canvas")
            box = canvas.bounding_box()
            page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            page.mouse.down()
            page.mouse.move(
                box["x"] + box["width"] / 2 + 65,
                box["y"] + box["height"] / 2 + 20,
                steps=6,
            )
            page.mouse.up()
            assert page.evaluate("mfenxMap.snapshot().center") != [15, 18]
            page.locator("#time-forward").click()
            expect(page.locator("#map-time-offset")).to_have_value("1")
            expect(page.locator("#time-mode")).to_have_text("TIME EXPLORATION")
            page.locator("#time-now").click()
            expect(page.locator("#map-time-offset")).to_have_value("0")
            page.locator(".instant-setting summary").click()
            page.locator("#map-instant").fill("2090-06-21T12:00")
            page.locator("#apply-instant").click()
            expect(page.locator("#time-mode")).to_have_text("FIXED UTC INSTANT")
            expect(page.locator("#map-time")).to_contain_text("2090-06-21")
            page.locator("#follow-sun").click()
            page.wait_for_timeout(80)
            sun = page.evaluate("mfenxMap.snapshot().center")
            assert 23 < sun[1] < 24
            search("Longyearbyen")
            page.locator("#map-instant").fill("2026-12-21T12:00")
            page.locator("#apply-instant").click()
            expect(page.locator("#solar-detail")).to_contain_text("None within 24 h")
            search("51.5, -0.1")
            expect(page.locator("#selection-title")).to_have_text(
                "Selected coordinates"
            )
            expect(page.locator("#selection-detail")).to_contain_text("51.50° N")
            with page.expect_download() as d:
                page.locator("#export-view").click()
            target = output / "exported-view.json"
            d.value.save_as(target)
            export = json.loads(target.read_text())
            assert (
                export["schema"] == "mfenx/map-view/v1"
                and export["clock_source"] == "user-selected UTC instant"
                and export["time"].startswith("2026-12-21T12:00")
            )
            assert export["geography_sha256"].startswith("sha256:")
            page.locator("#sources-open").click()
            expect(page.locator("#map-sources")).to_be_visible()
            page.locator("#sources-open").click()
            for width in [320, 390, 768, 1440]:
                page.set_viewport_size({"width": width, "height": 1000})
                fit()
                page.screenshot(path=str(output / f"map-{width}.png"), full_page=True)
            # Country hit testing uses real projection inversion, not arbitrary marker positions.
            page.set_viewport_size({"width": 1440, "height": 1000})
            page.locator("#clear-selection").click()
            page.locator("#reset-view").click()
            page.wait_for_timeout(100)
            box = canvas.bounding_box()
            page.mouse.click(
                box["x"] + box["width"] / 2, box["y"] + (box["height"] - 65) / 2
            )
            expect(page.locator("#selection-title")).not_to_have_text(
                "Earth, in context."
            )
            assert not any(
                "three" in r["url"]
                or "/app.js" in r["url"]
                or "/artifacts/" in r["url"]
                or "earth-day" in r["url"]
                for r in requests
            )
            snapshot = page.evaluate("mfenxMap.snapshot()")
            page.goto(origin + "/labs/observatory/?reference=1")
            page.wait_for_selector("body[data-map-ready=true]")
            expect(page).to_have_url(origin + "/labs/map/")
            expect(page.locator("h1")).to_have_text("MFENX Geographic Context")
            assert not page.locator("#portal-drawer,.proof-mode").count()
            # A failed geography request leaves city/time inspection available and no stale map success.
            page.route(
                "**/countries.geojson",
                lambda r: r.fulfill(status=503, body="Unavailable test fixture"),
            )
            page.reload()
            page.wait_for_selector("body[data-map-ready=limited]")
            expect(page.locator(".map-error")).to_contain_text(
                "Geographic source unavailable"
            )
            search("Tokyo")
            expect(page.locator("#selection-title")).to_have_text("Tokyo")
            expect(page.locator("#selection-detail")).to_contain_text("Asia/Tokyo")
            page.unroute("**/countries.geojson")
            page.route(
                "**/countries.geojson",
                lambda r: r.fulfill(
                    status=200, content_type="application/json", body="{}"
                ),
            )
            page.reload()
            page.wait_for_selector("body[data-map-ready=limited]")
            expect(page.locator(".map-error")).to_contain_text(
                "differs from its recorded digest"
            )
            assert page.evaluate("mfenxMap.snapshot().features") == 0
            page.goto("about:blank")
            context.unroute_all(behavior="ignoreErrors")
            context.close()
            version = browser.version
            browser.close()
            # Exercise the actual WebGL pipeline with a software implementation in CI.
            gpu_browser = p.chromium.launch(
                headless=True, args=["--enable-unsafe-swiftshader"]
            )
            gpu_context = gpu_browser.new_context(
                service_workers="block",
                reduced_motion="reduce",
                viewport={"width": 1440, "height": 1100},
            )
            gpu_context.route("**/*", route)
            gpu_page = gpu_context.new_page()
            gpu_page.on("pageerror", lambda e: errors.append(str(e)))
            gpu_page.goto(origin + "/labs/map/")
            gpu_page.wait_for_selector("body[data-map-ready=true]")
            gpu_page.wait_for_function(
                "mfenxMap.snapshot().renderer === 'webgl'", timeout=30000
            )
            gpu_page.locator("#map-search").fill("Tokyo")
            gpu_page.locator("#search-results button").first.click()
            gpu_page.wait_for_timeout(100)
            gpu_page.screenshot(
                path=str(output / "webgl-tokyo-1440.png"), full_page=True
            )
            painted = map_pixels(gpu_page)
            gpu_page.locator("#daylight-layer").uncheck()
            gpu_page.wait_for_timeout(80)
            assert map_pixels(gpu_page) != painted
            gpu_page.locator("#daylight-layer").check()
            gpu_page.locator("#map-canvas").focus()
            for _ in range(12):
                gpu_page.keyboard.press("ArrowRight")
            gpu_page.wait_for_timeout(100)
            gpu_snapshot = gpu_page.evaluate("mfenxMap.snapshot()")
            gpu_page.evaluate(
                """() => {const gl=document.querySelector('.map-gpu-surface').getContext('webgl');window.contextLoss=gl.getExtension('WEBGL_lose_context');window.contextLoss.loseContext();}"""
            )
            gpu_page.wait_for_function("mfenxMap.snapshot().renderer === 'canvas2d'")
            expect(gpu_page.locator("#selection-title")).to_have_text("Tokyo")
            gpu_page.evaluate("window.contextLoss.restoreContext()")
            gpu_page.wait_for_function(
                "mfenxMap.snapshot().renderer === 'webgl'", timeout=30000
            )
            gpu_page.locator("#atlas-view").click()
            gpu_page.wait_for_function("mfenxMap.snapshot().renderer === 'canvas2d'")
            gpu_page.goto("about:blank")
            gpu_context.unroute_all(behavior="ignoreErrors")
            gpu_context.close()
            gpu_browser.close()
            assert not errors, errors
            (output / "browser-evidence.json").write_text(
                json.dumps(
                    {
                        "browser_version": version,
                        "platform": platform.platform(),
                        "webgl": "CPU fallback plus WebGL reference path with SwiftShader",
                        "webgl_draw_cpu_wall_ms": gpu_snapshot["drawTimes"],
                        "webgl_context_loss": "fallback and restoration observed",
                        "geographic_features": 242,
                        "canvas_draw_cpu_wall_ms": snapshot["drawTimes"],
                        "requests": len(requests),
                        "non_get_requests": sum(r["method"] != "GET" for r in requests),
                        "page_errors": errors,
                        "scopes": [
                            "geographic selection",
                            "projection inversion",
                            "atlas",
                            "local civil time",
                            "solar calculations",
                            "fixed UTC instant including2090",
                            "export",
                            "four viewport widths",
                            "legacy redirect",
                            "unavailable geometry",
                        ],
                    },
                    indent=2,
                )
                + "\n"
            )
            print(
                "PASS: MFENX Geographic Context geography, projections, selection, time, polar cases, exports, keyboard/drag, local network boundary, four widths and unavailable-data behavior"
            )
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("--root", type=Path, default=Path("public"))
    a.add_argument("--output", type=Path, default=Path("/tmp/mfenx-map-evidence"))
    args = a.parse_args()
    run(args.root, args.output)
