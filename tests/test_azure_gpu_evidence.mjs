import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash,createPublicKey,X509Certificate,verify,webcrypto} from 'node:crypto';
globalThis.crypto??=webcrypto;
const root=new URL('../public/evidence/azure-confidential-gpu-20261116/',import.meta.url);
const bytes=p=>readFileSync(new URL(p,root)),json=p=>JSON.parse(bytes(p));
const hash=b=>createHash('sha256').update(b).digest('hex'),digest=b=>'sha256:'+hash(b);
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const qualification=json('qualification.json');
test('GPU archive inventory and distributed SDK match retained digests',()=>{
 const listed=new Set();for(const line of bytes('SHA256SUMS').toString().trim().split('\n')){const m=line.match(/^([a-f0-9]{64})  (.+)$/);assert.ok(m);assert.ok(!m[2].includes('..'));assert.ok(!listed.has(m[2]));assert.equal(hash(bytes(m[2])),m[1]);listed.add(m[2]);}
 const walk=(url,prefix='')=>readdirSync(url,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(new URL(e.name+'/',url),prefix+e.name+'/'):[prefix+e.name]);for(const p of walk(root))if(p!=='SHA256SUMS')assert.ok(listed.has(p),p);
 const wheel=readFileSync(new URL('../public/gate/downloads/mfenx_gate-1.1.0rc5-py3-none-any.whl',import.meta.url));assert.equal(digest(wheel),json('build-identities.json').gate_wheel.sha256);assert.equal(wheel.length,42421);
});
const {verifyReceipt}=await import('data:text/javascript;base64,'+readFileSync(new URL('../public/verify/receipt.js',import.meta.url)).toString('base64'));
test('Receipt v1 authenticates approved GPU input; changed bytes and wrong contract fail',async()=>{
 const model=bytes('inputs/model.onnx'),key=bytes('inputs/issuer-public.der'),receipt=bytes('inputs/release-receipt.json');assert.equal(digest(model),qualification.model_sha256);assert.equal(model.length,10055);
 const options={now:Date.parse('2026-11-16T10:37:00Z'),artifactBytes:model,expectedContractDigest:digest(bytes('inputs/approved-contract.json'))};const result=await verifyReceipt(receipt,key,options);assert.equal(result.artifactStatus,'MATCH');assert.equal(result.replayStatus,'NOT_PERFORMED');
 const changed=Buffer.from(model);changed[10]^=1;await assert.rejects(verifyReceipt(receipt,key,{...options,artifactBytes:changed}));await assert.rejects(verifyReceipt(receipt,key,{...options,expectedContractDigest:'sha256:'+'0'.repeat(64)}));
});
for(const run of qualification.runs)test(run.id+': signed appraisal, approved boot and activation bind archived run',()=>{
 const prefix=run.id+'/',ref=json(prefix+'boot-reference.json'),claims=json(prefix+'appraisal-claims.json'),parts=json(prefix+'boot-observation.json').appraisal_token.split('.');assert.equal(parts.length,3);const header=JSON.parse(Buffer.from(parts[0],'base64url'));assert.equal(header.alg,'ES256');
 const cert=new X509Certificate(bytes('appraisal-authority.pem'));const signed=Buffer.from(parts[0]+'.'+parts[1]);const sig=Buffer.from(parts[2],'base64url');const opts={key:cert.publicKey,dsaEncoding:'ieee-p1363'};assert.ok(verify('sha256',signed,opts,sig));const altered=Buffer.from(signed);altered[0]^=1;assert.equal(verify('sha256',altered,opts,sig),false);assert.deepEqual(JSON.parse(Buffer.from(parts[1],'base64url')),claims);
 const evidence=claims.submods.cpu0['ear.veraison.annotated-evidence']['az-snp-vtpm'];assert.equal(evidence.measurement,ref.measurement);assert.equal(evidence.policy_debug_allowed,'false');assert.equal(evidence.policy_migrate_ma,'false');for(const [pcr,value] of Object.entries(ref.pcrs))assert.equal(evidence.tpm[pcr],value);for(const [name,value] of Object.entries(ref.minimum_tcb))assert.ok(Number(evidence[name])>=value);if(run.id==='recovery')assert.equal(claims.submods.cpu0['ear.status'],'affirming');
 assert.equal(digest(bytes(prefix+'boot-reference.json')),run.boot_reference_sha256);assert.equal(digest(bytes(prefix+'encrypted-policy.json')),run.encrypted_policy_sha256);assert.equal(ref.encrypted_policy_sha256,run.encrypted_policy_sha256);
 const lease=json(prefix+'signed-activation.json'),key=createPublicKey({key:bytes('inputs/activation-public.der'),format:'der',type:'spki'}),transcript=Buffer.concat([Buffer.from('mfenx:azure-activation:v1\0'),Buffer.from(canonical(lease.body))]);const leaseopts={key,dsaEncoding:'ieee-p1363'};const leasesig=Buffer.from(lease.signature_base64,'base64');assert.ok(verify('sha256',transcript,leaseopts,leasesig));const bad=Buffer.from(transcript);bad[bad.length-1]^=1;assert.equal(verify('sha256',bad,leaseopts,leasesig),false);
 assert.deepEqual(lease.body.policy,json(prefix+'encrypted-policy.json').admission);assert.equal(lease.body.policy.approved_releases[0].receipt_sha256,digest(bytes('inputs/release-receipt.json')));assert.equal(lease.body.policy.contract_sha256,digest(bytes('inputs/approved-contract.json')));
 const observed=json(prefix+'observation.json').record;assert.equal(digest(bytes(prefix+'observation.json')),run.observation_sha256);assert.equal(observed.policy_sha256,run.encrypted_policy_sha256);assert.equal(observed.configuration_sha256,digest(bytes('inputs/configuration.json')));assert.equal(observed.predictions_sha256,run.class_decisions_sha256);assert.equal(observed.samples,1797);assert.equal(observed.candidate_correct,1729);assert.equal(observed.inference_calls,1798);assert.equal(observed.output_device,'cuda:0');assert.equal(observed.cpu_fallback,false);assert.equal(observed.aead_faults_denied,2);assert.equal(observed.revoked_native_calls,0);assert.equal(observed.expired_native_calls,0);assert.equal(observed.final_session_state,'TERMINATED');assert.equal(observed.retained_after_ciphertext_substitution,true);
 // MAC verification requires the authorized key and is not claimed by this public test.
 for(const denial of json(prefix+'broker-negatives.json').tests){assert.equal(denial.native_policy_denials,2);assert.equal(denial.model_loaded,false);assert.equal(denial.inference_calls,0);}
});
test('broker outage spans actual lease and temporary resources are retired',()=>{
 const raw=bytes('recovery/broker-outage.json').toString(),outage=JSON.parse(raw);assert.equal(outage.broker_connection_unavailable,true);const integer=name=>BigInt(raw.match(new RegExp('"'+name+'"\\s*:\\s*(\\d+)'))[1]);assert.ok(integer('result_observed_unix_ns')-integer('started_unix_ns')>30000000000n);assert.equal(outage.expired_native_calls,0);assert.equal(json('retirement.json').temporary_resource_group_absent,true);
});
