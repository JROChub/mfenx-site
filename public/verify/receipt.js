/* MFENX Release Receipt v1 and v2. No network, storage or telemetry.
 * The only import is the local ML-DSA-87 verifier used by receipt v2. */
// ML-DSA-87 is loaded on first Receipt v2 use, so Receipt v1 verification has no extra module.
let mlDsaModule;
async function verifyMlDsa87(...args) {
  mlDsaModule ??= import("./ml-dsa-87.js");
  return (await mlDsaModule).verifyMlDsa87(...args);
}
const SCHEMA = "mfenx/release-receipt/v1";
const ALGORITHM = "ecdsa-p256-sha256-p1363";
const ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const METRICS = ["samples", "source_correct", "candidate_correct", "decision_changes", "candidate_p95_latency_ns"];
const SCHEMA_V2 = "mfenx/release-receipt/v2";
const ALGORITHM_HYBRID = "ecdsa-p256-sha256-p1363+ml-dsa-87";
const ALGORITHM_ML_DSA_87 = "ml-dsa-87";
export const SIGNATURE_ALGORITHMS = Object.freeze([ALGORITHM, ALGORITHM_HYBRID, ALGORITHM_ML_DSA_87]);
const V2_STRING_LIMIT = 8192;
const WIDE = {sha384: ["SHA-384", 96], sha512: ["SHA-512", 128]};
const HYBRID_KEY_MAGIC = "MFENX-HYBRID-TRUST-KEY-V2\0";
const ML_DSA_CONTEXT = "mfenx:release-receipt:v2";
const ML_DSA_87_PUBLIC = 2592, ML_DSA_87_SIGNATURE = 4627;
// SubjectPublicKeyInfo header of an ML-DSA-87 key: id-ml-dsa-87 (2.16.840.1.101.3.4.3.19), no parameters.
const ML_DSA_87_SPKI = [0x30, 0x82, 0x0a, 0x32, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x13, 0x03, 0x82, 0x0a, 0x21, 0x00];
const ENVIRONMENT_PROFILES = ["tdx-efi-ram-cpu/v1", "tdx-efi-ram-nvidia/v1"];
const MEASUREMENTS = {mr_td: 96, mr_config_id: 96, xfam: 16, rtmr_0: 96, rtmr_1: 96, rtmr_2: 96, rtmr_3: 96};
const encoder = new TextEncoder();
export class ReceiptError extends Error {}
// Produced only after the issuer signature and the signed statement validate.
export class ReceiptBindingError extends ReceiptError {
  constructor(message, checks, differences) {
    super(message);
    this.checks = checks;
    this.differences = differences;
  }
}
const fail = (message) => { throw new ReceiptError(message); };
const ascii = (s) => typeof s === "string" && /^[\x00-\x7f]*$/.test(s);
function keys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join("\0") !== [...expected].sort().join("\0")) fail(`Unsupported ${label} fields`);
}
function inspect(value, depth = 0, limit = 4096) {
  if (depth > 16) fail("Receipt nesting exceeds limit");
  if (value === null || typeof value === "boolean" || Number.isSafeInteger(value)) return;
  if (ascii(value) && value.length <= limit) return;
  if (Array.isArray(value) && value.length <= 64) { value.forEach((v) => inspect(v, depth + 1, limit)); return; }
  if (value && typeof value === "object" && Object.keys(value).length <= 64) {
    for (const [key, child] of Object.entries(value)) {
      if (!ascii(key) || key.length > 128) fail("Unsupported object key");
      inspect(child, depth + 1, limit);
    }
    return;
  }
  fail("Receipt supports bounded ASCII and safe integers only");
}
function encodeCanonical(value, limit) {
  inspect(value, 0, limit);
  if (Array.isArray(value)) return `[${value.map((v) => encodeCanonical(v, limit)).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${encodeCanonical(k, limit)}:${encodeCanonical(value[k], limit)}`).join(",")}}`;
  return JSON.stringify(value).replace(/\x7f/g, "\\u007f");
}
/** Canonical JSON. Pass {wholeV2Receipt: true} only to re-encode a complete v2 receipt, whose signature strings exceed 4096 characters. */
export function canonical(value, options) {
  return encodeCanonical(value, options && options.wholeV2Receipt === true ? V2_STRING_LIMIT : 4096);
}
export function parseReceipt(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 65536 || bytes.some((v) => v > 127)) fail("Receipt must contain 1–65536 ASCII bytes");
  const text = new TextDecoder().decode(bytes); let at = 0;
  const ws = () => { while (/[\x20\t\r\n]/.test(text[at] || "")) at++; };
  function string() {
    const start = at++;
    while (at < text.length) {
      const c = text[at++];
      if (c === '"') { try { return JSON.parse(text.slice(start, at)); } catch { fail("Invalid JSON string"); } }
      if (c === "\\") at++;
    }
    fail("Unterminated JSON string");
  }
  function read(depth = 0) {
    if (depth > 16) fail("Receipt nesting exceeds limit");
    ws(); const c = text[at];
    if (c === '"') return string();
    if (c === "{") {
      at++; ws(); const result = Object.create(null), seen = new Set();
      if (text[at] === "}") { at++; return result; }
      while (true) {
        ws(); if (text[at] !== '"') fail("Invalid object key"); const key = string();
        if (seen.has(key) || seen.size >= 64) fail("Duplicate or excessive JSON keys"); seen.add(key);
        ws(); if (text[at++] !== ":") fail("Missing colon"); result[key] = read(depth + 1); ws();
        const next = text[at++]; if (next === "}") return result; if (next !== ",") fail("Invalid JSON object");
      }
    }
    if (c === "[") {
      at++; ws(); const result = []; if (text[at] === "]") { at++; return result; }
      while (true) {
        if (result.length >= 64) fail("Excessive array items"); result.push(read(depth + 1)); ws();
        const next = text[at++]; if (next === "]") return result; if (next !== ",") fail("Invalid JSON array");
      }
    }
    for (const [word, value] of [["null", null], ["true", true], ["false", false]]) {
      if (text.slice(at, at + word.length) === word) { at += word.length; return value; }
    }
    const match = text.slice(at).match(/^-?(?:0|[1-9][0-9]*)/);
    if (!match) fail("Invalid JSON value"); at += match[0].length;
    if (/[.eE]/.test(text[at] || "")) fail("Non-integer JSON number");
    const value = Number(match[0]); if (!Number.isSafeInteger(value)) fail("Unsafe integer"); return value;
  }
  const value = read(); ws(); if (at !== text.length) fail("Trailing JSON input");
  // Only the signature object of a v2 receipt may hold strings longer than 4096 characters.
  if (value && typeof value === "object" && !Array.isArray(value) && value.schema === SCHEMA_V2) {
    inspect(value, 0, V2_STRING_LIMIT);
    inspect(Object.fromEntries(Object.entries(value).filter(([name]) => name !== "signature")));
  } else inspect(value);
  return value;
}
function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(value) || value < min || value > max) fail("Integer outside permitted range"); }
function digest(value) { if (typeof value !== "string" || !DIGEST.test(value)) fail("Invalid SHA-256 digest"); }
function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) fail("Timestamp must be canonical UTC");
  const result = Date.parse(value);
  if (value.startsWith("0000-") || !Number.isFinite(result) || new Date(result).toISOString() !== value.replace("Z", ".000Z")) fail("Invalid timestamp");
  return result;
}
function wideDigest(value, name) {
  if (typeof value !== "string" || !new RegExp(`^${name}:[0-9a-f]{${WIDE[name][1]}}$`).test(value)) fail(`Invalid ${WIDE[name][0]} digest`);
}
function validateEnvironment(e) {
  keys(e, ["profile", "reference_sha256", "measurements", "minimum_tcb_evaluation_number"], "environment");
  if (!ENVIRONMENT_PROFILES.includes(e.profile)) fail("Unsupported environment profile");
  digest(e.reference_sha256); integer(e.minimum_tcb_evaluation_number, 1);
  keys(e.measurements, Object.keys(MEASUREMENTS), "environment measurement");
  for (const [name, size] of Object.entries(MEASUREMENTS)) {
    if (typeof e.measurements[name] !== "string" || !new RegExp(`^[0-9a-f]{${size}}$`).test(e.measurements[name])) fail("Noncanonical environment measurement");
  }
}
function validate(s, now, version = 1) {
  const fields = ["id", "issued_at", "expires_at", "profile", "artifact", "parent_sha256", "contract_sha256", "evaluation"];
  const bound = version === 2 && s && typeof s === "object" && !Array.isArray(s) && Object.hasOwn(s, "environment");
  keys(s, bound ? [...fields, "environment"] : fields, "statement");
  if (bound) validateEnvironment(s.environment);
  if (typeof s.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(s.id)) fail("Invalid release identifier");
  const issued = timestamp(s.issued_at), expires = timestamp(s.expires_at);
  if (!Number.isFinite(now) || issued > now || expires <= now || expires <= issued) fail("Receipt is not currently valid");
  keys(s.artifact, version === 2 ? ["format", "sha256", "bytes", ...Object.keys(WIDE)] : ["format", "sha256", "bytes"], "artifact");
  digest(s.artifact.sha256); integer(s.artifact.bytes, 1);
  if (version === 2) for (const name of Object.keys(WIDE)) wideDigest(s.artifact[name], name);
  const e = s.evaluation; keys(e, ["decision", "report_sha256", ...METRICS], "evaluation"); digest(e.report_sha256);
  if (s.profile === "onnx-finite-evaluation/v1") {
    if (s.artifact.format !== "onnx" || e.decision !== "PASS") fail("Inconsistent ONNX profile");
    digest(s.parent_sha256); digest(s.contract_sha256); integer(e.samples, 1);
    for (const key of ["source_correct", "candidate_correct", "decision_changes"]) integer(e[key], 0, e.samples);
    integer(e.candidate_p95_latency_ns, 1);
  } else if (s.profile === "safetensors-integrity/v1") {
    if (s.artifact.format !== "safetensors" || e.decision !== "NOT_EVALUATED" || s.parent_sha256 !== null || s.contract_sha256 !== null || METRICS.some((key) => e[key] !== null)) fail("Integrity receipt cannot assert behavioral admission");
  } else fail("Unsupported receipt profile");
}
export async function sha256(bytes) {
  return "sha256:" + [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((v) => v.toString(16).padStart(2, "0")).join("");
}
const hex = (buffer) => [...new Uint8Array(buffer)].map((v) => v.toString(16).padStart(2, "0")).join("");
async function wide(name, bytes) { return `${name}:${hex(await crypto.subtle.digest(WIDE[name][0], bytes))}`; }
const domain = (name, value, version = 1) => encoder.encode(`mfenx:release-receipt:v${version}:${name}\0${canonical(value)}`);
const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
function base64Bytes(value, length) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) fail("Invalid signature encoding");
  let binary; try { binary = atob(value); } catch { fail("Invalid signature encoding"); }
  if (binary.length !== length || btoa(binary) !== value) fail("Noncanonical signature encoding");
  return Uint8Array.from(binary, (v) => v.charCodeAt(0));
}
async function importP256(spki) {
  let key;
  try { key = await crypto.subtle.importKey("spki", spki, {name: "ECDSA", namedCurve: "P-256"}, true, ["verify"]); }
  catch { fail("Invalid P-256 SPKI trust key"); }
  if (!equal(new Uint8Array(await crypto.subtle.exportKey("spki", key)), spki)) fail("Noncanonical SPKI key");
  return key;
}
function lowS(signature) {
  const scalar = (bytes) => bytes.reduce((a, b) => (a << 8n) | BigInt(b), 0n);
  const r = scalar(signature.slice(0, 32)), s = scalar(signature.slice(32));
  if (r < 1n || r >= ORDER || s < 1n || s > ORDER / 2n) fail("Signature must be canonical low-S P-256");
}
function mlDsaPublic(spki) {
  if (spki.length !== ML_DSA_87_SPKI.length + ML_DSA_87_PUBLIC || ML_DSA_87_SPKI.some((v, i) => spki[i] !== v)) fail("Trust key must use ML-DSA-87");
  return spki.slice(ML_DSA_87_SPKI.length);
}
/** Decode canonical v2 trust-key bytes into {p256?: SPKI bytes, mlDsa: raw public key}. */
function trustKeyV2(bytes, algorithm) {
  if (algorithm === ALGORITHM_ML_DSA_87) return {mlDsa: mlDsaPublic(bytes)};
  const magic = encoder.encode(HYBRID_KEY_MAGIC);
  if (bytes.length < magic.length || magic.some((v, i) => bytes[i] !== v)) fail("Trust key is not a hybrid P-256 and ML-DSA-87 key");
  const parts = []; let offset = magic.length;
  for (let i = 0; i < 2; i++) {
    if (offset + 2 > bytes.length) fail("Noncanonical hybrid trust key");
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (!length || offset + 2 + length > bytes.length) fail("Noncanonical hybrid trust key");
    parts.push(bytes.slice(offset + 2, offset + 2 + length)); offset += 2 + length;
  }
  if (offset !== bytes.length) fail("Noncanonical hybrid trust key");
  return {p256: parts[0], mlDsa: mlDsaPublic(parts[1])};
}
async function authenticateV2(receipt, trustedKey, now, allowed) {
  keys(receipt, ["schema", "issuer", "statement", "root_id", "signature"], "receipt");
  validate(receipt.statement, now, 2);
  const statement = receipt.statement;
  const issuer = receipt.issuer;
  keys(issuer, ["name", "key_id", "key_sha384", "algorithm"], "issuer");
  const algorithm = issuer.algorithm;
  if (typeof issuer.name !== "string" || !/^[\x20-\x7e]{1,128}$/.test(issuer.name) || ![ALGORITHM_HYBRID, ALGORITHM_ML_DSA_87].includes(algorithm)) fail("Invalid issuer");
  if (allowed && !allowed.includes(algorithm)) fail("Receipt signature algorithm is not permitted by policy");
  if (await sha256(trustedKey) !== issuer.key_id || await wide("sha384", trustedKey) !== issuer.key_sha384) fail("Issuer is not the independently selected trusted key");
  const trust = trustKeyV2(trustedKey, algorithm);
  const classicalKey = trust.p256 ? await importP256(trust.p256) : null;
  if (receipt.root_id !== await wide("sha384", domain("root", statement, 2))) fail("Receipt root mismatch");
  const sig = receipt.signature;
  keys(sig, algorithm === ALGORITHM_HYBRID ? ["algorithm", "ml_dsa_87_base64", "ecdsa_p256_base64"] : ["algorithm", "ml_dsa_87_base64"], "signature");
  if (sig.algorithm !== algorithm) fail("Unsupported signature");
  const postQuantum = base64Bytes(sig.ml_dsa_87_base64, ML_DSA_87_SIGNATURE);
  const classical = classicalKey ? base64Bytes(sig.ecdsa_p256_base64, 64) : null;
  const body = Object.fromEntries(Object.entries(receipt).filter(([name]) => name !== "signature"));
  const message = domain("signature", body, 2);
  // Every signature of the profile must verify; neither half of a hybrid is optional.
  if (!(await verifyMlDsa87(trust.mlDsa, message, postQuantum, encoder.encode(ML_DSA_CONTEXT)))) fail("Invalid receipt signature");
  if (classical) {
    lowS(classical);
    if (!await crypto.subtle.verify({name: "ECDSA", hash: "SHA-256"}, classicalKey, classical, message)) fail("Invalid receipt signature");
  }
  return algorithm;
}
async function authenticateV1(receipt, trustedKey, now) {
  keys(receipt, ["schema", "issuer", "statement", "root_id", "signature"], "receipt");
  if (receipt.schema !== SCHEMA) fail("Unsupported receipt schema");
  validate(receipt.statement, now);
  keys(receipt.issuer, ["name", "key_id", "algorithm"], "issuer");
  if (typeof receipt.issuer.name !== "string" || !/^[\x20-\x7e]{1,128}$/.test(receipt.issuer.name) || receipt.issuer.algorithm !== ALGORITHM) fail("Invalid issuer");
  if (await sha256(trustedKey) !== receipt.issuer.key_id) fail("Issuer is not the independently selected trusted key");
  const key = await importP256(trustedKey);
  if (receipt.root_id !== await sha256(domain("root", receipt.statement))) fail("Receipt root mismatch");
  const sig = receipt.signature; keys(sig, ["algorithm", "value_base64"], "signature");
  if (sig.algorithm !== ALGORITHM || typeof sig.value_base64 !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(sig.value_base64)) fail("Invalid signature encoding");
  const signature = base64Bytes(sig.value_base64, 64);
  lowS(signature);
  const body = Object.fromEntries(Object.entries(receipt).filter(([name]) => name !== "signature"));
  if (!await crypto.subtle.verify({name: "ECDSA", hash: "SHA-256"}, key, signature, domain("signature", body))) fail("Invalid receipt signature");
  return ALGORITHM;
}
/**
 * Verify a v1 or v2 receipt against an independently selected trust key.
 * Options: artifactBytes, expectedContractDigest, now, allowedAlgorithms (array of
 * SIGNATURE_ALGORITHMS) and expectedEnvironmentDigest (receipt v2 only).
 */
export async function verifyReceipt(receiptBytes, trustedKeyBytes, options = {}) {
  const receipt = parseReceipt(receiptBytes);
  // Bind caller-controlled buffers and policy to this invocation before any
  // asynchronous digest/import can yield. Later mutation must not change the
  // key that was pinned, the artifact that was supplied, or the expected policy.
  const now = options.now ?? Date.now();
  const expectedContractDigest = options.expectedContractDigest;
  const artifactBytes = options.artifactBytes;
  const expectedEnvironmentDigest = options.expectedEnvironmentDigest;
  if (expectedEnvironmentDigest !== undefined) digest(expectedEnvironmentDigest);
  let allowed = null;
  if (options.allowedAlgorithms !== undefined) {
    if (!Array.isArray(options.allowedAlgorithms) || !options.allowedAlgorithms.length || options.allowedAlgorithms.some((name) => !SIGNATURE_ALGORITHMS.includes(name))) fail("Unsupported signature algorithm policy");
    allowed = [...options.allowedAlgorithms];
  }
  if (!(trustedKeyBytes instanceof Uint8Array) || !trustedKeyBytes.length || trustedKeyBytes.length > 4096) fail("Invalid SPKI trust key bytes");
  const shared = value => typeof SharedArrayBuffer !== "undefined" && value.buffer instanceof SharedArrayBuffer;
  if (shared(trustedKeyBytes)) fail("Shared trust-key buffers are unsupported");
  const trustedKey = new Uint8Array(trustedKeyBytes);
  const v2 = !!receipt && typeof receipt === "object" && !Array.isArray(receipt) && receipt.schema === SCHEMA_V2;
  if (!v2 && allowed && !allowed.includes(ALGORITHM)) fail("Receipt signature algorithm is not permitted by policy");
  if (artifactBytes !== undefined && !(artifactBytes instanceof Uint8Array)) fail("Artifact does not match receipt");
  if (artifactBytes !== undefined && shared(artifactBytes)) fail("Shared artifact buffers are unsupported");
  const suppliedLength = artifactBytes?.length;
  const declared = receipt && receipt.statement && receipt.statement.artifact ? receipt.statement.artifact.bytes : undefined;
  const model = suppliedLength !== undefined && suppliedLength === declared ? new Uint8Array(artifactBytes) : undefined;
  const algorithm = v2 ? await authenticateV2(receipt, trustedKey, now, allowed) : await authenticateV1(receipt, trustedKey, now);
  const statement = receipt.statement;
  const environment = v2 && Object.hasOwn(statement, "environment") ? statement.environment : null;
  const checks = {
    artifactStatus: "NOT_CHECKED",
    contractStatus: statement.contract_sha256 ? "NOT_CHECKED" : "NOT_APPLICABLE",
    behavioralStatus: statement.profile === "onnx-finite-evaluation/v1" ? "ISSUER_ATTESTED_FINITE_EVALUATION" : "NOT_EVALUATED",
    environmentStatus: environment ? "NOT_CHECKED" : "NOT_BOUND",
    replayStatus: "NOT_PERFORMED",
  };
  const differences = {};
  const messages = [];
  if (suppliedLength !== undefined) {
    if (suppliedLength !== statement.artifact.bytes) {
      differences.modelLength = { signed: statement.artifact.bytes, supplied: suppliedLength };
    } else {
      const supplied = await sha256(model);
      if (supplied !== statement.artifact.sha256) differences.modelDigest = { signed: statement.artifact.sha256, supplied };
      else if (v2) for (const name of Object.keys(WIDE)) {
        const wider = await wide(name, model);
        if (wider !== statement.artifact[name]) { differences.modelDigest = { signed: statement.artifact[name], supplied: wider }; break; }
      }
    }
    checks.artifactStatus = differences.modelLength || differences.modelDigest ? "MISMATCH" : "MATCH";
    if (checks.artifactStatus === "MISMATCH") messages.push("Artifact does not match receipt");
  }
  if (expectedContractDigest !== undefined) {
    if (typeof expectedContractDigest !== "string" || !DIGEST.test(expectedContractDigest)) {
      checks.contractStatus = "INVALID_INPUT";
      messages.push("Invalid SHA-256 digest");
    } else if (statement.contract_sha256 !== expectedContractDigest) {
      checks.contractStatus = "MISMATCH";
      differences.contractDigest = { signed: statement.contract_sha256, approved: expectedContractDigest };
      messages.push("Contract does not match independently expected policy");
    } else {
      checks.contractStatus = "MATCH";
    }
  }
  if (expectedEnvironmentDigest !== undefined) {
    if (!environment || environment.reference_sha256 !== expectedEnvironmentDigest) {
      checks.environmentStatus = "MISMATCH";
      differences.environmentDigest = { signed: environment ? environment.reference_sha256 : null, approved: expectedEnvironmentDigest };
      messages.push("Receipt does not bind the independently approved measured environment");
    } else {
      checks.environmentStatus = "MATCH";
    }
  }
  if (messages.length) throw new ReceiptBindingError(messages.join(". "), checks, differences);
  return {status: "ATTESTATION_VERIFIED", ...checks, signatureAlgorithm: algorithm, receipt};
}
