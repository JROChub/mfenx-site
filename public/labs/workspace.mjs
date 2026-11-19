import { classifyPortalInput } from "./observations.mjs";
import { LIMITS, parseInput } from "./input.mjs";
import { EXAMPLE_ROOT, RELEASES } from "./engine.mjs";
import { VERIFIER_BUILD } from "./build.mjs";
import { sha256Hex, domainSeparatedHash } from "./protocols.mjs";
import { sfcsSampleGraph } from "./examples.mjs";
const $ = (id) => document.getElementById(id),
  text = (tag, value, className = "") => {
    const e = document.createElement(tag);
    e.textContent = String(value ?? "");
    if (className) e.className = className;
    return e;
  };
const encode = (v) => new TextEncoder().encode(JSON.stringify(v, null, 2));
const short = (v) =>
  typeof v === "string" && v.length > 26
    ? v.slice(0, 17) + "…" + v.slice(-7)
    : String(v ?? "Not established");
const state = {
  mode: "rootprint",
  revision: 0,
  serial: 0,
  files: [],
  result: null,
  preview: null,
  selected: null,
  worker: null,
  timer: null,
  fetcher: null,
  example: false,
  original: null,
  history: [],
  list: false,
  loading: false,
  observationRevision: 0,
};
const modes = {
  rootprint: [
    "Identity map",
    "Rootprint v1 · PHA v1 · Observatory sidecar v1. JSON ≤ 2 MiB; 256 branches.",
  ],
  pha: [
    "Artifact commitments",
    "PHA v1. Core identity is checked independently of external proof attachments.",
  ],
  sfcs: [
    "Public execution stages",
    "SFCS public fractal graph v1-draft. Browser trace and synthesis identities; native receipt verification remains separate.",
  ],
  constant: [
    "Seventy field equations",
    "70-round public constant recurrence over field 1,000,000,007. Canonical Rust Fiat–Shamir proof is a separate operation.",
  ],
  affine: [
    "Affine recurrence",
    "4,096 public affine rounds. Deterministic browser recurrence; canonical Rust proof and challenge derivation are separate.",
  ],
  sparse: [
    "File identity comparison",
    "PHSPv1 published certificate · exact size and SHA-256 only. ≤ 20 MiB per file.",
  ],
  committed: [
    "Paired file identities",
    "PHSMv1 workload + PHCPv1 certificate · exact release lengths and SHA-256 digests. Full workload-commitment replay requires native tools.",
  ],
};
function log(message) {
  state.history.push({
    at: new Date().toISOString(),
    revision: state.revision,
    message,
  });
  if (state.history.length > 200) state.history.shift();
  const list = $("history-list");
  list.replaceChildren(
    ...state.history.map((e, i) => {
      const li = text("li", "");
      li.append(
        text("time", String(i + 1).padStart(2, "0")),
        text("span", "Input " + e.revision + " · " + e.message),
      );
      return li;
    }),
  );
  $("history-count").textContent = state.history.length + " events";
}
function message(value) {
  $("workspace-message").textContent = value;
  $("workspace-message").hidden = false;
  clearTimeout(message.timer);
  message.timer = setTimeout(
    () => ($("workspace-message").hidden = true),
    6500,
  );
}
function setOutcome(kind, title, detail) {
  $("outcome-state").dataset.state = kind;
  $("outcome-state").textContent =
    {
      idle: "Not checked",
      running: "Running",
      accepted: "Required checks passed",
      rejected: "Required check failed",
      incomplete: "Profile incomplete",
      cancelled: "Cancelled",
      observation: "Observation recorded",
      error: "Check unavailable",
    }[kind] ?? kind;
  $("outcome-title").textContent = title;
  $("outcome-detail").textContent = detail;
}
function stopWork() {
  if (state.worker) state.worker.terminate();
  state.worker = null;
  clearTimeout(state.timer);
  if (state.fetcher) state.fetcher.abort();
  state.fetcher = null;
  state.loading = false;
  $("cancel-run").disabled = true;
  $("verify-button").disabled = false;
}
function invalidate(reason) {
  stopWork();
  state.revision++;
  state.result = null;
  state.selected = null;
  $("revision-label").textContent = "Input " + state.revision;
  $("check-count").textContent = "0 current checks";
  $("checks-list").replaceChildren(
    text(
      "p",
      "No checks apply to this input revision. Run the selected checks.",
      "empty-note",
    ),
  );
  for (const id of ["export-report", "export-package"]) $(id).disabled = true;
  setOutcome(
    "idle",
    "Input or policy changed.",
    "Previous results do not authorize this revision. " + reason,
  );
  log(reason);
  resetInspector();
  renderView();
}
function policy() {
  return {
    requireMeaning: $("require-meaning").checked,
    requireReceipt: $("require-receipt").checked,
    expectedIdentity: $("expected-identity").value.trim() || null,
  };
}
function preview() {
  state.preview = null;
  if (["rootprint", "pha"].includes(state.mode)) {
    for (const f of state.files) {
      if (f.bytes.byteLength > LIMITS.json) continue;
      try {
        const value = parseInput(
          new TextDecoder("utf-8", { fatal: true }).decode(f.bytes),
        );
        if (value.schema === "power-house/rootprint/v1") {
          const entries = Object.entries(value.branches ?? {});
          if (entries.length > LIMITS.branches) continue;
          state.preview = {
            graph: value,
            objects: entries.map(([id, b]) => ({
              id,
              label: String(b?.label ?? "Unnamed branch").slice(0, 256),
              parents: Array.isArray(b?.parents) ? b.parents : [],
              sequence: Number.isSafeInteger(b?.sequence) ? b.sequence : 0,
              artifact: b?.artifact,
            })),
          };
          break;
        }
        if (value.schema === "power-house/pha/v1")
          state.preview = {
            objects: [
              {
                id: value.phx_fingerprint,
                label: "Standalone artifact",
                parents: [],
                sequence: 0,
                artifact: value,
              },
            ],
          };
      } catch {}
    }
  }
  renderView();
}
function renderInputs() {
  const el = $("selected-input");
  el.replaceChildren();
  if (!state.files.length)
    el.textContent = ["constant", "affine", "sfcs"].includes(state.mode)
      ? "The public demonstration is computed locally when you run checks."
      : "No input loaded. Run the published example or open a local artifact.";
  else
    for (const f of state.files) {
      const chip = text("div", "", "input-chip");
      chip.append(
        text("span", f.name),
        text("small", f.bytes.byteLength.toLocaleString() + " bytes"),
      );
      el.append(chip);
    }
  for (const id of [
    "mutate-core",
    "mutate-meaning",
    "rebuild-core",
    "restore-example",
  ])
    $(id).disabled = !state.example;
}
function selectMode(mode, { preserve = false } = {}) {
  if (!Object.hasOwn(modes, mode)) return;
  invalidate("Selected " + modes[mode][0] + ".");
  state.mode = mode;
  if (!preserve) {
    state.files = [];
    state.example = false;
    state.original = null;
    $("expected-identity").value = "";
  }
  for (const b of document.querySelectorAll("[data-mode]"))
    b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  $("evidence-heading").textContent = modes[mode][0];
  $("format-help").textContent =
    modes[mode][1] + " Local files are not uploaded.";
  $("sfcs-input-control").hidden = mode !== "sfcs";
  $("require-meaning").disabled = !["rootprint", "pha"].includes(mode);
  if ($("require-meaning").disabled) $("require-meaning").checked = false;
  renderInputs();
  preview();
  resetInspector();
}
async function boundedFetch(path, signal) {
  const response = await fetch(path, {
    signal,
    cache: "no-cache",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok)
    throw Error("Published example unavailable: HTTP " + response.status);
  const reader = response.body?.getReader();
  if (!reader) throw Error("Streaming response is unavailable.");
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LIMITS.file)
        throw Error("Published artifact exceeds the browser size limit.");
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  }
  const bytes = new Uint8Array(size);
  let cursor = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, cursor);
    cursor += chunk.length;
  }
  return bytes;
}
async function runExample() {
  invalidate("Loading the published " + state.mode + " example.");
  const revision = state.revision,
    mode = state.mode;
  state.loading = true;
  const controller = new AbortController();
  state.fetcher = controller;
  $("cancel-run").disabled = false;
  $("verify-button").disabled = true;
  setOutcome(
    "running",
    "Acquiring the published example.",
    "The retained release commitments will be checked before verification.",
  );
  try {
    let files = [];
    if (mode === "rootprint" || mode === "pha") {
      const root = await boundedFetch(
        "/artifacts/rootprint-valid.json",
        controller.signal,
      );
      if (
        (await sha256Hex(root)) !==
        "eeb33450c6473c082675b8fcdaf70abfb0e6070fe739eeda5c839070d13750a3"
      )
        throw Error(
          "Published Rootprint differs from its retained release digest.",
        );
      if (mode === "rootprint") {
        const meaning = await boundedFetch(
          "/artifacts/luminous-valid.json",
          controller.signal,
        );
        if (
          (await sha256Hex(meaning)) !==
          "4809cd8e937ae975d6ecc34ce4398ea75e6d9404bca84822f6b6bb1f33faa265"
        )
          throw Error(
            "Published sidecar differs from its retained release digest.",
          );
        files = [
          { name: "rootprint-valid.json", bytes: root },
          { name: "luminous-valid.json", bytes: meaning },
        ];
      } else {
        const graph = parseInput(new TextDecoder().decode(root));
        files = [
          {
            name: "root-artifact.pha",
            bytes: encode(graph.branches[graph.root_branch].artifact),
          },
        ];
      }
    } else if (mode === "sfcs")
      files = [
        { name: "sfcs-public-graph.json", bytes: encode(sfcsSampleGraph) },
      ];
    else if (mode === "sparse" || mode === "committed") {
      for (const asset of mode === "sparse"
        ? [RELEASES.sparse]
        : [RELEASES.workload, RELEASES.certificate])
        files.push({
          name: asset.name,
          bytes: await boundedFetch(
            "/artifacts/" + asset.name,
            controller.signal,
          ),
        });
    }
    if (revision !== state.revision) return;
    state.files = files;
    state.example = mode === "rootprint";
    state.original = state.example ? structuredClone(files) : null;
    state.fetcher = null;
    state.loading = false;
    if (mode === "rootprint") $("expected-identity").value = EXAMPLE_ROOT;
    if (mode === "pha")
      $("expected-identity").value = parseInput(
        new TextDecoder().decode(files[0].bytes),
      ).phx_fingerprint;
    renderInputs();
    preview();
    log(
      "Published fixture acquired; original bytes and release expectations retained.",
    );
    run();
  } catch (e) {
    if (revision !== state.revision) return;
    stopWork();
    if (e.name !== "AbortError") {
      setOutcome("error", "Example could not be loaded.", e.message);
      log(e.message);
    }
  }
}
function run() {
  if (state.loading) return;
  stopWork();
  const expected = policy().expectedIdentity;
  if (expected && !/^sha256:[0-9a-f]{64}$/.test(expected)) {
    setOutcome(
      "incomplete",
      "Expected identity is malformed.",
      "Use a complete lowercase sha256: digest from independent configuration.",
    );
    return;
  }
  let sfcsInputs = null;
  if (state.mode === "sfcs") {
    try {
      sfcsInputs = parseInput($("sfcs-inputs").value);
      if (
        !sfcsInputs ||
        Array.isArray(sfcsInputs) ||
        typeof sfcsInputs !== "object"
      )
        throw Error("Expected a JSON object.");
    } catch (e) {
      setOutcome("incomplete", "Public input values are invalid.", e.message);
      return;
    }
  }
  const id = ++state.serial,
    revision = state.revision;
  state.result = null;
  $("export-report").disabled = true;
  $("export-package").disabled = true;
  $("checks-list").replaceChildren();
  setOutcome(
    "running",
    "Checking the selected input.",
    "Required and optional findings appear as their operations complete.",
  );
  $("verify-button").disabled = true;
  $("cancel-run").disabled = false;
  $("profile-label").textContent = "mfenx/labs-" + state.mode + "/v1";
  log("Started " + state.mode + " profile.");
  preview();
  resetInspector();
  let worker;
  try {
    worker = new Worker(new URL("./worker.mjs", import.meta.url), {
      type: "module",
    });
  } catch (e) {
    stopWork();
    setOutcome(
      "incomplete",
      "Verification worker unavailable.",
      "Use a browser with module-worker support. No check was completed.",
    );
    return;
  }
  state.worker = worker;
  const started = performance.now(),
    request = {
      mode: state.mode,
      files: state.files,
      policy: policy(),
      sfcsInputs,
    };
  state.timer = setTimeout(() => {
    if (state.worker !== worker) return;
    stopWork();
    state.result = null;
    $("checks-list").replaceChildren(
      text(
        "p",
        "The worker exceeded its 15-second execution deadline. No partial result authorizes this profile.",
        "empty-note",
      ),
    );
    setOutcome(
      "incomplete",
      "Execution deadline reached.",
      "Reduce the input or use the native verifier.",
    );
    log("Worker terminated at its deadline.");
  }, 15000);
  worker.onerror = () => {
    if (state.worker !== worker) return;
    stopWork();
    setOutcome(
      "incomplete",
      "Verification worker failed.",
      "No result was accepted. The retained input can be retried.",
    );
  };
  worker.onmessage = ({ data }) => {
    if (
      data.id !== id ||
      data.revision !== state.revision ||
      revision !== state.revision ||
      state.worker !== worker
    )
      return;
    if (data.type === "check") {
      appendCheck(data.check);
      $("check-count").textContent =
        $("checks-list").children.length + " findings";
    }
    if (data.type === "progress")
      $("outcome-detail").textContent =
        "Checked " +
        data.completed.toLocaleString() +
        " of " +
        data.total.toLocaleString() +
        " public rounds.";
    if (data.type === "error") {
      stopWork();
      state.result = null;
      setOutcome("incomplete", "Input could not be checked.", data.message);
      log(data.message);
    }
    if (data.type === "result") {
      stopWork();
      state.result = {
        ...data.result,
        inputRevision: revision,
        completedAt: new Date().toISOString(),
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      };
      renderResult();
      log(
        "Completed " +
          data.result.outcome +
          " profile; " +
          data.result.checks.length +
          " findings.",
      );
    }
  };
  worker.postMessage({ id, revision, request });
}
function appendCheck(c) {
  const button = text("button", "", "check-row");
  button.type = "button";
  button.dataset.check = c.id;
  button.append(
    text("span", c.label),
    text("span", c.layer, "check-layer"),
    text("span", c.required ? "Required" : "Optional", "check-required"),
  );
  const verdict = text(
    "span",
    c.execution === "completed"
      ? c.verdict
      : ({ unsupported: "Unavailable", "not-run": "Not run" }[c.execution] ??
          c.execution),
    "check-verdict",
  );
  verdict.dataset.verdict = c.verdict;
  button.append(verdict);
  button.addEventListener("click", () => inspectCheck(c));
  $("checks-list").append(button);
}
function renderResult() {
  const r = state.result;
  const optionalFailures = r.checks.filter(
    (c) => !c.required && c.verdict === "fail",
  ).length;
  const titles = {
    accepted: optionalFailures
      ? "Core accepted; optional evidence failed."
      : "Selected requirements established.",
    rejected: "The selected requirements were not met.",
    incomplete: "One or more required checks are incomplete.",
  };
  setOutcome(
    r.outcome,
    titles[r.outcome] ?? "Observation recorded.",
    r.outcome === "accepted"
      ? "Required checks passed. " +
          (optionalFailures
            ? optionalFailures +
              " optional findings failed and remain visible. "
            : "") +
          "This result applies only to the selected browser profile."
      : r.checks
          .filter(
            (c) =>
              c.required &&
              (c.verdict !== "pass" || c.execution !== "completed"),
          )
          .map((c) => c.label + ": " + c.detail)
          .join(" "),
  );
  $("check-count").textContent = r.checks.length + " findings";
  $("export-report").disabled = false;
  $("export-package").disabled = false;
  renderView();
  const failed = r.checks.find((c) => c.required && c.verdict === "fail");
  if (failed) inspectCheck(failed);
  else if (r.objects.length) selectObject(r.objects[0].id);
  else if (r.stages.length) inspectStage(r.stages[0]);
  else resetInspector();
}
function resultObjects() {
  return state.result?.objects ?? state.preview?.objects ?? [];
}
function resetInspector() {
  state.selected = null;
  $("inspector-kind").textContent = "Input";
  $("inspector-title").textContent = "Select an object or check.";
  const dl = details([
    ["Profile", "mfenx/labs-" + state.mode + "/v1"],
    ["Verifier build", VERIFIER_BUILD.id],
    [
      "Unchecked",
      "Native execution receipts, publisher authority and real-world truth.",
    ],
  ]);
  $("inspector-content").replaceChildren(
    text(
      "p",
      "Select a branch, its carried artifact, a recorded parent relationship, or a concrete check finding.",
    ),
    dl,
  );
}
function details(entries) {
  const dl = document.createElement("dl");
  for (const [key, value] of entries) {
    dl.append(text("dt", key), text("dd", value));
  }
  return dl;
}
function button(label, action) {
  const b = text("button", label);
  b.type = "button";
  b.addEventListener("click", action);
  return b;
}
function ancestors(id, objects) {
  const seen = new Set(),
    byId = new Map(objects.map((o) => [o.id, o]));
  const queue = [id];
  while (queue.length && seen.size <= LIMITS.branches) {
    const k = queue.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    for (const p of byId.get(k)?.parents ?? []) queue.push(p);
  }
  return seen;
}
function selectObject(id) {
  const objects = resultObjects(),
    o = objects.find((o) => o.id === id);
  if (!o) return;
  state.selected = id;
  const active = ancestors(id, objects);
  for (const n of document.querySelectorAll("[data-object]")) {
    n.classList.toggle("selected", n.dataset.object === id);
    n.classList.toggle(
      "is-ancestor",
      active.has(n.dataset.object) && n.dataset.object !== id,
    );
    n.setAttribute("aria-pressed", String(n.dataset.object === id));
  }
  for (const edge of document.querySelectorAll(".map-edges path"))
    edge.classList.toggle(
      "selected",
      active.has(edge.dataset.parent) && active.has(edge.dataset.child),
    );
  $("inspector-kind").textContent = "Recorded branch";
  $("inspector-title").textContent = o.label;
  const a = o.artifact ?? {},
    holder = $("inspector-content");
  holder.replaceChildren(
    details([
      ["Branch identifier", o.id],
      ["Artifact fingerprint", a.phx_fingerprint ?? "Not supplied"],
      [
        "Replay fingerprint",
        state.result?.replay?.stateFingerprint ?? "Not established",
      ],
      ["Recorded depth", String(o.sequence ?? "Unknown")],
      ["Artifact protocol", a.embedded_proof?.protocol ?? "Unknown"],
      [
        "Artifact core check",
        state.result
          ? o.coreValid
            ? "Fingerprint matches"
            : "Fingerprint failed or incomplete"
          : "Not run",
      ],
      [
        "Source authority",
        "Branch labels and artifact provenance are producer-declared.",
      ],
    ]),
  );
  if (o.parents?.length) {
    holder.append(text("h3", "Recorded parents"));
    for (const parent of o.parents)
      holder.append(button(short(parent), () => inspectEdge(parent, id)));
  }
  holder.append(
    button("Inspect carried artifact", () => {
      const pre = text("pre", JSON.stringify(a, null, 2));
      holder.replaceChildren(
        text(
          "p",
          "Carried artifact. External proof fields are not authenticated by a core fingerprint check.",
        ),
        pre,
        button("Back to branch", () => selectObject(id)),
      );
    }),
  );
  const packet = state.result?.sidecar?.nodes?.[id];
  if (packet)
    holder.append(button("Inspect meaning", () => inspectMeaning(id, packet)));
}
function inspectEdge(parent, child) {
  $("inspector-kind").textContent = "Recorded relationship";
  $("inspector-title").textContent = "Parent → child";
  const objects = resultObjects(),
    p = objects.find((o) => o.id === parent),
    c = objects.find((o) => o.id === child);
  $("inspector-content").replaceChildren(
    text(
      "p",
      "This edge records Rootprint ancestry. It is not a network route, a semantic assertion, or a location.",
    ),
    details([
      ["Parent", p?.label ?? "Missing parent"],
      ["Parent identifier", parent],
      ["Child", c?.label ?? "Missing child"],
      ["Child identifier", child],
      [
        "Ancestry check",
        state.result?.checks.find((c) => c.id === "lineage")?.verdict ??
          "Not run",
      ],
    ]),
    button("Inspect parent", () => selectObject(parent)),
    button("Inspect child", () => selectObject(child)),
  );
}
function inspectMeaning(id, p) {
  $("inspector-kind").textContent = "Meaning · non-core";
  $("inspector-title").textContent = p.claim_id ?? "Semantic packet";
  const check = state.result?.checks.find((c) => c.id === "meaning:" + id),
    binding = state.result?.checks.find((c) => c.id === "meaning-binding");
  const el = $("inspector-content");
  el.replaceChildren(
    text(
      "p",
      "Digest integrity and binding are checked separately. The following explanation is producer-declared and does not prove its assertions.",
    ),
    details([
      ["Packet integrity", check?.verdict ?? "Not run"],
      ["Binding", binding?.binding ?? "Unbound"],
      ["Packet digest", p.packet_digest],
      ["Transcript digest", p.transcript_digest],
      [
        "Source",
        "Declared in the imported sidecar; no publisher authentication performed.",
      ],
    ]),
  );
  for (const round of p.rounds ?? [])
    el.append(
      text("h3", String(round.round) + " · " + round.component),
      text("p", round.note),
    );
  el.append(button("Back to branch", () => selectObject(id)));
}
function inspectCheck(c) {
  for (const e of document.querySelectorAll(".check-row"))
    e.classList.toggle("selected", e.dataset.check === c.id);
  $("inspector-kind").textContent = c.layer + " check";
  $("inspector-title").textContent = c.label;
  const items = [
    ["Execution", c.execution],
    ["Verdict", c.verdict],
    [
      "Requirement",
      c.required
        ? "Required by selected profile"
        : "Optional; does not determine core acceptance",
    ],
    ["Binding", c.binding],
    ["Authority", c.authority],
    ["Applies to", "Current input " + state.revision],
    ["Verifier", VERIFIER_BUILD.id],
  ];
  for (const [key, label] of [
    ["path", "Field"],
    ["expected", "Expected"],
    ["observed", "Observed"],
  ])
    if (c[key] !== undefined)
      items.push([
        label,
        typeof c[key] === "string" ? c[key] : JSON.stringify(c[key]),
      ]);
  const holder = $("inspector-content");
  holder.replaceChildren(text("p", c.detail), details(items));
  if (c.object)
    holder.append(
      button("Inspect related object", () => selectObject(c.object)),
    );
  if (c.layer === "external") {
    const a = text("a", "Open native verification and proof guidance ↗");
    a.href = "/docs/admission/#security";
    holder.append(a);
  }
}
function inspectStage(s) {
  $("inspector-kind").textContent = s.round
    ? "Recurrence step"
    : "Public stage";
  $("inspector-title").textContent = s.label ?? "Round " + s.round;
  $("inspector-content").replaceChildren(
    text(
      "p",
      s.detail ?? "Field arithmetic for this local browser recurrence.",
    ),
    details(
      Object.entries(s)
        .filter(([k]) => !["label", "detail"].includes(k))
        .map(([k, v]) => [k, String(v)]),
    ),
  );
}
function renderView() {
  const objects = resultObjects(),
    map = $("identity-map"),
    list = $("object-list");
  if (objects.length) {
    const filter = $("find-object").value.toLowerCase();
    map.replaceChildren();
    list.replaceChildren();
    $("map-summary").textContent =
      objects.length +
      " recorded " +
      (state.result?.graph || state.preview?.graph ? "branches" : "artifact") +
      " · " +
      (state.result ? "check results available" : "preview; checks not run");
    $("graph-count").textContent = objects.length + " objects";
    const max = Math.max(
        ...objects.map((o) =>
          Math.min(Number.isSafeInteger(o.sequence) ? o.sequence : 0, 32),
        ),
      ),
      columns = new Map();
    for (const o of objects) {
      const d = Math.min(Number.isSafeInteger(o.sequence) ? o.sequence : 0, 32);
      if (!columns.has(d)) columns.set(d, []);
      columns.get(d).push(o);
    }
    for (const group of columns.values())
      group.sort((a, b) => a.id.localeCompare(b.id));
    const canvas = text("div", "", "map-content");
    canvas.style.minWidth = Math.max(620, (max + 1) * 205) + "px";
    const positions = new Map();
    for (const [d, group] of columns)
      group.forEach((o, i) =>
        positions.set(o.id, {
          x: max ? 13 + (d / max) * 74 : 50,
          y: group.length === 1 ? 50 : 23 + (i / (group.length - 1)) * 54,
        }),
      );
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "map-edges");
    svg.setAttribute("viewBox", "0 0 1000 290");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    canvas.append(svg);
    for (const o of objects) {
      for (const parent of Array.isArray(o.parents) ? o.parents : []) {
        const a = positions.get(parent),
          b = positions.get(o.id);
        if (!a || !b) continue;
        const path = document.createElementNS(svg.namespaceURI, "path");
        path.setAttribute(
          "d",
          `M ${a.x * 10 + 69} ${a.y * 2.9} C ${(a.x + b.x) * 5} ${a.y * 2.9}, ${(a.x + b.x) * 5} ${b.y * 2.9}, ${b.x * 10 - 69} ${b.y * 2.9}`,
        );
        path.dataset.parent = parent;
        path.dataset.child = o.id;
        svg.append(path);
        if (objects.length <= 12) {
          const edge = button("parent", () => inspectEdge(parent, o.id));
          edge.className = "edge-label";
          edge.style.left = (a.x + b.x) / 2 + "%";
          edge.style.top = (a.y + b.y) / 2 + "%";
          edge.setAttribute(
            "aria-label",
            "Inspect parent relationship " +
              (objects.find((x) => x.id === parent)?.label ?? "") +
              " to " +
              o.label,
          );
          canvas.append(edge);
        }
      }
      const pos = positions.get(o.id),
        node = button("", () => selectObject(o.id));
      node.className = "branch-node";
      node.dataset.object = o.id;
      node.setAttribute("aria-pressed", "false");
      node.style.left = pos.x + "%";
      node.style.top = pos.y + "%";
      const status = text(
        "span",
        state.result
          ? o.coreValid
            ? "PHA fingerprint matches"
            : "Check failed / incomplete"
          : "Not checked",
        "node-state",
      );
      status.dataset.verdict = state.result
        ? o.coreValid
          ? "pass"
          : "fail"
        : "indeterminate";
      node.append(
        text("span", o.label, "node-label"),
        text("span", short(o.id), "node-id"),
        status,
      );
      if (
        filter &&
        !String(o.label + " " + o.id)
          .toLowerCase()
          .includes(filter)
      )
        node.style.opacity = ".38";
      canvas.append(node);
      const row = button("", () => selectObject(o.id));
      row.className = "object-row";
      row.dataset.object = o.id;
      row.setAttribute("aria-pressed", "false");
      row.append(text("span", o.label), text("span", short(o.id)));
      if (
        !filter ||
        String(o.label + " " + o.id)
          .toLowerCase()
          .includes(filter)
      )
        list.append(row);
    }
    if (objects.length > 24) {
      map.append(
        text(
          "p",
          "Large graph: use the complete list to inspect all branches.",
          "focus-message",
        ),
      );
      state.list = true;
    } else map.append(canvas);
  } else if (state.result?.stages.length) {
    map.replaceChildren();
    list.replaceChildren();
    const stages = state.result.stages,
      container = text("div", "", "stage-list");
    if (stages[0].round) {
      const row = text("div", "", "round-controls"),
        label = text("label", "Step 1 / " + stages.length);
      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = 0;
      slider.max = stages.length - 1;
      slider.value = 0;
      slider.setAttribute("aria-label", "Recurrence step");
      slider.addEventListener("input", () => {
        label.textContent =
          "Step " + (Number(slider.value) + 1) + " / " + stages.length;
        inspectStage(stages[Number(slider.value)]);
      });
      row.append(label, slider);
      container.append(
        row,
        button("Inspect first equation", () => inspectStage(stages[0])),
        text("p", "Steps describe recurrence order, not elapsed world time."),
      );
    } else
      for (const s of stages) {
        const b = button("", () => inspectStage(s));
        b.append(
          text("span", s.label),
          text("code", short(s.identity)),
          text("span", s.detail),
        );
        container.append(b);
      }
    map.append(container);
    $("map-summary").textContent = stages.length + " recorded stages / steps";
    $("graph-count").textContent = "No Rootprint ancestry supplied";
  } else if (state.files.length) {
    map.replaceChildren();
    const dl = text("dl", "", "field-grid");
    for (const f of state.files) {
      const el = text("div", "");
      el.append(
        text("dt", f.name),
        text("dd", f.bytes.byteLength.toLocaleString() + " bytes"),
      );
      dl.append(el);
    }
    map.append(dl);
    list.replaceChildren(
      text(
        "p",
        "No lineage structure was supplied for this input.",
        "empty-note",
      ),
    );
    $("graph-count").textContent = "No ancestry inferred";
    $("map-summary").textContent = "Input identity and findings";
  }
  if (!objects.length && !state.result?.stages.length && !state.files.length) {
    map.replaceChildren(
      text(
        "p",
        ["constant", "affine", "sfcs"].includes(state.mode)
          ? "Run the published demonstration to inspect its actual stages."
          : "Open an artifact or run the published example to inspect its structure.",
        "empty-note",
      ),
    );
    list.replaceChildren(text("p", "No objects loaded.", "empty-note"));
    $("map-summary").textContent = "No input structure supplied";
    $("graph-count").textContent = "No objects loaded";
  }
  map.hidden = state.list;
  list.hidden = !state.list;
  $("map-view").setAttribute("aria-pressed", String(!state.list));
  $("list-view").setAttribute("aria-pressed", String(state.list));
}
async function openFiles(fileList) {
  invalidate("Selected local files.");
  const revision = state.revision;
  try {
    const selected = [...fileList];
    if (!selected.length) return;
    state.files = [];
    state.preview = null;
    state.example = false;
    state.original = null;
    renderInputs();
    renderView();
    if (
      selected.length > LIMITS.files ||
      selected.some(
        (f) =>
          f.size > LIMITS.file ||
          (!/\.(phsp|phsm|phcp)$/i.test(f.name) && f.size > LIMITS.json),
      ) ||
      selected.reduce((n, f) => n + f.size, 0) > LIMITS.total
    )
      throw Error(
        "Select at most four files, each ≤ 20 MiB and together ≤ 40 MiB. JSON inputs are limited to 2 MiB.",
      );
    const files = await Promise.all(
      selected.map(async (f) => ({
        name: f.name,
        bytes: new Uint8Array(await f.arrayBuffer()),
      })),
    );
    if (revision !== state.revision) return;
    if (files.length === 1 && files[0].bytes.length <= LIMITS.json) {
      let value = null;
      try {
        value = parseInput(
          new TextDecoder("utf-8", { fatal: true }).decode(files[0].bytes),
        );
      } catch {
        // Reports may contain fractional timings. Inspect only their type here;
        // never import their assertions into the verifier or current result.
        try {
          const report = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(files[0].bytes),
          );
          if (report?.schema === "mfenx/labs-report/v1")
            value = { schema: report.schema };
        } catch {}
      }
      if (value?.schema === "mfenx/labs-session/v1") {
        await importPackage(value, revision);
        return;
      }
      if (value?.schema === "mfenx/labs-report/v1") {
        state.files = [];
        setOutcome(
          "incomplete",
          "A report does not perform fresh verification.",
          "Open the original inputs or a rerun package. This imported result was not accepted as current.",
        );
        return;
      }
      if (value?.schema === "power-house/pha/v1") state.mode = "pha";
      else if (value?.schema === "power-house/rootprint/v1")
        state.mode = "rootprint";
      else if (value?.schema === "power-house/sfcs-fractal/v1-draft")
        state.mode = "sfcs";
    }
    // Detect the core format even when companion files are selected together.
    // Ambiguous or additional cores remain required findings in the verifier.
    const schemas = new Set();
    for (const f of files) {
      if (f.bytes.length > LIMITS.json) continue;
      try {
        schemas.add(
          parseInput(new TextDecoder("utf-8", { fatal: true }).decode(f.bytes))
            ?.schema,
        );
      } catch {}
    }
    if (schemas.has("power-house/rootprint/v1")) state.mode = "rootprint";
    else if (schemas.has("power-house/pha/v1")) state.mode = "pha";
    else if (schemas.has("power-house/sfcs-fractal/v1-draft"))
      state.mode = "sfcs";
    if (files.some((f) => f.name.toLowerCase().endsWith(".phsp")))
      state.mode = "sparse";
    if (files.some((f) => /\.(phsm|phcp)$/i.test(f.name)))
      state.mode = "committed";
    state.files = files;
    state.example = false;
    state.original = null;
    selectMode(state.mode, { preserve: true });
    renderInputs();
    preview();
    setOutcome(
      "idle",
      "Local input acquired.",
      "Choose the required checks and run the selected profile.",
    );
  } catch (e) {
    if (revision === state.revision) {
      state.files = [];
      state.preview = null;
      renderInputs();
      setOutcome("incomplete", "Input was not loaded.", e.message);
      log(e.message);
    }
  } finally {
    $("artifact-input").value = "";
  }
}
async function mutate(kind) {
  if (!state.original) return;
  invalidate(
    kind === "core"
      ? "Changed a core field, retaining its commitment."
      : "Changed a semantic note, retaining its commitments.",
  );
  const files = structuredClone(state.original);
  const file = files[kind === "core" ? 0 : 1],
    value = parseInput(new TextDecoder().decode(file.bytes));
  let path;
  if (kind === "core") {
    const id = value.root_branch;
    value.branches[id].artifact.provenance.stage += " / altered copy";
    path = "branches." + id + ".artifact.provenance.stage";
  } else {
    const id = Object.keys(value.nodes)[0];
    value.nodes[id].rounds[0].note += " / altered copy";
    path = "nodes." + id + ".rounds[0].note";
  }
  file.bytes = encode(value);
  state.files = files;
  state.example = true;
  $("mutation-detail").textContent =
    "Changed " +
    path +
    ". Original commitments were retained. Run checks to localize the mismatch.";
  renderInputs();
  preview();
  run();
}
function rebuild() {
  if (!state.example) return;
  const file = state.files.find((f) => {
    try {
      return (
        parseInput(new TextDecoder().decode(f.bytes)).schema ===
        "power-house/rootprint/v1"
      );
    } catch {
      return false;
    }
  });
  if (!file) return;
  invalidate(
    "Rebuilding the changed core; the original expected identity stays pinned.",
  );
  const revision = state.revision,
    id = ++state.serial,
    worker = new Worker(new URL("./worker.mjs", import.meta.url), {
      type: "module",
    });
  state.worker = worker;
  $("cancel-run").disabled = false;
  setOutcome(
    "running",
    "Recomputing core commitments.",
    "This construction does not authorize the changed object as the original.",
  );
  state.timer = setTimeout(() => {
    stopWork();
    setOutcome(
      "incomplete",
      "Rebuild deadline reached.",
      "No verification result was accepted.",
    );
  }, 15000);
  worker.onmessage = ({ data }) => {
    if (
      data.id !== id ||
      data.revision !== state.revision ||
      state.worker !== worker
    )
      return;
    if (data.type === "rebuilt") {
      stopWork();
      file.bytes = encode(data.graph);
      $("mutation-detail").textContent =
        "Recomputed core commitments and branch identifiers. Changed core content produces a different identity; unchanged core content retains its identity. The original expectation and meaning sidecar remain unchanged.";
      renderInputs();
      preview();
      run();
    } else if (data.type === "error") {
      stopWork();
      setOutcome("incomplete", "Rebuild failed.", data.message);
    }
  };
  worker.postMessage({
    id,
    revision,
    operation: "rebuild",
    request: { graph: parseInput(new TextDecoder().decode(file.bytes)) },
  });
}
function report() {
  const r = state.result;
  return {
    schema: "mfenx/labs-report/v1",
    verifier: r.verifier,
    profile: r.profile,
    input_revision: r.inputRevision,
    policy: r.policy,
    inputs: r.inputs,
    outcome: r.outcome,
    identity: r.identity,
    public_inputs: r.sfcsInputs,
    public_stage_identities: r.stages
      .filter((s) => s.identity)
      .map((s) => ({ stage: s.label, identity: s.identity })),
    checks: r.checks,
    boundaries: r.boundaries,
    completed_at: r.completedAt,
    duration_ms: r.durationMs,
    reproduction: {
      workspace: "https://mfenx.com/labs/",
      instructions:
        "Open the exact inputs identified above, select the same profile and policy, then run fresh checks. A report or screenshot does not verify itself.",
    },
  };
}
function download(name, value) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2) + "\n"], {
      type: "application/json",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function base64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 32768)
    out += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(out);
}
async function exportPackage() {
  if (!state.result) return;
  const p = {
    schema: "mfenx/labs-session/v1",
    mode: state.mode,
    policy: policy(),
    sfcsInputs: state.result.sfcsInputs,
    verifier_id: VERIFIER_BUILD.id,
    files: await Promise.all(
      state.files.map(async (f) => ({
        name: f.name,
        bytes: f.bytes.length,
        sha256: "sha256:" + (await sha256Hex(f.bytes)),
        base64: f.bytes.length <= 131072 ? base64(f.bytes) : null,
      })),
    ),
  };
  download("mfenx-labs-rerun.json", p);
  if (p.files.some((f) => f.base64 === null))
    message(
      "The package records large-file digests. Reselect the original binary files when reopening it.",
    );
  log("Exported a local rerun package containing input bytes.");
}
async function importPackage(p, revision) {
  if (
    !Array.isArray(p.files) ||
    p.files.length > LIMITS.files ||
    !Object.hasOwn(modes, p.mode)
  )
    throw Error("Unsupported rerun package.");
  const files = [];
  let total = 0,
    missing = 0;
  for (const f of p.files) {
    if (f.base64 === null) {
      if (
        typeof f.name !== "string" ||
        f.name.length > 256 ||
        !Number.isSafeInteger(f.bytes) ||
        f.bytes < 0 ||
        f.bytes > LIMITS.file ||
        !/^sha256:[0-9a-f]{64}$/.test(f.sha256)
      )
        throw Error("Invalid external input reference.");
      missing++;
      continue;
    }
    if (
      typeof f.name !== "string" ||
      f.name.length > 256 ||
      typeof f.base64 !== "string" ||
      f.base64.length > Math.ceil(LIMITS.file / 3) * 4 ||
      !Number.isSafeInteger(f.bytes) ||
      f.bytes < 0 ||
      f.bytes > LIMITS.file
    )
      throw Error("Rerun input exceeds limits.");
    const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
    total += bytes.length;
    if (
      total > LIMITS.total ||
      bytes.length !== f.bytes ||
      "sha256:" + (await sha256Hex(bytes)) !== f.sha256
    )
      throw Error("Rerun input digest or length mismatch.");
    files.push({ name: f.name, bytes });
  }
  if (revision !== state.revision) return;
  state.files = files;
  state.mode = p.mode;
  if (p.sfcsInputs) $("sfcs-inputs").value = JSON.stringify(p.sfcsInputs);
  state.example = false;
  selectMode(p.mode, { preserve: true });
  $("require-meaning").checked = p.policy?.requireMeaning === true;
  $("require-receipt").checked = p.policy?.requireReceipt === true;
  $("expected-identity").value =
    typeof p.policy?.expectedIdentity === "string"
      ? p.policy.expectedIdentity
      : "";
  renderInputs();
  preview();
  setOutcome(
    "idle",
    missing
      ? "Reselect " + missing + " original binary files; fresh checks required."
      : "Rerun inputs loaded; fresh checks required.",
    p.verifier_id === VERIFIER_BUILD.id
      ? "The recorded verifier build matches this workspace."
      : "The package names a different verifier build. Inspect before rerunning.",
  );
}
async function observe() {
  const raw = $("observation-input").value;
  if (!raw.trim()) {
    $("observation-result").textContent = "Enter an input first.";
    return;
  }
  if (new TextEncoder().encode(raw).length > 131072) {
    $("observation-result").textContent = "Observation exceeds 128 KiB.";
    return;
  }
  const revision = state.observationRevision;
  const { normalized: value, kind } = classifyPortalInput(raw);
  const digest = "sha256:" + (await sha256Hex(new TextEncoder().encode(value)));
  const payload = {
    schema: "mfenx/rootid-local-verification/v1",
    kind,
    value_digest: digest,
    value_length: new TextEncoder().encode(value).length,
    verifier: "browser-local",
    semantic_layer_affects_core: false,
  };
  const identity = await domainSeparatedHash("MFENX-ROOTID-LOCAL-v1", payload);
  if (revision !== state.observationRevision) return;
  $("observation-result").replaceChildren(
    text(
      "span",
      "Observation recorded locally. No truth or publisher check performed.",
    ),
    text("pre", identity),
    text("p", "Kind: " + kind),
    text("p", "Normalized input: " + value),
    text("p", "Normalized input digest: " + digest),
  );
  log("Created a local input observation; it does not alter artifact results.");
}
$("instruments").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]");
  if (b) selectMode(b.dataset.mode);
});
$("open-artifact").addEventListener("click", () => $("artifact-input").click());
$("artifact-input").addEventListener("change", (e) =>
  openFiles(e.target.files),
);
$("run-example").addEventListener("click", runExample);
$("verify-button").addEventListener("click", run);
$("cancel-run").addEventListener("click", () => {
  invalidate("Cancelled pending work.");
  setOutcome(
    "cancelled",
    "The run was cancelled.",
    "No previous or partial pass applies to this input.",
  );
  preview();
});
for (const id of ["require-meaning", "require-receipt"])
  $(id).addEventListener("change", () => {
    invalidate("Changed the selected verification requirements.");
    preview();
  });
