"""Independently authenticate the current packet and its exact wheel inventory."""
import hashlib
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from tests.test_gate_runtime_delivery import ROOT, DOMAIN, PUBLISHER, ISSUER

class CurrentRuntimeDelivery(unittest.TestCase):
    def test_current_signature_package_and_license_authority(self):
        packet=ROOT/'gate/downloads/runtime-0.4.0'
        raw=(packet/'delivery-manifest.json').read_bytes();manifest=json.loads(raw)
        self.assertEqual(manifest['version'],'0.4.0');self.assertEqual(manifest['sequence'],2)
        self.assertEqual(manifest['publisher_key_sha256'],'sha256:'+PUBLISHER)
        self.assertEqual(manifest['license_issuer']['public_key_sha256'],'sha256:'+ISSUER)
        self.assertEqual(manifest['archive']['sha256'],'sha256:c672fe3666e5de0c9df2c49561a491a40153222330ded18ffaf47d410d18972a')
        der=subprocess.run(['openssl','pkey','-pubin','-in',str(packet/'publisher.pem'),'-outform','DER'],check=True,capture_output=True,timeout=10).stdout
        self.assertEqual(hashlib.sha256(der).hexdigest(),PUBLISHER)
        with tempfile.TemporaryDirectory() as tmp:
            message=Path(tmp)/'message'
            command=['openssl','pkeyutl','-verify','-pubin','-inkey',str(packet/'publisher.pem'),'-rawin','-in',str(message),'-sigfile',str(packet/'delivery-manifest.sig')]
            message.write_bytes(DOMAIN+raw)
            self.assertEqual(subprocess.run(command,capture_output=True,timeout=10).returncode,0)
            for changed in [raw,DOMAIN+raw+b'\n',DOMAIN+raw.replace(b'"sequence":2',b'"sequence":1')]:
                message.write_bytes(changed)
                self.assertNotEqual(subprocess.run(command,capture_output=True,timeout=10).returncode,0)
        for key in ['archive','verifier']:
            entry=manifest[key];data=(packet/entry['name']).read_bytes()
            self.assertEqual(len(data),entry['bytes']);self.assertEqual('sha256:'+hashlib.sha256(data).hexdigest(),entry['sha256'])
        with tarfile.open(packet/manifest['archive']['name']) as archive:
            members=archive.getmembers()
            self.assertTrue(all(m.isfile() and not Path(m.name).is_absolute() and '..' not in Path(m.name).parts for m in members))
            prefix='mfenx-gate-licensed-runtime/'
            wheels=[m for m in members if m.name.startswith(prefix+'wheelhouse/')]
            self.assertEqual(len(wheels),22)
            sdk=archive.extractfile(prefix+'wheelhouse/mfenx_gate-1.1.0-py3-none-any.whl').read()
            self.assertEqual(hashlib.sha256(sdk).hexdigest(),'10335a8d924709a04ec8e8e21edbe71db80911509ac35187d4ffc5f6cbe8e38a')
            self.assertIn(prefix+'docs/customer-authority-enrollment.md',{m.name for m in members})
        self.assertNotEqual(PUBLISHER,ISSUER)

class QualifiedRuntimeDelivery(unittest.TestCase):
    def test_current_packet_authenticates_exact_sdk_and_frozen_status(self):
        packet=ROOT/'gate/downloads/runtime-0.5.0'
        raw=(packet/'delivery-manifest.json').read_bytes();manifest=json.loads(raw)
        self.assertEqual((manifest['version'],manifest['sequence']),('0.5.0',7))
        self.assertEqual(manifest['publisher_key_sha256'],'sha256:'+PUBLISHER)
        self.assertEqual(manifest['license_issuer']['public_key_sha256'],'sha256:'+ISSUER)
        der=subprocess.run(['openssl','pkey','-pubin','-in',str(packet/'publisher.pem'),'-outform','DER'],check=True,capture_output=True,timeout=10).stdout
        self.assertEqual(hashlib.sha256(der).hexdigest(),PUBLISHER)
        archive=packet/manifest['archive']['name']
        self.assertEqual('sha256:'+hashlib.sha256(archive.read_bytes()).hexdigest(),manifest['archive']['sha256'])
        self.assertEqual(archive.stat().st_size,manifest['archive']['bytes'])
        with tempfile.TemporaryDirectory() as temporary:
            message=Path(temporary)/'message';message.write_bytes(DOMAIN+raw)
            result=subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(packet/'publisher.pem'),'-rawin','-in',str(message),'-sigfile',str(packet/'delivery-manifest.sig')],capture_output=True,timeout=10)
            self.assertEqual(result.returncode,0)
        with tarfile.open(archive) as package:
            prefix='mfenx-gate-licensed-runtime/'
            self.assertEqual(hashlib.sha256(package.extractfile(prefix+'wheelhouse/mfenx_gate-1.2.0-py3-none-any.whl').read()).hexdigest(),'685d0d3a886e346be5bfec37001392e53e9420279ccfc8841854317ec681d768')
            bundled=package.extractfile(prefix+'qualification/status.json').read()
            self.assertEqual(hashlib.sha256(bundled).hexdigest(),'f0b9bb9b673b6e17ea882b238ca57976e1f506e739cdee19a66456ee540c4665')
            self.assertEqual(bundled,(ROOT/'evidence/qualification-status-v1/sequence-5/status.json').read_bytes())
            current=json.loads((ROOT/'.well-known/mfenx-qualification-status-v1.json').read_bytes())
            self.assertGreater(current['sequence'],json.loads(bundled)['sequence'])
            guide=(ROOT/'docs/runtime/index.html').read_text()
            self.assertIn('Refresh the signed status before activation',guide)
            self.assertIn('/evidence/qualification-status-v1/sequence-6/operator-procedure.md',guide)
            self.assertIn('Sequence 7',guide)

if __name__=='__main__':unittest.main()
