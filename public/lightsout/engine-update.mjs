/** Source-bound inspection of the versioned Lights Out 0.1.9 publication. */
const ROOT = "evidence/engine-v0.1.9/";
const RECORD_SHA256 = "9acd9e19451050efa7061d64dec1a9633aaeed8219f5a0b335c3bd2c765ff9bd";
const KEY_SHA256 = "0f7c5f5eacc52b9f5c54eb7a5166e7e8e0a5a5b73d9a23f94dc9e2bdad244426";
const FILES = ["chain.json", "checks.json", "ntt.json", "optimized.image.json", "original.image.json", "rewrite.json", "source-program.json"];
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const integer = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])]));
  return value;
}
const sameJSON = (left,right) => JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));
export const median = values => { assert(values.length > 0 && values.every(integer), "Invalid timing population"); return [...values].sort((a,b) => a-b)[Math.floor(values.length/2)]; };
export function duration(ns) { return ns >= 1e9 ? `${(ns/1e9).toFixed(3)} s` : `${(ns/1e6).toFixed(3)} ms`; }

export function inspectProduct(program) {
  assert(program?.version === 1 && program.instructions?.length <= 127 && program.outputs?.length === 1, "Unsupported product graph");
  const nodes = new Map(), inputs = [], visited = new Set(); let macs = 0, bytes = 0;
  for (const node of program.instructions) {
    assert(integer(node.id) && !nodes.has(node.id) && node.ty?.element === "i32" && node.ty.shape?.length === 2 && node.ty.shape.every(v => integer(v) && v > 0), "Invalid matrix declaration");
    const op = node.operation;
    if (op.op === "input") { assert(typeof op.name === "string" && op.name.length > 0, "Invalid input name"); inputs.push(node); }
    else {
      assert(op.op === "mat_mul" && nodes.has(op.lhs) && nodes.has(op.rhs), "Unsupported product operation");
      const left = nodes.get(op.lhs).ty.shape, right = nodes.get(op.rhs).ty.shape;
      assert(left[1] === right[0] && node.ty.shape[0] === left[0] && node.ty.shape[1] === right[1], "Contraction geometry mismatch");
      macs += left[0]*left[1]*right[1]; bytes += left[0]*right[1]*4;
      assert(integer(macs) && integer(bytes), "Product exceeds browser inspection range");
    }
    nodes.set(node.id,node);
  }
  const leaves = [];
  function visit(id) {
    const node = nodes.get(id); assert(node, "Missing product producer");
    if (node.operation.op === "input") { leaves.push(id); assert(leaves.length <= 64, "Product occurrence limit"); visited.add(id); return node.operation.name.toUpperCase(); }
    assert(!visited.has(id), "Shared product cannot use this rewrite profile"); visited.add(id);
    return `(${visit(node.operation.lhs)} × ${visit(node.operation.rhs)})`;
  }
  const expression = visit(program.outputs[0]);
  assert(visited.size === nodes.size && macs > 0, "Unreachable or empty product");
  return {inputs, leaves, macs, bytes, expression, output: nodes.get(program.outputs[0]).ty};
}

export function inspectRewrite(record) {
  assert(record?.profile === "mfenx.qqfenx.exact-chain-rewrite/v1", "Unsupported rewrite profile");
  const original = inspectProduct(record.original), optimized = inspectProduct(record.optimized);
  const same = sameJSON;
  assert(same(original.inputs,optimized.inputs) && same(original.leaves,optimized.leaves) && same(original.output,optimized.output)
    && same(record.original.outputs,record.optimized.outputs) && record.original.name === record.optimized.name, "Ordered source product changed");
  assert(digest(record.original_digest) && digest(record.optimized_digest), "Invalid declared IR identity");
  assert(record.original_macs === original.macs && record.optimized_macs === optimized.macs
    && record.original_intermediate_bytes === original.bytes && record.optimized_intermediate_bytes === optimized.bytes
    && (optimized.macs < original.macs || (optimized.macs === original.macs && optimized.bytes <= original.bytes)), "Rewrite accounting mismatch");
  return {original,optimized};
}

