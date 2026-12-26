"""Architecture gateway tests using disposable loopback servers and deployment files."""

from contextlib import closing
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch

from platform_stack import Deployment, HOST
from provider.server import ProviderServer
from service_health import utc


def request(server, path="/api/architecture", method="GET", body=None, **headers):
    with closing(HTTPConnection(HOST, server.server_port, timeout=4)) as connection:
        connection.request(method, path, body=body, headers=headers)
        with connection.getresponse() as response:
            raw = response.read()
            if raw and response.headers.get_content_type() == "application/json":
                raw = json.loads(raw)
            return response.status, raw


class Upstream(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.calls.append((self.path, self.headers))
        if self.server.code == 0:
            time.sleep(1)
            return
        data = json.dumps(self.server.payload).encode()
        self.send_response(self.server.code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        if self.server.code == 302:
            self.send_header("Location", f"http://{HOST}:{self.server.server_port}/other")
        self.end_headers()
        try:
            self.wfile.write(data)
        except ConnectionError:
            pass


class ArchitectureTests(unittest.TestCase):
    def start(self, server):
        self.enterContext(server)
        thread = Thread(target=server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        return server

    def upstream(self):
        server = self.start(ThreadingHTTPServer((HOST, 0), Upstream))
        server.calls, server.code = [], 200
        return server

    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.east, self.west, self.monitor = self.upstream(), self.upstream(), self.upstream()
        with socket.socket() as sock:
            sock.bind((HOST, 0))
            provider_port = sock.getsockname()[1]
        services = [dict(role="provider", id="main", name="主平台", port=provider_port)]
        now = utc(time.time())
        for name, server in (("east", self.east), ("west", self.west)):
            services.append(dict(role="customer", id=name, name=name, tenantId="park", tenantName="园区",
                                 port=server.server_port, db=str(root / name / "sensitive.sqlite3")))
            point = dict(id="in1.p", name="功率", unit="kW", value=0, quality="good", sampledAt=now,
                         token="sensitive")
            device = dict(id="in1", name="进线", online=True, points=[point])
            server.payload = dict(role="customer", instanceId=name, port=server.server_port,
                                  generatedAt=now, access="demo", password="sensitive",
                                  sites=[dict(id="site", name=name, devices=[device])])
        config = root / "deployment.json"
        config.write_text(json.dumps(dict(services=services, monitorPort=self.monitor.server_port,
                                          monitorDb=str(root / "monitor.db"), intervalSeconds=2,
                                          timeoutSeconds=0.4)), encoding="utf-8")
        self.plan = Deployment(config)
        self.provider = self.start(self.plan.service(self.plan.provider))
        rows = [dict(**t.public(), status="healthy", checkedAt=now, latencyMs=2,
                     components=[dict(key="api", status="healthy", message="sensitive")])
                for t in self.plan.targets]
        self.monitor.payload = dict(generatedAt=now, services=rows, events=[{"message": "sensitive"}])

    def snapshot(self):
        status, result = request(self.provider, Cookie="private", Authorization="private")
        self.assertEqual(status, 200)
        self.assertNotIn("sensitive", str(result))
        self.assertEqual([s["id"] for s in result["services"]], ["main", "east", "west", "monitor"])
        return result

    def test_feature_gate_and_read_only_origin(self):
        standalone = self.start(ProviderServer(0, self.monitor.server_port))
        self.assertNotIn(b"data-architecture", request(standalone, "/")[1])
        self.assertEqual(request(standalone)[0], 503)
        self.assertIn(b'data-architecture="enabled"', request(self.provider, "/")[1])
        self.assertEqual(request(self.provider, method="POST")[0], 405)
        self.assertEqual(request(self.provider, body="{}")[0], 400)
        self.assertEqual(request(self.provider, Origin="http://example.com")[0], 403)
        self.assertEqual(request(self.provider, "/api/architecture?url=http://example.com/")[0], 404)
        self.assertFalse(self.monitor.calls or self.east.calls or self.west.calls)

    def test_managed_only_resource_requirements(self):
        root = self.plan.config.parent
        site = root / "provider/site"
        site.mkdir(parents=True)
        for name in ("index.html", "status.html", "status.js", "status.css", "architecture.css",
                     "architecture-flow.js", "architecture-flow.css", "gateway-points.js", "gateway-points.css",
                     "topology.js", "topology.css", "app.js", "desk.js", "desk.css"):
            (site / name).write_text("test", encoding="utf-8")
        self.provider.site = site
        standalone = self.start(ProviderServer(0, self.monitor.server_port, site=site))
        with patch("platform_stack.ROOT", root):
            self.plan.validate_resources([self.plan.monitor])
            with self.assertRaisesRegex(ValueError, "architecture.js"):
                self.plan.validate_resources([self.plan.provider])
            self.assertEqual(request(self.provider, "/api/service-health")[1]["status"], "degraded")
            self.assertEqual(request(standalone, "/api/service-health")[1]["status"], "healthy")
            (site / "architecture.js").write_text("test", encoding="utf-8")
            self.plan.validate_resources([self.plan.provider])
            self.assertEqual(request(self.provider, "/api/service-health")[1]["status"], "healthy")

    def test_real_inventory_survives_monitor_shutdown(self):
        for stub in (self.east, self.west, self.monitor):
            stub.shutdown()
            stub.server_close()
        for customer in self.plan.customers:
            self.start(self.plan.service(customer))
        monitor = self.start(self.plan.service(self.plan.monitor))
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            result = self.snapshot()
            if result["services"][1]["status"] in ("healthy", "degraded"):
                break
            time.sleep(0.05)
        self.assertTrue(result["monitorAvailable"])
        self.assertIn(result["services"][1]["status"], ("healthy", "degraded"))
        monitor.shutdown()
        monitor.server_close()
        result = self.snapshot()
        self.assertFalse(result["monitorAvailable"])
        for customer in result["services"][1:3]:
            self.assertEqual(customer["status"], "unknown")
            site, = customer["inventory"]["sites"]
            points = [p["id"] for device in site["devices"] for p in device["points"]]
            self.assertIn("in1.p", points)

    def test_bound_targets_only_and_no_forwarded_credentials(self):
        self.monitor.payload["services"][1]["name"] = "sensitive"
        self.monitor.payload["services"].append(dict(id="extra", name="sensitive"))
        result = self.snapshot()
        self.assertTrue(result["monitorAvailable"])
        self.assertEqual(result["intervalSeconds"], 2)
        main, east, west, monitor = result["services"]
        self.assertIsNone(main["inventory"])
        self.assertIsNone(monitor["inventory"])
        for service in (east, west):
            self.assertEqual(service["status"], "healthy")
            self.assertEqual(service["tenantId"], "park")
            site, = service["inventory"]["sites"]
            self.assertEqual(site["name"], service["name"])
            self.assertEqual(site["devices"][0]["points"][0]["value"], 0)
        for server in (self.monitor, self.east, self.west):
            expected = ["/api/service-status"] if server is self.monitor else [
                "/api/service-inventory", "/api/management/v1/manifest"]
            self.assertCountEqual([path for path, _ in server.calls], expected)
            for _, headers in server.calls:
                self.assertNotIn("Cookie", headers)
                self.assertNotIn("Authorization", headers)
        self.assertFalse(any(p.exists() for p in self.plan.databases.values()))

    def test_outage_and_no_cached_demo_after_restriction(self):
        self.assertEqual(self.snapshot()["services"][1]["inventory"]["access"], "demo")
        self.monitor.code = 503
        self.west.code = 0
        self.east.payload["access"] = "restricted"
        result = self.snapshot()
        self.assertFalse(result["monitorAvailable"])
        self.assertTrue(all(s["status"] == "unknown" for s in result["services"]))
        east, west = result["services"][1:3]
        self.assertEqual(east["inventory"]["access"], "restricted")
        self.assertEqual(east["inventory"]["sites"], [])
        self.assertEqual(west["inventory"], dict(access="unavailable", generatedAt=None, sites=[]))

    def test_stale_or_mismatched_samples_and_redirect(self):
        rows = self.monitor.payload["services"]
        rows[1]["tenantId"] = "other"
        rows[2]["checkedAt"] = utc(time.time() - 10)
        self.east.code = 302
        main, east, west, _ = self.snapshot()["services"]
        self.assertEqual(main["status"], "healthy")
        self.assertEqual(east["status"], "unknown")
        self.assertEqual(west["status"], "unknown")
        self.assertCountEqual([path for path, _ in self.east.calls],
                              ["/api/service-inventory", "/api/management/v1/manifest"])
        self.assertEqual(east["inventory"]["access"], "unavailable")
        self.assertEqual(west["inventory"]["access"], "demo")
        rows[-1]["port"] = self.east.server_port
        self.assertFalse(self.snapshot()["monitorAvailable"])

    def test_invalid_inventory_fails_only_that_instance(self):
        valid = self.east.payload
        for change in (dict(instanceId="west"), dict(port=self.west.server_port), dict(role="provider"),
                       dict(generatedAt=utc(time.time() - 90)), dict(access="other"), dict(sites=[{}] * 17),
                       dict(sites=[dict(id="site", name="C:\\sensitive", devices=[])]),
                       dict(sites=[dict(id="x", name="x", devices=[{}] * 129)]),
                       dict(extra="x" * 262144)):
            self.east.payload = valid | change
            east, west = self.snapshot()["services"][1:3]
            self.assertEqual(east["inventory"]["access"], "unavailable")
            self.assertEqual(west["inventory"]["access"], "demo")
            self.assertEqual(east["status"], "healthy")
        self.east.payload = valid
        valid["sites"][0]["devices"][0]["points"][0]["value"] = float("nan")
        self.assertEqual(self.snapshot()["services"][1]["inventory"]["access"], "unavailable")

    def test_ratio_units_do_not_allow_paths_or_missing_good_sample_times(self):
        point = self.east.payload["sites"][0]["devices"][0]["points"][0]
        for unit in ("mm/s", "m³/h", "W/m²"):
            point["unit"] = unit
            self.assertEqual(self.snapshot()["services"][1]["inventory"]["access"], "demo")
        point["unit"] = "../file"
        self.assertEqual(self.snapshot()["services"][1]["inventory"]["access"], "unavailable")
        point.update(unit="kW", sampledAt=None)
        self.assertEqual(self.snapshot()["services"][1]["inventory"]["access"], "unavailable")
        point.update(quality="bad", value=None)
        self.assertEqual(self.snapshot()["services"][1]["inventory"]["access"], "demo")


if __name__ == "__main__":
    unittest.main()
