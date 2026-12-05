"""Compare sealed-bundle admission with identical native CPU execution.

Synthetic dense matrices exercise every weight. Ephemeral project-controlled
signatures are test fixtures, not evidence of behavioral evaluation or customer
commissioning. Each case uses a separate process so peak RSS is attributable.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import gc
import hashlib
import json
import os
from pathlib import Path
import platform
import resource
import subprocess
import sys
import tempfile
import time

import numpy as np
import onnx
from onnx import helper, numpy_helper, TensorProto

from mfenx_gate.admission import AdmissionPolicy, PolicyAuthority, ServingSession, runtime_identity, RUNTIME_PROFILE, RUNTIME_CONFIG
from mfenx_gate.onnx_bundle import admit_onnx_bundle
from mfenx_gate.receipt import canonical, generate_keypair, sha256, _sign
from mfenx_ckodmk.external_envelope import ArtifactInput, issue_external_envelope


def distribution(values):
    values=np.asarray(values,dtype=np.float64)
    return {'samples':len(values),'p50_ms':float(np.percentile(values,50)),
            'p95_ms':float(np.percentile(values,95)),'p99_ms':float(np.percentile(values,99)),
            'max_ms':float(values.max())}


def measured_calls(function, count, concurrency):
    def call(_):
        started=time.perf_counter_ns()
        output=function()
        return (time.perf_counter_ns()-started)/1e6,output
    start=time.perf_counter()
    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        values=list(pool.map(call,range(count)))
    elapsed=time.perf_counter()-start
    expected=values[0][1]
    for _,observed in values:np.testing.assert_array_equal(observed,expected)
    return {**distribution([v[0] for v in values]),'elapsed_seconds':elapsed,
            'throughput_requests_per_second':count/elapsed},expected


def case(size_mib, count, concurrency):
    import onnxruntime as ort
    width=1024;classes=size_mib*256
    rng=np.random.default_rng(18549)
    weights=rng.uniform(-.01,.01,(width,classes)).astype(np.float32)
    x=rng.uniform(-1,1,(1,width)).astype(np.float32)
    graph=helper.make_graph([helper.make_node('MatMul',['x','w'],['y'])],'dense-weight-consumption',
        [helper.make_tensor_value_info('x',TensorProto.FLOAT,[1,width])],
        [helper.make_tensor_value_info('y',TensorProto.FLOAT,[1,classes])],
        [numpy_helper.from_array(weights,'w')])
    model=helper.make_model(graph,opset_imports=[helper.make_opsetid('',13)],ir_version=9)
    payload=model.SerializeToString(deterministic=True)
    private,public=generate_keypair();now=datetime.now(timezone.utc).replace(microsecond=0)
    utc=lambda d:d.strftime('%Y-%m-%dT%H:%M:%SZ')
    contract=sha256(b'synthetic dense-matrix execution benchmark; not behavioral qualification')
    receipt=_sign({'id':'synthetic-resource-benchmark','issued_at':utc(now-timedelta(seconds=1)),
        'expires_at':utc(now+timedelta(minutes=5)),'profile':'onnx-finite-evaluation/v1',
        'artifact':{'format':'onnx','sha256':sha256(payload),'bytes':len(payload)},
        'parent_sha256':sha256(payload),'contract_sha256':contract,
        'evaluation':{'decision':'PASS','report_sha256':sha256(b'synthetic authority fixture'),
            'samples':1,'source_correct':1,'candidate_correct':1,'decision_changes':0,'candidate_p95_latency_ns':1}},
        private,'Ephemeral project-controlled benchmark fixture')
    observed=runtime_identity()
    record={'schema':'mfenx/admission-policy/v1','scope':'benchmark/software-cpu','epoch':1,'minimum_sequence':1,
        'expires_at':utc(now+timedelta(seconds=299)),'runtime_profile':RUNTIME_PROFILE,
        'runtime_version':observed['version'],'runtime_sha256':observed['native_sha256'],
        'runtime_config_sha256':observed['config_sha256'],'maximum_model_bytes':64*1024**2,
        'maximum_lease_seconds':299,'approved_releases':[{'receipt_sha256':sha256(receipt),'sequence':1}],
        'revoked_receipts':[],'revoked_issuers':[],'contract_sha256':contract,
        'issuer_sha256':sha256(public),'required_assurance':'issuer-attested-finite-evaluation'}
    raw=canonical(record);policy=AdmissionPolicy.from_bytes(raw,expected_sha256=sha256(raw))
    options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
    options.graph_optimization_level=ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    native=ort.InferenceSession(payload,sess_options=options,providers=['CPUExecutionProvider'])
    for _ in range(10):native.run(None,{'x':x})
    baseline,expected=measured_calls(lambda:native.run(None,{'x':x})[0],count,concurrency)
    del native;gc.collect()
    with tempfile.TemporaryDirectory(prefix='mfenx-bundle-benchmark-') as temporary:
        root=Path(temporary);tree=root/'bundle';tree.mkdir()
        onnx.save_model(model,tree/'graph.onnx',save_as_external_data=True,all_tensors_to_one_file=False,size_threshold=0)
        artifacts=[ArtifactInput(p.name,'model-graph' if p.suffix=='.onnx' else 'model-weights','application/octet-stream') for p in sorted(tree.iterdir())]
        envelope=issue_external_envelope(root=tree,artifacts=artifacts,private_key_pem=private,
            issuer_name='Ephemeral project-controlled benchmark fixture',serial='dense',
            issued_at=utc(now-timedelta(seconds=1)),expires_at=utc(now+timedelta(minutes=5)),
            release_kind='model-distribution',subject='synthetic-benchmark')
        acquisition_start=time.perf_counter()
        admitted,evidence=admit_onnx_bundle(envelope=envelope,root=tree,entrypoint='graph.onnx',
            expected_envelope_sha256=sha256(envelope),receipt=receipt,trusted_public_key=public,policy=policy)
        admission_seconds=time.perf_counter()-acquisition_start
        assert admitted.artifact_digest==sha256(payload)
        # The actual loaded derivative must no longer depend on any source path.
        for path in tree.iterdir():path.unlink()
        load_start=time.perf_counter()
        with ServingSession(admitted,PolicyAuthority(policy,state_path=root/'authority.sqlite')) as session:
            load_seconds=time.perf_counter()-load_start
            admitted_result,actual=measured_calls(lambda:session.run({'x':x})[0],count,concurrency)
            np.testing.assert_array_equal(actual,expected)
        import sqlite3
        from contextlib import closing
        with closing(sqlite3.connect(root/'authority.sqlite')) as db:
            completed=db.execute("SELECT COUNT(*) FROM admission_audit WHERE event='inference-completed'").fetchone()[0]
            assert completed==count
            assert db.execute('SELECT distribution FROM admission_distribution_evidence').fetchone()==(sha256(envelope),)
    usage=resource.getrusage(resource.RUSAGE_SELF)
    return {'weight_mib':size_mib,'model_bytes':len(payload),'model_sha256':sha256(payload),
        'dense_input_width':width,'dense_output_width':classes,'matmul_products_per_request':width*classes,
        'concurrency':concurrency,'native':baseline,'admitted_with_durable_audit':admitted_result,
        'admission_seconds':admission_seconds,'native_load_seconds':load_seconds,
        'peak_process_rss_kib':usage.ru_maxrss,'minor_faults':usage.ru_minflt,'major_faults':usage.ru_majflt,
        'filesystem_input_blocks':usage.ru_inblock,'filesystem_output_blocks':usage.ru_oublock,
        'completed_audited_requests':completed,'source_paths_deleted_before_serving':True,
        'outputs_bit_identical_to_same_config_baseline':True,
        'transformation':evidence['schema']}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path)
    parser.add_argument('--sizes-mib',type=int,nargs='+',default=[1,8,32])
    parser.add_argument('--requests',type=int,default=500)
    parser.add_argument('--concurrency',type=int,default=4)
    parser.add_argument('--case',type=int)
    args=parser.parse_args()
    if not 10<=args.requests<=10000 or not 1<=args.concurrency<=16:parser.error('unsupported benchmark limits')
    if any(not 1<=size<=60 for size in args.sizes_mib):parser.error('weight size outside supported limit')
    if args.case is not None:
        if not 1<=args.case<=60:parser.error('weight size outside supported limit')
        print(json.dumps(case(args.case,args.requests,args.concurrency),allow_nan=False));return
    if args.output is None or args.output.exists():parser.error('a new output path is required')
    results=[]
    for size in args.sizes_mib:
        result=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--case',str(size),
            '--requests',str(args.requests),'--concurrency',str(args.concurrency)],
            capture_output=True,text=True,timeout=360)
        if result.returncode:raise RuntimeError(f'case {size} failed: {result.stderr}')
        results.append(json.loads(result.stdout))
    report={'schema':'mfenx/sealed-bundle-performance/v1','source_sha256':sha256(Path(__file__).read_bytes()),
        'authority':'project-controlled synthetic fixtures; not independent validation or model-quality evidence',
        'platform':platform.platform(),'python':platform.python_version(),'runtime':runtime_identity(),
        'runtime_configuration':RUNTIME_CONFIG,'cases':results,
        'limits':['Peak RSS includes model construction, protobuf, baseline and admitted execution in one process.',
            'Thread concurrency measures the published session serialization and durable audit path.',
            'Materialization and private staging make complete copies; this is not zero-copy.',
            'These dense models exceed the evaluation guest dimensions and do not qualify proof-backed deployment.']}
    args.output.write_text(json.dumps(report,sort_keys=True,indent=2,allow_nan=False)+'\n')

if __name__=='__main__':main()
