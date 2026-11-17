"""Retired routes require observed absence, not an unavailable edge response."""
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

from scripts import verify_live as live


class BlockedRouteVerification(unittest.TestCase):
    origin = "https://mfenx.com"
    route = "/retired-fixture"

    def verify(self, responses):
        with patch.object(live, "BLOCKED_ROUTES", (self.route,)), \
                patch.object(live, "request_bytes", side_effect=responses) as request, \
                patch.object(live.time, "sleep") as sleep:
            errors = live.verify_blocked(self.origin)
        return errors, request.call_count, sleep.call_args_list

    def response(self, status, host=None):
        return status, b"fixture", (host or self.origin) + self.route

    def test_transient_unavailability_requires_subsequent_actual_404(self):
        errors, calls, sleeps = self.verify([self.response(503), self.response(429), self.response(404)])
        self.assertEqual(errors, [])
        self.assertEqual(calls, 3)
        self.assertEqual([call.args[0] for call in sleeps], [1.0, 2.0])

    def test_persistent_unavailability_fails_after_bounded_attempts(self):
        errors, calls, sleeps = self.verify([self.response(503)] * 4)
        self.assertEqual(calls, 4)
        self.assertEqual(len(sleeps), 3)
        self.assertEqual(errors, [self.route + ": expected HTTP 404, received 503"])

    def test_exposed_retired_content_cannot_be_hidden_by_a_later_404(self):
        errors, calls, _ = self.verify([self.response(200), self.response(404)])
        self.assertEqual(calls, 1)
        self.assertEqual(errors, [self.route + ": expected HTTP 404, received 200"])

    def test_external_404_is_not_absence_on_the_canonical_host(self):
        errors, calls, _ = self.verify([self.response(404, "https://outside.invalid")])
        self.assertEqual(calls, 1)
        self.assertIn("redirected outside canonical origin", errors[0])

    def test_http_downgrade_cannot_establish_absence(self):
        errors, calls, _ = self.verify([self.response(404, "http://mfenx.com")])
        self.assertEqual(calls, 1)
        self.assertIn("redirected outside canonical origin", errors[0])

    def test_published_content_requires_the_canonical_https_origin(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            asset = root / "asset"; asset.write_bytes(b"approved bytes")
            for origin, passes in [(self.origin, True), ("http://mfenx.com", False),
                                   ("https://outside.invalid", False)]:
                with self.subTest(origin=origin), patch.object(live, "request_bytes",
                        return_value=(200, asset.read_bytes(), origin + "/asset")):
                    error = live.verify_file(root, self.origin, asset)
                    if passes:
                        self.assertIsNone(error)
                    else:
                        self.assertIn("redirected outside canonical origin", error)

    def test_network_failure_can_recover_only_to_observed_404(self):
        errors, calls, _ = self.verify([URLError("edge unavailable"), self.response(404)])
        self.assertEqual(errors, [])
        self.assertEqual(calls, 2)

    def test_boundary_is_observed_before_bulk_download_and_failures_are_retained(self):
        for boundary_errors in ([], ['retired route unavailable']):
            with self.subTest(errors=boundary_errors), tempfile.TemporaryDirectory() as temporary:
                root=Path(temporary);asset=root/'index.html';asset.write_text('approved')
                events=[]
                def boundary(origin):events.append('boundary');return list(boundary_errors)
                def verify(root,origin,path):events.append('asset');return None
                with patch('sys.argv',['verify_live','--root',str(root),'--origin',self.origin,'--workers','1']), \
                        patch.object(live,'wait_for_release'), \
                        patch.object(live,'verify_blocked',side_effect=boundary), \
                        patch.object(live,'verify_file',side_effect=verify):
                    self.assertEqual(live.main(),1 if boundary_errors else 0)
                self.assertEqual(events,['boundary','asset'])

    def test_persistent_network_failure_is_not_a_passing_boundary(self):
        errors, calls, _ = self.verify([TimeoutError("edge unavailable")] * 4)
        self.assertEqual(calls, 4)
        self.assertIn("request failed", errors[0])


if __name__ == "__main__":
    unittest.main()
