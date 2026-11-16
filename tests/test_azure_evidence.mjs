import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash,createPublicKey,verify,webcrypto} from 'node:crypto';
globalThis.crypto??=webcrypto;
const root=new URL('../public/evidence/azure-confidential-cpu-20261116/',import.meta.url);
const bytes=p=>readFileSync(new URL(p,root)),json=p=>JSON.parse(bytes(p));
const hash=b=>createHash('sha256').update(b).digest('hex'),digest=b=>'sha256:'+hash(b);
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const {verifyReceipt}=await import('data:text/javascript;base64,'+readFileSync(new URL('../public/verify/receipt.js',import.meta.url)).toString('base64'));
const receipt=json('standard-release/release-receipt.json'),config=json('approved-configuration.json');

test('retained evidence has exact inventory coverage and SHA-256 matches',()=>{
 const listed=new Set();
 for(const line of bytes('SHA256SUMS').toString().trim().split('\n')){const m=line.match(/^([a-f0-9]{64})  (.+)$/);assert.ok(m);assert.ok(!m[2].includes('..'));assert.equal(hash(bytes(m[2])),m[1],m[2]);listed.add(m[2]);}
 const walk=(url,prefix='')=>readdirSync(url,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(new URL(e.name+'/',url),prefix+e.name+'/'):[prefix+e.name]);
 for(const name of walk(root))if(name!=='SHA256SUMS')assert.ok(listed.has(name),'unlisted '+name);
});
test('existing Receipt v1 authenticates new HSM release; mutation and wrong contract fail',async()=>{
 const key=bytes('standard-release/issuer-public.der'),model=bytes('standard-release/candidate.onnx');
 assert.equal(digest(key),'sha256:d0d43dec2f876e411b05580c428185de7435104ac43cf2b26066397f1497bf6c');
 assert.equal(hash(model),'efaf1bec54e8eea3d49f6ff5abef1482ca3f69775e5978772913032d75ad9ff9');
 const options={now:Date.parse('2026-11-16T04:38:03Z'),artifactBytes:model,expectedContractDigest:digest(bytes('standard-release/approved-contract.json'))};
 const result=await verifyReceipt(bytes('standard-release/release-receipt.json'),key,options);assert.equal(result.artifactStatus,'MATCH');assert.equal(result.replayStatus,'NOT_PERFORMED');
 const changed=Buffer.from(model);changed[changed.length-1]^=1;
 await assert.rejects(verifyReceipt(bytes('standard-release/release-receipt.json'),key,{...options,artifactBytes:changed}));
 await assert.rejects(verifyReceipt(bytes('standard-release/release-receipt.json'),key,{...options,expectedContractDigest:'sha256:'+'0'.repeat(64)}));
 assert.equal(digest(bytes('standard-release/evaluation-report.json')),receipt.statement.evaluation.report_sha256);assert.deepEqual(model,bytes('standard-release/source.onnx'));
});
for(const prefix of ['final-positive','final-recovery','final-authority-recovery'])test(prefix+': archived attestation authenticates measurement, results and signed lease',()=>{
 const record=json(prefix+'-result.json'),summary=json(prefix+'-verification.json'),token=record.attestation.token.split('.');assert.equal(token.length,3);
 const header=JSON.parse(Buffer.from(token[0],'base64url')),claims=JSON.parse(Buffer.from(token[1],'base64url'));assert.equal(header.alg,'RS256');assert.equal(claims.iss,'https://sharedeus.eus.attest.azure.net');
 const keys=json(prefix+'-jwks.json').keys.filter(k=>k.kid===header.kid);assert.equal(keys.length,1);
 // Live observation fetched keys from the fixed Microsoft issuer over HTTPS.
 const key=createPublicKey({key:keys[0],format:'jwk'});assert.equal(hash(key.export({type:'spki',format:'der'})),'97cda3af47e762fb8673d1664066082ad7a9e82120eb9523da1a39f6a84de3cc');const signed=Buffer.from(token[0]+'.'+token[1]),signature=Buffer.from(token[2],'base64url');
 assert.ok(verify('RSA-SHA256',signed,key,signature));const changed=Buffer.from(signed);changed[changed.length-1]^=1;assert.equal(verify('RSA-SHA256',changed,key,signature),false);
 assert.deepEqual(claims,json(prefix+'-claims.json'));assert.equal(hash(bytes('final-model-cce.rego')),'3b7edc19963ce5fde2ebee02e738af4408ae54df0a2aecb137f4287bf74d66fe');assert.equal(claims['x-ms-sevsnpvm-hostdata'],hash(bytes('final-model-cce.rego')));
 assert.equal(claims['x-ms-attestation-type'],'sevsnpvm');assert.equal(claims['x-ms-compliance-status'],'azure-compliant-uvm');assert.equal(claims['x-ms-sevsnpvm-is-debuggable'],false);assert.equal(claims['x-ms-sevsnpvm-migration-allowed'],false);assert.equal(claims['x-ms-sevsnpvm-vmpl'],0);
 assert.deepEqual(claims['x-ms-runtime'],{report_sha256:digest(canonical(record.report)),run_nonce:record.report.run_nonce});assert.ok(!('keys' in claims['x-ms-runtime']));
 const observed=Date.parse(summary.observed_at)/1000;assert.ok(observed-claims.iat>=0&&observed-claims.iat<120);assert.ok(claims.nbf<=observed&&observed<claims.exp);
 const report=record.report;assert.equal(report.evaluation_rows,1797);assert.equal(report.correct,1729);assert.equal(report.native_inference_calls,1797);assert.equal(report.post_expiry_native_calls,0);
 for(const field of ['key_release_completed','retained_model_loaded','corrupted_ciphertext_rejected','wrong_key_rejected','expired_session_terminated'])assert.equal(report[field],true);
 assert.equal(report.model_sha256,receipt.statement.artifact.sha256);assert.equal(report.descriptor_sha256,digest(bytes('model-image/descriptor.json')));assert.equal(report.predictions_sha256,'sha256:ee58c7092080db8416aacff67d034e2f7df082f86899317e71d8e9085daf81d8');
 const lease=json('activation-history/'+summary.retained_activation),pub=bytes('model-image/activation-public.der');assert.equal(digest(pub),config.activation_public_sha256);assert.equal(lease.body.authority_key_id,config.activation_authority_key_id);assert.equal(lease.body.deployment,config.deployment);
 assert.ok(verify('sha256',Buffer.concat([Buffer.from('mfenx:azure-activation:v1\0'),Buffer.from(canonical(lease.body))]),{key:createPublicKey({key:pub,format:'der',type:'spki'}),dsaEncoding:'ieee-p1363'},Buffer.from(lease.signature_base64,'base64')));
 assert.equal(report.policy_sha256,digest(canonical(lease.body.policy)));const template={...lease.body.policy};delete template.epoch;delete template.expires_at;assert.equal(digest(canonical(template)),config.policy_template_sha256);
 const expiry=Date.parse(lease.body.policy.expires_at)/1000;assert.ok(claims.iat>=expiry&&claims.iat-expiry<30);assert.equal(lease.body.policy.approved_releases[0].receipt_sha256,digest(bytes('standard-release/release-receipt.json')));
});
test('native denials and resource retirement are observed separately',()=>{
 for(const prefix of ['final-key-revoked','final-wrong-policy']){assert.match(bytes(prefix+'-model.log').toString(),/"activation": "DENIED".*"stage": "key-release"/);assert.match(bytes(prefix+'-skr.log').toString(),/403/);}
 assert.equal(json('final-key-revoked.json').attributes.enabled,false);assert.equal(json('final-key-reenabled.json').attributes.enabled,true);assert.equal(json('final-wrong-policy-key-enabled.json').attributes.enabled,true);
 assert.match(bytes('final-missing-recipient-error.log').toString(),/does not have a keys property/);
 for(const prefix of ['final-expired-activation','final-authority-unavailable']){assert.match(bytes(prefix+'-model.log').toString(),/"activation": "DENIED".*"stage": "activation"/);assert.doesNotMatch(bytes(prefix+'-skr.log').toString(),/POST \/key/);}
 const exec=json('final-unapproved-exec-verified.json');assert.equal(exec.policy_decision.decision,'deny');assert.deepEqual(exec.policy_decision.input.argList,['/usr/bin/id']);assert.equal(json('final-cleanup.json').group_exists,false);
});
