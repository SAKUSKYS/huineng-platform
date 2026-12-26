"""Full loopback delivery with a real publisher, private temporary stores and no live sites."""
from contextlib import closing, contextmanager
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch
import zlib

from gateway.server import GatewayServer
from server import EDGE_COLLECTION, Handler, HuinengServer

INTERVAL = 170


@contextmanager
def running(app):
    with app:
        thread = Thread(target=app.serve_forever, args=(.02,))
        thread.start()
        try:
            yield app
        finally:
            app.shutdown()
            thread.join()


def eventually(query, timeout=12):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = query()
        if value:
            return value
        time.sleep(.05)
    raise AssertionError("Timed out waiting for gateway delivery")


class FieldCollectionTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.key = token_hex(32)
        self.queue = self.root / "field" / "outbox.sqlite3"
        self.site = self.enterContext(running(HuinengServer(0, self.root/"site.sqlite3", instance_id="test-site",
            gateway=dict(id="test-meter", port=1, mode="simulation", secret=self.key, push=True, intervalMs=INTERVAL))))
        self.headers = {"X-Role":"operator", "Origin":"http://127.0.0.1:" + str(self.site.server_port)}

    def gateway(self):
        app = GatewayServer(0, instance_id="test-meter", customer_id="test-site", secret=self.key,
                            customer_port=self.site.server_port, interval_ms=INTERVAL, outbox_path=self.queue)
        self.site.receiver.gateway.port = app.server_port
        return running(app)

    def request(self, path=EDGE_COLLECTION, body=None, status=200, headers=None):
        h = (self.headers if headers is None else headers).copy()
        if body is not None:
            h["Content-Type"] = "application/json"
        with closing(HTTPConnection("127.0.0.1", self.site.server_port, timeout=6)) as conn:
            conn.request("GET" if body is None else "POST", path,
                         body=None if body is None else json.dumps(body), headers=h)
            with conn.getresponse() as response:
                data = json.load(response)
                self.assertEqual(response.status, status, data)
                if path == "/api/session/setup" and status == 200:
                    self.assertEqual(data["mode"], "authenticated")
                    self.headers = {"Origin": h["Origin"], "Cookie": response.getheader("Set-Cookie").split(";", 1)[0],
                                    "X-CSRF-Token": data["csrfToken"]}
                return data

    def test_restart_and_deliver_the_original_samples(self):
        with self.gateway():
            eventually(lambda: self.request()["connected"])
            paused = self.request(body={"action":"pause"})
            self.assertTrue(paused["outbox"]["paused"])
            self.assertFalse(paused["connected"])
            eventually(lambda: self.request()["outbox"]["pending"] >= 3)
            start = self.request()["outbox"]["oldestAt"]
        # Project API remains usable when gateway is down, with no invented current counters.
        idle = self.request()
        self.assertIsNone(idle["outbox"])
        self.assertFalse(idle["canSimulate"])
        with self.gateway():
            eventually(lambda: self.request()["outbox"]["pending"] >= 6)
            self.assertEqual(self.request()["outbox"]["oldestAt"], start)
            with closing(sqlite3.connect(self.queue)) as db:
                original = {at: json.loads(zlib.decompress(blob))["samples"]["in1.p"][1]
                            for at, blob in db.execute("SELECT at, body FROM edge_frames")}
            self.assertGreaterEqual(len(original), 6)
            resume = self.request(body={"action":"resume"})
            self.assertFalse(resume["outbox"]["paused"])
            eventually(lambda: self.request()["backfill"]["frames"] >= len(original))
            latest = self.request("/api/telemetry")
            self.assertGreater(latest["timestamp"], max(original))
            data = self.request("/api/history?point=in1.p&hours=1&recent=1")
            self.assertTrue(data["backfillRanges"])
            recovered = {s["time"]: s for s in data["recent"] if s.get("backfilled")}
            for at, value in original.items():
                self.assertEqual(recovered[at]["value"], value)
                self.assertGreaterEqual(recovered[at]["receivedAt"], at)
            eventually(lambda: self.request()["outbox"]["pending"] == 0)
            self.assertGreaterEqual(self.request()["outbox"]["replayed"], len(original))
            review = self.request()["backfill"]["pointReview"]
            self.assertGreater(review["written"], 0)
            self.assertNotIn("pointReview", self.request(headers={}, status=403))
            self.assertNotIn("pointReview", self.request("/api/telemetry"))
            self.site.project_release = dict(mode="demo", inventory=dict(devices=["pv1"], excludePoints=[]))
            self.assertNotIn("pointReview", self.site.edge_collection("status", local=True)["backfill"])

    def test_permissions_catalog_and_local_only_commands(self):
        with self.gateway():
            self.request(headers={}, status=403)
            self.request(EDGE_COLLECTION+"?test=1", status=400)
            self.request(body={"action":"pause"}, status=403, headers={"X-Role":"operator"})
            self.request(body={"action":"pause"}, status=403, headers={**self.headers, "Origin":"http://other"})
            self.request(body={"action":"pause","gatewayId":"other"}, status=400)
            self.request(body={"action":"invalid"}, status=400)
            with patch.object(self.site.identity, "resolve", return_value=(None, (dict(
                    administrator=False, siteScope="all", mustChangePassword=False), "csrf"))):
                self.request(status=403)
            self.site.project_release = {"mode": "live"}
            self.request(status=401)
            with patch.object(self.site.identity, "resolve", return_value=(None, (dict(
                    administrator=True, siteScope="all", mustChangePassword=False), "csrf"))):
                self.assertFalse(self.request()["canSimulate"])
                self.request(body={"action":"pause"}, status=403, headers={**self.headers, "X-CSRF-Token":"csrf"})
            self.site.project_release = None
            result = self.request()
            self.assertTrue(result["canSimulate"])
            self.assertFalse(result["outbox"]["paused"])
            self.assertNotIn(self.key, json.dumps(result))
            entries = self.request("/api/api-catalog")["items"]
            catalog = {(item["path"],item["method"]):item for item in entries}
            self.assertEqual(set(catalog[EDGE_COLLECTION,"GET"]["fields"]),set(result))
            for path in (EDGE_COLLECTION,"/internal/telemetry-backfill","/internal/edge-link"):
                self.assertFalse(catalog[path,"POST"]["callable"])

    def test_customer_admin_can_diagnose_but_cannot_pause_collection(self):
        self.site.project_release = {"mode": "customer"}
        with self.gateway():
            self.request(status=401)
            self.request(body={"action": "pause"}, status=401)
            self.request("/api/session/setup", body={"username": "owner", "name": "客户管理员",
                                                    "password": token_hex(16)}, headers={"Origin": self.headers["Origin"]})
            self.request(headers={"X-Role": "operator"}, status=401)
            self.assertFalse(self.request()["canSimulate"])
            for action in ("pause", "resume"):
                error = self.request(body={"action": action}, status=403)
                self.assertIn("本机网关模型", error["error"])
            self.assertFalse(self.request()["outbox"]["paused"])
