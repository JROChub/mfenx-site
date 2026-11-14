import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  runChecks,
  rebuildGraph,
  EXAMPLE_ROOT,
  deriveOutcome,
} from "../public/labs/engine.mjs";
import { parseInput } from "../public/labs/input.mjs";
import { canonicalJson } from "../public/power-house-canonical.mjs";
import { classifyPortalInput } from "../public/labs/observations.mjs";
const graph = () =>
  JSON.parse(
    readFileSync(
      new URL("../public/artifacts/rootprint-valid.json", import.meta.url),
    ),
  );
const sidecar = () =>
  JSON.parse(
    readFileSync(
      new URL("../public/artifacts/luminous-valid.json", import.meta.url),
    ),
  );
const file = (name, value) => ({
  name,
  bytes: new TextEncoder().encode(JSON.stringify(value)),
});
const check = (g = graph(), s = sidecar(), policy = {}) =>
  runChecks({
    mode: "rootprint",
    files: [file("graph.json", g), ...(s ? [file("meaning.json", s)] : [])],
    policy,
  });
test("published identities remain unchanged; native receipt has no browser pass", async () => {
  const r = await check();
  assert.equal(r.identity, EXAMPLE_ROOT);
  assert.equal(r.outcome, "accepted");
  assert.equal(
    r.checks.find((c) => c.id === "receipt").execution,
    "unsupported",
  );
  assert.equal(r.replay.tips.length, 1);
});
test("changed core preserves original expected commitment and localizes exact mismatch", async () => {
  const g = graph();
  g.branches[g.root_branch].artifact.provenance.stage = "altered";
  const r = await check(g);
  assert.equal(r.outcome, "rejected");
  const c = r.checks.find((c) => c.id === "pha:" + g.root_branch);
  assert.equal(c.verdict, "fail");
  assert.notEqual(c.expected, c.observed);
  assert.ok(c.path.endsWith(".artifact.phx_fingerprint"));
  assert.equal(r.identity, null);
  assert.equal(
    r.checks.find((c) => c.id === "meaning-binding").binding,
    "unbound",
  );
});
test("optional meaning failure preserves core; required meaning failure rejects profile", async () => {
  const s = sidecar();
  Object.values(s.nodes)[0].rounds[0].note = "Changed explanation";
  const a = await check(graph(), s),
    b = await check(graph(), s, { requireMeaning: true });
  assert.equal(a.outcome, "accepted");
  assert.equal(a.identity, EXAMPLE_ROOT);
  assert.equal(
    a.checks.find((c) => c.id.startsWith("meaning:")).verdict,
    "fail",
  );
  assert.equal(b.outcome, "rejected");
  assert.equal(
    a.checks.find((c) => c.id.startsWith("meaning:")).path,
    "transcript_digest",
  );
});
test("missing required meaning and required native receipt remain incomplete", async () => {
  assert.equal(
    (await check(graph(), null, { requireMeaning: true })).outcome,
    "incomplete",
  );
  assert.equal(
    (await check(graph(), sidecar(), { requireReceipt: true })).outcome,
    "incomplete",
  );
});
test("consistent reconstruction is a new valid identity and fails original pin", async () => {
  const g = graph();
  g.branches[g.root_branch].artifact.provenance.stage = "new content";
  const rebuilt = await rebuildGraph(g);
  const a = await check(rebuilt, null),
    b = await check(rebuilt, null, { expectedIdentity: EXAMPLE_ROOT });
  assert.equal(a.outcome, "accepted");
  assert.notEqual(a.identity, EXAMPLE_ROOT);
  assert.equal(b.outcome, "rejected");
  assert.equal(b.checks.find((c) => c.id === "expected").observed, a.identity);
  assert.notEqual(g.root_branch, rebuilt.root_branch);
});
test("duplicate cores and unrecognized files cannot inherit a valid result", async () => {
  const r = await runChecks({
    mode: "rootprint",
    files: [file("a", graph()), file("b", graph())],
  });
  assert.equal(r.outcome, "incomplete");
  const other = await runChecks({
    mode: "rootprint",
    files: [
      file("g", graph()),
      file("unknown", { schema: "unknown", status: "PASS" }),
    ],
  });
  assert.equal(other.outcome, "incomplete");
});
test("standalone artifact has no inferred ancestry and its own native boundary", async () => {
  const g = graph(),
    a = g.branches[g.root_branch].artifact;
  const r = await runChecks({ mode: "pha", files: [file("a.pha", a)] });
  assert.equal(r.outcome, "accepted");
  assert.equal(r.objects.length, 1);
  assert.deepEqual(r.objects[0].parents, []);
  assert.equal(r.replay, null);
  assert.equal(r.identity, a.phx_fingerprint);
});
test("safe bounded JSON rejects duplicates, depth, fractions, trailing garbage and unsafe integers", () => {
  for (const input of [
    '{"x":1,"x":2}',
    "[1.5]",
    "[-0]",
    "[9007199254740992]",
    "{} false",
    "[".repeat(66) + "0" + "]".repeat(66),
    " ".repeat(2097153),
  ])
    assert.throws(() => parseInput(input));
  assert.deepEqual(parseInput('{"unicode":"λ","array":[1,true,null]}'), {
    unicode: "λ",
    array: [1, true, null],
  });
  const v = parseInput('{"__proto__":{"polluted":true}}');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.hasOwn(v, "__proto__"), true);
});
test("canonical Unicode ordering retains cross-language golden PHA identity", async () => {
  const a = {
    schema: "power-house/pha/v1",
    provenance: { "\u{10000}": "supplementary", "\ue000": "bmp" },
    embedded_proof: {
      protocol: "research/canonical-probe/v1",
      public_inputs: {},
      proof: {},
    },
    phx_fingerprint:
      "sha256:d307f68d655e5569d7f4acbfa6076abb33f106ef62ea1d8ce52754e818784f33",
  };
  assert.equal(
    (await runChecks({ mode: "pha", files: [file("a", a)] })).outcome,
    "accepted",
  );
});
test("SFCS reports public stages while required private receipt stays incomplete", async () => {
  const a = await runChecks({ mode: "sfcs", files: [] }),
    b = await runChecks({
      mode: "sfcs",
      files: [],
      policy: { requireReceipt: true },
    });
  assert.equal(a.outcome, "accepted");
  assert.equal(a.stages.length, 3);
  assert.equal(b.outcome, "incomplete");
  assert.equal(
    a.checks.find((c) => c.id === "sfcs-native").execution,
    "unsupported",
  );
});
test("recurrence demonstrations execute every equation and honor expectation", async () => {
  for (const mode of ["constant", "affine"]) {
    const r = await runChecks({ mode, files: [] });
    assert.equal(r.outcome, "accepted");
    assert.equal(r.stages.length, mode === "constant" ? 70 : 4096);
    const wrong = await runChecks({
      mode,
      files: [],
      policy: { expectedIdentity: "sha256:" + "0".repeat(64) },
    });
    assert.equal(wrong.outcome, "rejected");
  }
  assert.equal(
    (
      await runChecks({
        mode: "constant",
        files: [file("ignored", { claim: 1 })],
      })
    ).outcome,
    "incomplete",
  );
});
test("file binding compares actual release bytes, not a claimed status", async () => {
  const bytes = new Uint8Array(
    readFileSync(
      new URL(
        "../public/artifacts/external_interaction_model.phsm",
        import.meta.url,
      ),
    ),
  );
  const bad = await runChecks({
    mode: "committed",
    files: [{ name: "external_interaction_model.phsm", bytes }],
  });
  assert.equal(bad.outcome, "rejected");
  assert.equal(bad.checks[0].id, "file-selection");
});
test("unsupported requirement is incomplete even when unrelated checks pass", async () => {
  assert.equal(
    deriveOutcome([
      { required: true, execution: "unsupported", verdict: "indeterminate" },
      { required: false, execution: "completed", verdict: "pass" },
    ]),
    "incomplete",
  );
  assert.equal(
    (
      await runChecks({
        mode: "constant",
        files: [],
        policy: { requireMeaning: true },
      })
    ).outcome,
    "incomplete",
  );
});
test("observation normalization keeps established local identity input semantics", () => {
  assert.equal(
    classifyPortalInput("Deterministic local regression input").kind,
    "claim",
  );
  assert.equal(
    classifyPortalInput("SHA256:" + "A".repeat(64)).normalized,
    "sha256:" + "a".repeat(64),
  );
  assert.equal(
    classifyPortalInput("example.com/path").normalized,
    "https://example.com/path",
  );
});

test("binary fixtures bind exact contents and paired identity is independent of selection order", async () => {
  const load = (name) => ({
    name,
    bytes: new Uint8Array(
      readFileSync(new URL("../public/artifacts/" + name, import.meta.url)),
    ),
  });
  const sparse = load("power_house_sparse_record.phsp");
  assert.equal(
    (await runChecks({ mode: "sparse", files: [sparse] })).outcome,
    "accepted",
  );
  sparse.bytes[100] ^= 1;
  assert.equal(
    (await runChecks({ mode: "sparse", files: [sparse] })).outcome,
    "rejected",
  );
  const pair = [
    load("external_interaction_model.phsm"),
    load("external_interaction_model.phcp"),
  ];
  const a = await runChecks({ mode: "committed", files: pair });
  const b = await runChecks({ mode: "committed", files: [...pair].reverse() });
  assert.equal(a.outcome, "accepted");
  assert.equal(b.identity, a.identity);
  pair[1].bytes[100] ^= 1;
  assert.equal(
    (await runChecks({ mode: "committed", files: pair })).outcome,
    "rejected",
  );
});
