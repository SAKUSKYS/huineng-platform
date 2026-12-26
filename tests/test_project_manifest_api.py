"""Running version reports are local, read-only and independent of tenant data."""

from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from provider.architecture import Architecture
from provider.server import ProviderServer
from server import Handler, HOST, HuinengServer
from supervision.config import Target


PATH = "/api/management/v1/manifest"
RELEASE = dict(projectId="power-room", release="2.3.4", frontendVersion="2.3.1", backendVersion="2.3.2",
               schemaVersion="1", digest="a" * 64, managementApi="v1")


def request(server, path=PATH, method="GET", body=None, **headers):
    with closing(HTTPConnection(HOST, server.server_port, timeout=3)) as client:
        client.request(method, path, body=body, headers=headers)
        with client.getresponse() as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None, response.headers


class ManifestTests(unittest.TestCase):
    def start(self, server):
        self.enterContext(server)
        worker = Thread(target=server.serve_forever, args=(0.01,))
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(server.shutdown)
        return server

    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        station = HuinengServer(0, self.root / "private.sqlite3", instance_id="room")
        # The process-wide sqlite guard below targets the manifest handler. A concurrent
        # daily-report job may otherwise trip it while loading its own persisted plan.
        self.enterContext(patch.object(station.reports, "start"))
        self.enterContext(patch.object(station.project_runtime, "start"))
        self.customer = self.start(station)

    def test_no_database_or_credentials_needed(self):
        with patch("server.sqlite3.connect", side_effect=AssertionError):
            status, workspace, headers = request(self.customer)
            self.assertEqual((status, headers["Cache-Control"]), (200, "no-store"))
            self.assertNotIn("Set-Cookie", headers)
            common = dict(role="customer", instanceId="room", managementApi="v1",
                          capabilities=["service-health", "service-inventory"])
            self.assertEqual(workspace, dict.fromkeys(RELEASE) | common | dict(mode="workspace"))
            self.customer.project_release = RELEASE | dict(path=str(self.root), password="secret", sites=["secret"])
            status, data, _ = request(self.customer, Cookie="secret", Authorization="secret")
            self.assertEqual(status, 200)
            self.assertEqual(data, common | RELEASE | dict(mode="release"))

    def test_read_only_same_origin(self):
        for headers in ({"Origin": "null"}, {"Sec-Fetch-Site": "cross-site"}, {"Host": "untrusted"},
                        {"Forwarded": "for=local"}, {"X-Forwarded-For": HOST}):
            self.assertEqual(request(self.customer, **headers)[0], 403)
        for method in ("PUT", "PATCH", "DELETE", "POST", "OPTIONS", "HEAD"):
            status, _, headers = request(self.customer, method=method)
            self.assertEqual((status, headers["Allow"]), (405, "GET"))
        self.assertEqual(request(self.customer, PATH + "?projectId=other")[0], 400)
        self.assertEqual(request(self.customer, body=b"{}")[0], 400)
        for field in RELEASE:
            self.customer.project_release = RELEASE | {field: "../private"}
            status, data, _ = request(self.customer)
            self.assertEqual(status, 503)
            self.assertNotIn("private", str(data))

    def test_mixed_versions_restriction_failure_and_recovery(self):
        self.customer.project_release = RELEASE
        old = self.start(HuinengServer(0, self.root / "old.db", instance_id="old"))

        class LegacyHandler(Handler):
            def serve_api(self, path, query):
                if path == PATH:
                    return self.send_json({}, 404)
                return super().serve_api(path, query)

        old.RequestHandlerClass = LegacyHandler
        monitor = self.start(ProviderServer(0, old.server_port))  # no monitor behind this proxy
        targets = [Target("customer", s.instance_id, s.instance_id, s.server_port) for s in (self.customer, old)]
        targets.append(Target("monitor", "monitor", "monitor", monitor.server_port))
        architecture = Architecture(targets, 2, 0.5)
        provider = self.start(ProviderServer(0, monitor.server_port, architecture=architecture))

        def snapshot():
            status, data, _ = request(provider, "/api/architecture")
            self.assertEqual(status, 200)
            self.assertNotIn("private", str(data))
            self.assertFalse(data["monitorAvailable"])
            current, legacy, _ = data["services"]
            self.assertEqual(legacy["manifest"], dict(status="unsupported"))
            self.assertEqual(legacy["inventory"]["access"], "demo")
            return current

        with patch.object(self.customer.identity, "restricted", return_value=True):
            current = snapshot()
            self.assertEqual(current["inventory"]["sites"], [])
            self.assertEqual(current["inventory"]["access"], "restricted")
            for key, value in RELEASE.items():
                self.assertEqual(current["manifest"][key], value)
        good = self.customer.management_manifest()
        for change in (dict(instanceId="old"), dict(projectId="C:\\private"), dict(managementApi="v2"),
                       dict(digest="private"), dict(release=["private"]), dict(extra="x" * 4096)):
            with patch.object(self.customer, "management_manifest", return_value=good | change):
                self.assertEqual(snapshot()["manifest"], dict(status="invalid"))
        with patch.object(self.customer, "management_manifest", return_value=good | dict(
                capabilities=["service-health", "private"], secret="private")):
            self.assertEqual(snapshot()["manifest"]["capabilities"], ["service-health"])
        self.customer.shutdown()
        self.customer.server_close()
        self.assertEqual(snapshot()["manifest"], dict(status="unavailable"))


if __name__ == "__main__":
    unittest.main()
