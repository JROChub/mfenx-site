// Shared Power House v1 algorithms; presentation and context have no authority here.
import { canonicalJson } from "../power-house-canonical.mjs";
const FIELD = 1_000_000_007n;
function mod(value) {
  const result = value % FIELD;
  return result < 0n ? result + FIELD : result;
}

function modPow(base, exponent) {
  let result = 1n;
  let factor = mod(base);
  let power = BigInt(exponent);
  while (power > 0n) {
    if (power & 1n) result = mod(result * factor);
    factor = mod(factor * factor);
    power >>= 1n;
  }
  return result;
}

async function sha256Hex(value) {
  const bytes =
    value instanceof Uint8Array
      ? value
      : new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function assertBrowserCanonicalNumbers(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new Error("Browser verification requires safe integer JSON numbers");
  }
  if (Array.isArray(value)) {
    value.forEach(assertBrowserCanonicalNumbers);
  } else if (value && typeof value === "object") {
    Object.values(value).forEach(assertBrowserCanonicalNumbers);
  }
}

async function domainSeparatedHash(domain, value) {
  const domainBytes = new TextEncoder().encode(`${domain}\0`);
  const valueBytes = new TextEncoder().encode(canonicalJson(value));
  const combined = new Uint8Array(domainBytes.length + valueBytes.length);
  combined.set(domainBytes);
  combined.set(valueBytes, domainBytes.length);
  return `sha256:${await sha256Hex(combined)}`;
}

function assertSfcsId(value, field = "SFCS identifier") {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.:-]{1,96}$/.test(value)) {
    throw new Error(`${field} is invalid`);
  }
}

function verifySfcsNodeShape(node) {
  const count = node.inputs.length;
  if (node.op === "input" && count !== 0)
    throw new Error("SFCS input node has inputs");
  if (node.op === "const") {
    if (count !== 0 || !Number.isSafeInteger(node.params?.value)) {
      throw new Error("SFCS const node is malformed");
    }
  }
  if ((node.op === "add" || node.op === "mul") && count < 2) {
    throw new Error(`SFCS ${node.op} node requires at least two inputs`);
  }
  if (node.op === "branch" && count !== 3) {
    throw new Error(
      "SFCS branch node requires condition, true, and false inputs",
    );
  }
  if (
    ["dense_step", "memory_read", "memory_write", "fast_path_claim"].includes(
      node.op,
    ) &&
    count === 0
  ) {
    throw new Error(`SFCS ${node.op} node requires an input`);
  }
}

function sfcsTopologicalOrder(graph) {
  const temporary = new Set();
  const permanent = new Set();
  const order = [];
  const visit = (nodeId) => {
    if (permanent.has(nodeId)) return;
    if (temporary.has(nodeId))
      throw new Error(`SFCS cycle detected at ${nodeId}`);
    const node = graph.nodes[nodeId];
    if (!node) throw new Error(`SFCS missing node ${nodeId}`);
    temporary.add(nodeId);
    node.inputs.forEach(visit);
    temporary.delete(nodeId);
    permanent.add(nodeId);
    order.push(nodeId);
  };
  Object.keys(graph.nodes).sort().forEach(visit);
  return order;
}

async function verifySfcsGraph(graph) {
  if (graph?.schema !== "power-house/sfcs-fractal/v1-draft") {
    throw new Error("Unsupported SFCS schema");
  }
  if (
    !graph.nodes ||
    Array.isArray(graph.nodes) ||
    typeof graph.nodes !== "object"
  ) {
    throw new Error("SFCS nodes are malformed");
  }
  if (!Array.isArray(graph.outputs) || graph.outputs.length === 0) {
    throw new Error("SFCS outputs are malformed");
  }
  const outputs = new Set();
  for (const output of graph.outputs) {
    assertSfcsId(output, "SFCS output");
    if (outputs.has(output)) throw new Error("SFCS output is repeated");
    outputs.add(output);
    if (!graph.nodes[output])
      throw new Error("SFCS output references a missing node");
  }
  for (const [key, node] of Object.entries(graph.nodes)) {
    if (key !== node.id) throw new Error("SFCS node key mismatch");
    assertSfcsId(node.id);
    if (
      !Array.isArray(node.inputs) ||
      !node.params ||
      typeof node.params !== "object"
    ) {
      throw new Error("SFCS node body is malformed");
    }
    const seenInputs = new Set();
    for (const input of node.inputs) {
      assertSfcsId(input, "SFCS input edge");
      if (seenInputs.has(input)) throw new Error("SFCS input edge is repeated");
      seenInputs.add(input);
      if (!graph.nodes[input])
        throw new Error("SFCS input references a missing node");
    }
    Object.values(node.params).forEach((value) => {
      if (!Number.isSafeInteger(value))
        throw new Error("SFCS params must be safe integers");
    });
    verifySfcsNodeShape(node);
  }
  const order = sfcsTopologicalOrder(graph);
  const fastOps = new Set(["input", "const", "add", "mul", "fast_path_claim"]);
  const fastPathNodes = Object.values(graph.nodes)
    .filter((node) => fastOps.has(node.op))
    .map((node) => node.id)
    .sort();
  const denseNodes = Object.values(graph.nodes)
    .filter((node) => !fastOps.has(node.op))
    .map((node) => node.id)
    .sort();
  const graphDigest = await domainSeparatedHash(
    "power-house:sfcs:v1-draft:fractal",
    graph,
  );
  const workloadDigest = await domainSeparatedHash(
    "power-house:sfcs:v1-draft:fast-path-workload",
    {
      graph_digest: graphDigest,
      node_ids: fastPathNodes,
      strategy: "structured-arithmetic-draft",
    },
  );
  return { graphDigest, workloadDigest, order, fastPathNodes, denseNodes };
}

