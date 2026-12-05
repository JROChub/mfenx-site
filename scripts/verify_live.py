#!/usr/bin/env python3
"""Verify that every production asset is live with byte-identical content."""

from __future__ import annotations

import argparse
import hashlib
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import Request, urlopen


BLOCKED_ROUTES = (
    "/app.js",
    "/app.css",
    "/bootstrap.js",
    "/observatory.css",
    "/labs/context.css",
    "/labs/context-bootstrap.js",
    "/lightsout/atomic/",
    "/lightsout/atomic/index.html",
    "/lightsout/atomic/atomic.mjs",
    "/lightsout/atomic/qqfenx.wasm",
    "/README.md",
    "/LICENSE",
    "/SECURITY.md",
    "/docs/OPERATIONS.md",
    "/scripts/validate_site.py",
    "/.github/workflows/site.yml",
    "/lightsout/release/bin/mfenx-local",
    "/lightsout/release-v1/bin/mfenx-local",
    "/lightsout/step2/verifier/bin/mfenx-contract-v1-verifier",
    "/lightsout/candidate/README.md",
    "/lightsout/candidate/downloads/mfenx-local-v2-validation-candidate-20260822-a1-signed-x86_64-unknown-linux-gnu.tar.zst",
    "/lightsout/contract-v1/release/RELEASE-MANIFEST.canonical.json",
    "/lightsout/contract-v1/release/mfenx-local-v2.sbom.cdx.json",
    "/lightsout/validation-record/validation-status.json",
    "/lightsout/validation-record/release/VALIDATION-RECORD.canonical.json",
    "/lightsout/validation-record/inputs/commercial_evaluation_distribution_archive/mfenx-legacy-evaluation-retired-x86_64-unknown-linux-gnu.tar.zst",
)