function inspectPopulation(rows, kind) {
  assert(Array.isArray(rows) && rows.length > 0, "Missing native samples"); const keys = new Set();
  for (const row of rows) {
    if (kind === "ntt") {
      assert(row.operation === "ntt" && integer(row.length) && row.length >= 32 && row.length <= 1048576 && (row.length & (row.length-1)) === 0
        && integer(row.sample) && row.sample < 3 && digest(row.output_digest) && row.outputs_checked === 1, "Invalid transform sample");
      for (const field of ["whole_ns","execution_ns","checker_ns"]) assert(integer(row[field]) && row[field] > 0, "Invalid transform duration");
    } else {
      assert(row.schema === "mfenx.qqfenx.optimized-chain-measurement/v1" && row.extent === 1024
        && ["original","optimized"].includes(row.variant) && [1,4].includes(row.lanes) && integer(row.sample) && row.sample < 5
        && digest(row.dense_output) && digest(row.content_exponents) && digest(row.image_digest), "Invalid chain sample");
      for (const field of ["accepted_ns","replay_ns","compile_ns","logical_macs","executed_macs","annihilated_macs","managed_peak_bytes"]) assert(integer(row[field]), "Invalid chain accounting");
      assert(row.accepted_ns > 0 && row.replay_ns > 0 && row.logical_macs === row.executed_macs + row.annihilated_macs, "Chain work partition mismatch");
    }
    const key = kind === "ntt" ? `${row.length}/${row.sample}` : `${row.variant}/${row.lanes}/${row.sample}`;
    assert(!keys.has(key), "Duplicate native sample"); keys.add(key);
  }
}

