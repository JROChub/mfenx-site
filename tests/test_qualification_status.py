"""Authenticate publication bytes and observe current/retired protocol behavior."""
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from scripts.qualification_status import ROOT,PIN,authenticate,render

class QualificationPublication(unittest.TestCase):
    def test_authenticated_feed_and_derived_page(self):
        status,raw=authenticate()
        self.assertEqual(status['external_validation'],{'evidence':[],'status':'not-required'})
        self.assertEqual((ROOT/'docs/qualification/index.html').read_text(),render())
        wheel=ROOT/'gate/downloads/mfenx_gate-1.4.0-py3-none-any.whl'
        expected=next(c['sha256'] for c in status['components'] if c['id']=='gate')
        self.assertIn('/gate/downloads/'+wheel.name,(ROOT/'docs/admission/index.html').read_text())
        self.assertEqual('sha256:'+hashlib.sha256(wheel.read_bytes()).hexdigest(),expected)
        with tarfile.open(ROOT/'gate/downloads/runtime-0.6.0/mfenx-gate-licensed-runtime-0.6.0-linux-x86_64-py313.tar.gz') as archive:
            for name in ['status.json','status.sig','publisher.pem']:
                self.assertEqual(archive.extractfile('mfenx-gate-licensed-runtime/qualification/'+name).read(),(ROOT/'evidence/qualification-status-v1/sequence-7'/name).read_bytes())

    def test_native_mirror_matches_the_accepted_executable(self):
        import gzip
        status, _ = authenticate()
        mirror = ROOT/'gate/downloads/sfcs-verifier-20261116'
        compressed = mirror/'julian-linux-x86_64.gz'
        expected = dict((name, digest) for digest, name in (line.split('  ', 1) for line in (mirror/'SHA256SUMS').read_text().splitlines()))
        self.assertEqual(hashlib.sha256(compressed.read_bytes()).hexdigest(), expected[compressed.name])
        digest = hashlib.sha256()
        size = 0
        with gzip.open(compressed, 'rb') as stream:
            while chunk := stream.read(1024*1024):
                size += len(chunk)
                self.assertLessEqual(size, 69057384)
                digest.update(chunk)
        self.assertEqual(size, 69057384)
        self.assertEqual('sha256:'+digest.hexdigest(), status['verifiers'][0]['sha256'])
        self.assertEqual(digest.hexdigest(), expected['julian-linux-x86_64'])

    def test_modified_signature_or_feed_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)
            shutil.copytree(ROOT/'evidence/qualification-status-v1',root/'evidence/qualification-status-v1')
            shutil.copytree(ROOT/'.well-known',root/'.well-known')
            manifest=root/'evidence/qualification-status-v1/sequence-10/status.json';raw=manifest.read_bytes()
            manifest.write_bytes(raw+b' ')
            with self.assertRaises(subprocess.CalledProcessError):authenticate(root)
            manifest.write_bytes(raw);(root/'.well-known/mfenx-qualification-status-v1.json').write_bytes(raw+b' ')
            with self.assertRaises(ValueError):authenticate(root)
            (root/'.well-known/mfenx-qualification-status-v1.json').write_bytes(raw)
            source=root/'evidence/qualification-status-v1/sequence-10/benchmark_bundle_admission.py'
            source.write_bytes(source.read_bytes()+b'\n')
            with self.assertRaisesRegex(ValueError,'reproduction source'):authenticate(root)
            source.write_bytes(source.read_bytes()[:-1])
            errata=root/'docs/qualification/errata-20261117'
            shutil.copytree(ROOT/'docs/qualification/errata-20261117',errata)
            procedure=errata/'operator-procedure.md';procedure.write_bytes(procedure.read_bytes()+b'\n')
            with self.assertRaisesRegex(ValueError,'erratum digest'):authenticate(root)

    def test_operator_qualification_procedure_has_no_organizational_review_gate(self):
        page=(ROOT/'docs/qualification/index.html').read_text()
        procedure=(ROOT/'docs/qualification/operator-procedure.md').read_text()
        for obsolete in ('Independent institutional validation','Requires another organization','independent institutional review','7. Independent reproduction'):
            self.assertNotIn(obsolete,page)
            self.assertNotIn(obsolete,procedure)
        self.assertIn('7. Operator reproduction',procedure)
        self.assertIn('operator-run checks',page)

    def test_changed_reference_source_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)
            for source in ['evidence/qualification-status-v1','.well-known','docs/qualification','gate/downloads/confidential-reference-20261118']:
                shutil.copytree(ROOT/source,root/source)
            authenticate(root)
            source=root/'evidence/qualification-status-v1/sequence-10/private-workload/activation-issuer.py'
            source.write_bytes(source.read_bytes()+b'\n')
            with self.assertRaisesRegex(ValueError,'reference source'):authenticate(root)

    def test_changed_publication_observation_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)
            for source in ['evidence/qualification-status-v1','.well-known','docs/qualification','gate/downloads/confidential-reference-20261118']:
                shutil.copytree(ROOT/source,root/source)
            authenticate(root)
            report=root/'evidence/qualification-status-v1/sequence-10/protected-publication.json'
            report.write_bytes(report.read_bytes()+b'\n')
            with self.assertRaises(subprocess.CalledProcessError):authenticate(root)

    def test_modified_composed_serving_observation_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)
            for source in ['evidence/qualification-status-v1','.well-known','docs/qualification/errata-20261117']:
                shutil.copytree(ROOT/source,root/source)
            report=root/'evidence/qualification-status-v1/sequence-10/composition-observation.json'
            report.write_bytes(report.read_bytes()+b' ')
            with self.assertRaises(subprocess.CalledProcessError):authenticate(root)

    def test_kit_inventory_signature_and_snapshot_binding(self):
        packet=ROOT/'gate/downloads/qualification/sequence-10'
        sums=(packet/'SHA256SUMS').read_bytes();expected,name=sums.decode().strip().split('  ',1)
        self.assertEqual(hashlib.sha256((packet/name).read_bytes()).hexdigest(),expected)
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);message=root/'message';message.write_bytes(b'MFENX-SFCS-RELEASE-CHECKSUMS-V1\n'+sums)
            subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(packet/'publisher.pem'),'-rawin','-in',str(message),'-sigfile',str(packet/'SHA256SUMS.sig')],capture_output=True,check=True,timeout=10)
            with tarfile.open(packet/name) as archive:archive.extractall(root/'kit',filter='data')
            kit=root/'kit';inventory=(kit/'SHA256SUMS').read_bytes();message.write_bytes(b'MFENX-SFCS-RELEASE-CHECKSUMS-V1\n'+inventory)
            subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(packet/'publisher.pem'),'-rawin','-in',str(message),'-sigfile',str(kit/'SHA256SUMS.sig')],capture_output=True,check=True,timeout=10)
            for line in inventory.decode().splitlines():
                expected,name=line.split('  ',1);self.assertEqual(hashlib.sha256((kit/name).read_bytes()).hexdigest(),expected)
            for name in ['status.json','status.sig','publisher.pem']:
                self.assertEqual((kit/'qualification'/name).read_bytes(),(ROOT/'evidence/qualification-status-v1/sequence-10'/name).read_bytes())

    @unittest.skipUnless(os.environ.get('MFENX_QUALIFICATION_NATIVE'),'requires pinned native executable and CPython 3.13')
    def test_actual_fresh_install_acceptance_and_rejection(self):
        import sys
        with tempfile.TemporaryDirectory(prefix='mfenx-qualification-') as temporary:
            root=Path(temporary);kit=root/'kit';kit.mkdir()
            with tarfile.open(ROOT/'gate/downloads/qualification/sequence-10/qualification-kit-v1-sequence-10.tar.gz') as archive:archive.extractall(kit,filter='data')
            args=[sys.executable,str(kit/'install.py'),'--expected-publisher-sha256','sha256:'+PIN,'--minimum-sequence','10','--output',str(root/'installed'),'--state-directory',str(root/'state'),'--verifier',os.environ['MFENX_QUALIFICATION_NATIVE']]
            result=subprocess.run(args,capture_output=True,text=True,timeout=240)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)
            observed=json.loads(result.stdout)
            self.assertEqual([c['accepted'] for c in observed['checks']],[True,True,False,False,False])
            self.assertEqual(observed['deployment_authorization'],'NOT_PERFORMED')
            # Bad root and modified installer dependencies must fail before installation.
            for case in ['root','inventory']:
                changed=list(args);changed[changed.index('--output')+1]=str(root/('denied-'+case))
                if case=='root':changed[changed.index('--expected-publisher-sha256')+1]='sha256:'+'0'*64
                else:(kit/'requirements.txt').write_text('unapproved-package==1\n')
                failure=subprocess.run(changed,capture_output=True,text=True,timeout=30)
                self.assertNotEqual(failure.returncode,0);self.assertFalse((root/('denied-'+case)).exists())

if __name__=='__main__':unittest.main()