async function sfcsExecutionTrace(graph, inputs, report) {
  const values = {};
  const steps = [];
  for (const nodeId of report.order) {
    const node = graph.nodes[nodeId];
    const inputValues = {};
    for (const input of node.inputs) inputValues[input] = values[input];
    let outputValue;
    if (node.op === "input") {
      if (!Number.isSafeInteger(inputs[node.id]))
        throw new Error(`SFCS missing input ${node.id}`);
      outputValue = inputs[node.id];
    } else if (node.op === "const") {
      outputValue = node.params.value;
    } else if (node.op === "add") {
      outputValue = node.inputs.reduce(
        (total, input) => total + values[input],
        0,
      );
    } else if (node.op === "mul") {
      outputValue = node.inputs.reduce(
        (total, input) => total * values[input],
        1,
      );
    } else if (node.op === "branch") {
      outputValue =
        values[node.inputs[0]] !== 0
          ? values[node.inputs[1]]
          : values[node.inputs[2]];
    } else {
      throw new Error(
        `SFCS node ${node.id} is not executable in browser trace`,
      );
    }
    const step = {
      fast_path_eligible: report.fastPathNodes.includes(node.id),
      input_nodes: node.inputs,
      input_values: inputValues,
      node_id: node.id,
      op: node.op,
      output_value: outputValue,
      step_digest: "",
      step_index: steps.length,
    };
    step.step_digest = await domainSeparatedHash(
      "power-house:sfcs:v1-draft:trace-step",
      {
        fast_path_eligible: step.fast_path_eligible,
        input_nodes: step.input_nodes,
        input_values: step.input_values,
        node_id: step.node_id,
        op: step.op,
        output_value: step.output_value,
        step_index: step.step_index,
      },
    );
    values[node.id] = outputValue;
    steps.push(step);
  }
  const outputs = Object.fromEntries(
    graph.outputs.map((output) => [output, values[output]]),
  );
  const inputDigest = await domainSeparatedHash(
    "power-house:sfcs:v1-draft:trace-inputs",
    inputs,
  );
  const outputDigest = await domainSeparatedHash(
    "power-house:sfcs:v1-draft:trace-outputs",
    outputs,
  );
  const trace = {
    graph_digest: report.graphDigest,
    input_digest: inputDigest,
    output_digest: outputDigest,
    outputs,
    steps,
    trace_digest: "",
  };
  trace.trace_digest = await domainSeparatedHash(
    "power-house:sfcs:v1-draft:execution-trace",
    {
      graph_digest: trace.graph_digest,
      input_digest: trace.input_digest,
      output_digest: trace.output_digest,
      outputs: trace.outputs,
      steps: trace.steps,
    },
  );
  return trace;
}

