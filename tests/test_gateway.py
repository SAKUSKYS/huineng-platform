"""Disposable loopback gateway and customer, no credentials or equipment required."""

from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch

from gateway.model import POINT_IDS
from gateway.protocol import FRESH_MS, MAX_BATCH_BYTES, now_ms
from gateway.server import GatewayServer
from server import Handler, HuinengServer


def call(service, path, data=None, **headers):
    if data is not None:
        headers.setdefault("Content-Type", "application/json")
        if isinstance(data, dict):
            data = json.dumps(data)
    with closing(HTTPConnection("127.0.0.1", service.server_port, timeout=3)) as conn:
        conn.request("POST" if data is not None else "GET", path, body=data, headers=headers)
        with conn.getresponse() as response:
            return response.status, json.load(response)


class GatewayTests(unittest.TestCase):
    def start(self, service):
        self.enterContext(service)
        thread = Thread(target=service.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(service.shutdown)
        return service

    def setup_pair(self, mode="simulation", **override):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.db = root / "test.sqlite3"
        self.enterContext(patch.object(Handler, "log_request"))
        self.key = token_hex(32)
        self.gateway = self.start(GatewayServer(0, instance_id="meter", customer_id="park",
                                                secret=self.key, mode=mode))
        config = dict(port=self.gateway.server_port, id="meter", secret=self.key, mode=mode)
        self.customer = self.start(HuinengServer(0, self.db, instance_id="park", gateway=config | override))

    def upload(self, values, timestamp=None, **headers):
        headers.setdefault("Authorization", "Bearer " + self.key)
        data = dict(customerId="park", timestamp=now_ms() if timestamp is None else timestamp, values=values)
        return call(self.gateway, "/api/ingest", data, **headers)[0]

    def switch(self, scenario):
        return call(self.customer, "/api/scenario", dict(scenario=scenario), **{"X-Role": "editor"})

    def telemetry(self):
        status, data = call(self.customer, "/api/telemetry")
        self.assertEqual(status, 200)
        self.assertEqual(tuple(p["id"] for p in data["points"]), POINT_IDS)
        return data

    def assert_offline(self):
        data = self.telemetry()
        self.assertEqual(data["scenario"], "offline")
        self.assertTrue(all(p["quality"] == "stale" and p["value"] is None for p in data["points"]))
        health = call(self.customer, "/api/service-health")[1]
        self.assertEqual(next(c for c in health["components"] if c["key"] == "collector")["status"], "down")

    def test_simulation_and_shutdown_never_silently_fall_back(self):
        self.setup_pair()
        self.assertEqual(call(self.gateway, "/api/health"), (200, dict(
            ok=True, role="gateway", port=self.gateway.server_port)))
        self.assertEqual(self.upload({"in1.u": 390}), 404)
        with patch("server.sampled_values", side_effect=AssertionError("local sampling")):
            self.assertEqual(self.telemetry()["source"], "simulation")
        self.assertEqual(call(self.customer, "/api/history?point=ess1.soc")[0], 409)
        status, overloaded = self.switch("overload")
        self.assertEqual(status, 200)
        self.assertTrue(any(p["quality"] == "alarm" for p in overloaded["points"]))
        self.assertEqual(self.switch("offline")[0], 200)
        self.assert_offline()
        self.assertEqual(self.switch("normal")[0], 200)
        self.assertEqual(call(self.customer, "/api/service-inventory")[1]["access"], "demo")

        before = self.db.read_bytes()
        self.gateway.shutdown()
        self.gateway.server_close()
        self.assert_offline()
        self.assertEqual(self.switch("overload")[0], 503)
        self.assertEqual(call(self.customer, "/api/service-inventory")[0], 503)
        self.assertEqual(self.db.read_bytes(), before)

    def test_mismatched_gateway_and_malformed_samples_do_not_change_scenario(self):
        self.setup_pair(id="different")
        before = self.db.read_bytes()
        self.assert_offline()
        self.assertEqual(self.switch("offline")[0], 503)
        client = self.customer.simulator.gateway
        client.gateway_id = "meter"
        with patch.object(client, "key", b"x" * 32):
            self.assert_offline()
        with patch.object(client, "customer_id", "another"):
            self.assert_offline()
        with patch.object(self.gateway, "snapshot", return_value={"in1.u": 400}):
            self.assert_offline()
            self.assertEqual(self.switch("overload")[0], 503)
        with patch("gateway.server.signature", return_value="bad"):
            self.assert_offline()
        self.assertEqual(self.db.read_bytes(), before)
        self.assertEqual(self.telemetry()["scenario"], "normal")

    def test_slow_gateway_is_bounded(self):
        self.setup_pair()
        def stalled(*args):
            time.sleep(1.6)
            return {}
        with patch.object(self.gateway, "snapshot", side_effect=stalled):
            start = time.monotonic()
            self.assertEqual(self.telemetry()["scenario"], "offline")
            self.assertLess(time.monotonic() - start, 1.5)

    def test_ingest_freshness_privacy_and_no_simulated_history(self):
        self.setup_pair("ingest")
        before = self.db.read_bytes()
        self.assert_offline()
        self.assertEqual(call(self.gateway, "/api/service-health")[1]["status"], "degraded")
        at = now_ms() - 100
        self.assertEqual(self.upload({"in1.u": 390.125, "out1.i": 150, "out1.s": 0}, at), 200)
        data = self.telemetry()
        self.assertEqual((data["source"], data["scenario"]), ("ingest", "normal"))
        points = {p["id"]: p for p in data["points"]}
        self.assertEqual((points["in1.u"]["time"], points["in1.u"]["value"]), (at, 390.125))
        self.assertEqual(points["out1.i"]["quality"], "alarm")
        self.assertEqual(points["out1.s"]["value"], 0)
        self.assertIsNone(points["in1.i"]["value"])
        for service in (self.gateway, self.customer):
            health = call(service, "/api/service-health")[1]
            self.assertIsNone(health["summary"])
            self.assertNotIn("390.125", str(health))
            self.assertNotIn(self.key, str(health))
        inventory = call(self.customer, "/api/service-inventory")[1]
        self.assertEqual((inventory["sites"], inventory["access"]), ([], "restricted"))
        for path in ("/api/history?point=in1.u", "/api/alarms", "/api/alarm?id=simulation-1"):
            self.assertEqual(call(self.customer, path)[0], 409)
        self.assertEqual(self.switch("overload")[0], 409)
        with patch("time.time_ns", return_value=(at + FRESH_MS) * 1_000_000):
            self.assert_offline()
            self.assertEqual(self.telemetry()["points"][0]["time"], at)
        self.assertEqual(self.db.read_bytes(), before)

    def test_ingest_batch_is_authenticated_atomic_and_ordered_by_point(self):
        self.setup_pair("ingest")
        valid = {"in1.u": 391}
        at = now_ms() - 100
        self.assertEqual(self.upload(valid, at, Authorization="Bearer wrong"), 401)
        self.assertEqual(self.upload(valid, at, Origin="http://example.org"), 403)
        self.assertEqual(self.upload(valid, at, Forwarded="for=test"), 403)
        auth = dict(Authorization="Bearer " + self.key)
        for raw in ('{"values":{},"values":{}}', "{}", b"\xff",
                    dict(customerId="other", values=valid, timestamp=at)):
            self.assertEqual(call(self.gateway, "/api/ingest", raw, **auth)[0], 400)
        self.assertEqual(call(self.gateway, "/api/ingest", b"x" * (MAX_BATCH_BYTES + 1), **auth)[0], 413)
        self.assertEqual(call(self.gateway, "/api/snapshot", {}, **auth)[0], 401)
        for timestamp in (at + 60000, at - FRESH_MS, False, 0, "yesterday"):
            self.assertEqual(self.upload(valid, timestamp), 400)
        for extra in ({"in1.i": True}, {"out1.i": -1}, {"other.i": 1}, {"out1.s": 2},
                      {"in1.p": float("inf")}, {"in1.p": float("nan")}, {"out1.i": 10**100}):
            self.assertEqual(self.upload(valid | extra, at), 400)
        self.assert_offline()
        self.assertEqual(self.upload(valid, at), 200)
        self.assertEqual(self.upload({"out1.i": 40, "in1.u": 395}, at-1), 409)
        self.assertEqual(self.upload(valid, at), 409)
        self.assertEqual(self.upload({"out1.i": 39}, at-2), 200)
        self.assertEqual(self.telemetry()["points"][0]["value"], 391)