export function inspectPublication(record, files) {
  assert(record.schema === "mfenx.lightsout.engine-release/v1" && record.software_version === "0.1.9"
    && /^[a-f0-9]{40}$/.test(record.source_revision) && /^[a-f0-9]{40}$/.test(record.source_tree), "Unsupported engine publication");
  assert(JSON.stringify(Object.keys(record.artifacts).sort()) === JSON.stringify(FILES), "Publication file closure changed");
  const rewrite = inspectRewrite(files["rewrite.json"]);
  assert(sameJSON(files["source-program.json"],files["rewrite.json"].original), "Selected source differs from rewrite source");
  for (const variant of ["original","optimized"]) {
    const image = files[`${variant}.image.json`];
    assert(image.schema_version === 4 && image.isa_version === 7 && image.contract_id === "mfenx.qqfenx.local.v1"
      && image.resource_certificate.schema_version === 2 && image.verification === "exact_full_ring_replay", "Image profile changed");
    assert(sameJSON(image.program,files["rewrite.json"][variant])
      && image.program_digest === files["rewrite.json"][`${variant}_digest`], "Compiled program differs from retained rewrite");
  }
  assert(sameJSON(files["original.image.json"].inputs,files["optimized.image.json"].inputs), "Admitted inputs changed");
  const chain = files["chain.json"], ntt = files["ntt.json"], checks = files["checks.json"];
  for (const rows of [chain.before,chain.after]) {
    inspectPopulation(rows,"chain"); assert(rows.length === 20,"Chain sample population changed");
    for (const variant of ["original","optimized"]) for (const lanes of [1,4]) {
      const group = rows.filter(v => v.variant === variant && v.lanes === lanes);
      assert(group.length === 5 && group.every(v => v.logical_macs === rewrite[variant].macs && v.managed_peak_bytes === files[`${variant}.image.json`].resource_certificate.certified_managed_peak_bytes),"Incomplete chain configuration");
    }
  }
  assert(new Set([...chain.before,...chain.after].map(v => `${v.dense_output}/${v.content_exponents}`)).size === 1,"Final object identity changed");
  for (const variant of ["original","optimized"]) {
    const oldIds = new Set(chain.before.filter(v => v.variant === variant).map(v=>v.image_digest));
    const newIds = new Set(chain.after.filter(v => v.variant === variant).map(v=>v.image_digest));
    assert(oldIds.size === 1 && newIds.size === 1 && [...oldIds][0] === [...newIds][0],"Image identity changed across runtime measurements");
  }
  for (const [variant,rows] of Object.entries(ntt)) {
    inspectPopulation(rows,"ntt"); assert(rows.length === (variant === "baseline" ? 18 : 48),"Transform sample population changed");
    const expectedLengths = variant === "baseline" ? [32,64,128,256,512,1024] : Array.from({length:16},(_,i)=>32*2**i);
    assert(sameJSON([...new Set(rows.map(v=>v.length))].sort((a,b)=>a-b),expectedLengths),"Transform lengths changed");
    for (const length of new Set(rows.map(v=>v.length))) assert(rows.filter(v=>v.length===length).length===3,"Incomplete transform configuration");
  }
  assert(Object.keys(ntt).sort().join() === "baseline,upgrade", "Unknown transform population");
  for (const old of ntt.baseline) assert(ntt.upgrade.some(v => v.length === old.length && v.sample === old.sample && v.output_digest === old.output_digest),"Transform commitment changed");
  for (const name of ["workspace","physical_gpu"]) assert(integer(checks[name]?.passed) && checks[name].passed > 0 && checks[name].failed === 0,"Native regression failed");
  assert(checks.physical_gpu.passed === 6 && checks.physical_gpu.ignored === 0,"Physical GPU run incomplete");
  assert(checks.strict_lint === "PASS" && checks.customer_cli.length > 31 && new Set(checks.customer_cli.map(v=>v.name)).size === checks.customer_cli.length
    && checks.customer_cli.every(v => v.status === "PASS" && digest(v.log_sha256) && (v.expected === "success" ? v.exit_code === 0 : v.expected === "rejection" && integer(v.exit_code) && v.exit_code > 0 && v.exit_code < 124)),"Customer acceptance incomplete");
  for (const required of ["optimization-run-source-bound","optimization-independent-replay","optimization-reject-source-substitution","optimization-reject-rewrite-mutation","opengl-independent-replay"])
    assert(checks.customer_cli.some(v=>v.name===required),"Required acceptance effect missing");
  return {record,files,rewrite,chain,ntt,checks};
}

async function sha256(bytes) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(v=>v.toString(16).padStart(2,"0")).join(""); }

