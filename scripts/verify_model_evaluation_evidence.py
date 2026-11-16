"""Recompute published evaluation journals and verify their native receipts.

Inputs are a locally authenticated evidence archive and the approved native
verifier. This script does not download executables or grant serving authority.
"""
from __future__ import annotations
import argparse
import base64
import hashlib
import importlib.util
import json
import re
from pathlib import Path, PurePosixPath
import struct
import subprocess
import sys
import tarfile
import tempfile
import zipfile

APPROVED_GUESTS = {'fp32': '385f4d25d9d5452b07b53be73546cde9a6e3ecb9bc19f98512128f2f196cf61c',
                   'quantized': '1d47b4f18f2d12d13f5eaa295d79910ce86d93ea8132d2e200aca8b518a54376'}
VERIFIER_SHA = '313723edba5b31fe2528dc86217f2e743f20ce8abe24d094cbe6d52d9d2e4ecb'
PUBLISHER_SHA = 'c11c70a4a29721aec1df7322a5dfae328ff4a60ebed110570cbd27279bca12a2'
DOMAIN = b'MFENX-SFCS-RELEASE-CHECKSUMS-V1\n'


def digest(raw): return hashlib.sha256(raw).hexdigest()


def execute(command, *, succeeds=True):
    result = subprocess.run(command, capture_output=True, timeout=90)
    if (result.returncode == 0) != succeeds:
        raise ValueError('unexpected verification result: '+str(command[1:3])+
                         '; exit='+str(result.returncode)+'; '+result.stderr[:4096].decode(errors='replace'))
    return result.stdout