async function sfcsSynthesisPlan(graph, report) {
  const operations = [];
  let pendingFast = [];
  const flushFast = async () => {
    if (!pendingFast.length) return;
    operations.push(
      await sfcsRewriteOperation(
        operations.length,
        "fast_path_extract",
        pendingFast,
        report.graphDigest,
      ),
    );
    pendingFast = [];
  };
  for (const nodeId of report.order) {
    if (report.fastPathNodes.includes(nodeId)) {
      pendingFast.push(nodeId);
    } else {
      await flushFast();
      operations.push(
        await sfcsRewriteOperation(
          operations.length,
          "dense_boundary",
          [nodeId],
          report.graphDigest,
        ),
      );
    }
  }
  await flushFast();
  const operationDigests = operations.map(
    (operation) => operation.operation_digest,
  );
  const plan = {
    dense_nodes: report.denseNodes,
    embedding_invariant_digest: "",
    fast_path_workload_digest: report.workloadDigest,
    graph_digest: report.graphDigest,
    operation_digests: operationDigests,
    operations,
    synthesis_digest: "",
  };
  plan.synthesis_digest = await domainSeparatedHash(
    "power-house:sfcs:v1-draft:synthesis-plan",
    {
      dense_nodes: plan.dense_nodes,
      fast_path_workload_digest: plan.fast_path_workload_digest,
      graph_digest: plan.graph_digest,
      operation_digests: plan.operation_digests,
      operations: plan.operations,
    },
  );
  plan.embedding_invariant_digest = await domainSeparatedHash(
    "power-house:sfcs:v1-draft:embedding-invariant",
    {
      graph_digest: plan.graph_digest,
      synthesis_digest: plan.synthesis_digest,
    },
  );
  return plan;
}

async function sfcsRewriteOperation(index, kind, nodeIds, graphDigest) {
  const workloadDigest =
    kind === "fast_path_extract"
      ? await domainSeparatedHash(
          "power-house:sfcs:v1-draft:fast-path-workload",
          {
            graph_digest: graphDigest,
            node_ids: [...nodeIds].sort(),
            strategy: "structured-arithmetic-draft",
          },
        )
      : null;
  const operation = {
    graph_digest: graphDigest,
    index,
    kind,
    node_ids: nodeIds,
    operation_digest: "",
    ...(workloadDigest ? { workload_digest: workloadDigest } : {}),
  };
  operation.operation_digest = await domainSeparatedHash(
    "power-house:sfcs:v1-draft:synthesis-operation",
    {
      graph_digest: operation.graph_digest,
      index: operation.index,
      kind: operation.kind,
      node_ids: operation.node_ids,
      workload_digest: workloadDigest,
    },
  );
  return operation;
}

async function verifyPhaArtifact(artifact) {
  if (artifact?.schema !== "power-house/pha/v1") {
    throw new Error("Unsupported PHA schema");
  }
  const embedded = artifact.embedded_proof;
  if (
    !embedded ||
    typeof embedded.protocol !== "string" ||
    !embedded.protocol.trim()
  ) {
    throw new Error("Invalid embedded Power House proof");
  }
  assertBrowserCanonicalNumbers(artifact.provenance);
  assertBrowserCanonicalNumbers(embedded.public_inputs);
  assertBrowserCanonicalNumbers(embedded.proof);
  const core = {
    embedded_proof: {
      proof: embedded.proof,
      protocol: embedded.protocol,
      public_inputs: embedded.public_inputs,
    },
    provenance: artifact.provenance,
    schema: artifact.schema,
  };
  const expected = await domainSeparatedHash(
    "power-house:pha:v1:phx-fingerprint",
    core,
  );
  if (artifact.phx_fingerprint !== expected) {
    throw new Error("PHA core fingerprint mismatch");
  }
}

async function verifyRootprintGraph(graph) {
  if (graph?.schema !== "power-house/rootprint/v1") {
    throw new Error("Unsupported Rootprint schema");
  }
  const branches = graph.branches;
  const root = branches?.[graph.root_branch];
  if (!root || root.sequence !== 0 || root.parents.length !== 0) {
    throw new Error("Invalid Rootprint root branch");
  }
  const branchEntries = Object.entries(branches);
  for (let index = 0; index < branchEntries.length; index += 1) {
    const [key, branch] = branchEntries[index];
    if (key !== branch.id) throw new Error("Rootprint branch key mismatch");
    await verifyPhaArtifact(branch.artifact);
    const parents = branch.parents;
    if (
      !Array.isArray(parents) ||
      !Number.isSafeInteger(branch.sequence) ||
      branch.sequence < 0 ||
      typeof branch.label !== "string"
    )
      throw new Error("Malformed Rootprint branch fields");
    if (
      parents.length > 2 ||
      parents.some(
        (parent, parentIndex) =>
          parentIndex > 0 && parents[parentIndex - 1] >= parent,
      )
    ) {
      throw new Error("Rootprint parents are not sorted and unique");
    }
    if (branch.id !== graph.root_branch && parents.length === 0) {
      throw new Error("Rootprint non-root branch has no parent");
    }
    for (const parentId of parents) {
      const parent = branches[parentId];
      if (!parent || parent.sequence >= branch.sequence) {
        throw new Error("Rootprint parent ordering failed");
      }
    }
    const expectedId = await domainSeparatedHash(
      "power-house:rootprint:v1:branch-id",
      {
        artifact_phx_fingerprint: branch.artifact.phx_fingerprint,
        label: branch.label,
        parents,
      },
    );
    if (branch.id !== expectedId)
      throw new Error("Rootprint branch identifier mismatch");
  }

  const reachable = new Set([graph.root_branch]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const branch of Object.values(branches)) {
      if (
        !reachable.has(branch.id) &&
        branch.parents.some((parent) => reachable.has(parent))
      ) {
        reachable.add(branch.id);
        changed = true;
      }
    }
  }
  if (reachable.size !== branchEntries.length) {
    throw new Error("Rootprint contains an unreachable branch");
  }
  return branchEntries.length;
}

