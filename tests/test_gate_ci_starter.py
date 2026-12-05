"""Check the published CI starter with public demonstration trust only."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
STARTER = PUBLIC / "docs/model-release.yml"
WHEEL = PUBLIC / "gate/downloads/mfenx_gate-1.4.0-py3-none-any.whl"
FIXTURE = PUBLIC / "verify/example"
WHEEL_SHA = "be706a687417eb7c00042555706b928c266066709fe2912e16a296a40c9ece77"
DEMO_CONTRACT = "sha256:31587e9fc67667b1640703b97aa7fdaa452d35e3a8a845c3ddc7375c0f1f5ff2"
CHECKOUT_SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1"


class GateCIStarter(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = STARTER.read_text()
        cls.key = base64.b64encode((FIXTURE / "issuer-public.der").read_bytes()).decode()
        cls.scripts = [textwrap.dedent(block) for block in re.findall(
            r"        run: \|\n((?:          .*\n|\n)+)", cls.source)]
        cls.install, cls.trust_script, cls.verify_script = cls.scripts
        package = tempfile.TemporaryDirectory()
        cls.addClassCleanup(package.cleanup)
        cls.environment = Path(package.name) / "mfenx-gate"
        # Install the wheel's real console entry point offline. The test interpreter
        # supplies cryptography, as in other site verification tests.
        subprocess.run([sys.executable, "-m", "pip", "install", "--target", cls.environment,
                        "--no-index", "--no-deps", WHEEL],
                       check=True, capture_output=True)

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        (self.directory / "mfenx-gate").symlink_to(self.environment, target_is_directory=True)
        self.receipt = self.directory / "release/release-receipt.json"
        self.model = self.directory / "release/model.onnx"
        self.receipt.parent.mkdir()
        for path in (self.receipt, self.model):
            shutil.copyfile(FIXTURE / path.name, path)
        self.env = {**os.environ, "RUNNER_TEMP": str(self.directory), "PYTHONPATH": str(self.environment),
                    "MFENX_TRUST_SPKI": self.key, "MFENX_APPROVED_CONTRACT": DEMO_CONTRACT,
                    "MFENX_RECEIPT": "release/release-receipt.json", "MFENX_MODEL": "release/model.onnx"}

    def run_step(self, script, **overrides):
        return subprocess.run(["bash", "-c", script], cwd=self.directory,
                              env={**self.env, **overrides}, capture_output=True, text=True, timeout=20)

    def test_immutable_dependencies_and_read_only_manual_scope(self):
        self.assertEqual(hashlib.sha256(WHEEL.read_bytes()).hexdigest(), WHEEL_SHA)
        self.assertEqual(re.findall(r"^        uses: (.+)$", self.source, re.M), [
            "actions/checkout@" + CHECKOUT_SHA])
        self.assertIn("on:\n  workflow_dispatch:\n", self.source)
        self.assertIn("permissions:\n  contents: read\n", self.source)
        self.assertIn("    environment: model-release\n", self.source)
        self.assertIn("          persist-credentials: false\n", self.source)
        self.assertIn("ref: ${{ github.event.repository.default_branch }}", self.source)
        self.assertIn(WHEEL_SHA, self.source)
        self.assertIn("sha256sum --check --strict", self.source)
        self.assertIn("--max-time 60 --max-filesize 10485760", self.source)
        for forbidden in ("pull_request:", "pull_request_target:", "contents: write", "id-token: write", "continue-on-error", "secrets.", "@v1", "admit-onnx", "keygen"):
            self.assertNotIn(forbidden, self.source)
        self.assertIn("MFENX_RECEIPT: release/release-receipt.json", self.source)
        self.assertIn("MFENX_MODEL: release/model.onnx", self.source)
        self.assertEqual(self.source.count("MFENX_APPROVED_CONTRACT: ${{ vars.MODEL_RELEASE_CONTRACT_SHA256 }}"), 2)
        self.assertIn("MFENX_TRUST_SPKI: ${{ vars.MODEL_RELEASE_TRUST_SPKI_BASE64 }}", self.source)

    def test_shell_blocks_parse_without_execution(self):
        for script in self.scripts:
            result = subprocess.run(["bash", "-n"], input=script, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_valid_fixture_has_explicit_no_replay_result(self):
        self.assertEqual(self.run_step(self.trust_script).returncode, 0)
        self.assertEqual((self.directory / "mfenx-issuer.der").read_bytes(), (FIXTURE / "issuer-public.der").read_bytes())
        result = self.run_step(self.verify_script)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["status"], "ATTESTATION_VERIFIED")
        self.assertEqual(data["artifactStatus"], "MATCH")
        self.assertEqual(data["contractStatus"], "MATCH")
        self.assertEqual(data["replayStatus"], "NOT_PERFORMED")

    def test_missing_or_malformed_protected_configuration_fails(self):
        for overrides in ({"MFENX_TRUST_SPKI": ""}, {"MFENX_TRUST_SPKI": "not base64!"},
                          {"MFENX_APPROVED_CONTRACT": ""}, {"MFENX_APPROVED_CONTRACT": "--help"},
                          {"MFENX_APPROVED_CONTRACT": "sha256:" + "A" * 64}):
            with self.subTest(overrides=overrides):
                self.assertNotEqual(self.run_step(self.trust_script, **overrides).returncode, 0)

    def test_wrong_policy_changed_model_and_option_like_inputs_fail(self):
        self.assertEqual(self.run_step(self.trust_script).returncode, 0)
        for field in ("MFENX_RECEIPT", "MFENX_MODEL", "MFENX_APPROVED_CONTRACT"):
            with self.subTest(field=field):
                self.assertNotEqual(self.run_step(self.verify_script, **{field: "--help"}).returncode, 0)
        self.assertNotEqual(self.run_step(self.verify_script, MFENX_APPROVED_CONTRACT="sha256:" + "0" * 64).returncode, 0)
        original = self.model.read_bytes()
        self.model.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
        self.assertNotEqual(self.run_step(self.verify_script).returncode, 0)

    def test_changed_signed_statement_fails(self):
        self.assertEqual(self.run_step(self.trust_script).returncode, 0)
        data = json.loads(self.receipt.read_bytes())
        data["statement"]["id"] += "-changed"
        self.receipt.write_text(json.dumps(data))
        self.assertNotEqual(self.run_step(self.verify_script).returncode, 0)

    def test_different_valid_issuer_key_fails(self):
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        public_key = ec.generate_private_key(ec.SECP256R1()).public_key()
        der = public_key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        self.assertEqual(self.run_step(self.trust_script, MFENX_TRUST_SPKI=base64.b64encode(der).decode()).returncode, 0)
        self.assertNotEqual(self.run_step(self.verify_script).returncode, 0)

    def test_docs_explain_setup_and_verification_boundary(self):
        docs = (PUBLIC / "docs/index.html").read_text()
        for text in ('href="/docs/model-release.yml" download', "MODEL_RELEASE_TRUST_SPKI_BASE64",
                     "MODEL_RELEASE_CONTRACT_SHA256", "protected default branch", "required",
                     "No\n            signing private key", "replayStatus: NOT_PERFORMED", "exact bytes that passed"):
            self.assertIn(text, docs)


if __name__ == "__main__":
    unittest.main()