$("sfcs-inputs").addEventListener("input", () => {
  invalidate("Changed public SFCS input values.");
  preview();
});
$("expected-identity").addEventListener("input", () => {
  invalidate("Changed the independently supplied expected identity.");
  preview();
});
$("clear-workspace").addEventListener("click", () => {
  invalidate("Cleared retained artifact state.");
  state.files = [];
  state.preview = null;
  state.original = null;
  state.example = false;
  $("expected-identity").value = "";
  $("observation-input").value = "";
  state.observationRevision++;
  $("observation-result").replaceChildren();
  $("selected-input").replaceChildren(text("span", "No input loaded."));
  $("identity-map").replaceChildren(
    text(
      "p",
      "No artifact retained. Open an input or run the example.",
      "empty-note",
    ),
  );
  $("object-list").replaceChildren();
  $("graph-count").textContent = "No branches loaded";
  $("map-summary").textContent = "No recorded ancestry";
  renderInputs();
  resetInspector();
});
$("map-view").addEventListener("click", () => {
  state.list = false;
  renderView();
});
$("list-view").addEventListener("click", () => {
  state.list = true;
  renderView();
});
$("find-object").addEventListener("input", renderView);
$("mutate-core").addEventListener("click", () => mutate("core"));
$("mutate-meaning").addEventListener("click", () => mutate("meaning"));
$("rebuild-core").addEventListener("click", rebuild);
$("restore-example").addEventListener("click", () => {
  if (!state.original) return;
  invalidate("Restored the original published fixture bytes.");
  state.files = structuredClone(state.original);
  $("expected-identity").value = EXAMPLE_ROOT;
  $("mutation-detail").textContent =
    "The published original bytes and identity expectation are restored.";
  renderInputs();
  preview();
  run();
});
$("export-report").addEventListener("click", () => {
  if (state.result) download("mfenx-labs-report.json", report());
});
$("export-package").addEventListener("click", exportPackage);
$("share-view").addEventListener("click", async () => {
  const url = new URL("/labs/", location.origin);
  url.searchParams.set("mode", state.mode);
  try {
    await navigator.clipboard.writeText(url.href);
    message(
      "Instrument link copied. No artifact identifiers, contents or labels were included.",
    );
  } catch {
    message(
      "Clipboard unavailable. Instrument path: " + url.pathname + url.search,
    );
  }
});
$("observation-open").addEventListener("click", () =>
  $("observation-dialog").showModal(),
);
$("record-observation").addEventListener("click", observe);
$("observation-input").addEventListener("input", () => {
  state.observationRevision++;
  $("observation-result").replaceChildren();
});

