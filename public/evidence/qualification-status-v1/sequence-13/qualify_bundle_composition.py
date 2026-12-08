"""Project-controlled composition at the installed HTTP enforcement boundary."""
from pathlib import Path
from datetime import datetime,timezone
from contextlib import closing
import argparse,hashlib,json,os,sqlite3,sys,zipfile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tests'))
import numpy as np
import onnx
from cryptography.hazmat.primitives import serialization,hashes
from cryptography.hazmat.primitives.asymmetric import ec
from mfenx_ckodmk.external_envelope import ArtifactInput,issue_external_envelope
from mfenx_gate.receipt import sha256,canonical,generate_keypair
from mfenx_gate.enrollment import CustomerRegistry,prepare_enrollment,assemble_enrollment,prepare_deployment_policy,assemble_deployment_policy,DOMAIN_V2
import test_onnx_evaluation_proofs as native
import test_serving_gateway as gateway
import mfenx_gate

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output',type=Path,required=True)
parser.add_argument('--wheel',type=Path,required=True)
parser.add_argument('--status',type=Path,required=True)
args=parser.parse_args();r=args.output;r.mkdir(parents=True,exist_ok=True)
assert mfenx_gate.__version__=='1.5.0'
wheel=args.wheel
assert hashlib.sha256(wheel.read_bytes()).hexdigest()=='f3feb9079c42b1aa80baf037ec01965e1279231728ae8c7aa7a19f29d9545213'
checked=0
with zipfile.ZipFile(wheel) as z:
 for name in z.namelist():
  if name.startswith('mfenx_gate/') and name.endswith('.py'):
   assert (Path(mfenx_gate.__file__).parent/name.removeprefix('mfenx_gate/')).read_bytes()==z.read(name);checked+=1