function concatBytes(parts) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function unsigned64(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Semantic transcript integer is out of browser range");
  }
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value));
  return bytes;
}

function lengthPrefix(value) {
  const bytes =
    value instanceof Uint8Array ? value : new TextEncoder().encode(value);
  return concatBytes([unsigned64(bytes.length), bytes]);
}

function assertSha256(value, field) {
  if (!/^sha256:[0-9a-f]{64}$/.test(value ?? "")) {
    throw new Error(`${field} is not a canonical SHA-256 digest`);
  }
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertSemanticText(value, maximumBytes, field) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    new TextEncoder().encode(value).length > maximumBytes ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new Error(`${field} is invalid`);
  }
}

async function domainSeparatedByteHash(domain, bytes) {
  const prefix = new TextEncoder().encode(`${domain}\0`);
  return `sha256:${await sha256Hex(concatBytes([prefix, bytes]))}`;
}

async function replayRootprintGraph(graph) {
  const branches = Object.values(graph.branches);
  const ordered = [...branches].sort(
    (left, right) =>
      left.sequence - right.sequence || compareText(left.id, right.id),
  );
  const depths = new Map();
  for (const branch of ordered) {
    const parentDepths = branch.parents.map((parent) => depths.get(parent));
    if (parentDepths.some((depth) => depth === undefined)) {
      throw new Error("Rootprint replay parent is unavailable");
    }
    depths.set(
      branch.id,
      branch.parents.length ? Math.max(...parentDepths) + 1 : 0,
    );
  }
  ordered.sort(
    (left, right) =>
      depths.get(left.id) - depths.get(right.id) ||
      compareText(left.id, right.id),
  );
  const replayBranches = ordered.map((branch) => ({
    artifact_phx_fingerprint: branch.artifact.phx_fingerprint,
    id: branch.id,
    label: branch.label,
    parents: branch.parents,
    sequence: depths.get(branch.id),
  }));
  const parentIds = new Set(branches.flatMap((branch) => branch.parents));
  const tips = Object.keys(graph.branches)
    .filter((id) => !parentIds.has(id))
    .sort();
  const stateFingerprint = await domainSeparatedHash(
    "power-house:rootprint:v1:replay-state",
    {
      branches: replayBranches,
      root_branch: graph.root_branch,
      tips,
    },
  );
  return { branches: replayBranches, depths, stateFingerprint, tips };
}

