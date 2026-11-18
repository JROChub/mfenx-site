import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {inspectPublication, inspectRewrite, median} from '../public/lightsout/engine-update.mjs';
const root = new URL('../public/lightsout/',import.meta.url);
const dir = new URL('evidence/engine-v0.1.9/',root);
const bytes = fs.readFileSync(new URL('record.json',dir));
const record = JSON.parse(bytes);
const files = Object.fromEntries(Object.keys(record.artifacts).map(name=>[name,JSON.parse(fs.readFileSync(new URL(name,dir)))]));
const sha = b=>crypto.createHash('sha256').update(b).digest('hex');
test('publisher signature, pinned record and closed attachment identities authenticate',()=>{
  assert.ok(fs.readFileSync(new URL('engine-update.mjs',root),'utf8').includes(`const RECORD_SHA256 = "${sha(bytes)}";`));
  for (const [name,entry] of Object.entries(record.artifacts)) {
    const b=fs.readFileSync(new URL(name,dir));assert.equal(b.length,entry.size_bytes);assert.equal(sha(b),entry.sha256);
  }
  const check=spawnSync('ssh-keygen',['-Y','verify','-f',new URL('evidence/v0.1.6/release-allowed-signers',root).pathname,'-I','mfenx-release','-n','mfenx-release','-s',new URL('record.json.sig',dir).pathname],{input:bytes});
  assert.equal(check.status,0,check.stderr.toString());
});
test('native samples, source relation and requested acceptance effects are consistent',()=>{
 const v=inspectPublication(record,files);assert.equal(v.checks.customer_cli.length,45);assert.equal(v.rewrite.original.macs/v.rewrite.optimized.macs,1024);
 assert.equal(median([3,1,2]),2);
});
for (const [label,mutate] of [
 ['changed input',f=>f['rewrite.json'].optimized.instructions[0].operation.name='other'],
 ['leaf order',f=>{const nodes=f['rewrite.json'].optimized.instructions;const n=nodes.find(v=>v.operation.op==='mat_mul');[n.operation.lhs,n.operation.rhs]=[n.operation.rhs,n.operation.lhs];}],
 ['wrong source',f=>f['source-program.json'].name='other'],
 ['cost mismatch',f=>f['rewrite.json'].optimized_macs++],
 ['missing sample',f=>f['chain.json'].after.pop()],
 ['duplicate sample',f=>f['chain.json'].after[1]=structuredClone(f['chain.json'].after[0])],
 ['changed output',f=>f['chain.json'].after[0].dense_output='0'.repeat(64)],
 ['wrong certificate',f=>f['original.image.json'].resource_certificate.certified_managed_peak_bytes++],
 ['changed transform',f=>f['ntt.json'].upgrade[0].output_digest='0'.repeat(64)],
 ['rejected CLI passed',f=>{const c=f['checks.json'].customer_cli.find(v=>v.expected==='rejection');c.exit_code=0;}],
 ['skipped GPU',f=>f['checks.json'].physical_gpu.ignored=1],
 ['missing required effect',f=>f['checks.json'].customer_cli=f['checks.json'].customer_cli.filter(v=>v.name!=='optimization-reject-source-substitution')],
]) test(`rejects ${label}`,()=>{const f=structuredClone(files);mutate(f);assert.throws(()=>inspectPublication(record,f));});
test('extra files and retired schema fail closed',()=>{
 for(const r of [{...record,schema:'retired'},{...record,artifacts:{...record.artifacts,'unexpected.json':{}}}]) assert.throws(()=>inspectPublication(r,files));
});
test('JSON property order does not change ordered-product equivalence',()=>{
 const r=structuredClone(files['rewrite.json']);r.optimized.instructions=r.optimized.instructions.map(v=>Object.fromEntries(Object.entries(v).reverse()));
 assert.equal(inspectRewrite(r).optimized.macs,2048);
});
