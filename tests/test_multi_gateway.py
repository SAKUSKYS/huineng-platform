"""Signed telemetry from disposable loopback channels. No running project or gateway is contacted."""

from contextlib import closing
from copy import deepcopy
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from gateway.catalog import point_ids
from gateway.protocol import SIGNATURE, encode, now_ms, signature
from gateway_receiver import PUSH_PATH, BACKFILL_PATH, PROBE_PATH
from monitoring import HOUR, beijing_day, day_start
from multi_gateway import MultiGatewayReceiver
import project_probes
from server import Handler, HuinengServer, STATION_SUMMARY, STATION_POLICY
from service_health import LocalServer


def configuration(storage=False):
    channels = []
    for number, key in enumerate(("east", "west"), 1):
        device = ("ess" if storage else "pv") + str(number)
        binding = dict(deviceId=device, model="battery-storage" if storage else "solar-inverter",
                       gatewayId=key, address="1", name="设备" + str(number), ratedKw=100)
        if not storage:
            binding["dcKwp"] = 116
        channels.append(dict(id=key, secret=token_hex(32), mode="simulation", push=True, port=number,
                             devices=[device], bindings=[binding]))
    return dict(channels[0], channels=channels)


class MultiGatewayTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.enterContext(patch("gateway.client.GatewayClient.edge_link", return_value=None))
        self.clock = day_start(beijing_day(now_ms())) + 12 * HOUR
        for module in ("gateway_receiver", "multi_gateway", "received_samples", "server"):
            self.enterContext(patch(module + ".now_ms", side_effect=lambda: self.clock))

    def start(self, *, storage=False, exclude=()):
        self.config = configuration(storage)
        self.app = app = self.enterContext(HuinengServer(0, self.root / "station.db", instance_id="park",
                                                        gateway=self.config))
        bindings = [c["bindings"][0] for c in self.config["channels"]]
        app.project_release = dict(projectId="example", profile="storage" if storage else "solar",
                                   release="1.0.0", modules=["points", "alarms", "history", "reports", "devices"],
                                   inventory=dict(siteId="site", name="分区站", devices=[b["deviceId"] for b in bindings],
                                                  bindings=bindings, excludePoints=list(exclude)))
        # Serve the normal handler without starting a second diagnostics sampler.
        thread = Thread(target=LocalServer.serve_forever, args=(app, .01))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(app.shutdown)

    def call(self, path, data=None, *, key=None, status=200, headers=None):
        headers = dict(headers or {})
        raw = encode(data) if data is not None else None
        if raw:
            headers["Content-Type"] = "application/json"
            if key:
                headers[SIGNATURE] = signature(key, raw)
        with closing(HTTPConnection("127.0.0.1", self.app.server_port, timeout=3)) as conn:
            conn.request("POST" if raw else "GET", path, raw, headers)
            with conn.getresponse() as response:
                reply = response.read()
                self.assertEqual(response.status, status, reply[:200])
                if key and status == 200:
                    self.assertEqual(response.getheader(SIGNATURE), signature(key, raw, reply))
                return json.loads(reply)

    def key(self, index):
        return self.config["channels"][index]["secret"].encode()

    def frame(self, index, at, power):
        channel = self.config["channels"][index]
        samples = {} if power is None else {p: [at, power if p.endswith(".p") else 0]
                                           for p in point_ids(channel["devices"])}
        return dict(customerId="park", gatewayId=channel["id"], mode="simulation", sentAt=at,
                    samples=samples, scenario="normal" if samples else "offline")

    def push(self, index, at, power):
        return self.call(PUSH_PATH, self.frame(index, at, power), key=self.key(index))

    def replay(self, index, frames, status=200):
        channel = self.config["channels"][index]
        envelope = dict(customerId="park", gatewayId=channel["id"], mode="simulation",
                        sentAt=self.clock, frames=frames)
        return self.call(BACKFILL_PATH, envelope, key=self.key(index), status=status)

    def test_auth_and_device_ownership_before_any_write(self):
        self.start(exclude=["pv2.temp"])
        at = self.clock
        first, second = self.frame(0, at, 10), self.frame(1, at, 20)
        self.call(PUSH_PATH, first, key=b"wrong-key", status=401)
        self.call(PUSH_PATH, second, key=self.key(0), status=400)
        for invalid in (dict(first, samples=second["samples"]), dict(first, samples=first["samples"] | second["samples"]),
                        dict(first, customerId="other"), dict(first, samples={}), dict(first, pointTableVersion=1)):
            self.call(PUSH_PATH, invalid, key=self.key(0), status=400)
        probe = dict(customerId="park", gatewayId="west", mode="simulation", sentAt=at, nonce=token_hex(16))
        self.call(PROBE_PATH, probe, key=self.key(0), status=400)
        self.assertEqual(self.call(PROBE_PATH, probe, key=self.key(1))["nonce"], probe["nonce"])
        self.assertEqual(self.call("/api/telemetry")["delivery"]["frames"], 0)
        for i in (0, 1):
            self.push(i, at, 10 + 10 * i)
        self.push(0, at, 10)
        self.call(PUSH_PATH, dict(first, samples=self.frame(0, at, 11)["samples"]), key=self.key(0), status=409)
        live = self.call("/api/telemetry")
        self.assertEqual(live["site"]["bindings"][1]["dcKwp"], 116)
        self.assertEqual(live["delivery"]["frames"], 2)
        self.assertEqual(len(live["points"]), 35)
        self.assertEqual([(p["gatewayId"], p["device"], p["value"]) for p in live["points"] if p["id"].endswith(".p")],
                         [("east", "设备1", 10), ("west", "设备2", 20)])
        for point in ("pv2.temp", "pv3.p", "in1.p"):
            self.call("/api/history?point=" + point, status=400)
        inventory = self.call("/api/service-inventory")
        self.assertEqual([r["id"] for r in inventory["sites"][0]["devices"]], ["pv1", "pv2"])
        self.assertEqual(set(self.app.report_points()), {"pv1.p", "pv2.p"})
        for i in (0, 1):
            self.assertNotIn(self.config["channels"][i]["secret"], json.dumps(live))

    def test_timeout_is_local_and_replay_changes_only_history(self):
        self.start()
        at = self.clock
        self.push(0, at, 0)
        self.push(1, at, 30)
        self.clock += 10_000
        self.push(1, at + 5000, 35)
        self.push(1, self.clock, 40)
        self.app.receiver.channels["east"].monitoring.check_timeout(self.clock)
        live = self.call("/api/telemetry")
        points = {p["id"]: p for p in live["points"]}
        self.assertEqual(live["scenario"], "normal")
        self.assertEqual(live["delivery"]["sentAt"], self.clock)
        self.assertEqual([c["connected"] for c in live["delivery"]["channels"]], [False, True])
        self.assertEqual(points["pv1.p"]["staleReason"], "gatewayTimeout")
        self.assertEqual(points["pv1.p"]["lastValid"]["value"], 0)
        self.assertEqual(points["pv2.p"]["value"], 40)
        health = self.call("/api/service-health")
        self.assertEqual(health["summary"]["onlineDevices"], 1)
        self.assertEqual(next(c["status"] for c in health["components"] if c["key"] == "collector"), "degraded")
        rows = project_probes.collect(self.app, self.clock)
        self.assertEqual(next(row["status"] for row in rows if row["id"] == "gateway"), "warning")
        project_probes.enrich(self.app, self.clock, rows)
        details = next(row["inspection"] for row in rows if row["id"] == "telemetry")
        self.assertEqual(len(details["tables"]), 2)
        self.push(0, self.clock, 0)
        recovered = self.call("/api/telemetry")
        frames = [self.frame(0, at + offset, 72) for offset in (2000, 4000, 6000, 8000)]
        self.replay(0, [frames[0], self.frame(1, at + 4000, 90)], status=400)
        self.assertEqual(self.replay(0, frames)["pointReview"]["written"], 72)
        self.assertEqual(self.replay(0, frames)["pointReview"]["duplicate"], 72)
        self.replay(0, [self.frame(0, at + 2000, 45)], status=409)
        self.assertEqual(self.call("/api/telemetry"), recovered)
        history = self.app.monitoring.history("pv1.p", "kW", 24, self.clock)
        self.assertEqual(history["gatewayId"], "east")
        self.assertEqual(history["today"]["energyKwh"], .16)
        self.assertEqual(history["backfillRanges"][0]["count"], 4)
        self.assertTrue(any(sample.get("backfilled") for sample in history["samples"]))
        other = self.app.monitoring.history("pv2.p", "kW", 24, self.clock)
        self.assertNotIn("backfillRanges", other)
        self.assertEqual(other["today"]["energyKwh"], .097)
        self.assertEqual([e["gatewayId"] for e in self.call("/api/alarms")["events"]], ["east"])
        window = self.app.monitoring.point_window(self.clock, self.app.includes_point)
        self.assertEqual(window["points"]["pv1.p"]["count"], 6)
        self.assertEqual(window["points"]["pv2.p"]["count"], 3)

    def test_midnight_and_synchronous_power_with_independent_channels(self):
        self.start()
        self.clock = midnight = day_start(beijing_day(self.clock))
        for i in (0, 1):
            self.push(i, midnight - 2000, 36)
            self.clock = midnight + 2000
            self.push(i, self.clock, 108)
            self.clock += 2000
            self.push(i, self.clock, 36)
        for point in ("pv1.p", "pv2.p"):
            history = self.app.monitoring.history(point, "kW", 168, self.clock)
            self.assertEqual(history["today"]["energyKwh"], .09)
            self.assertEqual(history["today"]["coverage"], 1)
            report = self.app.reports.snapshot(beijing_day(self.clock), point, "manual")
            self.assertAlmostEqual(report["energyKwh"], .09)
            self.assertEqual(report["coveredMs"], 4000)
        self.app.summary_key, self.app.notification_key = token_hex(32).encode(), token_hex(32).encode()
        request = dict(instance="park", project="example", profile="solar", gateway="east", timestamp=self.clock)
        summary = self.call(STATION_SUMMARY, request, key=self.app.summary_key)
        self.assertEqual(summary["powerKw"], 72)
        self.assertEqual(summary["today"]["energyKwh"], .18)
        self.assertEqual(len(summary["trend"]), 672)
        self.clock += 1000
        self.push(1, self.clock, None)
        self.assertIsNone(self.call(STATION_SUMMARY, request, key=self.app.summary_key)["powerKw"])
        with patch("customer_accounts.CustomerAccounts.configured", return_value=True):
            self.assertEqual(self.call(STATION_SUMMARY, request, key=self.app.summary_key)["status"], "protected")
            policy = self.call(STATION_POLICY, dict(request, action="read"), key=self.app.notification_key)
            self.assertEqual(policy["status"], "protected")

    def test_storage_is_signed_and_split_by_direction(self):
        self.start(storage=True)
        self.push(1, self.clock - 4000, -36)
        self.push(1, self.clock - 2000, 72)
        self.push(1, self.clock, 0)
        history = self.app.monitoring.history("ess2.p", "kW", 24, self.clock)
        self.assertIsNone(history["today"]["energyKwh"])
        self.assertEqual(history["today"]["chargeKwh"], .02)
        self.assertEqual(history["today"]["dischargeKwh"], .04)
        report = self.app.reports.snapshot(beijing_day(self.clock), "ess2.p", "manual")
        self.assertEqual(report["energyKwh"], .02)

    def test_restart_reuses_measurements_only_for_the_original_routes(self):
        self.start()
        self.push(1, self.clock - 2000, 72)
        self.push(1, self.clock, 0)
        options = deepcopy(self.config)
        binding = options["channels"][1]["bindings"][0]
        binding.update(name="新显示名", ratedKw=115)
        restored = MultiGatewayReceiver(self.app.store, "park", options)
        points = {p["id"]: p for p in restored.snapshot()["points"]}
        self.assertEqual(points["pv2.p"]["device"], "新显示名")
        self.assertEqual(points["pv2.p"]["lastValid"], dict(time=self.clock, value=0))
        self.assertEqual(restored.monitoring.history("pv2.p", "kW", 24, self.clock)["today"]["energyKwh"], .02)
        binding["address"] = "2"
        with self.assertRaisesRegex(ValueError, "绑定"):
            MultiGatewayReceiver(self.app.store, "park", options)
        options = deepcopy(self.config)
        options["channels"][1]["secret"] = options["channels"][0]["secret"]
        with self.assertRaisesRegex(ValueError, "独立"):
            MultiGatewayReceiver(self.app.store, "park", options)
        self.assertEqual(restored.snapshot()["delivery"]["frames"], 2)

    def test_sub_bucket_spike_and_outage_remain_distinct(self):
        self.start()
        at = self.clock
        for offset, power in [(0, 0), (1000, 72), (2000, 0), (3000, None), (4000, 36),
                              (6000, 36), (16000, 36)]:
            self.clock = at + offset
            self.push(0, self.clock, power)
        with patch("server.time.time_ns", return_value=self.clock * 1_000_000):
            result = self.call("/api/history?point=pv1.p&hours=24&resolution=5m")
        self.assertEqual(result["today"]["energyKwh"], .04)
        self.assertEqual(result["gatewayId"], "east")
        self.assertEqual(result["stepMs"], 300000)
        report = self.app.reports.snapshot(beijing_day(at), "pv1.p", "manual")
        self.assertEqual(report["peakKw"], 72)
        self.assertEqual(report["coveredMs"], 4000)
        self.assertAlmostEqual(report["energyKwh"], .04)
        self.assertEqual(self.app.monitoring.history("pv2.p", "kW", 24, self.clock)["today"]["energyKwh"], None)

    def test_edge_action_requires_bound_channel(self):
        self.start()
        path = "/api/edge-collection"
        headers = {"X-Role": "operator", "Origin": f"http://127.0.0.1:{self.app.server_port}"}
        self.call(path, dict(action="pause"), status=400, headers=headers)
        self.call(path, dict(action="pause", gatewayId="other"), status=400, headers=headers)
        with patch("gateway.client.GatewayClient.edge_link", return_value={"paused": False}) as action:
            result = self.call(path, dict(action="pause", gatewayId="west"), headers=headers)
            self.assertEqual(result["gatewayId"], "west")
            self.assertEqual([a.args[0] for a in action.call_args_list], ["status", "pause"])
            self.assertEqual(len(result["channels"]), 2)


if __name__ == "__main__":
    unittest.main()
