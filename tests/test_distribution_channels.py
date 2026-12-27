"""Two disposable loopback meters; no deployed project, field endpoint or control."""

from contextlib import closing
from copy import deepcopy
from dataclasses import replace
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
import shutil
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from gateway.catalog import instance_bindings, point_ids, queue_route, validate_inventory
from gateway.client import GatewayUnavailable
from gateway.field import load_config
from gateway.model import LEGACY_DEVICE_NAMES, bound_values, sampled_values
from gateway.protocol import encode, now_ms
from gateway.server import GatewayServer
from gateway_receiver import PUSH_PATH
from platform_stack import Deployment
from project_release import ROOT, RUNTIME_FILES, build_release, read, write
from scripts.site_template import create_site
from server import EDGE_COLLECTION, Handler, HuinengServer, STATION_CONTROL, STATION_SUMMARY
from tests.test_field_collection import eventually, running


def room_inventory():
    inventory = read(ROOT / "projects/power-room/project.json")["inventory"]
    inventory["bindings"] = [
        dict(deviceId=d, name=LEGACY_DEVICE_NAMES[d], model="distribution-meter",
             gatewayId="incoming" if d.startswith("hv-") or d == "in1" else "outgoing", address=str(i))
        for i, d in enumerate(inventory["devices"], 1)]
    return inventory


