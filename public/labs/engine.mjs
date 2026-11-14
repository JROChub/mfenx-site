import { canonicalJson } from "../power-house-canonical.mjs";
import { LIMITS, parseInput } from "./input.mjs";
import {
  sha256Hex,
  domainSeparatedHash,
  verifyPhaArtifact,
  verifyRootprintGraph,
  replayRootprintGraph,
  verifySlbitPacket,
  verifyObservatorySidecar,
  verifySfcsGraph,
  sfcsExecutionTrace,
  sfcsSynthesisPlan,
  mod,
  modPow,
} from "./protocols.mjs";
import { sfcsSampleGraph } from "./examples.mjs";
export const PROFILE_VERSION = "power-house-v1 / browser-0.4.1";
export const RELEASES = {
  sparse: {
    name: "power_house_sparse_record.phsp",
    size: 16000171,
    sha256: "2b219ba189c3a38f1073c7797629e9aaf44a36820abb64c7628129480eb43f3b",
  },
  workload: {
    name: "external_interaction_model.phsm",
    size: 591464,
    sha256: "c8376831f47a50a7423be6412776382bc23618b037e9fdd163594d389d68864d",
  },
  certificate: {
    name: "external_interaction_model.phcp",
    size: 16000128,
    sha256: "82045e6eb851991e08d9c4cd782abff3bb06cb8ec5f149e7c2d4287113e6a54a",
  },
};
export const EXAMPLE_ROOT =
  "sha256:a3390eead1a21bbdd06259cd48c1ab09d7fce3595095115c06cfa51f1f91bccb";