function mount() {
  const section = document.getElementById("engine-update"); if (!section) return;
  const el = id => document.getElementById(`v019-${id}`);
  let current = null, generation = 0;
  const text = (id,value) => {el(id).textContent = value;};
  function pair(before,after,field) {
    text("before",before.length ? duration(median(before.map(v=>v[field]))) : "Not measured");
    text("after",duration(median(after.map(v=>v[field]))));
    const maximum = Math.max(...before.map(v=>v[field]),...after.map(v=>v[field]));
    for (const [id,rows] of [["before-meter",before],["after-meter",after]]) {
      el(id).hidden = !rows.length;
      if (rows.length) {el(id).max = maximum; el(id).value = median(rows.map(v=>v[field]));}
    }
  }
  function render() {
    if (!current) return;
    const mode = el("view").value;
    el("chain-controls").hidden = mode !== "chain";
    el("ntt-controls").hidden = mode !== "ntt";
    el("chain-relation").hidden = mode !== "chain";
    if (mode === "chain") {
      const lanes = Number(el("lanes").value), field = el("chain-metric").value;
      pair(current.chain.before.filter(v=>v.variant === "original" && v.lanes===lanes),current.chain.after.filter(v=>v.variant === "optimized" && v.lanes===lanes),field);
      text("before-caption","Original program · previous runtime");text("after-caption","Reassociated program · 0.1.9 runtime");
      text("measurement-scope",field === "accepted_ns"
        ? "Five samples per configuration after one warm-up. Includes authenticated image loading, native execution, durable output publication and full independent replay. Compilation and the retained source-rewrite check precede timing."
        : "Five samples per configuration. Complete in-process full-ring replay of each compiled program, with authenticated input and output checks.");
    } else {
      const length = Number(el("ntt-length").value), field = el("ntt-metric").value;
      pair(current.ntt.baseline.filter(v=>v.length===length),current.ntt.upgrade.filter(v=>v.length===length),field);
      text("before-caption","Previous independent checker");text("after-caption","0.1.9 independent DIF checker");
      text("measurement-scope",field === "whole_ns"
        ? "Three samples per length. In-memory compilation, CPU execution and complete independent checking. Storage-backed QQfenx, GPU and scientific FP64 performance are separate measurements."
        : "Three samples per length. Complete independent checker call; every requested output is compared exactly.");
    }
  }
  for (const id of ["view","lanes","chain-metric","ntt-length","ntt-metric"]) el(id).addEventListener("change",render);
  async function authenticate() {
    const request = ++generation; current = null; el("content").hidden = true; el("retry").disabled = true;
    section.dataset.state = "checking";text("state","Authenticating engineering publication…");
    try {
      const read = (path,maximum) => window.fetchBytes(path,maximum);
      const [bytes,signature,key] = await Promise.all([read(ROOT+"record.json",65536),read(ROOT+"record.json.sig",4096),read("evidence/v0.1.6/release-ed25519.pub",1024)]);
      assert(await sha256(bytes) === RECORD_SHA256,"Update record identity mismatch");
      assert(await sha256(key) === KEY_SHA256,"Release authority mismatch");
      await window.verifySshSignature(bytes,signature,key,"mfenx-release");
      const parse = bytes => JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
      const record = parse(bytes);assert(JSON.stringify(Object.keys(record.artifacts).sort())===JSON.stringify(FILES),"Unexpected publication attachment");
      const files = {};
      await Promise.all(FILES.map(async name => {
        const artifact = await read(ROOT+name,196608), expected = record.artifacts[name];
        assert(artifact.byteLength===expected.size_bytes && await sha256(artifact)===expected.sha256,`${name} identity mismatch`);
        files[name] = parse(artifact);
      }));
      const verified = inspectPublication(record,files); if (request !== generation) return;
      current = verified;
      text("source",record.source_revision);text("original-expression",verified.rewrite.original.expression);text("optimized-expression",verified.rewrite.optimized.expression);
      for (const [id,value] of [["original-macs",verified.rewrite.original.macs],["optimized-macs",verified.rewrite.optimized.macs],["workspace",verified.checks.workspace.passed],["gpu",verified.checks.physical_gpu.passed],["customer",verified.checks.customer_cli.length]]) text(id,Number(value).toLocaleString("en-US"));
      const afterOriginal = verified.chain.after.find(v=>v.variant==="original"), afterOptimized = verified.chain.after.find(v=>v.variant==="optimized");
      text("original-memory",afterOriginal.managed_peak_bytes.toLocaleString("en-US"));text("optimized-memory",afterOptimized.managed_peak_bytes.toLocaleString("en-US"));
      text("state","Publication authenticated · structural ring relation checked locally");
      section.dataset.state = "verified";el("content").hidden = false;render();
    } catch (error) {
      if (request !== generation) return;
      section.dataset.state = "rejected";text("state",`Publication unavailable: ${error.message}`);
    } finally {if (request===generation) el("retry").disabled=false;}
  }
  el("retry").addEventListener("click",authenticate);
  void authenticate();
}
if (typeof document !== "undefined") {
  if (document.readyState === "complete") mount();
  else window.addEventListener("DOMContentLoaded",mount,{once:true});
}