// Keep already-cached workspace documents functional during the entry migration.
if (!document.getElementById("context-loading")) {
  $("world-open").addEventListener("click", () => {
    if (!$("world-content").children.length) {
      const frame = document.createElement("iframe");
      frame.src = "/labs/map/";
      frame.title = "MFENX Geographic Context";
      frame.referrerPolicy = "no-referrer";
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-downloads allow-popups allow-popups-to-escape-sandbox");
      $("world-content").append(frame);
    }
    $("world-dialog").showModal();
  });
}
for (const dialog of document.querySelectorAll("dialog"))
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) {
      const b = dialog.getBoundingClientRect();
      if (
        e.clientX < b.left ||
        e.clientX > b.right ||
        e.clientY < b.top ||
        e.clientY > b.bottom
      )
        dialog.close();
    }
  });
$("research-workspace").addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types.includes("Files")) {
    e.preventDefault();
    $("research-workspace").classList.add("file-drop");
  }
});
$("research-workspace").addEventListener("dragleave", () => {
  $("research-workspace").classList.remove("file-drop");
});
$("research-workspace").addEventListener("drop", (e) => {
  e.preventDefault();
  $("research-workspace").classList.remove("file-drop");
  if (e.dataTransfer?.files.length) openFiles(e.dataTransfer.files);
});
window.addEventListener("beforeunload", stopWork);
const url = new URL(location.href),
  initial =
    url.searchParams.get("mode") ??
    (location.hash.includes("sfcs") ? "sfcs" : "rootprint");
if (Object.hasOwn(modes, initial) && initial !== "rootprint")
  selectMode(initial);
if (url.searchParams.has("verify")) {
  $("observation-input").value = (url.searchParams.get("verify") ?? "").slice(
    0,
    131072,
  );
  history.replaceState(null, "", "/labs/?mode=" + state.mode);
  $("observation-dialog").showModal();
}
$("build-identity").textContent =
  VERIFIER_BUILD.implementation +
  " · " +
  VERIFIER_BUILD.protocol_compatibility +
  " · build " +
  VERIFIER_BUILD.id;
document.body.dataset.workspaceReady = "true";
log("Workspace ready. No artifact verification has run automatically.");