class DistributionChannels(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.enterContext(patch.object(Handler, "log_request"))
        self.inventory = room_inventory()
        self.bound = instance_bindings(self.inventory, ["incoming", "outgoing"])

    def start(self, field=False):
        channels = [dict(id=key, port=i, mode="ingest" if field else "simulation",
                         secret=token_hex(32), intervalMs=250, push=True,
                         devices=[item["deviceId"] for item in bindings], bindings=bindings)
                    for i, (key, bindings) in enumerate(self.bound.items(), 1)]
        self.site = app = HuinengServer(0, self.root / "station.db", instance_id="room",
                                       gateway=dict(channels[0], channels=channels))
        app.project_release = dict(projectId="room", profile="distribution", release="1.0.0",
                                   mode="customer" if field else "demo", inventory=self.inventory,
                                   modules=["history", "points", "alarms", "devices", "reports", "load-analysis"])
        app.field_binding = field
        self.enterContext(running(app))
        self.gateways = {}
        for row in channels:
            key = row["id"]
            if field:
                config = self.root / key / "field.local.json"
                config.parent.mkdir()
                config.write_bytes(encode(dict(customerId="room", gatewayId=key, mode="ingest",
                                               receiverUrl=f"http://127.0.0.1:{app.server_port}",
                                               secret=row["secret"], intervalMs=250, port=18885,
                                               ingestToken=token_hex(32), bindings=row["bindings"])))
                settings = replace(load_config(config), port=0)
                settings.check()
                gw = settings.server()
            else:
                gw = GatewayServer(0, instance_id=key, customer_id="room", customer_port=app.server_port,
                                   secret=row["secret"], interval_ms=250, bindings=row["bindings"],
                                   outbox_path=self.root / (key + ".db"))
                app.receiver.channels[key].gateway.port = gw.server_port
            self.gateways[key] = self.enterContext(running(gw))
        self.assertIsNone(app.station_control)
        self.assertFalse(app.demo_tool_available(STATION_CONTROL))

    def call(self, path, body=None, status=200):
        port = self.site.server_port
        headers = {"Origin": f"http://127.0.0.1:{port}", "X-Role": "operator", "Content-Type": "application/json"}
        with closing(HTTPConnection("127.0.0.1", port, timeout=6)) as conn:
            conn.request("GET" if body is None else "POST", path, headers=headers,
                         body=encode(body) if body is not None else None)
            with conn.getresponse() as response:
                raw = response.read()
                self.assertEqual(response.status, status, raw[:100])
                return json.loads(raw)

    def test_catalog_and_mapping_guards(self):
        validate_inventory(self.inventory, "distribution")
        at = now_ms()
        state = sampled_values(at, "normal")
        measured = {}
        for rows in self.bound.values():
            values = bound_values(at, rows)
            self.assertEqual(set(values), set(point_ids(b["deviceId"] for b in rows)))
            self.assertFalse(values.keys() & measured.keys())
            measured.update(values)
        self.assertEqual(measured, {k: v for k, v in state.items() if k.partition(".")[0] in LEGACY_DEVICE_NAMES})
        for changes in (dict(deviceId="in1"), dict(model="solar-inverter"), dict(address="2"),
                        dict(dcKwp=2), dict(ratedKw=-3), dict(secret="unexpected")):
            bad = deepcopy(self.inventory)
            bad["bindings"][0].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                validate_inventory(bad, "distribution")
        with self.assertRaises(ValueError):
            instance_bindings(self.inventory, ["incoming", "typo"])
        with self.assertRaises(ValueError):
            validate_inventory(self.inventory, "solar")
        with HuinengServer(0, self.root / "unbound.db", gateway_only=True) as app:
            with self.assertRaises(ValueError):
                app.project_release = dict(projectId="room", profile="distribution", inventory=self.inventory)

    def test_pair_of_publishers_timeout_backfill_and_station_total(self):
        self.start()
        eventually(lambda: all(c["connected"] for c in self.call("/api/telemetry")["delivery"]["channels"]))
        live = self.call("/api/telemetry")
        points = {p["id"]: p for p in live["points"]}
        self.assertEqual(len(points), 148)
        self.assertEqual(sum(p["gatewayId"] == "incoming" for p in points.values()), 64)
        self.assertEqual(sum(p["gatewayId"] == "outgoing" for p in points.values()), 84)
        self.assertEqual(points["in1.p"]["gatewayId"], "incoming")
        self.assertEqual(points["out1.p"]["gatewayId"], "outgoing")
        self.assertFalse(set(self.inventory["excludePoints"]) & points.keys())
        self.call("/api/history?point=out1.rpm", status=400)
        history = self.call("/api/history?point=in1.p&hours=168&resolution=5m")
        self.assertEqual(history["gatewayId"], "incoming")
        self.assertGreater(sum(p["value"] is not None for p in history["samples"]), 1500)
        at = now_ms()
        grid = at // 300000 * 300000
        self.assertFalse(self.site.receiver.channels["outgoing"].gateway.demo_history(
            ["in1.p"], at, range(grid-300000, grid, 300000)))
        paused = self.call(EDGE_COLLECTION, dict(action="pause", gatewayId="incoming"))
        self.assertTrue(paused["outbox"]["paused"])
        def summary():
            return self.site.station_request(STATION_SUMMARY, dict(instance="room", project="room",
                                             profile="distribution", gateway="incoming", timestamp=now_ms()))
        initial = self.call("/api/telemetry")
        incomer = next(p for p in initial["points"] if p["id"] == "in1.p")
        result = summary()
        self.assertEqual(result["powerKw"], incomer["value"])
        self.assertEqual(result["updatedAt"], incomer["time"])
        eventually(lambda: not self.call("/api/telemetry")["delivery"]["channels"][0]["connected"], timeout=15)
        offline = self.call("/api/telemetry")
        self.assertTrue(offline["delivery"]["channels"][1]["connected"])
        for p in offline["points"]:
            if p["gatewayId"] == "incoming":
                self.assertIsNone(p["value"])
                self.assertEqual(p["staleReason"], "gatewayTimeout")
                self.assertIsNotNone(p["lastValid"]["value"])
            else:
                self.assertIsNotNone(p["value"])
        result = summary()
        self.assertIsNone(result["powerKw"])
        self.assertEqual(result["updatedAt"], incomer["time"])
        self.assertEqual(result["onlineDevices"], 4)
        pending = self.gateways["incoming"].publisher.status()["outbox"]["pending"]
        self.assertGreater(pending, 0)
        self.call(EDGE_COLLECTION, dict(action="resume", gatewayId="incoming"))
        eventually(lambda: self.gateways["incoming"].publisher.status()["outbox"]["pending"] == 0)
        recovered = self.call("/api/history?point=in1.p&hours=1")["backfillRanges"]
        self.assertGreaterEqual(sum(r["count"] for r in recovered), pending)
        # A busy runner may queue individual frames on the healthy gateway too.
        # Its history must match its own independent queue, never the other one.
        other = self.call("/api/history?point=out1.p&hours=1").get("backfillRanges", [])
        replayed = sum(r["count"] for r in other)
        eventually(lambda: self.gateways["outgoing"].publisher.status()["outbox"]["replayed"] >= replayed)
        store = self.site.monitoring.stores["outgoing"]
        with store.read() as db:
            own_receipts = set(db.execute("SELECT sent, received_at FROM received_delivery "
                                          "WHERE stream=? AND batch IS NOT NULL", (store.stream,)))
        for span in other:
            receipts = [at for sent, at in own_receipts if span["start"] <= sent <= span["end"]]
            self.assertEqual(len(receipts), span["count"])
            self.assertEqual(max(receipts), span["receivedAt"])
        self.assertTrue(all(p["value"] is not None for p in self.call("/api/telemetry")["points"]))
        events = self.call("/api/alarms")["events"]
        self.assertEqual([e["gatewayId"] for e in events if not e["pointId"]], ["incoming"])

    def test_two_ingest_endpoints_reject_wrong_route_and_wrong_points(self):
        self.start(field=True)
        incoming, outgoing = self.gateways.values()
        at = now_ms()
        for gateway, values in [(incoming, {"out1.p": 123}), (outgoing, {"in1.p": 45}),
                                (incoming, {"pv1.p": 41})]:
            with self.assertRaises(ValueError):
                gateway.ingest(dict(customerId="room", timestamp=at, values=values))
        outgoing.ingest(dict(customerId="room", timestamp=at, values={"out1.p": 15, "out2.p": 10}))
        incoming.ingest(dict(customerId="room", timestamp=at, values={"in1.p": 30}))
        def values():
            return {p["id"]:p["value"] for p in self.site.receiver.snapshot()["points"] if p["value"] is not None}
        expected = {"in1.p": 30, "out1.p": 15, "out2.p": 10}
        eventually(lambda: values() == expected)
        sender = incoming.publisher.receiver
        frame = dict(customerId="room", gatewayId="incoming", mode="ingest", scenario=None,
                     sentAt=now_ms(), bindingDigest=queue_route(incoming.bindings), samples={"in1.p": [at, 52]})
        for change in (dict(gatewayId="outgoing"), dict(bindingDigest=queue_route(outgoing.bindings)),
                       dict(samples={"out2.p": [at, 99]})):
            with self.assertRaises(GatewayUnavailable):
                sender.post(PUSH_PATH, incoming.key, frame | change)
        self.assertEqual(values(), expected)
        self.assertFalse(any(c["canSimulate"] for c in self.site.edge_collection("status", local=True)["channels"]))

    def test_frozen_template_and_deployment(self):
        for filename in RUNTIME_FILES:
            dest = self.root / filename
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / filename, dest)
        spec = read(ROOT / "projects/power-room/project.json")
        for key in ("inheritRelease", "sourceProject", "sourceRelease"):
            spec.pop(key, None)
        room = self.root / "projects/power-room"
        (room / "web").mkdir(parents=True)
        (room / "web/index.html").write_text('<script id="project-modules" type="application/json">{}</script>')
        write(room / "project.json", spec)
        build_release("power-room", "1.0.0", root=self.root)
        (self.root / "templates").mkdir()
        template = read(ROOT / "templates/power-room.json")
        write(self.root / "templates/power-room.json", dict(template, sourceRelease="1.0.0"))
        for mode in ("demo", "customer"):
            site = "room-" + mode
            folder = create_site("power-room", site, "配电房", mode=mode, port=18881, gateway_port=18883,
                                 tenant="lab", bindings=self.inventory["bindings"], root=self.root)
            project = read(folder / "project.json")
            plan = read(folder / "deployment.example.json")
            self.assertNotIn("automation", project["modules"])
            self.assertEqual(project["inventory"]["excludePoints"], self.inventory["excludePoints"])
            if mode == "customer":
                self.assertEqual(len(plan["services"]), 1)
                self.assertEqual(project["setupStatus"], "pending")
                project["setupStatus"] = "ready"
                write(folder / "project.json", project)
            else:
                self.assertEqual(len(plan["services"]), 3)
            release = build_release(site, "1.0.0", root=self.root)
            service = plan["services"][0]
            app = SimpleNamespace(release_for=lambda _:release,
                                  field_channels={site: service.get("fieldChannels")},
                                  gateway_groups={site:[SimpleNamespace(**row) for row in plan["services"][1:]]})
            self.assertEqual(Deployment.channel_bindings(app, SimpleNamespace(id=site)), self.bound)
            with self.assertRaises(ValueError):
                create_site("power-room", "partial-"+mode, "配电房", mode=mode, root=self.root,
                            bindings=self.inventory["bindings"][:-1])
