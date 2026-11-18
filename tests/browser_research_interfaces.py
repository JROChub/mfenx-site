#!/usr/bin/env python3
"""Exercise research controls without contacting operational services."""
from __future__ import annotations

import argparse
import functools
import http.server
import json
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

from browser_site_design import NETWORK_STATUS, QuietHandler, prepare_page


def run(root: Path, chromium: str | None, output: Path | None) -> None:
    root = root.resolve()
    if output:
        output.mkdir(parents=True, exist_ok=True)
    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(root)))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = f"http://127.0.0.1:{server.server_port}"
    failures: list[str] = []
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=chromium, headless=True)
            context = browser.new_context(service_workers="block", reduced_motion="reduce", accept_downloads=True)
            context.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
                value: {writeText: async value => {window.__copiedText = value;}}
            });""")

            def local_only(route):
                request = route.request
                if request.url == NETWORK_STATUS and request.method == "GET":
                    route.fulfill(status=503, content_type="application/json", body='{"error":"Unavailable local test fixture"}')
                elif request.url == "https://sain-mfenx-gateway.jrochub-resonance.workers.dev/auth" and request.method == "POST":
                    assert request.post_data_json == {"password": "synthetic-rejected-key"}
                    route.fulfill(status=401, content_type="application/json", body='{"ok":false,"error":"Rejected local browser fixture"}')
                elif request.url.startswith(origin + "/") and request.method in {"GET", "HEAD"}:
                    route.continue_()
                else:
                    failures.append(f"Unexpected request: {request.method} {request.url}")
                    route.abort()

            context.route("**/*", local_only)
            sidecar = json.loads((root / "artifacts/luminous-valid.json").read_text())
            for width in (390, 1440):
                page = context.new_page()
                page.set_viewport_size({"width": width, "height": 1000})
                page.on("pageerror", lambda error: failures.append(str(error)))

                page.goto(origin + "/labs/", wait_until="networkidle")
                prepare_page(page, "/labs/")
                page.locator("#run-example").click()
                expect(page.locator("#outcome-state")).to_have_attribute("data-state", "accepted")
                expect(page.locator(".branch-node")).to_have_count(len(sidecar["nodes"]))
                for branch in page.locator(".branch-node").all():
                    branch.focus(); page.keyboard.press("Enter")
                    expect(branch).to_have_attribute("aria-pressed", "true")
                page.locator('#instruments [data-mode=sfcs]').click()
                page.locator("#run-example").click()
                expect(page.locator("#outcome-state")).to_have_attribute("data-state", "accepted")
                page.locator("#require-receipt").check()
                page.locator("#verify-button").click()
                expect(page.locator("#outcome-state")).to_have_attribute("data-state", "incomplete")
                print(f"PASS Labs Rootprint keyboard inspection and scoped SFCS checks at {width}px", flush=True)

                page.goto(origin + "/slbit.html", wait_until="networkidle")
                expect(page.locator("#verify-state")).to_have_text("VERIFIED")
                for panel in (".verification-panel", ".json-panel"):
                    page.locator(panel + " > summary").click()
                    assert page.locator(panel).evaluate("node => node.open")
                packet_ids = set()
                identities = json.loads((Path(__file__).parent / "fixtures/slbit-packet-identities.json").read_text())["samples"]
                for sample in ("drone", "agent", "zkml", "finance"):
                    previous_id = page.locator("#packet-id").inner_text()
                    page.locator(f"#sample-{sample}").click()
                    if sample != "drone":
                        expect(page.locator("#packet-id")).not_to_have_text(previous_id)
                    expect(page.locator("#verify-state")).to_have_text("VERIFIED")
                    packet = json.loads(page.locator("#json-preview").inner_text())
                    expect(page.locator("#packet-id")).to_have_text(packet["packet_id"])
                    expect(page.locator("#packet-digest")).to_have_text(packet["digests"]["packet"])
                    assert {"packet_id": packet["packet_id"], "digests": packet["digests"]} == identities[sample]
                    packet_ids.add(packet["packet_id"])
                    page.locator("#view-list").click()
                    expect(page.locator("#semantic-graph")).to_be_hidden()
                    outline = page.locator("#semantic-outline button")
                    expect(outline).to_have_count(len(packet["semantic_graph"]["nodes"]))
                    last_label = outline.last.get_attribute("aria-label").split(": ", 1)[1]
                    outline.last.focus()
                    page.keyboard.press("Enter")
                    expect(page.locator("#claim-title")).to_have_text(last_label)
                    page.locator("#view-graph").click()
                    expect(page.locator("#semantic-outline")).to_be_hidden()
                    expect(page.locator(".graph-node")).to_have_count(len(packet["semantic_graph"]["nodes"]))
                    for index, node_data in enumerate(packet["semantic_graph"]["nodes"]):
                        label = f"{node_data.get('kind') or 'Node'}: {node_data.get('label') or node_data['id']}"
                        node = page.locator("#semantic-graph").get_by_role("button", name=label, exact=True)
                        expect(node).to_have_attribute("role", "button")
                        expect(node).to_have_attribute("tabindex", "0")
                        expect(node).to_have_attribute("aria-label", label)
                        node.focus()
                        page.keyboard.press("Enter" if index % 2 == 0 else "Space")
                        expect(page.locator(".graph-node[aria-pressed='true']")).to_have_count(1)
                        expect(node).to_have_attribute("aria-pressed", "true")
                        expect(node).to_be_focused()
                        expect(page.locator("#claim-title")).to_have_text(node_data.get("label") or node_data["id"])
                    tabs = page.locator("#summary-tabs [role='tab']")
                    tabs.first.focus()
                    page.keyboard.press("End")
                    expect(tabs.last).to_have_attribute("aria-selected", "true")
                    expect(tabs.last).to_be_focused()
                    page.keyboard.press("Home")
                    expect(tabs.first).to_have_attribute("aria-selected", "true")
                assert len(packet_ids) == 4
                with page.expect_download() as download_info:
                    page.locator("#export-markdown").click()
                report = Path(download_info.value.path()).read_text()
                assert packet["packet_id"] in report and packet["digests"]["packet"] in report
                page.locator("#copy-llm").click()
                page.wait_for_function("typeof window.__copiedText === 'string' && window.__copiedText.length > 0")
                page.locator("#packet-file").set_input_files({"name": "invalid.json", "mimeType": "application/json", "buffer": b"{invalid"})
                expect(page.locator("#verify-state")).to_have_text("REJECTED")
                expect(page.locator("#packet-id")).to_have_text("—")
                expect(page.locator("#copy-llm")).to_be_disabled()
                expect(page.locator("#export-markdown")).to_be_disabled()
                expect(page.locator("#semantic-graph .graph-node")).to_have_count(0)
                page.locator("#packet-file").set_input_files({"name": "packet.json", "mimeType": "application/json", "buffer": json.dumps(packet).encode()})
                expect(page.locator("#verify-state")).to_have_text("VERIFIED")
                altered = json.loads(json.dumps(packet))
                altered["transcript"][0]["note"] += " altered"
                page.locator("#packet-file").set_input_files({"name": "altered.json", "mimeType": "application/json", "buffer": json.dumps(altered).encode()})
                expect(page.locator("#verify-state")).to_have_text("REJECTED")
                expect(page.locator("#packet-outcome")).to_have_text("Packet integrity rejected")
                page.evaluate("""packet => {
                    window.__releaseFile = null;
                    const file = new File([JSON.stringify(packet)], 'delayed.json');
                    file.text = () => new Promise(resolve => { window.__releaseFile = () => resolve(JSON.stringify(packet)); });
                    const transfer = new DataTransfer(); transfer.items.add(file);
                    window.dispatchEvent(new DragEvent('drop', {dataTransfer: transfer}));
                }""", packet)
                expect(page.locator("#verify-state")).to_have_text("CHECKING")
                page.locator("#sample-agent").click()
                expect(page.locator("#packet-id")).to_have_text(identities["agent"]["packet_id"])
                page.evaluate("window.__releaseFile()")
                page.wait_for_timeout(150)
                expect(page.locator("#packet-id")).to_have_text(identities["agent"]["packet_id"])
                print(f"PASS SLBIT import rejection, stale-state clearing and semantic mutation at {width}px", flush=True)
                print(f"PASS SLBIT four authentic samples, digest display and keyboard audience tabs at {width}px", flush=True)

                page.goto(origin + "/register.html", wait_until="networkidle")
                expect(page.locator("#registration-file")).to_be_disabled()
                expect(page.locator("#submission-package")).to_be_disabled()
                expect(page.locator("#submit-registration")).to_be_disabled()
                expect(page.locator("#registration-state")).to_contain_text("Enrollment unavailable")
                expect(page.locator("#register-command, #copy-command")).to_have_count(0)
                page.goto(origin + "/status.html", wait_until="networkidle")
                expect(page.locator("#state-label")).to_have_text("UNAVAILABLE")
                page.goto(origin + "/campaign.html", wait_until="networkidle")
                expect(page.locator("#campaign-state")).to_have_text("STATUS UNAVAILABLE")
                print(f"PASS disabled new-history enrollment and explicit unavailable-feed states at {width}px", flush=True)

                page.goto(origin + "/sain/", wait_until="networkidle")
                expect(page.locator("#accessGate")).to_be_visible()
                expect(page.locator(".shell")).to_have_attribute("aria-hidden", "true")
                page.locator("#accessPassword").fill("synthetic-rejected-key")
                page.locator("#accessSubmit").click()
                expect(page.locator("#accessError")).to_have_text("Rejected local browser fixture")
                expect(page.locator(".shell")).to_have_attribute("aria-hidden", "true")
                assert page.evaluate("sessionStorage.getItem('sainAccessToken')") is None
                if output:
                    page.screenshot(path=str(output / f"sain-locked-{width}.png"), full_page=True)
                page.close()
                print(f"PASS SAIN locked-view input and rejected mocked authentication at {width}px", flush=True)
            context.close()
            browser.close()
        assert not failures, failures
        print("PASS: retained research interactions at mobile and desktop; all operational requests intercepted; no real registration or authentication")
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("public"))
    parser.add_argument("--chromium")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    run(args.root, args.chromium, args.output)
