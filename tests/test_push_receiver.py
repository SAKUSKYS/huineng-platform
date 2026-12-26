"""Disposable customer, signed wire frames and a temporary SQLite database."""

from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from gateway.client import GatewayUnavailable
from gateway.model import LEGACY_POINT_IDS, POINT_IDS
from gateway.protocol import FRESH_MS, MAX_BATCH_BYTES, SIGNATURE, encode, now_ms, signature
from gateway.server import GatewayServer
from gateway_receiver import PUSH_PATH, STALE_MS, GatewayReceiver
from provider.architecture import inventory
from server import Handler, HuinengServer


ENERGY = dict(solarKw=40, loadKw=60, batteryKw=-5, gridKw=25, soc=71.25)


class PushReceiverTests(unittest.TestCase):
    def setup_customer(self, mode="simulation", interval_ms=2000):
        self.key = token_hex(32).encode("ascii")
        config = dict(id="meter", port=1, mode=mode, secret=self.key.decode("ascii"), push=True, intervalMs=interval_ms)
        self.enterContext(patch("server.sampled_values", side_effect=AssertionError("local driver")))
        self.enterContext(patch("server.GatewayClient.read", side_effect=AssertionError("on-demand read")))
        self.enterContext(patch.object(Handler, "log_request"))
        self.db = Path(self.enterContext(TemporaryDirectory())) / "site.sqlite3"
        self.customer = self.enterContext(HuinengServer(0, self.db, instance_id="park", gateway=config))
        self.client = self.customer.receiver.gateway
        self.origin = f"http://127.0.0.1:{self.customer.server_port}"
        thread = Thread(target=self.customer.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.customer.shutdown)

    def call(self, path, body=None, **headers):
        if body is not None:
            headers.setdefault("Content-Type", "application/json")
            if isinstance(body, dict):
                body = encode(body)
        with closing(HTTPConnection("127.0.0.1", self.customer.server_port, timeout=3)) as conn:
            conn.request("GET" if body is None else "POST", path, body=body, headers=headers)
            with conn.getresponse() as response:
                raw = response.read()
                if path == PUSH_PATH and response.status == 200:
                    self.assertEqual(response.getheader(SIGNATURE), signature(self.key, body, raw))
                    self.assertEqual(json.loads(raw), {"ok": True, "sentAt": json.loads(body)["sentAt"]})
                return response.status, json.loads(raw)

    def get(self, path):
        status, result = self.call(path)
        self.assertEqual(status, 200, result)
        return result

    def push(self, frame, **headers):
        raw = encode(frame) if isinstance(frame, dict) else frame
        headers.setdefault(SIGNATURE, signature(self.key, raw))
        return self.call(PUSH_PATH, raw, **headers)[0]

    def frame(self, at, **overrides):
        samples = {point: [at, 0] for point in POINT_IDS}
        samples["in1.u"] = [at, 412.3456]
        return dict(gatewayId="meter", customerId="park", mode=self.client.mode,
                    scenario="normal", sentAt=at, samples=samples) | overrides

    def test_push_is_the_only_source_and_readers_do_not_advance_samples(self):
        self.setup_customer()
        empty = self.get("/api/telemetry")
        self.assertEqual((empty["timestamp"], empty["delivery"]["frames"]), (0, 0))
        self.assertFalse(empty["delivery"]["connected"])
        self.assertTrue(all(p["value"] is None and p["quality"] == "stale" for p in empty["points"]))
        self.assertTrue(all(p["lastValid"] is None and p["staleReason"] == "waiting" for p in empty["points"]))
        self.assertEqual(self.get("/api/service-inventory")["sites"], [])
        self.assertEqual(self.get("/api/alarms")["events"], [])
        self.assertEqual(self.get("/api/energy-history")["samples"], [])
        at = now_ms() - 100
        frame = self.frame(at, energy=ENERGY)
        self.assertEqual(self.push(frame), 200)
        before = self.db.read_bytes()
        data = self.get("/api/telemetry")
        self.assertEqual(data["timestamp"], at)
        self.assertEqual(data["points"][0]["value"], 412.3456)
        self.assertEqual(data["energy"], dict(timestamp=at, **ENERGY))
        self.assertEqual(data["delivery"], dict(
            gatewayId="meter", mode="simulation", connected=True, intervalMs=2000, staleMs=STALE_MS,
            freshMs=FRESH_MS,
            frames=1, sentAt=at, lastReceivedAt=data["delivery"]["lastReceivedAt"], firstSampleAt=at))
        self.assertGreaterEqual(data["delivery"]["lastReceivedAt"], at)
        self.assertEqual(data, self.get("/api/telemetry"))
        samples = self.get("/api/history?point=in1.u&hours=1")["samples"]
        self.assertEqual([s for s in samples if s["value"] is not None], [{"time": at, "value": 412.3456}])
        for hours in (24, 168):
            self.assertEqual(self.get(f"/api/energy-history?hours={hours}")["samples"], [data["energy"]])
        self.assertEqual(self.call("/api/energy-history?hours=6")[0], 400)
        self.assertEqual(self.call("/api/energy-history?siteId=another")[0], 404)
        site, = self.get("/api/service-inventory")["sites"]
        self.assertEqual(site["devices"][0]["points"][0]["value"], 412.3456)
        self.assertNotIn("lastValid", site["devices"][0]["points"][0])
        self.assertNotIn("staleReason", site["devices"][0]["points"][0])
        self.assertGreater(self.get("/api/service-health")["summary"]["onlineDevices"], 0)
        self.assertEqual(self.db.read_bytes(), before)

    def test_signature_origin_scope_and_frame_validation_precede_commit(self):
        self.setup_customer()
        at = now_ms() - 500
        frame = self.frame(at)
        self.assertEqual(self.call(PUSH_PATH)[0], 405)
        self.assertEqual(self.call(PUSH_PATH + "?x", frame)[0], 404)
        self.assertEqual(self.call(PUSH_PATH, frame)[0], 401)
        self.assertEqual(self.push(frame, **{SIGNATURE: "invalid"}), 401)
        for headers in ({"Origin": self.origin}, {"Sec-Fetch-Site": "same-origin"},
                        {"Forwarded": "by=proxy"}, {"Cookie": "test=1"}, {"Host": "foreign"}):
            self.assertEqual(self.push(frame, **headers), 403)
        self.assertEqual(self.push(b"x" * (MAX_BATCH_BYTES + 1)), 413)
        for invalid in (b"[]", b'{"x":1,"x":2}', b"\xff", self.frame(at - STALE_MS),
                        self.frame(at + 60_000)):
            self.assertEqual(self.push(invalid), 400)
        for fields in (dict(customerId="other"), dict(gatewayId="other"), dict(mode="ingest"),
                       dict(scenario="offline"), dict(scenario="bad"), dict(sentAt=True),
                       dict(samples={}), dict(extra=True), dict(energy={}), dict(energy=ENERGY | {"soc": 101}),
                       dict(energy=ENERGY | {"solarKw": -1}), dict(energy=ENERGY | {"loadKw": True}),
                       dict(scenario="offline", samples={}, energy=ENERGY)):
            self.assertEqual(self.push(frame | fields), 400)
        for pair in ([at, True], [at, 2], [at - 1, 1], [at, 1, 2]):
            self.assertEqual(self.push(frame | {"samples": frame["samples"] | {"in1.s": pair}}), 400)
        self.assertEqual(self.get("/api/telemetry")["delivery"]["frames"], 0)
        self.assertEqual(self.push(frame), 200)
        self.assertEqual(self.push(frame), 200)
        self.assertEqual(self.push(frame | {"energy": ENERGY}), 409)
        self.assertEqual(self.push(self.frame(at - 1)), 409)
        self.assertEqual(self.get("/api/telemetry")["delivery"]["frames"], 1)

    def test_upgrade_preserves_legacy_readings_and_waits_for_complete_new_frame(self):
        self.setup_customer()
        at = now_ms() - 1000
        old = self.frame(at)
        old["samples"] = {point: old["samples"][point] for point in LEGACY_POINT_IDS}
        self.assertEqual(len(old["samples"]), 45)
        # Simulate an already committed frame from the previous catalog.
        self.assertTrue(self.customer.monitoring.accept(old))
        points = {p["id"]: p for p in self.get("/api/telemetry")["points"]}
        self.assertEqual(points["in1.u"]["value"], 412.3456)
        for key in ("in1.pf", "pv1.irr", "ess1.soc"):
            self.assertEqual((points[key]["value"], points[key]["quality"], points[key]["time"]),
                             (None, "stale", 0))
        self.assertTrue(all(s["value"] is None for s in self.get("/api/history?point=ess1.soc")["samples"]))
        health = self.get("/api/service-health")
        self.assertEqual(health["summary"]["onlineDevices"], 9)
        self.assertEqual(next(c for c in health["components"] if c["key"] == "collector")["status"], "degraded")
        devices = self.get("/api/service-inventory")["sites"][0]["devices"]
        ess = next(d for d in devices if d["id"] == "ess1")
        self.assertFalse(ess["online"])
        self.assertTrue(all(p["sampledAt"] is None for p in ess["points"]))

        # Live simulation pushes remain strict even when upgrading an old database.
        self.assertEqual(self.push(old), 400)
        frame = self.frame(at + 500)
        values = {"in1.pf": (0.97, ""), "out1.vibration": (0.018, "mm/s"), "out3.flow": (21, "m³/h"),
                  "hv-pt.f": (49.99, "Hz"), "pv1.irr": (360.5, "W/m²"), "ess1.soc": (54.32, "%"),
                  "ess1.pdc": (-12.54, "kW")}
        for key, (value, _) in values.items():
            frame["samples"][key][1] = value
        self.assertEqual(self.push(frame), 200)
        self.assertEqual(self.get("/api/service-health")["summary"]["onlineDevices"], 11)
        for key, (value, unit) in values.items():
            history = self.get(f"/api/history?point={key}&hours=168")
            self.assertEqual(history["unit"], unit)
            self.assertEqual([s for s in history["samples"] if s["value"] is not None],
                             [dict(time=at + 500, value=value)])
        self.assertIn(dict(time=at, value=412.3456), self.get("/api/history?point=in1.u")["samples"])

    def test_sparse_ingest_retains_original_device_times_and_no_inferred_values(self):
        self.setup_customer("ingest")
        at = now_ms() - 500
        values = {"out1.i": [at - 200, 41], "ess1.p": [at - 100, -12.54], "pv1.p": [at, 0]}
        frame = self.frame(at, scenario=None, samples=values)
        for key, value in (("ess1.soc", 101), ("in1.pf", 1.1), ("pv1.s", -1), ("pv1.unknown", 0)):
            self.assertEqual(self.push(frame | {"samples": values | {key: [at, value]}}), 400)
        self.assertEqual(self.get("/api/telemetry")["delivery"]["frames"], 0)
        self.assertEqual(self.push(frame), 200)
        data = self.get("/api/telemetry")
        self.assertIsNone(data["energy"])
        self.assertEqual({p["id"]: [p["time"], p["value"]] for p in data["points"] if p["value"] is not None},
                         values)
        for key, (measured, value) in values.items():
            history = self.get(f"/api/history?point={key}&hours=1")
            self.assertIn(dict(time=measured, value=value), history["samples"])
            self.assertEqual(self.get(f"/api/history?point={key}&hours=1&recent=1")["recent"],
                             [dict(time=measured, value=value)])
        self.assertEqual(self.get("/api/service-inventory")["access"], "restricted")

    def test_last_valid_uses_device_time_not_heartbeat_or_backfill(self):
        self.setup_customer("ingest")
        t = now_ms()
        clock = self.enterContext(patch("gateway_receiver.now_ms", return_value=t))

        def push(offset, samples, expected=200):
            clock.return_value = t + offset
            self.assertEqual(self.push(self.frame(t + offset, scenario=None, samples=samples)), expected)

        def read():
            return {p["id"]: p for p in self.get("/api/telemetry")["points"]}

        values = {"in1.p": [t, 0], "out1.i": [t, 145]}
        push(0, values)
        push(0, values)
        push(2000, values)
        points = read()
        self.assertEqual(points["in1.p"]["lastValid"], dict(time=t, value=0))
        self.assertIsNone(points["in1.p"]["staleReason"])
        self.assertEqual(points["out1.i"]["quality"], "alarm")
        self.assertEqual(points["out1.i"]["lastValid"], dict(time=t, value=145))
        self.assertEqual(points["pv1.p"]["staleReason"], "neverReported")
        push(3000, {"out1.i": [t + 3000, -1]}, 400)
        self.assertEqual(read(), points)
        push(4000, {"in1.p": [t + 4000, 1]})
        missing = read()["out1.i"]
        self.assertEqual((missing["quality"], missing["value"], missing["staleReason"]), ("stale", None, "missing"))
        self.assertEqual(missing["lastValid"], dict(time=t, value=145))
        push(29_999, {"in1.p": [t + 29_999, 2]})
        self.assertEqual(read()["out1.i"]["staleReason"], "missing")
        clock.return_value = t + 30_000
        points = read()
        self.assertEqual(points["out1.i"]["staleReason"], "sampleExpired")
        self.assertEqual(points["in1.p"]["value"], 2)
        self.assertIsNone(points["out1.i"]["value"])
        push(31_000, {})
        before = read()
        self.assertEqual(before["in1.p"]["lastValid"], dict(time=t + 29_999, value=2))
        self.assertIsNone(before["in1.p"]["value"])
        replay = self.frame(t + 25_000, scenario=None, samples={"out1.i": [t + 24_000, 120],
                                                               "pv1.p": [t + 25_000, 0]})
        self.assertTrue(self.customer.monitoring.accept_backfill([replay], clock.return_value))
        self.assertEqual(read(), before)
        restored = GatewayReceiver(self.customer.store, self.client, 2000)
        self.assertEqual(restored.committed()["points"], list(before.values()))
        clock.return_value += STALE_MS
        self.assertTrue(all(p["staleReason"] == "gatewayTimeout" for p in read().values()))
        clock.return_value = t + 30_999
        self.assertTrue(all(p["staleReason"] == "clockSkew" for p in read().values()))
        push(40_000, {"out1.i": [t + 40_000, 0]})
        recovered = read()["out1.i"]
        self.assertEqual((recovered["value"], recovered["quality"], recovered["staleReason"]), (0, "good", None))
        self.assertEqual(recovered["lastValid"], dict(time=t + 40_000, value=0))

    def test_upgrade_needs_live_evidence_and_respects_stream_scope(self):
        self.setup_customer("ingest")
        t = now_ms() - 100
        samples = {"in1.p": [t, 4], "out1.i": [t, 8]}
        self.assertEqual(self.push(self.frame(t, scenario=None, samples=samples)), 200)
        self.assertEqual(self.push(self.frame(t + 1, scenario=None, samples={})), 200)
        with self.customer.store.write() as db:
            db.execute("DROP TABLE received_last_live")
            db.execute("DELETE FROM received_ingest_origin WHERE point='out1.i'")
        restored = GatewayReceiver(self.customer.store, self.client, 2000)
        points = {p["id"]: p for p in restored.committed()["points"]}
        self.assertEqual(points["in1.p"]["lastValid"], dict(time=t, value=4))
        self.assertIsNone(points["out1.i"]["lastValid"])
        restored.monitoring.point_scope = {"out1.i"}
        self.assertTrue(all(p["lastValid"] is None for p in restored.committed()["points"]))
        other = GatewayReceiver(self.customer.store, SimpleNamespace(mode="ingest", gateway_id="other",
                                                                    customer_id="park"), 2000)
        self.assertTrue(all(p["lastValid"] is None for p in other.committed()["points"]))
        self.customer.project_release = dict(projectId="park", profile="distribution",
                                             inventory=dict(devices=["out1"], excludePoints=[], name="Office"),
                                             modules=["points", "devices", "overview"])
        visible = self.get("/api/telemetry")["points"]
        self.assertTrue(visible)
        self.assertTrue(all(p["id"].startswith("out1.") for p in visible))

    def test_heartbeat_cannot_extend_point_lifetime(self):
        self.setup_customer("ingest")
        t = now_ms()
        clock = self.enterContext(patch("gateway_receiver.now_ms", return_value=t))
        sent = t + FRESH_MS - 1
        clock.return_value = sent
        self.assertEqual(self.push(self.frame(sent, scenario=None, samples={
            "in1.p": [t, 0], "out1.i": [sent, 145]})), 200)
        before = {p["id"]: p for p in self.get("/api/telemetry")["points"]}
        self.assertEqual(before["in1.p"]["value"], 0)
        clock.return_value += 1
        after = self.get("/api/telemetry")
        self.assertTrue(after["delivery"]["connected"])
        points = {p["id"]: p for p in after["points"]}
        self.assertEqual(points["in1.p"]["staleReason"], "sampleExpired")
        self.assertIsNone(points["in1.p"]["value"])
        self.assertEqual(points["in1.p"]["lastValid"], dict(time=t, value=0))
        self.assertEqual(points["out1.i"], before["out1.i"])
        clock.return_value = sent + STALE_MS
        self.assertTrue(all(p["staleReason"] == "gatewayTimeout" for p in self.get("/api/telemetry")["points"]))

    def test_simulation_offline_preserves_only_the_last_committed_observation(self):
        self.setup_customer()
        t = now_ms() - 100
        self.assertEqual(self.push(self.frame(t)), 200)
        self.assertEqual(self.push(self.frame(t + 1, scenario="offline", samples={})), 200)
        self.assertEqual(self.push(self.frame(t + 2, scenario="offline", samples={})), 200)
        result = self.get("/api/telemetry")
        self.assertTrue(result["delivery"]["connected"])
        self.assertTrue(all(p["value"] is None and p["staleReason"] == "deviceOffline" for p in result["points"]))
        self.assertEqual(result["points"][0]["lastValid"], dict(time=t, value=412.3456))
        restored = GatewayReceiver(self.customer.store, self.client, 2000)
        self.assertEqual(restored.committed()["points"], result["points"])
        self.assertNotIn("lastValid", json.dumps(self.get("/api/service-inventory")))

    def test_expiry_masks_values_and_records_alarm_without_a_read(self):
        self.setup_customer()
        at = now_ms()
        self.assertEqual(self.push(self.frame(at, energy=ENERGY)), 200)
        with patch("gateway_receiver.now_ms", return_value=at + STALE_MS):
            with patch.object(self.customer.monitoring, "check_timeout",
                              wraps=self.customer.monitoring.check_timeout) as check:
                deadline = time.monotonic() + 4
                while not check.called and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(check.called)
                self.customer.receiver.close()
            self.assertFalse(self.customer.receiver.watchdog.is_alive())
            alarm, = self.get("/api/alarms")["events"]
            self.assertEqual((alarm["start"], alarm["pointId"]), (at + STALE_MS, None))
            data = self.get("/api/telemetry")
            self.assertEqual(data["timestamp"], at)
            self.assertIsNone(data["energy"])
            self.assertFalse(data["delivery"]["connected"])
            self.assertTrue(all(p["time"] == at and p["value"] is None and p["quality"] == "stale"
                                for p in data["points"]))
            with patch("server.now_ms", return_value=at + STALE_MS), \
                    patch("server.time.time_ns", return_value=(at + STALE_MS) * 1_000_000):
                self.assertEqual(self.get("/api/service-health")["summary"]["onlineDevices"], 0)
                site, = self.get("/api/service-inventory")["sites"]
                self.assertTrue(all(not d["online"] for d in site["devices"]))
                self.assertTrue(all(p["value"] is None for d in site["devices"] for p in d["points"]))

    def test_scenario_requires_both_permission_and_committed_push(self):
        self.setup_customer()
        body = {"scenario": "offline"}
        editor = {"X-Role": "editor"}
        self.assertEqual(self.call("/api/scenario", body)[0], 403)
        self.assertEqual(self.call("/api/scenario", body, Origin="http://elsewhere", **editor)[0], 403)
        with patch.object(self.client, "set_scenario", side_effect=GatewayUnavailable):
            self.assertEqual(self.call("/api/scenario", body, **editor)[0], 503)
        at = now_ms()
        with patch.object(self.client, "set_scenario", return_value=at):
            self.assertEqual(self.call("/api/scenario", body, **editor)[0], 503)
            self.assertEqual(self.push(self.frame(at, scenario="offline", samples={})), 200)
            status, result = self.call("/api/scenario", body, **editor)
            self.assertEqual(status, 200)
            self.assertTrue(result["delivery"]["connected"])
            self.assertEqual(result["scenario"], "offline")
            self.assertTrue(all(p["value"] is None for p in result["points"]))

    def test_ingest_and_account_boundaries(self):
        self.setup_customer("ingest")
        at = now_ms() - 500
        frame = self.frame(at, scenario=None, samples={"out1.i": [at, 150]})
        self.assertEqual(self.push(frame | {"energy": ENERGY}), 400)
        self.assertEqual(self.push(frame | {"samples": {"out1.i": [at - FRESH_MS, 150]}}), 400)
        self.assertEqual(self.push(frame), 200)
        self.assertEqual(self.get("/api/telemetry")["source"], "ingest")
        event, = self.get("/api/alarms")["events"]
        self.assertEqual(self.get("/api/alarm?id=" + event["id"])["pointId"], "out1.i")
        self.assertIn({"time": at, "value": 150}, self.get("/api/history?point=out1.i")["samples"])
        self.assertEqual(self.call("/api/scenario", {"scenario": "normal"}, **{"X-Role": "editor"})[0], 409)
        self.assertEqual(self.get("/api/service-inventory")["access"], "restricted")
        self.assertIsNone(self.get("/api/service-health")["summary"])
        admin = dict(username="admin1", name="admin", password="fixture-password-123")
        self.assertEqual(self.call("/api/session/setup", admin, Origin=self.origin)[0], 200)
        for path in ("/api/telemetry", "/api/history?point=out1.i", "/api/alarms", "/api/energy-history"):
            self.assertEqual(self.call(path)[0], 401)
        self.assertEqual(self.push(frame | {"sentAt": at + 1}), 200)

    def test_recent_load_keeps_every_frame_and_breaks_on_timeout(self):
        self.setup_customer()
        at = now_ms() - 20_000
        store = self.customer.monitoring
        self.assertTrue(store.accept(self.frame(at - 310_000)))
        for offset, load in ((0, 10.1), (2000, 10.2), (4000, 0), (16_000, 11.1)):
            frame = self.frame(at + offset)
            frame["samples"]["in1.p"][1] = load
            self.assertTrue(store.accept(frame))
        self.assertTrue(store.accept(self.frame(at + 18_000, scenario="offline", samples={})))
        result = self.get("/api/history?point=in1.p&hours=1")
        self.assertEqual(result["recent"], [
            {"time": at + offset, "value": load}
            for offset, load in ((0, 10.1), (2000, 10.2), (4000, 0), (12_000, None),
                                 (16_000, 11.1), (18_000, None))
        ])
        self.assertNotIn("recent", self.get("/api/history?point=in1.p&hours=6"))
        self.assertNotIn("recent", self.get("/api/history?point=in1.u&hours=1"))
        query = "/api/history?point=in1.u&hours=1&recent=1"
        self.assertEqual(self.get(query)["recent"], [
            dict(time=sample["time"], value=412.3456 if sample["value"] is not None else None)
            for sample in result["recent"]
        ])
        for invalid in (query + "&recent=1", query.replace("recent=1", "recent="),
                        query.replace("hours=1", "hours=6"), query.replace("recent=1", "recent=2")):
            self.assertEqual(self.call(invalid)[0], 400)
        self.assertEqual(self.get(query.replace("in1.u", "in1.p"))["recent"], result["recent"])
        with store.read() as db:
            self.assertEqual(db.execute("SELECT min(sent) FROM received_load").fetchone()[0], at)

    def test_live_gateway_pushes_before_first_page_and_acknowledges_scenarios(self):
        self.setup_customer(interval_ms=100)
        gateway = self.enterContext(GatewayServer(
            0, instance_id="meter", customer_id="park", secret=self.key.decode("ascii"),
            customer_port=self.customer.server_port, interval_ms=100))
        self.client.port = gateway.server_port
        thread = Thread(target=gateway.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(gateway.shutdown)
        deadline = time.monotonic() + 4
        while gateway.publisher.status()["delivered"] < 3 and time.monotonic() < deadline:
            time.sleep(0.05)
        data = self.get("/api/telemetry")
        self.assertGreaterEqual(data["delivery"]["frames"], 3)
        self.assertEqual(data["energy"]["timestamp"], data["timestamp"])
        points = {p["id"]: p for p in data["points"]}
        self.assertEqual(tuple(points), POINT_IDS)
        self.assertEqual(len(points), 196)
        for key, field in (("in1.p", "loadKw"), ("pv1.p", "solarKw"), ("ess1.p", "batteryKw"), ("ess1.soc", "soc")):
            self.assertEqual((points[key]["time"], points[key]["value"]), (data["timestamp"], data["energy"][field]))
        directory = self.get("/api/service-inventory")
        target = SimpleNamespace(id="park", port=self.customer.server_port)
        site, = inventory(target, directory)["sites"]
        self.assertCountEqual([p["id"] for d in site["devices"] for p in d["points"]], POINT_IDS)
        areas = {d["id"]: d["areaId"] for d in self.customer.assets.directory()["devices"]}
        self.assertEqual((areas["pv1"], areas["ess1"]), ("@local-energy", "@local-energy"))
        self.assertGreaterEqual(len(self.get("/api/history?point=in1.p&hours=1")["recent"]), 3)
        for scenario in ("overload", "offline", "normal"):
            status, result = self.call("/api/scenario", {"scenario": scenario}, **{"X-Role": "editor"})
            self.assertEqual(status, 200, result)
            self.assertEqual(result["scenario"], scenario)
            self.assertTrue(result["delivery"]["connected"])
            self.assertEqual(result["energy"] is None, scenario == "offline")
            self.assertEqual(any(p["quality"] == "alarm" for p in result["points"]), scenario == "overload")
        self.assertTrue(self.get("/api/alarms")["events"])
