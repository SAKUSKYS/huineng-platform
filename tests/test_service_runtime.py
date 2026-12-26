"""Real loopback requests against disposable customer, provider and stub monitor ports."""

from contextlib import closing
from datetime import datetime, timezone
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch

from provider.server import CHECK, STATUS, ProviderServer
from server import DEVICE_NAMES, HOST, Handler, HuinengServer, existing_service


HEALTH = "/api/service-health"


def origin(server):
    return f"http://{HOST}:{server.server_port}"


def request(server, path=HEALTH, *, method="GET", body=None, **headers):
    with closing(HTTPConnection(HOST, server.server_port, timeout=4)) as client:
        client.request(method, path, headers=headers, body=body)
        with client.getresponse() as response:
            content = response.read()
            if content and response.headers.get_content_type() == "application/json":
                content = json.loads(content)
            return response.status, content, response.headers


def components(snapshot):
    return {c["key"]: c["status"] for c in snapshot["components"]}


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.site = self.root / "site"
        self.site.mkdir()
        (self.site / "index.html").write_text(
            '<!-- service-status --><script type="module" src="/app.js?ver=1"></script>', encoding="utf-8")
        for name in ("app.js", "status.js", "status.css", "status.html", "inventory-bridge.html"):
            (self.site / name).write_bytes(b"test")
        self.enterContext(patch.object(Handler, "log_request"))

    def start(self, server):
        self.enterContext(server)
        thread = Thread(target=server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        return server

    def customer(self, instance="customer"):
        return self.start(HuinengServer(0, self.root / (instance + ".sqlite3"), dist=self.site, instance_id=instance))

    def provider(self):
        self.monitor = self.start(ThreadingHTTPServer((HOST, 0), Monitor))
        self.monitor.calls = []
        self.monitor.reply = (200, b'{"services":[],"events":[]}')
        return self.start(ProviderServer(0, self.monitor.server_port, site=self.site))

    def test_demo_health_matches_telemetry_without_writes(self):
        customer = self.customer()
        before = customer.store.path.read_bytes()
        status, snapshot, headers = request(customer)
        self.assertEqual(status, 200)
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(snapshot["role"], "customer")
        self.assertEqual(snapshot["instanceId"], "customer")
        self.assertEqual(snapshot["status"], "healthy")
        self.assertEqual(components(snapshot), dict.fromkeys(["frontend", "api", "collector", "database"], "healthy"))
        self.assertEqual(snapshot["summary"], dict(sites=1, devices=len(DEVICE_NAMES), onlineDevices=len(DEVICE_NAMES),
                                                  simulated=True, lastSampleAt=snapshot["summary"]["lastSampleAt"]))
        self.assertIs(datetime.fromisoformat(snapshot["checkedAt"]).tzinfo, timezone.utc)
        self.assertEqual(customer.store.path.read_bytes(), before)
        _, offline, _ = request(customer, "/api/scenario", method="POST", body='{"scenario":"offline"}',
                                **{"X-Role": "editor"})
        snapshot = request(customer)[1]
        self.assertEqual(snapshot["status"], "degraded")
        self.assertEqual(components(snapshot)["collector"], "down")
        self.assertEqual(snapshot["summary"]["onlineDevices"], 0)
        last = datetime.fromisoformat(snapshot["summary"]["lastSampleAt"])
        self.assertEqual(last.timestamp() * 1000, offline["points"][0]["time"])
        self.assertEqual(request(customer, "/api/health")[:2], (200, {"ok": True}))
        self.assertEqual(request(customer, method="POST")[0], 405)
        self.assertEqual(request(customer, Origin="http://localhost:2000")[0], 403)

    def test_missing_resources_and_database_are_not_recreated(self):
        customer = self.customer()
        (self.site / "app.js").unlink()
        self.assertEqual(components(request(customer)[1])["frontend"], "down")
        # Stop only the background reader before withdrawing the file on Windows.
        customer.project_runtime.close()
        customer.store.path.rename(self.root / "backup.db")
        _, snapshot, _ = request(customer)
        self.assertEqual(snapshot["status"], "degraded")
        self.assertEqual(components(snapshot)["database"], "down")
        self.assertIsNone(snapshot["summary"])
        self.assertNotIn("sqlite3", str(snapshot))
        self.assertFalse(customer.store.path.exists())

    def test_custom_instance_cookie_isolation_and_redaction(self):
        default, second = self.customer(), self.customer("park_2")
        self.assertTrue(existing_service(origin(second) + "/", "park_2"))
        self.assertFalse(existing_service(origin(second) + "/"))
        sibling = "huineng_session_api=" + "a" * 43 + "; huineng_demo_preferences=" + "b" * 43
        self.assertNotIn("Set-Cookie", request(second, "/api/session", Cookie=sibling)[2])
        pref = request(second, "/api/notifications/preferences", Cookie=sibling, **{"X-Role": "operator"})[2]
        self.assertTrue(pref["Set-Cookie"].startswith("hn.park_2.huineng_demo_preferences_api="))
        admin = json.dumps({"username": "testuser", "name": "test-admin", "password": "my-password-123"})
        _, account, headers = request(second, "/api/session/setup", method="POST", body=admin,
                                      Cookie=sibling, Origin=origin(second))
        cookie = headers["Set-Cookie"].partition(";")[0]
        self.assertTrue(cookie.startswith("hn.park_2.huineng_session_api="))
        self.assertEqual(request(second, "/api/telemetry")[0], 401)
        self.assertEqual(request(second, "/api/telemetry", Cookie=cookie)[0], 200)
        legacy = cookie.replace("hn.park_2.huineng_session_api", "huineng_session")
        self.assertEqual(request(second, "/api/telemetry", Cookie=legacy)[0], 401)
        self.assertNotIn("Set-Cookie", request(default, "/api/session", Cookie=cookie)[2])
        self.assertIsNotNone(request(default)[1]["summary"])
        _, snapshot, _ = request(second, Cookie=cookie)
        self.assertIsNone(snapshot["summary"])
        self.assertEqual(snapshot["instanceId"], "park_2")
        for secret in ("testuser", "test-admin", "points", "sqlite3", "csrf", "password"):
            self.assertNotIn(secret, str(snapshot))
        status, _, cookies = request(second, "/api/session/logout", method="POST", Cookie=sibling + "; " + cookie,
                                     Origin=origin(second), **{"X-CSRF-Token": account["csrfToken"]})
        self.assertEqual(status, 200)
        self.assertEqual(len(cookies.get_all("Set-Cookie")), 1)
        self.assertTrue(cookies["Set-Cookie"].startswith("hn.park_2.huineng_session_api=;"))

    def test_invalid_instance_and_public_database_are_rejected_before_initialization(self):
        db = self.site / "private.sqlite3"
        with self.assertRaises(ValueError):
            HuinengServer(0, db, instance_id="x\r\n")
        with self.assertRaises(ValueError):
            HuinengServer(0, db, dist=self.site)
        self.assertFalse(db.exists())
        with self.assertRaises(ValueError):
            ProviderServer(0, 0)

    def test_static_scope_meta_bridges_and_self_probe(self):
        provider = self.provider()
        (self.root / "hidden.txt").write_bytes(b"private")
        (self.site / "folder").mkdir()
        for path in ("/", "/index.html?v=1"):
            self.assertIn(f'data-port="{self.monitor.server_port}"'.encode(), request(provider, path)[1])
        self.assertIn(b"<!-- service-status -->", (self.site / "index.html").read_bytes())
        self.assertEqual(request(provider, "/inventory-bridge.html?customer=x")[:2], (200, b"test"))
        self.assertEqual(request(provider, "/app.js?v=1", method="HEAD")[:2], (200, b""))
        for path in ("/%2e%2e/hidden.txt", "/..%5chidden.txt", "/folder", "/folder/", "/app.js%00",
                     "/app.js:stream", "/.env", "/%2f../hidden.txt", "/server.py"):
            self.assertEqual(request(provider, path)[0], 404, path)
        self.assertEqual(request(provider)[1]["status"], "healthy")
        self.assertTrue(request(provider, "/api/health")[1]["ok"])
        (self.site / "status.js").unlink()
        self.assertEqual(components(request(provider)[1])["frontend"], "down")
        self.assertFalse(self.monitor.calls)

    def test_proxy_method_path_origin_headers_and_body(self):
        provider = self.provider()
        for path, method in ((CHECK, "GET"), (STATUS, "POST"), (STATUS + "?url=x", "GET"), (CHECK, "PUT")):
            self.assertIn(request(provider, path, method=method)[0], (404, 405))
        for headers in ({"Origin": origin(self.monitor)}, {"Sec-Fetch-Site": "same-site"},
                        {"X-Forwarded-For": HOST}, {"Host": "example.com"}, {"Origin": "null"}):
            self.assertEqual(request(provider, CHECK, method="POST", **headers)[0], 403)
        self.assertEqual(request(provider, CHECK, method="POST", body="{}")[0], 400)
        self.assertFalse(self.monitor.calls)
        self.assertEqual(request(provider, STATUS, Cookie="private=1", Authorization="private")[0], 200)
        self.assertEqual(request(provider, CHECK, method="POST", Origin=origin(provider))[0], 200)
        self.assertEqual([(m, p) for m, p, _ in self.monitor.calls], [("GET", STATUS), ("POST", CHECK)])
        for _, _, headers in self.monitor.calls:
            for key in ("Origin", "Cookie", "Authorization"):
                self.assertNotIn(key, headers)

    def test_invalid_upstream_responses_timeouts_and_outage(self):
        provider = self.provider()
        for code, body, expected in ((302, b"", 502), (429, b"private", 429), (503, b"private", 503),
                                     (200, b"private", 502), (200, b"x" * (2**21 + 1), 502)):
            self.monitor.reply = (code, body)
            status, data, headers = request(provider, STATUS)
            self.assertEqual(status, expected)
            self.assertNotIn("private", str(data))
            self.assertNotIn("Location", headers)
        self.assertEqual(len(self.monitor.calls), 5)
        self.monitor.reply = (0, b"")
        with patch("provider.server.TIMEOUT", 0.05):
            self.assertEqual(request(provider, STATUS)[0], 504)
        self.monitor.shutdown()
        self.monitor.server_close()
        self.assertEqual(request(provider, STATUS)[0], 502)
        self.assertEqual(request(provider)[1]["status"], "healthy")


class Monitor(BaseHTTPRequestHandler):
    def log_request(self, *args):
        pass

    def do_GET(self):
        self.server.calls.append((self.command, self.path, self.headers))
        code, body = self.server.reply
        if not code:
            time.sleep(0.2)
            return
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if code == 302:
            self.send_header("Location", origin(self.server) + "/forbidden")
        self.end_headers()
        self.wfile.write(body)

    do_POST = do_GET


if __name__ == "__main__":
    unittest.main()
