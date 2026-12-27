"""Two remote terminals represented by isolated loopback processes and disposable data."""
from dataclasses import replace
from secrets import token_hex
import unittest
from unittest.mock import patch

from gateway.catalog import queue_route
from gateway.client import GatewayUnavailable
from gateway.field import load_config
from gateway.protocol import encode, now_ms
from gateway.watch_upload import WatchSender
from gateway_receiver import BACKFILL_PATH, PUSH_PATH
import project_probes
from server import HuinengServer
from tests.test_field_collection import eventually, running
from tests.test_multi_gateway import configuration
from tests import test_station_watch as watch


class RemoteChannels(unittest.TestCase):
    def start(self, storage=False):
        fixture = self.fixture = watch.WatchTests()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        channels = configuration(storage)["channels"]
        for item in channels:
            item.update(mode="ingest", port=18885, intervalMs=300)
        bindings = [item["bindings"][0] for item in channels]
        app = self.site = fixture.site = HuinengServer(0, fixture.root / "site.db", instance_id="park",
                                                       gateway=dict(channels[0], channels=channels))
        app.project_release = dict(mode="customer", projectId="park", profile="storage" if storage else "solar",
                                   release="1.0.0", modules=["points", "alarms", "history", "devices",
                                                           "fire-monitoring", "equipment-monitoring", "vision-monitoring"],
                                   inventory=dict(siteId="site", name="园区", devices=[b["deviceId"] for b in bindings],
                                                  bindings=bindings, excludePoints=[]))
        app.field_binding = True
        self.enterContext(running(app))
        fixture.request("/api/telemetry", 401)
        self.enterContext(fixture.user())
        self.configs = []
        for item in channels:
            path = fixture.root / item["id"] / "field.local.json"
            path.parent.mkdir()
            path.write_bytes(encode(dict(customerId="park", gatewayId=item["id"], mode="ingest",
                                         receiverUrl=f"http://127.0.0.1:{app.server_port}",
                                         intervalMs=300, port=18885, secret=item["secret"],
                                         ingestToken=token_hex(32), bindings=item["bindings"])))
            config = replace(load_config(path), port=0)
            config.check()
            self.configs.append(config)

    def test_disjoint_live_sources_and_diagnostics(self):
        self.start()
        with patch("gateway.client.GatewayClient.edge_link", side_effect=AssertionError("no callback")):
            for index, config in enumerate(self.configs, 1):
                gw = self.enterContext(running(config.server()))
                key = f"pv{index}.p"
                gw.ingest(dict(customerId="park", timestamp=now_ms(), values={key: 12 * index}))
                def matches():
                    points = {p["id"]: p for p in self.site.receiver.snapshot()["points"]}
                    return points[key]["value"] == 12 * index
                eventually(matches)
                live = self.fixture.request("/api/telemetry")
                self.assertEqual(sum(c["connected"] for c in live["delivery"]["channels"]), index)
                self.assertEqual(sum(p["value"] is not None for p in live["points"]), index)
                rows = project_probes.collect(self.site, now_ms())
                project_probes.enrich(self.site, now_ms(), rows)
                report = {row["id"]: row for row in rows}
                self.assertEqual(report["gateway"]["status"], "ok" if index == 2 else "warning")
                self.assertEqual(len(report["telemetry"]["inspection"]["tables"]), index)
                trace = str(report["gateway"]["inspection"])
                self.assertIn("2 条独立采集通道", trace)
                self.assertIn("分通道补传", trace)
                self.assertFalse(any(c["canSimulate"] for c in self.site.edge_collection(
                    "status", local=True)["channels"]))

    def test_binding_mismatch_and_replay(self):
        self.start(storage=True)
        east, west = self.configs
        with self.assertRaises(GatewayUnavailable):
            replace(east, bindings=west.bindings).check()
        key = east.secret.encode()
        receiver = east.receiver
        at = now_ms()
        meta = dict(customerId="park", gatewayId="east", mode="ingest")
        frame = dict(meta, scenario=None, bindingDigest=queue_route(east.bindings),
                     sentAt=at, samples={"ess1.p": [at, -8]})
        for changes in [dict(gatewayId="west"), dict(bindingDigest=queue_route(west.bindings)),
                        dict(samples={"ess2.p": [at, 8]}), dict(scenario="normal")]:
            with self.assertRaises(GatewayUnavailable):
                receiver.post(PUSH_PATH, key, frame | changes)
        self.assertEqual(self.site.receiver.snapshot()["delivery"]["frames"], 0)
        receiver.post(PUSH_PATH, key, frame)
        previous = at - 60000
        old = dict(frame, sentAt=previous, samples={"ess1.p": [previous, 42]})
        with self.assertRaises(GatewayUnavailable):
            receiver.post(BACKFILL_PATH, key, dict(meta, sentAt=at, frames=[dict(old, bindingDigest="")]))
        packet = dict(meta, sentAt=at, frames=[old])
        receiver.post(BACKFILL_PATH, key, packet)
        receiver.post(BACKFILL_PATH, key, packet)
        live = self.site.receiver.snapshot()
        self.assertEqual(next(p["value"] for p in live["points"] if p["id"] == "ess1.p"), -8)
        window = self.site.monitoring.point_window(now_ms(), lambda point: True)
        self.assertEqual(window["points"]["ess1.p"]["count"], 2)

    def test_identical_camera_and_sensor_names_on_isolated_gateways(self):
        self.start()
        at = now_ms() - 400
        for i, config in enumerate(self.configs):
            sender = WatchSender(config)
            sender.fire([dict(watch.SENSOR, value=21+i)], captured_at=at)
            sender.frame("north", "入口", "配电间", [f"pv{i+1}"], watch.JPEG, [], captured_at=at)
            with self.assertRaises(GatewayUnavailable):
                sender.frame("other", "入口", "配电间", [f"pv{2-i}"], watch.JPEG, [], captured_at=at+100)
        for i, config in enumerate(self.configs):
            camera = config.gateway_id + ".north"
            view = self.fixture.request(watch.VISION + "?camera=" + camera)
            self.assertEqual({row["id"] for row in view["cameras"]}, {"east.north", "west.north"})
            trend = self.fixture.request(watch.FIRE + "?point=" + config.gateway_id + ".zone-1.heat")
            self.assertIn([at, 21+i, "normal"], trend["trend"]["samples"])
