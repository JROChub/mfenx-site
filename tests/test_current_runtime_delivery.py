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

if __name__=='__main__':unittest.main()
