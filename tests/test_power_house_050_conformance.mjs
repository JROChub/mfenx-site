// The Labs browser verifier against the conformance vectors published with Power House 0.5.0
// (power_house crate 0.5.0, release commit d1050a8, conformance/pha-v1 and conformance/identity-v1).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runChecks, EXAMPLE_ROOT, PROFILE_VERSION } from "../public/labs/engine.mjs";

const dir = new URL("./fixtures/power-house-0.5.0/", import.meta.url);
const raw = (name) => readFileSync(new URL(name, dir));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const file = (name, bytes = raw(name)) => ({ name, bytes });
const pha = JSON.parse(raw("manifest.json"));
const identity = JSON.parse(raw("identity-manifest.json"));

test("fixtures are the bytes named by the 0.5.0 conformance manifests", () => {
  assert.equal(sha(raw("core-valid.pha")), pha.files["core-valid.pha"]);
  assert.equal(sha(raw("core-with-epa.pha")), pha.files["core-with-epa.pha"]);
  assert.equal(sha(raw("pha-rootprint-valid.json")), pha.files["rootprint-valid.json"]);
  assert.equal(sha(raw("identity-rootprint-valid.json")), identity.files["rootprint-valid.json"]);
  assert.equal(PROFILE_VERSION, "power-house-v1 / browser-0.5.0");
});

test("0.5.0 core artifacts verify with the manifest core fingerprint; attachments do not change it", async () => {
  for (const name of ["core-valid.pha", "core-with-epa.pha"]) {
    const r = await runChecks({ mode: "pha", files: [file(name)] });
    assert.equal(r.outcome, "accepted", name);
    assert.equal(r.identity, pha.core_fingerprint, name);
  }
});

test("a core field mutation is rejected", async () => {
  const artifact = JSON.parse(raw("core-valid.pha"));
  artifact.provenance.producer += "x";
  const r = await runChecks({ mode: "pha", files: [file("m.pha", new TextEncoder().encode(JSON.stringify(artifact)))] });
  assert.equal(r.outcome, "rejected");
});

test("0.5.0 Rootprint vectors verify, including lineage and replay", async () => {
  const a = await runChecks({ mode: "rootprint", files: [file("pha-rootprint-valid.json")] });
  assert.equal(a.outcome, "accepted");
  assert.equal(a.identity, EXAMPLE_ROOT);
  const b = await runChecks({ mode: "rootprint", files: [file("identity-rootprint-valid.json")] });
  assert.equal(b.outcome, "accepted");
  for (const id of ["lineage", "replay"]) assert.equal(b.checks.find((c) => c.id === id).verdict, "pass");
  assert.ok(b.checks.some((c) => c.id === "pha:" + identity.identity_root && c.verdict === "pass"));
});
