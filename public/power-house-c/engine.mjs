// Power House v1 core operations execute in C/Wasm; SHA-256 uses Web Crypto.
import createEngine from './power_house.mjs';
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
let enginePromise;
let tail=Promise.resolve();
const operations=new Set(['json-parse','canonical','pha-fingerprint','pha-create','pha-verify',
  'rootprint-new','rootprint-append','rootprint-verify','rootprint-replay','identity-verify']);

async function execute(operation,input) {
  if (!operations.has(operation)) throw new Error('Unsupported C operation');
  const bytes=typeof input==='string'?encoder.encode(input):input;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength>16*1024*1024) throw new Error('C input limit exceeded');
  if (!enginePromise) enginePromise=createEngine();
  const engine=await enginePromise;
  const allocated=[];
  const allocate=(length)=>{
    const p=engine._malloc(Math.max(1,length));
    if (!p) throw new Error('C engine allocation failed');
    allocated.push(p);return p;
  };
  let returned=0;
  try {
    const data=allocate(bytes.length), output=allocate(4), length=allocate(4), error=allocate(256);
    engine.HEAPU8.set(bytes,data);
    const result=await engine.ccall('ph_process','number',
      ['string','number','number','number','number','number','number'],
      [operation,data,bytes.length,output,length,error,256],{async:true});
    returned=engine.HEAPU32[output>>>2];
    if (result) throw new Error(engine.UTF8ToString(error));
    const size=engine.HEAPU32[length>>>2];
    if (!returned || size>32*1024*1024) throw new Error('Invalid C result');
    return decoder.decode(engine.HEAPU8.subarray(returned,returned+size));
  } finally {
    if (returned) engine._ph_free(returned);
    for (const allocation of allocated) engine._free(allocation);
  }
}
export function processRaw(operation,input) {
  // Asyncify requires one suspended call per instance. Rejections do not poison
  // the queue; each request receives its own result or error.
  const next=tail.then(()=>execute(operation,input));
  tail=next.catch(()=>{});
  return next;
}
function guardNumbers(value,depth=0) {
  if (depth>64) throw new Error('Browser input nesting exceeds limit');
  if (typeof value==='number' && (!Number.isSafeInteger(value) || Object.is(value,-0)))
    throw new Error('Browser canonical data requires safe integers without negative zero');
  if (Array.isArray(value)) for (const child of value) guardNumbers(child,depth+1);
  else if (value && typeof value==='object') for (const child of Object.values(value)) guardNumbers(child,depth+1);
}
function guardArtifact(artifact) {
  guardNumbers(artifact?.provenance);
  guardNumbers(artifact?.embedded_proof?.proof);
  guardNumbers(artifact?.embedded_proof?.public_inputs);
}
export function processValue(operation,value) {
  // Check before JSON.stringify: it otherwise changes NaN and negative zero.
  // External proof attachment numbers are outside the PHA core projection.
  if (operation==='canonical') guardNumbers(value);
  else if (operation.startsWith('pha-')) guardArtifact(value);
  else if (operation.startsWith('rootprint-')) {
    if (value?.artifact) guardArtifact(value.artifact);
    const graph=operation==='rootprint-append'?value.graph:value;
    for (const branch of Object.values(graph?.branches || {})) {
      guardNumbers(branch?.sequence); guardArtifact(branch?.artifact);
    }
  } else if (operation==='identity-verify') {
    guardArtifact(value?.identity?.pha);
    for (const branch of Object.values(value?.rootprint?.branches || {})) {
      guardNumbers(branch?.sequence); guardArtifact(branch?.artifact);
    }
  }
  return processRaw(operation,JSON.stringify(value));
}
export const C_ENGINE_VERSION='0.1.0';