const H = async (b) => "sha256:" + (await sha256Hex(b));
const coreOf = (a) => ({
  schema: a.schema,
  provenance: a.provenance,
  embedded_proof: {
    proof: a.embedded_proof.proof,
    protocol: a.embedded_proof.protocol,
    public_inputs: a.embedded_proof.public_inputs,
  },
});
export function deriveOutcome(checks) {
  const required = checks.filter((c) => c.required);
  if (required.some((c) => c.execution === "completed" && c.verdict === "fail"))
    return "rejected";
  if (required.some((c) => c.execution !== "completed" || c.verdict !== "pass"))
    return "incomplete";
  return required.length ? "accepted" : "observation";
}
export async function runChecks(request, emit = () => {}) {
  const { files = [], mode, policy = {} } = request;
  const checks = [],
    objects = [];
  let graph = null,
    sidecar = null,
    identity = null,
    replay = null,
    stages = [];
  if (
    files.length > LIMITS.files ||
    files.reduce((a, f) => a + f.bytes.byteLength, 0) > LIMITS.total
  )
    throw Error("Selected files exceed browser limits.");
  const inputs = await Promise.all(
    files.map(async (f) => ({
      name: f.name,
      bytes: f.bytes.byteLength,
      sha256: await H(f.bytes),
    })),
  );
  const add = (
    id,
    label,
    layer,
    required,
    execution,
    verdict,
    detail,
    extra = {},
  ) => {
    const c = {
      id,
      label,
      layer,
      required,
      execution,
      verdict,
      detail,
      binding: "not-applicable",
      authority: "locally-recomputed",
      ...extra,
    };
    checks.push(c);
    emit({ type: "check", check: c });
    return c;
  };
  const check = async (id, label, layer, required, operation, extra = {}) => {
    try {
      const value = await operation();
      add(
        id,
        label,
        layer,
        required,
        "completed",
        "pass",
        value?.detail ??
          "The declared relation matches the locally recomputed value.",
        { ...extra, ...value },
      );
      return true;
    } catch (e) {
      add(id, label, layer, required, "completed", "fail", e.message, {
        ...extra,
        ...(e.evidence ?? {}),
      });
      return false;
    }
  };
  const mismatch = (message, path, expected, observed) => {
    const e = Error(message);
    e.evidence = { path, expected, observed };
    throw e;
  };
  let parsed = [];
  for (const f of files) {
    if (f.bytes.byteLength > LIMITS.file)
      throw Error("File exceeds the 20 MiB browser limit.");
    if (["rootprint", "pha", "sfcs"].includes(mode)) {
      try {
        parsed.push({
          name: f.name,
          value: parseInput(
            new TextDecoder("utf-8", { fatal: true }).decode(f.bytes),
          ),
        });
      } catch (e) {
        add(
          "input:" + f.name,
          "Parse " + f.name,
          "core",
          true,
          "completed",
          "fail",
          e.message,
        );
      }
    }
  }
  if (mode === "rootprint" || mode === "pha") {
    graph =
      parsed.find((f) => f.value?.schema === "power-house/rootprint/v1")
        ?.value ?? null;
    sidecar =
      parsed.find(
        (f) => f.value?.schema === "power-house/observatory-sidecar/v1",
      )?.value ?? null;
    const artifact =
      parsed.find((f) => f.value?.schema === "power-house/pha/v1")?.value ??
      null;
    for (const f of parsed)
      if (
        ![
          "power-house/rootprint/v1",
          "power-house/pha/v1",
          "power-house/observatory-sidecar/v1",
        ].includes(f.value?.schema)
      )
        add(
          "unsupported:" + f.name,
          "Recognize " + f.name,
          "core",
          true,
          "unsupported",
          "indeterminate",
          "Unsupported schema. Select Rootprint v1, PHA v1, or an Observatory sidecar v1.",
        );
    const counts = Object.fromEntries(
      [
        "power-house/rootprint/v1",
        "power-house/pha/v1",
        "power-house/observatory-sidecar/v1",
      ].map((schema) => [
        schema,
        parsed.filter((f) => f.value?.schema === schema).length,
      ]),
    );
    if (Object.values(counts).some((n) => n > 1) || (graph && artifact))
      add(
        "ambiguous-input",
        "Unambiguous artifact selection",
        "core",
        true,
        "unsupported",
        "indeterminate",
        "Select one core artifact and at most one semantic sidecar. Extra cores are not implicitly verified.",
      );
    if ((mode === "rootprint" && !graph) || (mode === "pha" && !artifact))
      add(
        "profile-input",
        "Selected profile input",
        "core",
        true,
        "not-run",
        "indeterminate",
        "The selected " +
          mode +
          " profile requires its corresponding core format.",
      );
    if (graph) {
      if (
        !graph.branches ||
        Array.isArray(graph.branches) ||
        Object.keys(graph.branches).length > LIMITS.branches
      )
        throw Error(
          "Rootprint exceeds the supported 256-branch graph profile.",
        );
      for (const [id, b] of Object.entries(graph.branches)) {
        const valid = await check(
          "pha:" + id,
          "Artifact fingerprint · " + String(b.label ?? "branch"),
          "core",
          true,
          async () => {
            const expected = await domainSeparatedHash(
              "power-house:pha:v1:phx-fingerprint",
              coreOf(b.artifact),
            );
            if (expected !== b.artifact.phx_fingerprint)
              mismatch(
                "PHA core fingerprint mismatch.",
                "branches." + id + ".artifact.phx_fingerprint",
                b.artifact.phx_fingerprint,
                expected,
              );
            await verifyPhaArtifact(b.artifact);
            return {
              expected: b.artifact.phx_fingerprint,
              observed: expected,
              detail: "Canonical PHA core reproduces its recorded fingerprint.",
            };
          },
          { object: id },
        );
        objects.push({
          id,
          label: String(b.label ?? "Unnamed branch").slice(0, 256),
          parents: Array.isArray(b.parents) ? b.parents : [],
          sequence: b.sequence,
          artifact: b.artifact,
          coreValid: valid,
        });
      }
      const valid = await check(
        "lineage",
        "Branch identities and ancestry",
        "core",
        true,
        async () => {
          await verifyRootprintGraph(graph);
          return {
            detail:
              "Branch identifiers, ordered parents, sequence constraints and root reachability match.",
          };
        },
      );
      if (valid)
        await check(
          "replay",
          "Deterministic Rootprint replay",
          "core",
          true,
          async () => {
            replay = await replayRootprintGraph(graph);
            identity = replay.stateFingerprint;
            return {
              observed: identity,
              detail:
                "Replayed graph state has this independent replay fingerprint.",
            };
          },
        );
    } else if (artifact) {
      await check(
        "pha:standalone",
        "Canonical artifact fingerprint",
        "core",
        true,
        async () => {
          const expected = await domainSeparatedHash(
            "power-house:pha:v1:phx-fingerprint",
            coreOf(artifact),
          );
          if (expected !== artifact.phx_fingerprint)
            mismatch(
              "PHA core fingerprint mismatch.",
              "phx_fingerprint",
              artifact.phx_fingerprint,
              expected,
            );
          await verifyPhaArtifact(artifact);
          identity = expected;
          return { expected: artifact.phx_fingerprint, observed: expected };
        },
      );
      objects.push({
        id: artifact.phx_fingerprint,
        label: "Standalone artifact",
        parents: [],
        sequence: 0,
        artifact,
        coreValid: !!identity,
      });
    } else if (!checks.some((c) => c.verdict === "fail"))
      add(
        "input",
        "Supported core input",
        "core",
        true,
        "not-run",
        "indeterminate",
        "Open a PHA or Rootprint file. A sidecar alone cannot establish core identity.",
      );
    if (policy.expectedIdentity)
      await check(
        "expected",
        "Compare with expected identity",
        "core",
        true,
        async () => {
          if (policy.expectedIdentity !== identity)
            mismatch(
              "The recomputed identity does not match the expected original.",
              "expected_identity",
              policy.expectedIdentity,
              identity ?? "Not established",
            );
          return {
            expected: policy.expectedIdentity,
            observed: identity,
            detail:
              "The independently supplied expectation matches the recomputed identity.",
          };
        },
      );
    if (sidecar) {
      for (const [id, p] of Object.entries(sidecar.nodes ?? {}))
        await check(
          "meaning:" + id,
          "Meaning packet · " + String(p.claim_id ?? "unnamed"),
          "sidecar",
          !!policy.requireMeaning,
          async () => {
            await verifySlbitPacket(p);
            return {
              detail:
                "Packet and transcript digests match. The explanation remains a producer-declared statement.",
            };
          },
          {
            object: id,
            authority: "locally-recomputed; content producer-declared",
            binding: "unbound",
          },
        );
      if (identity && graph)
        await check(
          "meaning-binding",
          "Meaning-to-Rootprint binding",
          "sidecar",
          !!policy.requireMeaning,
          async () => {
            await verifyObservatorySidecar(graph, sidecar);
            return {
              binding: "bound",
              expected: identity,
              observed: sidecar.rootprint_state_fingerprint,
              detail:
                "The sidecar commits to this replay state; its statements are not independently proven.",
            };
          },
        );
      else
        add(
          "meaning-binding",
          "Meaning-to-core binding",
          "sidecar",
          !!policy.requireMeaning,
          "not-run",
          "indeterminate",
          "A valid Rootprint core is required to establish this sidecar binding.",
          { binding: "unbound" },
        );
    } else
      add(
        "meaning-missing",
        "Meaning sidecar",
        "sidecar",
        !!policy.requireMeaning,
        "not-run",
        "indeterminate",
        "No semantic sidecar selected.",
      );
    const external = objects.some(
      (o) =>
        o.artifact?.external_proofs ||
        o.artifact?.external_attachments ||
        String(o.artifact?.embedded_proof?.protocol).includes("risc0"),
    );
    add(
      "receipt",
      "Native execution receipt",
      "external",
      !!policy.requireReceipt,
      "unsupported",
      "indeterminate",
      external
        ? "An external or protocol-specific proof is present. This browser has not verified its execution relation."
        : "No native receipt check runs in this browser. Use the designated protocol-specific native verifier.",
      { authority: "not-authenticated" },
    );
  } else if (mode === "sfcs") {
    if (
      parsed.length > 1 ||
      parsed.some(
        (f) => f.value?.schema !== "power-house/sfcs-fractal/v1-draft",
      )
    )
      add(
        "sfcs-selection",
        "Single supported SFCS graph",
        "core",
        true,
        "unsupported",
        "indeterminate",
        "This profile consumes exactly one public SFCS fractal graph.",
      );
    const supplied = parsed.find(
      (f) => f.value?.schema === "power-house/sfcs-fractal/v1-draft",
    )?.value;
    const g = supplied ?? (!files.length ? sfcsSampleGraph : null);
    if (!g) {
      add(
        "sfcs-input",
        "SFCS graph schema",
        "core",
        true,
        "unsupported",
        "indeterminate",
        "Select a public SFCS fractal graph with its input values.",
      );
    } else {
      if (Object.keys(g.nodes ?? {}).length > LIMITS.branches)
        throw Error("SFCS graph exceeds the browser node limit.");
      await check(
        "sfcs-graph",
        "Public graph structure",
        "core",
        true,
        async () => {
          const report = await verifySfcsGraph(g);
          const trace = await sfcsExecutionTrace(
            g,
            request.sfcsInputs ?? { sensor: 13 },
            report,
          );
          const synthesis = await sfcsSynthesisPlan(g, report);
          identity = report.graphDigest;
          stages = [
            {
              label: "Graph",
              identity: report.graphDigest,
              detail: report.order.join(" → "),
            },
            {
              label: "Trace",
              identity: trace.trace_digest,
              detail: JSON.stringify(trace.outputs),
            },
            {
              label: "Synthesis",
              identity: synthesis.synthesis_digest,
              detail: synthesis.operations.length + " deterministic operations",
            },
          ];
          return {
            observed: identity,
            detail:
              "Public graph, arithmetic trace and deterministic synthesis identities were recomputed.",
          };
        },
      );
      add(
        "sfcs-native",
        "RISC Zero execution receipt",
        "external",
        !!policy.requireReceipt,
        "unsupported",
        "indeterminate",
        "Public graph identity is not native receipt verification. No RISC Zero receipt verifier runs here.",
      );
    }
  } else if (mode === "constant" || mode === "affine") {
    if (files.length)
      add(
        "recurrence-input",
        "Generated public input",
        "core",
        true,
        "unsupported",
        "indeterminate",
        "This instrument recomputes its published relation and does not verify arbitrary selected files. Clear files or select their supported profile.",
      );
    const count = mode === "constant" ? 70 : 4096,
      coeff =
        mode === "constant"
          ? Array(count).fill(0n)
          : Array.from({ length: count }, (_, i) => seededWord(i + 1));
    const constant = mode === "constant" ? 173n : seededWord(0),
      sum = coeff.reduce((a, b) => mod(a + b), 0n);
    let prefix = constant,
      suffix = sum,
      running = mod(constant * modPow(2n, count) + sum * modPow(2n, count - 1));
    const rounds = [];
    await check(
      "recurrence",
      "Public field recurrence",
      "core",
      true,
      async () => {
        for (let i = 0; i < count; i++) {
          suffix = mod(suffix - coeff[i]);
          const remain = count - i - 1,
            a = mod(coeff[i] * modPow(2n, remain)),
            b = mod(
              prefix * modPow(2n, remain) +
                (remain ? suffix * modPow(2n, remain - 1) : 0n),
            );
          if (mod(b + a + b) !== running)
            throw Error("Round " + (i + 1) + " failed.");
          const challenge =
            mode === "constant" ? 0n : seededWord(i + count + 1);
          const before = running;
          prefix = mod(prefix + coeff[i] * challenge);
          running = mod(a * challenge + b);
          rounds.push({
            round: i + 1,
            a: String(a),
            b: String(b),
            claim: String(before),
            challenge: String(challenge),
            result: String(running),
          });
          if (i % 64 === 0)
            emit({ type: "progress", completed: i + 1, total: count });
        }
        if (running !== prefix) throw Error("Final evaluation mismatch.");
        identity = await H(new TextEncoder().encode(JSON.stringify(rounds)));
        stages = rounds;
        return {
          detail:
            count +
            " local field equations and final evaluation match; this is a browser recurrence demonstration, not the canonical Rust Fiat–Shamir proof.",
          observed: identity,
        };
      },
    );
    add(
      "canonical-proof",
      "Canonical proof transcript",
      "external",
      !!policy.requireReceipt,
      "unsupported",
      "indeterminate",
      "The canonical Rust proof uses its own challenge derivation and transcript. It was not run by this browser.",
    );
  } else if (mode === "sparse" || mode === "committed") {
    const wanted =
      mode === "sparse"
        ? [RELEASES.sparse]
        : [RELEASES.workload, RELEASES.certificate];
    if (files.length !== wanted.length)
      add(
        "file-selection",
        "Exact file set",
        "core",
        true,
        "unsupported",
        "indeterminate",
        "Select exactly the file set named by this profile.",
      );
    for (const asset of wanted) {
      const index = files.findIndex(
        (f) =>
          f.name === asset.name ||
          f.name.toLowerCase().endsWith("." + asset.name.split(".").at(-1)),
      );
      await check(
        "file:" + asset.name,
        "Exact file · " + asset.name,
        "core",
        true,
        async () => {
          if (index < 0) throw Error("Missing required file: " + asset.name);
          if (inputs[index].bytes !== asset.size)
            mismatch(
              "File length mismatch.",
              asset.name + ".bytes",
              asset.size,
              inputs[index].bytes,
            );
          const actual = inputs[index].sha256;
          if (actual !== "sha256:" + asset.sha256)
            mismatch(
              "File digest mismatch.",
              asset.name + ".sha256",
              "sha256:" + asset.sha256,
              actual,
            );
          return {
            expected: actual,
            observed: actual,
            detail:
              "Exact length and SHA-256 match the published release reference.",
          };
        },
      );
    }
    add(
      "binary-replay",
      "Algebraic proof replay",
      "external",
      !!policy.requireReceipt,
      "unsupported",
      "indeterminate",
      "These checks compare file identity. BLAKE2b workload commitments and million-round algebraic replay require the designated native verifier.",
    );
    identity = checks
      .filter((c) => c.layer === "core")
      .every((c) => c.verdict === "pass")
      ? wanted.length === 1
        ? "sha256:" + wanted[0].sha256
        : await domainSeparatedHash(
            "mfenx:labs:file-set:v1",
            wanted.map((a) => ({
              role: a.name,
              sha256: "sha256:" + a.sha256,
              size_bytes: a.size,
            })),
          )
      : null;
  } else throw Error("Unsupported instrument.");
  if (!["rootprint", "pha"].includes(mode) && policy.requireMeaning)
    add(
      "meaning-unsupported",
      "Required semantic binding",
      "sidecar",
      true,
      "unsupported",
      "indeterminate",
      "Semantic binding is not provided by this instrument profile.",
    );
  if (!["rootprint", "pha"].includes(mode) && policy.expectedIdentity)
    await check(
      "expected",
      "Compare with expected identity",
      "core",
      true,
      async () => {
        if (policy.expectedIdentity !== identity)
          mismatch(
            "The identity differs from the supplied expectation.",
            "expected_identity",
            policy.expectedIdentity,
            identity ?? "Not established",
          );
        return { expected: policy.expectedIdentity, observed: identity };
      },
    );
  return {
    schema: "mfenx/labs-result/v1",
    mode,
    profile: "mfenx/labs-" + mode + "/v1",
    policy,
    sfcsInputs: mode === "sfcs" ? (request.sfcsInputs ?? { sensor: 13 }) : null,
    inputs,
    checks,
    objects,
    graph,
    sidecar,
    identity,
    stages,
    replay: replay
      ? { stateFingerprint: replay.stateFingerprint, tips: replay.tips }
      : null,
    outcome: deriveOutcome(checks),
    boundaries: [
      "Local identity is not real-world truth.",
      "Producer labels and semantic statements are not authenticated authority.",
      "Native execution receipts and general AI safety are not established by browser identity checks.",
    ],
  };
}
function seededWord(index) {
  let x = BigInt(index + 1) ^ 0x504f574552484f55n;
  x ^= x << 13n;
  x ^= x >> 7n;
  x ^= x << 17n;
  return mod(x);
}
export async function rebuildGraph(original) {
  const g = structuredClone(original),
    ids = new Map();
  const ordered = Object.values(g.branches).sort(
    (a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id),
  );
  const branches = {};
  for (const b of ordered) {
    b.artifact.phx_fingerprint = await domainSeparatedHash(
      "power-house:pha:v1:phx-fingerprint",
      coreOf(b.artifact),
    );
    b.parents = b.parents.map((p) => ids.get(p)).sort();
    const old = b.id;
    b.id = await domainSeparatedHash("power-house:rootprint:v1:branch-id", {
      artifact_phx_fingerprint: b.artifact.phx_fingerprint,
      label: b.label,
      parents: b.parents,
    });
    ids.set(old, b.id);
    branches[b.id] = b;
  }
  g.root_branch = ids.get(g.root_branch);
  g.branches = branches;
  await verifyRootprintGraph(g);
  return g;
}
