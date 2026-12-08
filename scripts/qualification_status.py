"""Authenticate the authoritative status and derive its public presentation."""
from pathlib import Path
import argparse
import datetime
import hashlib
import html
import json
import subprocess
import tempfile

ROOT=Path(__file__).resolve().parents[1]/'public'
PIN='c11c70a4a29721aec1df7322a5dfae328ff4a60ebed110570cbd27279bca12a2'
PQ_PIN='a300cdc80d92b3912418a92bbbbaff833fe351b92b31ef06e4f5d9423ae44694'
DOMAIN=b'MFENX-QUALIFICATION-STATUS-V1\n'

def authenticate(root=ROOT):
    directory=root/'evidence/qualification-status-v1/sequence-13'
    raw=(directory/'status.json').read_bytes()
    if len(raw)>65536:raise ValueError('status limit')
    key=directory/'publisher.pem'
    der=subprocess.run(['openssl','pkey','-pubin','-in',str(key),'-outform','DER'],check=True,capture_output=True,timeout=10).stdout
    if hashlib.sha256(der).hexdigest()!=PIN:raise ValueError('publisher pin mismatch')
    with tempfile.TemporaryDirectory() as temporary:
        message=Path(temporary)/'message';message.write_bytes(DOMAIN+raw)
        subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(key),'-rawin','-in',str(message),'-sigfile',str(directory/'status.sig')],check=True,capture_output=True,timeout=10)
    status=json.loads(raw)
    now=datetime.datetime.now(datetime.timezone.utc)
    times=[datetime.datetime.fromisoformat(status[k].replace('Z','+00:00')) for k in ['issued_at','expires_at']]
    if not times[0]<=now<times[1] or (times[1]-times[0]).total_seconds()>2592000:raise ValueError('status is not current')
    if status['schema']!='mfenx/qualification-status/v1' or status['sequence']!=13:raise ValueError('unexpected status revision')
    if (root/'.well-known/mfenx-qualification-status-v1.json').read_bytes()!=raw:raise ValueError('feed differs from immutable snapshot')
    if (root/'.well-known/mfenx-qualification-status-v1.json.sig').read_bytes()!=(directory/'status.sig').read_bytes():raise ValueError('feed signature differs')
    # Second publisher signature over the same bytes under the pinned ML-DSA-87 key.
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import mldsa
    pq=serialization.load_pem_public_key((directory/'publisher-ml-dsa-87.pem').read_bytes())
    if not isinstance(pq,mldsa.MLDSA87PublicKey) or hashlib.sha256(pq.public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)).hexdigest()!=PQ_PIN:raise ValueError('ML-DSA-87 publisher pin mismatch')
    pq.verify((directory/'status.ml-dsa-87.sig').read_bytes(),DOMAIN+raw,b'mfenx:qualification-status:v1')
    if (root/'.well-known/mfenx-qualification-status-v1.json.ml-dsa-87.sig').read_bytes()!=(directory/'status.ml-dsa-87.sig').read_bytes():raise ValueError('feed ML-DSA-87 signature differs')
    for entry in status['evidence']:
        path=directory/entry['path']
        if (Path(entry['path']).is_absolute() or '..' in Path(entry['path']).parts or not path.resolve().is_relative_to(directory.resolve()) or path.stat().st_size!=entry['bytes'] or 'sha256:'+hashlib.sha256(path.read_bytes()).hexdigest()!=entry['sha256']):raise ValueError('fixture mismatch')
    benchmark=json.loads((directory/'bundle-performance.json').read_bytes())
    source=(directory/'benchmark_bundle_admission.py').read_bytes()
    if benchmark['source_sha256']!='sha256:'+hashlib.sha256(source).hexdigest():
        raise ValueError('benchmark reproduction source differs from authenticated commitment')
    errata=root/'docs/qualification/errata-20261117'
    inventory=(errata/'SHA256SUMS').read_bytes()
    with tempfile.TemporaryDirectory() as temporary:
        message=Path(temporary)/'message';message.write_bytes(b'MFENX-SFCS-RELEASE-CHECKSUMS-V1\n'+inventory)
        subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(key),'-rawin','-in',str(message),'-sigfile',str(errata/'SHA256SUMS.sig')],check=True,capture_output=True,timeout=10)
    entries=[line.split('  ',1) for line in inventory.decode('ascii').splitlines()]
    if len(entries)!=2 or {name for digest,name in entries}!={'erratum.json','operator-procedure.md'}:
        raise ValueError('unexpected documentation erratum inventory')
    for digest,name in entries:
        path=errata/name
        if path.stat().st_size>1024**2 or hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
            raise ValueError('documentation erratum digest mismatch')
    correction=json.loads((errata/'erratum.json').read_bytes())
    if (correction['schema']!='mfenx/documentation-erratum/v1'
            or correction['qualification_manifest_sha256']!='sha256:f0b9bb9b673b6e17ea882b238ca57976e1f506e739cdee19a66456ee540c4665'
            or correction['approved_native_sha256']!=status['verifiers'][0]['sha256']
            or correction['corrected_procedure_sha256']!='sha256:'+hashlib.sha256((errata/'operator-procedure.md').read_bytes()).hexdigest()
            or correction['registry_version']!='0.4.1'
            or correction['existing_artifact_bytes_changed'] is not False
            or correction['executable_or_protocol_changes'] is not False):
        raise ValueError('documentation correction concerns a different qualification')
    source_archive=(directory/'composition-reproduction-source.zip').read_bytes()
    if len(source_archive)>1024**2:raise ValueError('composition source limit')
    with tempfile.TemporaryDirectory() as temporary:
        message=Path(temporary)/'message';message.write_bytes(b'MFENX-BUNDLE-COMPOSITION-SOURCE-V1\n'+source_archive)
        subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(key),'-rawin','-in',str(message),'-sigfile',str(directory/'composition-reproduction-source.zip.sig')],check=True,capture_output=True,timeout=10)
    report_raw=(directory/'composition-observation.json').read_bytes()
    with tempfile.TemporaryDirectory() as temporary:
        message=Path(temporary)/'message';message.write_bytes(b'MFENX-BUNDLE-COMPOSITION-OBSERVATION-V1\n'+report_raw)
        subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(key),'-rawin','-in',str(message),'-sigfile',str(directory/'composition-observation.json.sig')],check=True,capture_output=True,timeout=10)
    report=json.loads(report_raw)
    if (report['qualification_manifest_sha256']!='sha256:'+hashlib.sha256(raw).hexdigest()
            or report['http_inferences_after_all_source_paths_deleted']!=8
            or report['durable_started_and_completed_inferences']!=[8,8]
            or report['revoked_owner_next_http_status']!=503
            or report['external_institutional_validation']!='NOT_PERFORMED'):
        raise ValueError('composition observation concerns a different qualification')
    selectors=set()
    for item in status['deployment_combinations']:
        if item.get('status')!='project-qualified':continue
        selector=tuple(item.get(k) for k in ('runtime','policy','proof_profile','sdk','onnxruntime','python','platform'))
        if None in selector or selector in selectors:raise ValueError('ambiguous deployment selector')
        selectors.add(selector)
    private=directory/'private-workload'
    hardware_raw=(private/'qualification.json').read_bytes()
    hardware=json.loads(hardware_raw)
    combination=next(d for d in status['deployment_combinations'] if d['id']=='private-confidential-cuda-20261118/v1')
    if combination['qualification_report_sha256']!='sha256:'+hashlib.sha256(hardware_raw).hexdigest():
        raise ValueError('confidential report differs from authorized qualification')
    owner=(private/'owner-public.der').read_bytes()
    if hardware['authority_public_sha256']!='sha256:'+hashlib.sha256(owner).hexdigest():
        raise ValueError('confidential owner identity mismatch')
    with tempfile.TemporaryDirectory() as temporary:
        public=Path(temporary)/'owner.pem'
        public.write_bytes(subprocess.run(['openssl','pkey','-pubin','-inform','DER','-in',str(private/'owner-public.der')],check=True,capture_output=True,timeout=10).stdout)
        message=Path(temporary)/'message';message.write_bytes(b'MFENX-PRIVATE-WORKLOAD-QUALIFICATION-V1\n'+hardware_raw)
        subprocess.run(['openssl','dgst','-sha256','-verify',str(public),'-signature',str(private/'qualification.json.sig'),str(message)],check=True,capture_output=True,timeout=10)
    reference_sources={'activation_issuer':private/'activation-issuer.py','gateway':private/'serving-gateway.py','measured_workload':private/'measured-workload.py','sdk_wheel':root/'gate/downloads/confidential-reference-20261118/mfenx_gate-1.3.0-py3-none-any.whl'}
    for identity,path in reference_sources.items():
        if hardware['source_sha256'][identity]!='sha256:'+hashlib.sha256(path.read_bytes()).hexdigest():
            raise ValueError('confidential reference source differs from authenticated report')
    publication_raw=(directory/'protected-publication.json').read_bytes()
    with tempfile.TemporaryDirectory() as temporary:
        message=Path(temporary)/'message';message.write_bytes(b'MFENX-PROTECTED-PUBLICATION-OBSERVATION-V1\n'+publication_raw)
        subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(key),'-rawin','-in',str(message),'-sigfile',str(directory/'protected-publication.json.sig')],check=True,capture_output=True,timeout=10)
    publication=json.loads(publication_raw)
    if (publication['schema']!='mfenx/protected-publication-qualification/v1'
            or publication['qualification_manifest_sha256']!='sha256:'+hashlib.sha256(raw).hexdigest()
            or publication['sdk_sha256']!=next(c['sha256'] for c in status['components'] if c['id']=='gate')
            or publication['workflow_conclusion']!='success'
            or publication['publication']['published_mutation_rejected'] is not True
            or publication['owner_boundary']['draft_asset_edit_observed'] is not True
            or publication['owner_boundary']['published_asset_edit_rejected'] is not True
            or publication['owner_boundary']['temporary_control_deleted'] is not True
            or publication['independent_installed_verification']['replayStatus']!='NOT_PERFORMED'
            or publication['serving_authorization']!='NOT_PERFORMED'):
        raise ValueError('publication observation concerns a different qualification')
    procedure=(root/'docs/qualification/operator-procedure.md').read_bytes()
    with tempfile.TemporaryDirectory() as temporary:
        message=Path(temporary)/'message';message.write_bytes(b'MFENX-OPERATOR-PROCEDURE-V1\n'+procedure)
        subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(key),'-rawin','-in',str(message),'-sigfile',str(root/'docs/qualification/operator-procedure.md.sig')],check=True,capture_output=True,timeout=10)
    return status,raw

