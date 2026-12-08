"""Identify the exact browser verification source closure, without a self hash."""

from pathlib import Path
import hashlib, json, argparse

ROOT = Path(__file__).resolve().parents[1]
FILES = [
    "power-house-canonical.mjs",
    "labs/protocols.mjs",
    "labs/input.mjs",
    "labs/observations.mjs",
    "labs/examples.mjs",
    "labs/engine.mjs",
    "labs/worker.mjs",
]


def content():
    entries = []
    h = hashlib.sha256()
    for name in FILES:
        raw = (ROOT / "public" / name).read_bytes()
        h.update(len(name.encode()).to_bytes(8, "big"))
        h.update(name.encode())
        h.update(len(raw).to_bytes(8, "big"))
        h.update(raw)
        entries.append(
            {
                "path": "/" + name,
                "bytes": len(raw),
                "sha256": hashlib.sha256(raw).hexdigest(),
            }
        )
    return (
        "export const VERIFIER_BUILD = Object.freeze("
        + json.dumps(
            {
                "id": "sha256:" + h.hexdigest(),
                "implementation": "MFENX Labs browser verifier",
                "protocol_compatibility": "Power House v0.5.0 / v1 identities",
                "files": entries,
            },
            indent=2,
        )
        + ");\n"
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--check", action="store_true")
    a = p.parse_args()
    target = ROOT / "public/labs/build.mjs"
    value = content()
    if a.check:
        if not target.exists() or target.read_text() != value:
            raise SystemExit("Labs verifier source identity is stale")
        print("Labs verifier source identity: PASS")
    else:
        target.write_text(value)