async function verifySlbitPacket(packet) {
  if (packet?.schema !== "slbit/viz-packet/v1") {
    throw new Error("Unsupported slbit visualization packet");
  }
  if (
    !Number.isSafeInteger(packet.bit_width) ||
    packet.bit_width <= 0 ||
    !Array.isArray(packet.rounds) ||
    packet.rounds.length > 1_000_000 ||
    !packet.viz_hints ||
    typeof packet.viz_hints !== "object"
  ) {
    throw new Error("Malformed slbit claim packet");
  }
  assertSemanticText(packet.claim_id, 256, "slbit claim identifier");
  if (packet.viz_hints.icon !== undefined) {
    assertSemanticText(packet.viz_hints.icon, 128, "slbit icon");
    if (!/^[a-z0-9-]+$/.test(packet.viz_hints.icon)) {
      throw new Error("slbit icon is not a lowercase identifier");
    }
  }
  if (packet.viz_hints.layer_name !== undefined) {
    assertSemanticText(packet.viz_hints.layer_name, 128, "slbit layer name");
  }
  if (
    packet.viz_hints.color !== undefined &&
    (!Array.isArray(packet.viz_hints.color) ||
      packet.viz_hints.color.length !== 3 ||
      packet.viz_hints.color.some(
        (value) => !Number.isInteger(value) || value < 0 || value > 255,
      ))
  ) {
    throw new Error("slbit color is not a canonical RGB triplet");
  }
  assertSha256(packet.seed_commitment, "slbit seed commitment");
  assertSha256(packet.transcript_digest, "slbit transcript digest");
  assertSha256(packet.packet_digest, "slbit packet digest");

  let previous = -1;
  const transcriptParts = [
    lengthPrefix(packet.seed_commitment),
    lengthPrefix(unsigned64(packet.rounds.length)),
  ];
  for (const round of packet.rounds) {
    if (
      !Number.isSafeInteger(round.round) ||
      round.round <= previous ||
      typeof round.component !== "string" ||
      typeof round.note !== "string"
    ) {
      throw new Error("Malformed slbit transcript round");
    }
    previous = round.round;
    assertSemanticText(round.component, 128, "slbit round component");
    assertSemanticText(round.note, 4096, "slbit round note");
    assertSha256(round.payload_sha256, "slbit round payload digest");
    transcriptParts.push(
      lengthPrefix(unsigned64(round.round)),
      lengthPrefix(round.component),
      lengthPrefix(round.note),
      lengthPrefix(round.payload_sha256),
    );
  }
  const transcriptDigest = await domainSeparatedByteHash(
    "slbit:transcript:v1",
    concatBytes(transcriptParts),
  );
  if (transcriptDigest !== packet.transcript_digest) {
    throw Object.assign(new Error("slbit transcript digest mismatch"), {
      evidence: {
        path: "transcript_digest",
        expected: packet.transcript_digest,
        observed: transcriptDigest,
      },
    });
  }

  const packetCore = {
    bit_width: packet.bit_width,
    claim_id: packet.claim_id,
    rounds: packet.rounds,
    schema: packet.schema,
    seed_commitment: packet.seed_commitment,
    transcript_digest: packet.transcript_digest,
    viz_hints: packet.viz_hints,
  };
  const packetDigest = await domainSeparatedByteHash(
    "slbit:viz-packet:v1",
    new TextEncoder().encode(canonicalJson(packetCore)),
  );
  if (packetDigest !== packet.packet_digest) {
    throw Object.assign(new Error("slbit packet digest mismatch"), {
      evidence: {
        path: "packet_digest",
        expected: packet.packet_digest,
        observed: packetDigest,
      },
    });
  }
}

async function verifyObservatorySidecar(graph, sidecar) {
  if (sidecar?.schema !== "power-house/observatory-sidecar/v1") {
    throw new Error("Unsupported Observatory sidecar schema");
  }
  if (
    !sidecar.nodes ||
    typeof sidecar.nodes !== "object" ||
    Array.isArray(sidecar.nodes)
  ) {
    throw new Error("Observatory sidecar nodes are malformed");
  }
  assertSha256(
    sidecar.rootprint_state_fingerprint,
    "Rootprint replay fingerprint",
  );
  assertSha256(sidecar.sidecar_sha256, "Observatory sidecar digest");
  const replay = await replayRootprintGraph(graph);
  if (replay.stateFingerprint !== sidecar.rootprint_state_fingerprint) {
    throw Object.assign(
      new Error("Observatory sidecar replay binding mismatch"),
      {
        evidence: {
          path: "rootprint_state_fingerprint",
          expected: replay.stateFingerprint,
          observed: sidecar.rootprint_state_fingerprint,
        },
      },
    );
  }

  const entries = Object.entries(sidecar.nodes);
  for (let index = 0; index < entries.length; index += 1) {
    const [branchId, packet] = entries[index];
    if (!graph.branches[branchId]) {
      throw new Error("Observatory sidecar references an unknown branch");
    }
    await verifySlbitPacket(packet);
  }

  const sidecarDigest = await domainSeparatedHash(
    "power-house:observatory-sidecar:v1",
    {
      nodes: sidecar.nodes,
      rootprint_state_fingerprint: sidecar.rootprint_state_fingerprint,
      schema: sidecar.schema,
    },
  );
  if (sidecarDigest !== sidecar.sidecar_sha256) {
    throw new Error("Observatory sidecar digest mismatch");
  }
  return replay;
}

export {
  mod,
  modPow,
  sha256Hex,
  assertBrowserCanonicalNumbers,
  domainSeparatedHash,
  assertSfcsId,
  verifySfcsNodeShape,
  sfcsTopologicalOrder,
  verifySfcsGraph,
  sfcsExecutionTrace,
  sfcsSynthesisPlan,
  sfcsRewriteOperation,
  verifyPhaArtifact,
  verifyRootprintGraph,
  concatBytes,
  unsigned64,
  lengthPrefix,
  assertSha256,
  compareText,
  assertSemanticText,
  domainSeparatedByteHash,
  replayRootprintGraph,
  verifySlbitPacket,
  verifyObservatorySidecar,
};