f=native.NativeEvaluation('test_real_proofs_across_architectures_and_native_retained_inference');f.setUp()
try:
 f.prepare('linear');case=f.proofs/'linear';tree=f.root/'bundle';tree.mkdir()
 onnx.save_model(onnx.load_model_from_string(f.payload),tree/'graph.onnx',save_as_external_data=True,all_tensors_to_one_file=False,size_threshold=0)
 now=datetime.now(timezone.utc);fmt=lambda d:d.strftime('%Y-%m-%dT%H:%M:%SZ')
 from datetime import timedelta
 envelope=issue_external_envelope(root=tree,artifacts=[ArtifactInput(p.name,'model-graph' if p.suffix=='.onnx' else 'model-weights','application/octet-stream') for p in sorted(tree.iterdir())],private_key_pem=f.private,issuer_name='Project-controlled composition authority',serial='composition',issued_at=fmt(now-timedelta(seconds=1)),expires_at=fmt(now+timedelta(hours=1)),release_kind='model-distribution',subject='composition')
 (f.root/'envelope.json').write_bytes(envelope)
 f.p.update(schema='mfenx/admission-policy/v3',qualification={'schema':'mfenx/qualification-policy/v1',
  'publisher_sha256':'sha256:c11c70a4a29721aec1df7322a5dfae328ff4a60ebed110570cbd27279bca12a2',
  'minimum_sequence':13,'maximum_status_age_seconds':604800,'profile':'onnx-fp32-evaluation/v1'})
 owner_private,owner_public=generate_keypair();policy_private,policy_public=generate_keypair()
 registry=CustomerRegistry(f.root/'customer',root_public=owner_public,expected_root_sha256=sha256(owner_public),tenant='project-composition-fixture',deployment='sealed-fp32-http')
 def sign(key,data):return serialization.load_pem_private_key(key,None).sign(data,ec.ECDSA(hashes.SHA256()))
 prepared=prepare_enrollment(registry,f.policy(),release_public=f.public,policy_public=policy_public)
 certificate=assemble_enrollment(json.loads(prepared['body.json']),sign(owner_private,prepared['owner-transcript.bin']),sign(f.private,prepared['release-transcript.bin']),sign(policy_private,prepared['policy-transcript.bin']))
 registry.enroll(certificate,release_public=f.public,policy_public=policy_public)
 prepared=prepare_deployment_policy(registry,canonical(f.p),expected_sha256=sha256(canonical(f.p)))
 signed=assemble_deployment_policy(json.loads(prepared['body.json']),sign(policy_private,prepared['policy-transcript.bin']))
 (f.root/'signed-policy.json').write_bytes(signed);(f.root/'owner.der').write_bytes(owner_public)
 cfg={'directory':str(f.root/'customer'),'root_public':str(f.root/'owner.der'),'root_sha256':sha256(owner_public),'tenant':'project-composition-fixture','deployment':'sealed-fp32-http'}
 (f.root/'registry.json').write_bytes(canonical(cfg))
 status=args.status
 from mfenx_gate.qualification import authenticate as _authenticate
 _authenticate((status/'status.json').read_bytes(),(status/'status.ml-dsa-87.sig').read_bytes(),(status/'publisher-ml-dsa-87.pem').read_bytes(),
  expected_publisher_sha256='sha256:a300cdc80d92b3912418a92bbbbaff833fe351b92b31ef06e4f5d9423ae44694',allowed_algorithms={'ml-dsa-87'})
 qcfg={'manifest':str(status/'status.json'),'signature':str(status/'status.sig'),'public_key':str(status/'publisher.pem'),'state':str(f.root/'qualification.sqlite')}
 (f.root/'qualification.json').write_bytes(canonical(qcfg));f.model=tree
 from mfenx_gate.qualification import authority_from_files
 from mfenx_gate.onnx_bundle import admit_enrolled_onnx_bundle
 from mfenx_gate.enrollment import _signed_policy
 admission_policy,_=_signed_policy(registry,signed)
 admitted,inventory=admit_enrolled_onnx_bundle(registry=registry,signed_policy=signed,receipt=f.receipt,trusted_public_key=f.public,envelope=envelope,root=tree,entrypoint='graph.onnx',expected_envelope_sha256=sha256(envelope),execution_proof=f.proof,proof_verifier=f.verifier,qualification_authority=authority_from_files(qcfg,admission_policy.qualification_policy))
 gateway.ServingGatewayTests.start(f,extra_arguments=['--policy',str(f.root/'signed-policy.json'),'--expected-policy-sha256',sha256(signed),
  '--customer-registry',str(f.root/'registry.json'),'--qualification-authority',str(f.root/'qualification.json'),
  '--bundle-envelope',str(f.root/'envelope.json'),'--expected-bundle-sha256',sha256(envelope),'--bundle-entrypoint','graph.onnx',
  '--execution-proof',str(case/'execution.pha'),'--proof-verifier',str(f.verifier)])
 for path in tree.iterdir():path.unlink()
 predictions=[]
 for row in f.x:
  code,result=gateway.ServingGatewayTests.request(f,{'inputs':{f.input:row.reshape(f.shape).tolist()}})
  assert code==200 and result['gate_version']=='1.5.0'
  assert result['qualification_status']['sequence']==13 and result['qualification_status']['manifest_sha256']==sha256((status/'status.json').read_bytes())
  assert result['distribution_sha256']==sha256(envelope) and result['execution_proof_sha256']==sha256(f.proof)
  predictions.append(int(np.argmax(result['outputs'][0])))
 assert predictions==f.expected_decisions
 body=json.loads(certificate)['body'];assert body['schema']=='mfenx/customer-authority-enrollment/v2'
 body.update(state='revoked',sequence=2,nonce=registry.challenge()['nonce'],issued_at=fmt(datetime.now(timezone.utc)))
 registry.enroll(assemble_enrollment(body,sign(owner_private,DOMAIN_V2+canonical(body))),release_public=f.public,policy_public=policy_public)
 code,_=gateway.ServingGatewayTests.request(f,{'inputs':{f.input:f.x[0].reshape(f.shape).tolist()}});assert code==503
 with closing(sqlite3.connect(f.root/'authority.sqlite')) as db:
  started=db.execute("SELECT COUNT(*) FROM admission_audit WHERE event='inference-started'").fetchone()[0]
  completed=db.execute("SELECT COUNT(*) FROM admission_audit WHERE event='inference-completed'").fetchone()[0]
  assert started==completed==len(f.x)
  assert db.execute('SELECT manifest FROM admission_qualification_evidence').fetchone()==(sha256((status/'status.json').read_bytes()),)
  assert db.execute('SELECT distribution FROM admission_distribution_evidence').fetchone()==(sha256(envelope),)
  assert db.execute('SELECT proof FROM admission_execution_evidence').fetchone()==(sha256(f.proof),)
 report={'schema':'mfenx/installed-bundle-composition-observation/v1','authority':'project-controlled qualification fixture; not independent validation',
  'sdk_version':mfenx_gate.__version__,'installed_sdk_files_matched_to_published_wheel':checked,'model_sha256':sha256(f.payload),
  'bundle_sha256':sha256(envelope),'proof_sha256':sha256(f.proof),'qualification_manifest_sha256':sha256((status/'status.json').read_bytes()),
  'policy_schema':'mfenx/admission-policy/v3','owner_enrollment_schema':'mfenx/customer-authority-enrollment/v2',
  'http_inferences_after_all_source_paths_deleted':len(f.x),'predictions_match_approved_proof_fixture':True,
  'revoked_owner_next_http_status':code,'durable_started_and_completed_inferences':[started,completed],
  'audit_bound_model_proof_bundle_and_current_status':True,'external_institutional_validation':'NOT_PERFORMED'}
 (r/'installed-full-bundle-composition.json').write_text(json.dumps(report,sort_keys=True,indent=2)+'\n');print(json.dumps(report,sort_keys=True))
finally:f.doCleanups()
