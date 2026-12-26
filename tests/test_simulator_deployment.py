"""Deployment compatibility checks on isolated databases. No service manager actions."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from secrets import token_hex
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import platform_stack
from gateway.local_controls import LocalControls
from gateway.outbox import Outbox
from gateway.point_table import PointTable
from gateway.protocol import now_ms


class SimulatorDeployment(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.config = self.root / "stack.json"
        self.spec = dict(deploymentMode="standalone", services=[
            dict(role="customer", id="east", name="东站", port=18741, projectId="east-project",
                 tenantId="hn-east", tenantName="园区", db=str(self.root / "east" / "site.db")),
            dict(role="gateway", id="meter", name="网关", port=18742, customerId="east", mode="simulation")])
        self.configure()
        self.select("old", tools=False)

    def configure(self):
        self.config.write_text(json.dumps(self.spec), encoding="utf-8")
        self.stack = platform_stack.Deployment(self.config)
        self.owner, self.gateway = self.stack.targets

    def select(self, name, *, tools=True, **manifest):
        base = self.root / name
        base.mkdir(exist_ok=True)
        (base / "index.html").touch()
        if tools:
            for file in ("station_control.py", "station_models.py"):
                (base / file).touch()
        self.stack._releases["east"] = SimpleNamespace(web=base, runtime=base,
                                                        manifest=dict(release=name, **manifest))
        self.stack.frontends["east"] = base

    def settings(self):
        path = self.stack.field_settings["meter"]
        LocalControls(path, "meter", "east")
        return PointTable(path, "meter", "east")

    def test_signature_changes_only_on_protocol_transition(self):
        disabled = self.stack.instance_signature(self.gateway)
        self.assertEqual(disabled, self.stack.signature)
        self.assertFalse(self.stack.simulator_tools(self.owner))
        self.select("new")
        enabled = self.stack.instance_signature(self.gateway)
        self.assertNotEqual(enabled, disabled)
        self.assertTrue(self.stack.simulator_tools(self.owner))
        before = self.stack.instance_signature(self.owner)
        self.select("next", modules=["devices", "alarms"])
        self.assertEqual(enabled, self.stack.instance_signature(self.gateway))
        self.assertNotEqual(before, self.stack.instance_signature(self.owner))
        for spec in (dict(mode="customer"), dict(modules=["alarms"]), dict(inventory=dict(devices=["out1"]))):
            self.select("next", **spec)
            self.assertEqual(disabled, self.stack.instance_signature(self.gateway))
        self.spec["services"][1]["mode"] = "ingest"
        self.configure()
        self.select("new")
        self.assertFalse(self.stack.simulator_tools(self.owner))
        self.assertEqual(self.stack.signature, self.stack.instance_signature(self.gateway))
        self.assertEqual(self.stack.field_settings, {})

    def test_readonly_downgrade_check_after_table_reset_and_outbox_reopen(self):
        now = now_ms()
        table = self.settings()
        base = dict(actor="模拟", note="校准")
        table.execute(dict(base, action="publish", requestId=token_hex(16), expectedVersion=0,
                           entries=[dict(pointId="out1.temp", scale=1.1, offset=0)]), now)
        with self.assertRaisesRegex(ValueError, "无法管理"):
            self.stack.validate_simulator_release(self.owner)
        table.execute(dict(base, action="rollback", requestId=token_hex(16),
                           expectedVersion=1, version=0), now + 1)
        path = self.stack.field_queues["meter"]
        frame = dict(customerId="east", gatewayId="meter", mode="simulation", scenario="offline", samples={})
        queue = Outbox(path, "meter", "east")
        try:
            queue.append(dict(frame, sentAt=now - 2, pointTableVersion=2))
            queue.append(dict(frame, sentAt=now - 1))
        finally:
            queue.close()
        with self.assertRaisesRegex(ValueError, "带点表版本"):
            self.stack.validate_database(self.gateway)
        with self.assertRaisesRegex(ValueError, "带点表版本"):
            self.stack.validate_database(self.owner)
        self.select("new")
        self.stack.validate_database(self.gateway)
        queue = Outbox(path, "meter", "east")
        try:
            self.assertEqual(queue.batch(now, now)["frames"][0]["pointTableVersion"], 2)
            self.assertEqual(queue.status()["pending"], 2)
            queue.confirm([now - 2])
            self.select("old", tools=False)
            self.stack.validate_database(self.owner)
            self.assertEqual(queue.status()["pending"], 1)
        finally:
            queue.close()

    def test_only_the_incompatible_running_partner_is_grouped(self):
        active = {t.port: dict(id=t.id, signature=self.stack.instance_signature(t)) for t in self.stack.targets}
        self.select("new")
        for target in self.stack.targets:
            self.assertEqual(self.stack.paired_targets(target, {}, restart=True), [target])
            self.assertEqual(self.stack.paired_targets(target, active, restart=True), self.stack.targets)
            with self.assertRaisesRegex(ValueError, "restart --only east"):
                self.stack.paired_targets(target, active, restart=False)
        active = {t.port: dict(id=t.id, simulatorTools=True, signature=self.stack.instance_signature(t))
                  for t in self.stack.targets}
        self.select("web-only")
        for target in self.stack.targets:
            self.assertEqual(self.stack.paired_targets(target, active, restart=True), [target])

    def test_web_upgrade_with_retired_gateway_record_on_reused_port(self):
        self.spec["services"].append(dict(self.spec["services"][1], id="west", port=18743))
        self.config.write_text(json.dumps(self.spec), encoding="utf-8")
        stack = platform_stack.Deployment(self.config)
        station, east, west = stack.targets
        bindings = [dict(deviceId=f"pv{i}", gatewayId=g.id, name=g.name, model="solar-inverter",
                         address="1", ratedKw=100) for i, g in enumerate((east, west), 1)]
        inventory = dict(siteId="PV-01", name="光伏", devices=["pv1", "pv2"], bindings=bindings, excludePoints=[])
        manifest = dict(projectId="east-project", release="1.0.0", profile="solar", inventory=inventory)
        (self.root / "multi_gateway.py").touch()
        (self.root / "index.html").touch()
        stack._releases[station.id] = SimpleNamespace(runtime=self.root, web=self.root, manifest=manifest)
        trial = stack.preflight_release(SimpleNamespace(runtime=self.root, web=self.root,
                                                        manifest=dict(manifest, release="1.0.1")))
        stack.runtime.mkdir(parents=True)
        for target in stack.targets:
            info = dict(id=target.id, run=target.id, port=target.port, config=str(self.config),
                        token=token_hex(16), signature=stack.instance_signature(target))
            if target == station:
                info["bindingDigest"] = stack.binding_digest(stack.channel_bindings(station))
            platform_stack.save(stack.record(target), info)
        stale = stack.runtime / "service-solar-gateway.json"
        platform_stack.save(stale, dict(info, id="solar-gateway", port=east.port, run="retired", signature="old"))
        original = stale.read_bytes()
        with patch.object(platform_stack, "listening", return_value=True), \
                patch.object(platform_stack, "probe", side_effect=lambda port, run: run == east.id):
            peers = {r["port"]: r for r in platform_stack.records(self.config).values()}
            self.assertEqual(peers[east.port]["id"], east.id)
            self.assertEqual(trial.paired_targets(station, peers, restart=False), [station])
            peers[west.port]["signature"] = "different"
            with self.assertRaisesRegex(ValueError, "采集绑定已改变"):
                trial.paired_targets(station, peers, restart=False)
        for matched in (False, True):
            with patch.object(platform_stack, "listening", return_value=True), \
                    patch.object(platform_stack, "probe", return_value=matched), \
                    self.assertRaisesRegex(ValueError, "服务身份无法确认"):
                platform_stack.records(self.config)
        self.assertEqual(stale.read_bytes(), original)

    def test_managed_restart_stops_gateway_first_and_starts_station_first(self):
        active = {t.port: dict(id=t.id, signature=self.stack.instance_signature(t), run=t.id)
                  for t in self.stack.targets}
        self.select("new")
        operations = []
        def start(target):
            operations.append(("start", target.id))
            active[target.port].update(signature=self.stack.instance_signature(target))
        self.enterContext(patch.object(self.stack, "preflight", return_value=active))
        self.enterContext(patch.object(self.stack, "start", side_effect=start))
        self.enterContext(patch.object(platform_stack, "Deployment", return_value=self.stack))
        self.enterContext(patch.object(platform_stack, "stop", side_effect=lambda _, name: operations.append(("stop", name))))
        self.enterContext(patch.object(platform_stack, "records", side_effect=lambda _: {i["id"]: i for i in active.values()}))
        self.enterContext(patch.object(platform_stack, "probe", return_value="healthy"))
        with patch.object(sys, "argv", ["platform_stack.py", "restart", "--config", str(self.config),
                                        "--only", "east"]), redirect_stdout(StringIO()):
            self.assertEqual(platform_stack.main(), 0)
        self.assertEqual(operations, [("stop", "meter"), ("stop", "east"), ("start", "east"), ("start", "meter")])

    def test_foreground_allows_offline_peer_but_not_conflicting_live_peer(self):
        with patch.object(platform_stack, "listening", return_value=False), \
             patch.object(platform_stack, "local_response") as response:
            self.stack.check_running_simulator(self.owner)
            response.assert_not_called()
        with patch.object(platform_stack, "listening", return_value=True), \
             patch.object(platform_stack, "local_response") as response:
            result = response.return_value.__enter__.return_value
            result.status = 200
            status = dict(gatewayId="meter", customerId="east", mode="simulation")
            result.read.return_value = json.dumps(status)
            self.stack.check_running_simulator(self.owner)
            result.read.return_value = json.dumps(dict(status, simulatorTools=True))
            with self.assertRaisesRegex(ValueError, "点表协议不一致"):
                self.stack.check_running_simulator(self.owner)
            self.select("new")
            self.stack.check_running_simulator(self.owner)


if __name__ == "__main__":
    unittest.main()
