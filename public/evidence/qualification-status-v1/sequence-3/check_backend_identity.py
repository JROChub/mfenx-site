"""Recompute accepted RISC Zero parameter identities from pinned source.

The values are RISC Zero tagged SHA-256 digests, not raw-file SHA-256 values.
Source checksums are reported separately. No Rust compilation is required.
"""
from pathlib import Path
import argparse
import hashlib
import json
import re
import struct


def identify(root):
    sources={}
    def read(crate,path):
        selected=root/crate/path
        raw=selected.read_bytes();sources[crate+'/'+path]=hashlib.sha256(raw).hexdigest()
        return raw.decode()
    def tagged(name,children):
        return hashlib.sha256(hashlib.sha256(name.encode()).digest()+b''.join(children)+struct.pack('<H',len(children))).digest()
    def stable(kind):
        text=read('risc0-zkvm-3.1.0','src/receipt/'+kind+'.rs')
        match=re.search(kind+r'_receipt_verifier_parameters_is_stable\(\).*?digest!\("([a-f0-9]{64})"\)',text,re.S)
        if match is None:raise ValueError('upstream parameter test layout changed')
        return match[1]
    parameters={kind:stable(kind) for kind in ['segment','composite','succinct','groth16']}
    control=read('risc0-circuit-recursion-4.1.0','src/control_id.rs')
    for field,name in [('control_root','ALLOWED_CONTROL_ROOT'),('bn254_identity_control_id','BN254_IDENTITY_CONTROL_ID')]:
        match=re.search('pub const '+name+r': Digest =\s*digest!\("([a-f0-9]{64})"\)',control)
        if match is None:raise ValueError('upstream control identity layout changed')
        parameters[field]=match[1]
    text=read('risc0-groth16-3.0.6','src/verifier.rs')
    values={k:int(v).to_bytes(32,'big') for k,v in re.findall(r'const ([A-Z0-9_]+): &str =\s*"(\d+)"',text)}
    def point(name):
        fields=('X','Y') if name.startswith(('ALPHA','IC')) else ('X1','X2','Y1','Y2')
        return hashlib.sha256(b''.join(values[name+'_'+field] for field in fields)).digest()
    ic=bytes(32)
    for index in reversed(range(6)):ic=tagged('risc0_groth16.VerifyingKey.IC',[point('IC'+str(index)),ic])
    key=tagged('risc0_groth16.VerifyingKey',[point('ALPHA'),point('BETA'),point('GAMMA'),point('DELTA'),ic])
    parameters['groth16_verifying_key']=key.hex()
    actual=tagged('risc0.Groth16ReceiptVerifierParameters',
                  [bytes.fromhex(parameters['control_root']),bytes.fromhex(parameters['bn254_identity_control_id']),key]).hex()
    if actual!=parameters['groth16']:raise ValueError('computed verifying key does not match upstream verifier parameter identity')
    return {'schema':'mfenx/risc0-parameter-identities/v1','parameters':parameters,'source_file_sha256':sources,
            'identity_algorithm':'RISC Zero tagged SHA-256; Groth16 parameters recomputed from the default verifying-key coordinates.'}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--sources',type=Path,required=True)
    args=parser.parse_args();print(json.dumps(identify(args.sources),sort_keys=True,indent=2))
