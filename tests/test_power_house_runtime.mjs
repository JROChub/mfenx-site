import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { VERIFIER_BUILD } from '../public/labs/build.mjs';

const reference = {
  'labs/protocols.mjs': '0e97c9c317e9c7f8ae96c275785efd82425de57583c514968850ad4a42c1e2c2',
  'ckodmk/pcm.js': '76d5b9f859e7d0e6a0c8ca5282374232c1b338c87547020bfa07334ba4ff38d9',
};
test('published browser verification modules match the retained release', () => {
  for (const [path, expected] of Object.entries(reference)) {
    const bytes = readFileSync(new URL('../public/' + path, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, path);
    assert.doesNotMatch(bytes.toString('utf8'), /["'](?:\.\.\/)*power-house-c\//);
  }
});
test('the active verifier closure contains only its declared release sources', () => {
  assert.equal(VERIFIER_BUILD.implementation, 'MFENX Labs browser verifier');
  assert.equal(VERIFIER_BUILD.protocol_compatibility, 'Power House v0.5.0 / v1 identities');
  assert.ok(VERIFIER_BUILD.files.length > 0);
  for (const entry of VERIFIER_BUILD.files) {
    assert.ok(!entry.path.startsWith('/power-house-c/'));
    const bytes = readFileSync(new URL('../public' + entry.path, import.meta.url));
    assert.equal(bytes.length, entry.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256);
  }
});
