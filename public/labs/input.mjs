// Resource limits belong to this browser profile, not to generic PHA identity.
export const LIMITS = Object.freeze({
  json: 2 * 1024 ** 2,
  file: 20 * 1024 ** 2,
  total: 40 * 1024 ** 2,
  files: 4,
  depth: 64,
  members: 50000,
  branches: 256,
});
export function parseInput(raw) {
  if (
    typeof raw !== "string" ||
    new TextEncoder().encode(raw).length > LIMITS.json
  )
    throw Error("JSON exceeds the 2 MiB browser limit.");
  let i = 0,
    members = 0;
  const ws = () => {
    while (/\s/.test(raw[i] ?? "") && i < raw.length) {
      if (!" \t\r\n".includes(raw[i])) throw Error("Invalid JSON whitespace.");
      i++;
    }
  };
  function string() {
    const start = i++;
    while (i < raw.length) {
      const c = raw[i++];
      if (c === '"') return JSON.parse(raw.slice(start, i));
      if (c === "\\") {
        i++;
      } else if (c.charCodeAt(0) < 32) throw Error("Invalid JSON string.");
    }
    throw Error("Unterminated JSON string.");
  }
  function value(depth) {
    if (depth > LIMITS.depth || ++members > LIMITS.members)
      throw Error("JSON depth or member limit exceeded.");
    ws();
    let c = raw[i];
    if (c === '"') return string();
    if (c === "{" || c === "[") {
      i++;
      const array = c === "[",
        out = array ? [] : {},
        keys = new Set();
      ws();
      if (raw[i] === (array ? "]" : "}")) {
        i++;
        return out;
      }
      while (i < raw.length) {
        ws();
        let key;
        if (!array) {
          if (raw[i] !== '"') throw Error("Object key required.");
          key = string();
          if (keys.has(key)) throw Error("Duplicate JSON key: " + key);
          keys.add(key);
          ws();
          if (raw[i++] !== ":") throw Error("JSON colon required.");
        }
        const item = value(depth + 1);
        if (array) out.push(item);
        else
          Object.defineProperty(out, key, {
            value: item,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        ws();
        c = raw[i++];
        if (c === (array ? "]" : "}")) return out;
        if (c !== ",") throw Error("JSON comma required.");
      }
      throw Error("Unterminated JSON object.");
    }
    for (const [word, result] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ])
      if (raw.startsWith(word, i)) {
        i += word.length;
        return result;
      }
    const m = raw.slice(i).match(/^-?(?:0|[1-9][0-9]*)/);
    if (m) {
      i += m[0].length;
      const n = Number(m[0]);
      if (!Number.isSafeInteger(n) || Object.is(n, -0))
        throw Error("Only safe integer JSON numbers are supported.");
      return n;
    }
    throw Error("Invalid JSON value.");
  }
  const result = value(0);
  ws();
  if (i !== raw.length) throw Error("Unexpected trailing JSON data.");
  return result;
}
