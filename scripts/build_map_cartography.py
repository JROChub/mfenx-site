"""Reproduce the pinned map geometry and its bounded display approximation."""

import argparse
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "public/labs/map/sources.json"


def packed(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def simplify(ring, tolerance=0.08):
    if len(ring) < 8:
        return ring
    unwrapped = [list(ring[0])]
    for lon, lat in ring[1:]:
        previous = unwrapped[-1][0]
        while lon - previous > 180:
            lon -= 360
        while lon - previous < -180:
            lon += 360
        unwrapped.append([lon, lat])
    keep = {0, len(ring) - 1}
    queue = [(0, len(ring) - 1)]
    while queue:
        a, b = queue.pop()
        x, y = unwrapped[a]
        dx = unwrapped[b][0] - x
        dy = unwrapped[b][1] - y
        den = dx * dx + dy * dy
        best = tolerance * tolerance
        at = None
        for i in range(a + 1, b):
            px, py = unwrapped[i]
            t = max(0, min(1, ((px - x) * dx + (py - y) * dy) / den)) if den else 0
            d = (px - x - t * dx) ** 2 + (py - y - t * dy) ** 2
            if d > best:
                best = d
                at = i
        if at is not None:
            keep.add(at)
            queue.extend([(a, at), (at, b)])
    order = sorted(keep)
    out = [ring[i] for i in order]

    def signed_area(points):
        return sum(
            a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:] + points[:1])
        )

    # A display approximation must not invert an exterior ring or a hole.
    if (
        len(out) < 4
        or signed_area(unwrapped) * signed_area([unwrapped[i] for i in order]) <= 0
    ):
        return ring
    return out


def rebuild(manifest):
    original = next(
        s for s in manifest["sources"] if s["path"] == "/labs/map/countries.geojson"
    )
    raw = urllib.request.urlopen(original["source"], timeout=60).read()
    assert (
        hashlib.sha256(raw).hexdigest() == original["source_sha256"]
    ), "Upstream identity mismatch"
    source = json.loads(raw)
    features = []

    def rounded(coords):
        return [
            round(v, 4) if isinstance(v, (int, float)) else rounded(v) for v in coords
        ]

    for f in source["features"]:
        p = f["properties"]
        features.append(
            {
                "type": "Feature",
                "id": str(p["NE_ID"]),
                "properties": {
                    "name": p.get("NAME_EN") or p["ADMIN"],
                    "admin": p["ADMIN"],
                    "iso": p.get("ADM0_A3"),
                    "continent": p["CONTINENT"],
                    "region": p["SUBREGION"],
                    "label": [p["LABEL_X"], p["LABEL_Y"]],
                },
                "geometry": {
                    "type": f["geometry"]["type"],
                    "coordinates": rounded(f["geometry"]["coordinates"]),
                },
            }
        )
    full = {"type": "FeatureCollection", "features": features}
    (ROOT / "public/labs/map/countries.geojson").write_bytes(packed(full))
    display = json.loads(packed(full))
    for f in display["features"]:
        g = f["geometry"]
        g["coordinates"] = (
            [simplify(r) for r in g["coordinates"]]
            if g["type"] == "Polygon"
            else [[simplify(r) for r in p] for p in g["coordinates"]]
        )
    dest = "/labs/map/countries-display.geojson"
    out = packed(display)
    (ROOT / ("public" + dest)).write_bytes(out)
    manifest["sources"] = [s for s in manifest["sources"] if s["path"] != dest] + [
        {
            "path": dest,
            "sha256": hashlib.sha256(out).hexdigest(),
            "bytes": len(out),
            "features": len(features),
            "source": original["source"],
            "source_commit": original["source_commit"],
            "license": "Public domain",
            "transformation": "From countries.geojson: deterministic Douglas–Peucker display simplification, tolerance 0.08 coordinate degrees; unwrap longitude for distance tests; retain closed rings with at least four vertices. Detailed source geometry retained for geographic containment and settled high zoom.",
        }
    ]
    MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--rebuild", action="store_true")
    a = p.parse_args()
    m = json.loads(MANIFEST.read_text())
    if a.rebuild:
        rebuild(m)
    for entry in m["sources"]:
        path = ROOT / ("public" + entry["path"])
        assert hashlib.sha256(path.read_bytes()).hexdigest() == entry["sha256"], entry[
            "path"
        ]
    print("PASS: pinned map sources and local distribution identities")