def request_bytes(url: str, timeout: float = 30.0) -> tuple[int, bytes, str]:
    request = Request(
        url,
        headers={
            "Accept-Encoding": "identity",
            "Cache-Control": "no-cache",
            "User-Agent": "mfenx-production-verifier/1",
        },
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status, response.read(), response.geturl()
    except HTTPError as exc:
        if exc.code == 429 or 500 <= exc.code <= 599:
            # Only public response diagnostics; no payload or request credentials.
            fields = {name: str(exc.headers.get(name, ''))[:160]
                      for name in ('Server', 'Retry-After', 'X-GitHub-Request-Id')}
            print(f"unavailable response: status={exc.code} url={url!r} headers={fields!r}", file=sys.stderr)
        return exc.code, exc.read(), exc.geturl()


def request_object_digest(url: str, timeout: float = 30.0) -> tuple[int, str, str]:
    request = Request(
        url,
        method="HEAD",
        headers={"Cache-Control": "no-cache", "User-Agent": "mfenx-production-verifier/1"},
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status, response.headers.get("X-MFENX-Object", ""), response.geturl()
    except HTTPError as exc:
        return exc.code, "", exc.geturl()


def public_files(root: Path) -> list[Path]:
    return sorted(
        path
        for path in root.rglob("*")
        if path.is_file()
        and (
            path.relative_to(root).as_posix().startswith(".well-known/")
            or not path.relative_to(root).as_posix().startswith(".")
        )
    )


def live_url(origin: str, relative: str) -> str:
    encoded = "/".join(quote(part, safe="") for part in relative.split("/"))
    return urljoin(origin.rstrip("/") + "/", encoded)


def same_origin(origin: str, final_url: str) -> bool:
    expected, actual = urlsplit(origin), urlsplit(final_url)
    return (actual.scheme, actual.netloc) == (expected.scheme, expected.netloc)


def verify_object(root: Path, origin: str, path: Path) -> str | None:
    """Compare the digest the publication service computed for the served object."""
    relative = path.relative_to(root).as_posix()
    expected = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
    url = live_url(origin, relative)
    last = "no response"
    for delay in (0.0, 1.0, 2.0, 4.0):
        if delay:
            time.sleep(delay)
        try:
            status, observed, final_url = request_object_digest(url)
        except (TimeoutError, URLError) as exc:
            last = f"request failed: {exc}"
            continue
        if not same_origin(origin, final_url):
            return f"{relative}: redirected outside canonical origin to {final_url}"
        if status == 200 and observed == expected:
            return None
        last = f"HTTP {status}, object digest {observed or 'absent'} (expected {expected})"
        if status != 429 and not 500 <= status <= 599:
            break
    return f"{relative}: {last}"


def verify_file(root: Path, origin: str, path: Path) -> str | None:
    relative = path.relative_to(root).as_posix()
    expected = hashlib.sha256(path.read_bytes()).hexdigest()
    url = live_url(origin, relative) + "?mfenx_verify=" + expected[:16]
    last = "no response"
    for delay in (0.0, 1.0, 2.0, 4.0):
        if delay:
            time.sleep(delay)
        try:
            status, body, final_url = request_bytes(url)
        except (TimeoutError, URLError) as exc:
            last = f"request failed: {exc}"
            continue
        if not same_origin(origin, final_url):
            return f"{relative}: redirected outside canonical origin to {final_url}"
        observed = hashlib.sha256(body).hexdigest()
        if status == 200 and expected == observed:
            return None
        last = f"HTTP {status}, SHA-256 {observed} (expected {expected})"
        if status < 500 and status != 429 and status == 200:
            continue
        if status < 500 and status != 429:
            break
    return f"{relative}: {last}"


def wait_for_release(root: Path, origin: str, attempts: int, interval: float) -> None:
    expected = hashlib.sha256((root / "index.html").read_bytes()).hexdigest()
    url = live_url(origin, "index.html") + "?mfenx_verify=" + expected[:16]
    last = "no response"
    for attempt in range(1, attempts + 1):
        try:
            status, body, final_url = request_bytes(url)
            observed = hashlib.sha256(body).hexdigest()
            last = f"HTTP {status}, SHA-256 {observed}, URL {final_url}"
            if status == 200 and observed == expected:
                print(f"release visible after attempt {attempt}")
                return
        except (TimeoutError, URLError) as exc:
            last = str(exc)
        if attempt < attempts:
            time.sleep(interval)
    raise RuntimeError(f"deployed homepage did not reach the edge: {last}")


def verify_blocked(origin: str) -> list[str]:
    errors: list[str] = []
    for route in BLOCKED_ROUTES:
        url = urljoin(origin.rstrip("/") + "/", route.lstrip("/"))
        last = "no response"
        for delay in (0.0, 1.0, 2.0, 4.0):
            if delay:
                time.sleep(delay)
            try:
                status, _, final_url = request_bytes(url)
            except (TimeoutError, URLError) as exc:
                last = f"request failed: {exc}"
                continue
            if not same_origin(origin, final_url):
                last = f"redirected outside canonical origin to {final_url}"
                break
            if status == 404:
                break
            last = f"expected HTTP 404, received {status}"
            # Retry unavailable edges, but never hide a published retired file
            # behind a later 404 or accept unavailability as non-publication.
            if status != 429 and not 500 <= status <= 599:
                break
        else:
            errors.append(f"{route}: {last}")
            continue
        if status != 404 or not same_origin(origin, final_url):
            errors.append(f"{route}: {last}")
    return errors


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--attempts", type=int, default=12)
    parser.add_argument("--interval", type=float, default=10.0)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument(
        "--download-limit",
        type=int,
        help="download and hash files up to this many bytes; compare the served object digest for larger files",
    )
    args = parser.parse_args()

    root = args.root.resolve()
    if not root.is_dir() or not (root / "index.html").is_file():
        raise SystemExit("invalid production root")
    parsed_origin = urlsplit(args.origin)
    if parsed_origin.scheme != "https" or not parsed_origin.netloc:
        raise SystemExit("origin must be an HTTPS URL")

    wait_for_release(root, args.origin, args.attempts, args.interval)
    files = public_files(root)
    # Observe retired routes before the complete asset download, so boundary
    # probes do not immediately follow the bulk request burst. Every scope is
    # still checked and every failure retained.
    errors: list[str] = verify_blocked(args.origin)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {
            pool.submit(
                verify_object
                if args.download_limit is not None and path.stat().st_size > args.download_limit
                else verify_file,
                root, args.origin, path,
            ): path
            for path in files
        }
        for future in as_completed(futures):
            error = future.result()
            if error:
                errors.append(error)

    if errors:
        for error in sorted(errors):
            print(f"ERROR: {error}")
        return 1
    print(f"production verification: PASS ({len(files)} exact files, {len(BLOCKED_ROUTES)} blocked routes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