def render(root=ROOT):
    status,raw=authenticate(root);escape=lambda value:html.escape(str(value))
    template=(root/'docs/index.html').read_text().replace('https://mfenx.com/docs/\"','https://mfenx.com/docs/qualification/\"').replace('<title>MFENX</title>','<title>Qualification status · MFENX</title>');start=template.index('    <main ');end=template.index('    </main>',start)+len('    </main>')
    def table(columns,rows):return '<div class="table-scroll" tabindex="0" aria-label="'+escape(columns[0])+' table"><table><thead><tr>'+''.join('<th scope="col">'+escape(c)+'</th>' for c in columns)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+escape(c)+'</td>' for c in row)+'</tr>' for row in rows)+'</tbody></table></div>'
    content='''    <main class="page document-body" id="content" tabindex="-1"><section class="document-head"><div><div class="section-label">Security / Qualification</div><h1>Qualification status</h1><p>Accepted proof profiles, verifier identities and supported deployment combinations, derived from the signed release-authority statement.</p></div></section>'''
    content+='<p>Snapshot sequence '+str(status['sequence'])+'. Issued '+escape(status['issued_at'])+'; expires '+escape(status['expires_at'])+'. Manifest SHA-256: <code style="overflow-wrap:anywhere">'+hashlib.sha256(raw).hexdigest()+'</code>.</p>'
    content+='<p>Qualification is established by the recorded operator-run checks for each deployment profile. A signature authenticates this statement; model, policy, execution-proof and protected-runtime checks retain their separate enforcement responsibilities.</p>'
    content+='<p><a href="/.well-known/mfenx-qualification-status-v1.json">Signed status bytes</a> · <a href="/.well-known/mfenx-qualification-status-v1.json.sig">Detached signature</a> · <a href="/evidence/qualification-status-v1/sequence-13/publisher.pem">Publisher key</a> · <a href="/.well-known/mfenx-qualification-status-v1.json.ml-dsa-87.sig">ML-DSA-87 signature</a> · <a href="/evidence/qualification-status-v1/sequence-13/publisher-ml-dsa-87.pem">ML-DSA-87 publisher key</a> · <a href="/docs/qualification/operator-procedure.md">Operator procedure and acceptance priorities</a> · <a href="/docs/qualification/operator-procedure.md.sig">Procedure signature</a></p>'
    content+='<p>The approved patched executable and the registry distribution both report version 0.4.1; the executable checksum distinguishes their proof backends. The current procedure corrects the registry-version reference in retained bundles. <a href="/docs/qualification/errata-20261117/erratum.json">Documentation erratum</a> · <a href="/docs/qualification/errata-20261117/SHA256SUMS">Checksums</a> · <a href="/docs/qualification/errata-20261117/SHA256SUMS.sig">Checksum signature</a>. Existing archives, receipts and qualification identities are unchanged.</p>'
    content+='<p>Sequence 13 renews sequence 12 with a new validity interval, issued before sequence 12 expired; the statement, both publisher keys and every identity below are unchanged. Sequence 11 added Gate 1.5.0 as the current SDK and the deployment combinations qualified with it, and signs the same status bytes a second time with a new ML-DSA-87 publisher key (SPKI SHA-256 <code style="overflow-wrap:anywhere">a300cdc80d92b3912418a92bbbbaff833fe351b92b31ef06e4f5d9423ae44694</code>). Gate 1.5.0 verifies that signature when the ML-DSA-87 key is pinned; earlier releases keep verifying the Ed25519 signature. Gate 1.5.0 adds measured-environment binding in Release Receipt v2, load-time admission wrappers and browser Receipt v2 verification; Gate 1.4.0 added Receipt v2 with hybrid and ML-DSA-87 signatures and an optional OpenSSL FIPS provider backend. Those additions are covered by project tests only, and Receipt v1 is unchanged. Accepted proof profiles and verifier identities are unchanged. Organization runtime 0.6.0 continues to ship Gate 1.3.1, which remains qualified and accepts this status. The statement retains the measured private confidential CUDA workload and marks older status clients as historical references. Upgrade older status clients before applying the current metadata. Retained image and earlier distribution identities remain unchanged. Refresh status before activation and preserve protected sequence floors.</p>'
    content+='<p>Obtain the publisher SPKI SHA-256 independently: <code style="overflow-wrap:anywhere">'+PIN+'</code>. Snapshot verification requires this pin, signature authentication, expiry checking and protected monotonic operator state. An unauthenticated downloaded key cannot select its own authority.</p>'
    content+='<p><strong>Proof profiles</strong></p>'+table(['Profile','Status','Established scope'],[(p['id'],p['status'],p['scope']) for p in status['profiles']])
    content+='<p><strong>Approved native verifier</strong></p>'+table(['Build','Platform','SHA-256'],[(v['id'],v['platform'],v['sha256']) for v in status['verifiers']])
    content+='<p><strong>Backend parameter identities</strong></p>'+table(['Parameter','Tagged digest'],status['backend']['parameters'].items())
    content+='<p><strong>Deployment combinations</strong></p>'+table(['Combination','Qualification','Scope / assumptions'],[(d['id'],d['status'],d.get('scope',d.get('threat_model',''))) for d in status['deployment_combinations'] if d['id']!='external-private-model-deployment/v1'])
    content+='<p><a href="/gate/downloads/sfcs-verifier-20261116/julian-linux-x86_64.gz" download>Download the approved native verifier (gzip)</a> · <a href="/gate/downloads/sfcs-verifier-20261116/SHA256SUMS">Compressed and executable checksums</a>. Decompress with <code>gzip -dk julian-linux-x86_64.gz</code>, compare the executable SHA-256 with the accepted verifier identity above, then use the reproduction installer’s <code>--verifier</code> argument. The executable bytes and approved identity are unchanged.</p>'
    content+='<p><strong>Private confidential CUDA workload</strong></p><p>The operator-validated, owner-signed report records an undisclosed 18,088,887-byte model, 5,064 exact CPU/CUDA classification comparisons, four concurrent HTTPS gateways and 3,139 requests over 120.151 seconds. Hardware-bound key delivery, recipient and policy rejection, authority rotation and revocation, expiry, broker interruption, kernel resource enforcement and actual VM restart recovery were exercised. The retained image uses Gate 1.3.0; its wheel identity remains separate from current Gate 1.3.1. <a href="/docs/admission/azure/gpu/workload/">Configuration, observations and trust boundary</a>. This confidential profile does not require an execution proof; CPU proof relations remain separately qualified.</p>'
    benchmark=json.loads((root/'evidence/qualification-status-v1/sequence-13/bundle-performance.json').read_bytes())
    content+='<p><strong>Composed serving observation</strong></p><p>The checksum-pinned packaged SDK 1.5.0 admitted the customer-enrolled policy, signed sequence 13, external-ONNX inventory and genuine model execution proof together. Eight HTTP inferences completed after every source graph and weight path was deleted. Their predictions matched the approved fixture; the durable audit retained the model, bundle, proof and status bindings. Revoking the owner enrollment denied the next request with HTTP 503. These are project-controlled fixture results. <a href="/evidence/qualification-status-v1/sequence-13/composition-observation.json">Observed result</a> · <a href="/evidence/qualification-status-v1/sequence-13/composition-observation.json.sig">Signature</a> · <a href="/evidence/qualification-status-v1/sequence-13/qualify_bundle_composition-current.py">Reproduction source</a> · <a href="/evidence/qualification-status-v1/sequence-13/composition-reproduction-source.zip" download>Complete reproduction sources and instructions</a> · <a href="/evidence/qualification-status-v1/sequence-13/composition-reproduction-source.zip.sig">Source archive signature</a>.</p>'
    content+='<p><strong>Protected publication</strong></p><p>Gate 1.3.1 verified the public demonstration artifact through protected workflow 44237415493. The provider returned immutable release 449524694 and asset 761893262; downloading that exact asset matched the approved archive. Publisher and repository-owner controls each edited a draft asset and were denied published-asset mutation; those observations were recorded on 18 November 2026. For sequence 13 the published asset was downloaded again and matched, and a freshly installed verifier authenticated the receipt, model and independently approved contract. The provider no longer lists the original workflow artifact. Replay and serving authorization remain unperformed by this check. <a href="/evidence/qualification-status-v1/sequence-13/protected-publication.json">Signed observation bytes</a> · <a href="/evidence/qualification-status-v1/sequence-13/protected-publication.json.sig">Observation signature</a> · <a href="https://github.com/JROChub/model-gate-action/actions/runs/44237415493">Workflow evidence</a>. The detached Ed25519 observation signature covers <code style="overflow-wrap:anywhere">MFENX-PROTECTED-PUBLICATION-OBSERVATION-V1</code>, LF and the exact JSON bytes, under the independently pinned publisher.</p>'
    content+='<p><strong>Sealed distribution measurements</strong></p><p>Project-controlled synthetic dense matrices consume every weight. Each case measures 500 requests at concurrency four, with durable admission audit, after all original paths are removed. Outputs matched the identical native CPU configuration. These measurements cover synthetic dense matrices and their declared runtime configuration; model quality and proof-backed scale require their own recorded tests.</p>'
    content+=table(['Weights (MiB)','Admission (s)','Native p95 (ms)','Admitted p95 (ms)','Peak process RSS (MiB)'],[(c['weight_mib'],round(c['admission_seconds'],3),round(c['native']['p95_ms'],3),round(c['admitted_with_durable_audit']['p95_ms'],3),round(c['peak_process_rss_kib']/1024,1)) for c in benchmark['cases']])
    content+='<p>Peak RSS includes construction, protobuf, baseline and admitted execution within one process; materialization makes complete copies. The admitted timing includes serialization and transactional audit. The baseline has ten warm-up calls; admitted samples include its first inference. <a href="/evidence/qualification-status-v1/sequence-13/bundle-performance.json">Complete measurements and source digest</a> · <a href="/evidence/qualification-status-v1/sequence-13/bundle-benchmark-environment.json">Execution environment</a> · <a href="/evidence/qualification-status-v1/sequence-13/benchmark_bundle_admission.py" download>Reproduction source</a>. Use the pinned Gate 1.2.0 CPU dependencies and CKODMK 0.5.3.</p>'
    comparison=json.loads((root/'evidence/qualification-status-v1/sequence-13/runtime-compatibility.json').read_bytes())
    content+='<p><strong>Quantized runtime configuration comparison</strong></p><p>'+escape(comparison['cpu'])+'; '+escape(comparison['scope'])+'. The precise runtime requires extended optimization and precision mode together. A zero here describes this finite reference evaluation.</p>'+table(['Optimization','Precision mode','Rows','Changed decisions'],[(c['optimization'],c['x64quantprecision'],c['rows'],c['differences']) for c in comparison['cases']])
    content+='<p><strong>Superseded evidence</strong></p>'+table(['Profile','Disposition','Remaining meaning'],[(d['id'],d['status'],d['remaining_assurance']) for d in status['retired']])
    content+='<p><strong>Reproduce acceptance and rejection</strong></p><p>The Linux x86_64 / glibc ≥ 2.39 / CPython 3.13 kit installs the hash-locked SDK and pinned native verifier, accepts the current proof and capsule, and rejects genuine retired, corrupted and development-mode receipts. Verification needs no GPU. Authenticate the archive checksum and internal inventory signatures before executing the installer; the complete procedure is included above.</p><p><a href="/gate/downloads/qualification/sequence-13/qualification-kit-v1-sequence-13.tar.gz" download>Operator reproduction kit</a> · <a href="/gate/downloads/qualification/sequence-13/SHA256SUMS">Archive checksum</a> · <a href="/gate/downloads/qualification/sequence-13/SHA256SUMS.sig">Checksum signature</a> · <a href="/evidence/qualification-status-v1/sequence-13/verification.json">Observed protocol checks</a> · <a href="/evidence/qualification-status-v1/sequence-13/backend-identities.json">Backend derivation</a></p>'
    content+='<p><strong>Authorization freshness</strong></p><p>Policy v3 requires the signed status independently of release and customer policy. Serving checks it before every operation. Local retirement denies subsequent calls; an operation already executing may finish. Offline verification cannot observe unpublished or uninstalled revocation. Operators must refresh status before its expiry or their stricter maximum age, preserve rollback floors and protect the state and clock.</p></main>'
    return template[:start]+content+template[end:]

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--check',action='store_true');args=parser.parse_args()
    output=ROOT/'docs/qualification/index.html';expected=render()
    if args.check:
        if output.read_text()!=expected:raise ValueError('qualification page differs from authenticated manifest')
    else:output.parent.mkdir(exist_ok=True);output.write_text(expected)
    print('Authenticated current qualification status and generated presentation')

if __name__=='__main__':main()