def run(root, verifier, gate_cli):
    import numpy as np
    evidence = root/'evidence/model-evaluation-20261116'
    if digest(verifier.read_bytes()) != VERIFIER_SHA:
        raise ValueError('native verifier does not match the approved executable')
    publisher=root/'gate/downloads/runtime-0.4.0/publisher.pem'
    der=execute(['openssl','pkey','-pubin','-in',str(publisher),'-outform','DER'])
    if digest(der)!=PUBLISHER_SHA:raise ValueError('publisher pin mismatch')
    checks=[]
    with tempfile.TemporaryDirectory(prefix='mfenx-published-proof-') as tmp:
        tmp=Path(tmp);signed=tmp/'signed-message.bin'
        sums=(evidence/'SHA256SUMS').read_bytes();signed.write_bytes(DOMAIN+sums)
        execute(['openssl','pkeyutl','-verify','-pubin','-inkey',str(publisher),'-rawin','-in',str(signed),'-sigfile',str(evidence/'SHA256SUMS.sig')])
        names=set()
        for line in sums.decode('ascii').splitlines():
            expected,name=line.split('  ',1)
            if name in names or PurePosixPath(name).name!=name or name.startswith('.'):
                raise ValueError('ambiguous inventory path')
            names.add(name)
            if digest((evidence/name).read_bytes())!=expected:raise ValueError('signed inventory mismatch')
        required={'proof-corpus.tar.gz','model-evaluation-guest-sources.zip','source-inventory.json','qualification.json',
                  'verify_evidence.py','requirements.txt','REPRODUCE.txt','DATA-NOTICES.txt'}
        if not required <= names:raise ValueError('incomplete signed inventory')
        if (evidence/'verify_evidence.py').read_bytes()!=Path(__file__).read_bytes():raise ValueError('checker differs from the signed reproduction source')
        corpus=tmp/'corpus';corpus.mkdir()
        with tarfile.open(evidence/'proof-corpus.tar.gz') as archive:
            members=archive.getmembers()
            if len(members)>512 or sum(m.size for m in members)>256*1024**2:raise ValueError('corpus expansion limit')
            if len({m.name for m in members})!=len(members):raise ValueError('duplicate corpus path')
            for member in members:
                p=PurePosixPath(member.name)
                if str(p)!=member.name or not member.isfile() or p.is_absolute() or '..' in p.parts or member.size>32*1024**2:raise ValueError('unsupported corpus entry')
            archive.extractall(corpus,filter='data')
        sources=tmp/'sources';sources.mkdir()
        inventory=json.loads((evidence/'source-inventory.json').read_bytes())
        with zipfile.ZipFile(evidence/'model-evaluation-guest-sources.zip') as archive:
            if len(archive.infolist())>128 or sum(x.file_size for x in archive.infolist())>32*1024**2:raise ValueError('source expansion limit')
            if set(archive.namelist())!=set(inventory['files']) or len(archive.namelist())!=len(set(archive.namelist())):raise ValueError('source inventory coverage')
            for name in archive.namelist():
                p=PurePosixPath(name);raw=archive.read(name)
                if p.is_absolute() or '..' in p.parts or digest(raw)!=inventory['files'][name]:raise ValueError('source identity mismatch')
                target=sources/name;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(raw)
        references={}
        for family,directory in [('fp32','model-eval'),('quantized','model-eval-quant')]:
            binary=sources/'proofs'/directory/('guest-v1.bin' if family=='fp32' else 'guest-v2.bin')
            if digest(binary.read_bytes())!=APPROVED_GUESTS[family]:raise ValueError('guest pin mismatch')
            spec=importlib.util.spec_from_file_location('reference_'+family,sources/'proofs'/directory/'reference.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);references[family]=module
        manifest=json.loads((corpus/'manifest.json').read_bytes())
        if manifest['schema']!='mfenx/model-evaluation-corpus/v1' or len(manifest['cases'])!=23:raise ValueError('unsupported qualification set')
        complete=[];requirements=[];model_sha=None;case_names=set();complete_correct=[];complete_rows=[]
        for case in manifest['cases']:
            family,name=case['family'],case['name']
            if family not in APPROVED_GUESTS or not re.fullmatch('[a-z0-9-]{1,48}',name) or (family,name) in case_names:raise ValueError('ambiguous case identity')
            case_names.add((family,name));p=corpus/family/name
            model=(p/'model.onnx').read_bytes();data=(p/'dataset.bin').read_bytes();config=(p/'configuration.bin').read_bytes();journal=(p/'expected-journal.bin').read_bytes()
            for field,raw in [('model_sha256',model),('dataset_sha256',data),('journal_sha256',journal),
                              ('pha_sha256',(p/'execution.pha').read_bytes()),('capsule_sha256',(p/'execution.phm').read_bytes())]:
                if case[field]!='sha256:'+digest(raw):raise ValueError('case inventory identity mismatch')
            if len(journal)!=164 or len(config)!=20 or data[:8]!=b'MFDATA01':raise ValueError('invalid evaluation encoding')
            rows,width,classes=struct.unpack_from('<III',data,8)
            if not (1<=rows<=4096 and 1<=width<=4096 and 2<=classes<=256 and len(data)==20+rows*(width+1)*4):raise ValueError('dataset dimensions')
            values=np.frombuffer(data[20:],dtype='<u4').reshape(rows,width+1);x=values[:,:width].copy().view('<f4');labels=values[:,-1];start,count,minimum=struct.unpack_from('<III',config,8)
            witness,expected,expected_data,expected_config=references[family].build(model,x,labels,start=start,count=count,minimum_correct=minimum)
            if (journal,data,config)!=(expected,expected_data,expected_config):raise ValueError('independent reference mismatch')
            if (p/'witness.bin').read_bytes()!=witness:raise ValueError('witness differs from committed inputs')
            pha=json.loads((p/'execution.pha').read_bytes());embedding=pha['embedded_proof'];statement=embedding['public_inputs'];payload=embedding['external_proof_attachments'][0]['payload']
            if digest(base64.b64decode(payload['program_binary_base64'],validate=True))!=APPROVED_GUESTS[family]:raise ValueError('receipt uses another guest')
            if base64.b64decode(statement['journal_base64'],validate=True)!=journal:raise ValueError('receipt journal differs')
            for operation,file in [('verify-risc0-pha','execution.pha'),('verify-risc0-capsule','execution.phm')]:execute([str(verifier),'sfcs',operation,str(p/file)])
            requirement=json.loads((p/'requirement.json').read_bytes());requirement_file=p/'requirement.json'
            command=[str(gate_cli),'verify-execution',str(p/'execution.pha'),'--requirement',str(requirement_file),'--expected-requirement-sha256','sha256:'+digest(requirement_file.read_bytes()),'--model-sha256','sha256:'+digest(model),'--verifier',str(verifier)]
            accepted=struct.unpack_from('<I',journal,148)[0]==1
            output=execute(command,succeeds=accepted)
            if accepted and json.loads(output)['serving_authorization']!='NOT_PERFORMED':raise ValueError('verification became a serving grant')
            checks.append({'family':family,'case':name,'reference_match':True,'native_pha_and_capsule_verified':True,'evaluation_predicate_satisfied':accepted})
            if family=='quantized' and name.startswith('complete-'):
                complete.append(base64.b64encode((p/'execution.pha').read_bytes()).decode());requirements.append(requirement);model_sha='sha256:'+digest(model)
                complete_rows.append(struct.unpack_from('<I',journal,140)[0])
                complete_correct.append(struct.unpack_from('<I',journal,144)[0])
        if len(complete)!=8:raise ValueError('missing complete-dataset batches')
        if sum(complete_rows)!=1797 or sum(complete_correct)!=1729:raise ValueError('qualification aggregate differs from authenticated journals')
        envelope=tmp/'proof-set.json';envelope.write_text(json.dumps({'schema':'mfenx/onnx-evaluation-proof-set/v1','proofs_base64':complete},separators=(',',':')))
        policy={'schema':'mfenx/onnx-evaluation-set/v1','batches':requirements,'total_rows':1797,'minimum_correct':1729};policy_file=tmp/'requirement.json'
        def verify_set(succeeds):
            policy_file.write_text(json.dumps(policy,sort_keys=True,separators=(',',':')))
            return execute([str(gate_cli),'verify-execution',str(envelope),'--requirement',str(policy_file),'--expected-requirement-sha256','sha256:'+digest(policy_file.read_bytes()),'--model-sha256',model_sha,'--verifier',str(verifier)],succeeds=succeeds)
        if json.loads(verify_set(True))['serving_authorization']!='NOT_PERFORMED':raise ValueError('unexpected serving authority')
        policy['minimum_correct']=1730;verify_set(False)
        legacy=root/'evidence/model-admission-20261114'
        for operation,file in [('verify-risc0-pha','execution.pha'),('verify-risc0-capsule','execution.phm')]:execute([str(verifier),'sfcs',operation,str(legacy/file)])
        changed=json.loads((corpus/'quantized/static-mlp/execution.pha').read_bytes());original_identity=changed['phx_fingerprint'];changed['embedded_proof']['external_proof_attachments'][0]['payload']['proof']['receipt_base64']='AA=='
        altered=tmp/'altered.pha';altered.write_text(json.dumps(changed));assert changed['phx_fingerprint']==original_identity
        execute([str(verifier),'sfcs','verify-risc0-pha',str(altered)],succeeds=False)
    return {'schema':'mfenx/published-model-evaluation-check/v1','cases':checks,'complete_dataset_rows':1797,'correct':1729,'complete_set_verified':True,'legacy_execution_receipt_and_capsule_verified':True,'insufficient_aggregate_denied':True,'altered_attachment_denied_with_unchanged_core_identity':True,'serving_authorization':'NOT_PERFORMED'}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--root',type=Path,required=True);parser.add_argument('--verifier',type=Path,required=True);parser.add_argument('--gate-cli',type=Path,required=True);args=parser.parse_args()
    print(json.dumps(run(args.root.resolve(),args.verifier.resolve(),args.gate_cli.resolve()),sort_keys=True))
