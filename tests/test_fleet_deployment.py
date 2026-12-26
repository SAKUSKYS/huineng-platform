"""Run isolated, real customer/gateway processes. Never touch the operator's deployment."""

from contextlib import ExitStack
from pathlib import Path
import json
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest

from gateway.catalog import point_ids, validate_inventory
from gateway.model import bound_values
from gateway.protocol import valid_reading
from platform_stack import Deployment, ROOT, records, station_channels
from project_release import activate_release, build_release, read, write
from scripts.export_server import SERVER, GATEWAY, PROVIDER_SITE
from scripts.site_template import create_site
from scripts.validate_gateway_draft import validate_draft
from unittest.mock import patch
from service_health import local_response
from supervision.config import configuration


def hub_project():
    return dict(read(ROOT / "projects/enterprise-demo/project.json"), projectId="test-hub",
                webSource="projects/test-hub/build",
                subprojects=[dict(instance="test-solar", project="test-solar", profile="solar")])


def solar_project():
    return dict(read(ROOT / "projects/solar-station/project.json"), projectId="test-solar",
                sourceProject="test-hub", sourceRelease="0.0.101")


def isolated_plan():
    tenant = dict(role="customer", tenantId="TEST-PARK", tenantName="测试园区")
    grant = dict(instance="test-hub", project="test-hub", scopes=["summary", "notifications"])
    return dict(monitorPort=31003, intervalSeconds=5, services=[
        dict(role="provider", id="test-ops", name="测试主平台", port=31002),
        dict(tenant, id="test-hub", projectId="test-hub", name="测试综合站", port=31001),
        dict(role="gateway", id="test-main", name="总进线", customerId="test-hub", port=31005),
        dict(tenant, id="test-solar", projectId="test-solar", name="测试光伏站", port=31011, enterpriseAccess=grant),
        dict(role="gateway", id="pv-east", name="东区", customerId="test-solar", port=31015),
        dict(role="gateway", id="pv-west", name="西区", customerId="test-solar", port=31016),
    ])


class FleetConfiguration(unittest.TestCase):
    def setUp(self):
        self.spec = isolated_plan()
        self.child = next(i for i in self.spec["services"] if i["id"] == "test-solar")
        self.inventory = solar_project()["inventory"]

    def test_catalog_is_scoped_per_gateway(self):
        inv = self.inventory
        validate_inventory(inv, "solar")
        self.assertEqual(len(point_ids(inv["devices"])), 36)
        now = 21000 * 86400000 + 4 * 3600000
        east, west = [bound_values(now, [b]) for b in inv["bindings"]]
        self.assertEqual(set(east), set(point_ids(["pv1"])))
        self.assertEqual(set(west), set(point_ids(["pv2"])))
        self.assertGreater(east["pv1.p"], west["pv2.p"])
        self.assertGreater(west["pv2.p"], 0)
        self.assertTrue(all(valid_reading(p, v, devices=["pv2"]) for p, v in west.items()))
        self.assertFalse(valid_reading("pv2.p", 35))
        self.assertFalse(valid_reading("pv1.p", 35, devices=["pv2"]))
        for changes in (dict(deviceId="pv1"), dict(gatewayId="pv-east"), dict(model="battery-storage"),
                        dict(ratedKw=0), dict(dcKwp=float("nan")), dict(secret="unexpected")):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                first, second = inv["bindings"]
                validate_inventory(dict(inv, bindings=[first, second | changes]), "solar")
        with self.assertRaises(ValueError):
            validate_inventory(dict(inv, devices=["pv1", "ess2"]), "solar")

    def test_delegation_requires_tenant_project_and_operation(self):
        with TemporaryDirectory() as work:
            config = Path(work) / "plan.json"
            grant = self.child["enterpriseAccess"]
            for changes in (dict(instance="unknown"), dict(project="other"), dict(scopes=["control"]),
                            dict(scopes=[]), dict(secret="unexpected")):
                self.child["enterpriseAccess"] = grant | changes
                with self.subTest(changes=changes), self.assertRaises(ValueError):
                    configuration(config=self.spec)
            self.child["enterpriseAccess"] = grant | dict(scopes=["summary"])
            self.child["tenantId"] = "other"
            with self.assertRaises(ValueError):
                configuration(config=self.spec)
            self.child["tenantId"] = "TEST-PARK"
            write(config, self.spec)
            stack = Deployment(config)
            parent = stack.selected("test-hub")[0]
            from types import SimpleNamespace
            hub = SimpleNamespace(manifest=hub_project())
            self.assertEqual(len(station_channels(stack, parent, hub, "summary")), 1)
            self.assertFalse(station_channels(stack, parent, hub, "notifications"))
            stack.grants.clear()
            self.assertFalse(station_channels(stack, parent, hub, "summary"))


class FleetDeployment(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        for name in [*SERVER, *GATEWAY, *("provider/site/" + p for p in PROVIDER_SITE)]:
            dest = self.root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
        self.config = self.root / "deploy/local.json"
        self.spec = isolated_plan()
        self.ports = {}
        with ExitStack() as stack:
            for item in [*self.spec["services"], {"id": "monitor"}]:
                sock = stack.enter_context(socket.socket())
                sock.bind(("127.0.0.1", 0))
                self.ports[item["id"]] = item["port"] = sock.getsockname()[1]
        self.spec["monitorPort"] = self.ports["monitor"]
        write(self.config, self.spec)
        for spec in (hub_project(), solar_project()):
            name = spec["projectId"]
            project = self.root / "projects" / name
            project.mkdir(parents=True)
            if name == "test-hub":
                (project / "build").mkdir()
                (project / "build/index.html").write_text(
                    '<html><head><script id="project-modules" type="application/json">{}</script></head></html>',
                    encoding="utf8")
            write(project / "project.json", spec)
            build_release(name, "0.0.101", root=self.root)
            activate_release(name, "0.0.101", root=self.root)
        (self.root / "templates").mkdir()
        template = read(ROOT / "templates/solar.json")
        write(self.root / "templates/solar.json", dict(template, sourceProject="test-solar", sourceRelease="0.0.101"))
        self.addCleanup(self.run_stack, "stop")

    def run_stack(self, *args):
        process = subprocess.run([sys.executable, "-B", "-X", "utf8", "platform_stack.py", *args],
                                 cwd=self.root, capture_output=True, encoding="utf-8", timeout=60)
        if process.returncode:
            logs = "\n".join(p.read_text(encoding="utf-8", errors="replace")[-1400:]
                             for p in self.root.glob("deploy/.runtime/*/*.log"))
            self.fail(process.stdout + process.stderr + logs)

    def request(self, path, *, target="test-solar", data=None, method="GET", status=200):
        port = self.ports[target]
        headers = {"Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/json", "X-Role": "operator"}
        with local_response(port, method, "/api/" + path, 5, headers=headers,
                            body=json.dumps(data).encode() if data else None) as response:
            body = response.read()
            self.assertEqual(response.status, status, body[:200])
            return json.loads(body)

    def eventually(self, check, seconds=14):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            value = check()
            if value:
                return value
            time.sleep(.25)
        self.fail(f"超时 {check.__name__}")

    def test_solar_customer_starts_pending_without_simulated_bindings(self):
        options = dict(root=self.root, tenant="park", port=31001, gateway_port=31005)
        bindings = solar_project()["inventory"]["bindings"]
        demo = create_site("solar", "demo-pv", "演示光伏站", **options)
        self.assertEqual(read(demo / "project.json")["inventory"]["bindings"], bindings)
        customer = create_site("solar", "customer-pv", "客户光伏站", mode="customer", **options)
        spec = read(customer / "project.json")
        self.assertEqual((spec["mode"], spec["setupStatus"]), ("customer", "pending"))
        self.assertEqual(spec["inventory"], dict(siteId="customer-pv", name="客户光伏站", devices=["pv1"], excludePoints=[]))
        station, gateway = read(customer / "deployment.example.json")["services"]
        self.assertEqual((station["id"], gateway["customerId"], gateway["mode"]), ("customer-pv", "customer-pv", "ingest"))
        with self.assertRaisesRegex(ValueError, "待配置"):
            build_release("customer-pv", "1.0.0", root=self.root)
        with self.assertRaisesRegex(ValueError, "设备绑定"):
            create_site("solar", "invalid-pv", "客户光伏站", mode="customer", bindings=bindings, **options)
        self.assertFalse((self.root / "projects/invalid-pv").exists())

    def test_independent_clone_with_three_inverters_and_no_management_platform(self):
        bindings = solar_project()["inventory"]["bindings"]
        units = [dict(b, deviceId=f"pv{i + 3}", name=f"{i + 3} 号机") for i, b in enumerate(bindings)]
        units.append(dict(units[1], deviceId="pv5", name="5 号机", address="2"))
        site = create_site("solar", "river", "江畔电站", root=self.root, tenant="other",
                           port=31001, gateway_port=31005, bindings=units)
        spec = read(site / "deployment.example.json")
        self.assertEqual([s["port"] for s in spec["services"]], [31001, 31005, 31006])
        self.assertEqual(spec["deploymentMode"], "standalone")
        self.ports["river"] = self.ports["test-solar"]
        for entry in spec["services"]:
            entry["port"] = self.ports[entry["id"]]
        write(self.config, spec)
        build_release("river", "1.0.0", root=self.root)
        activate_release("river", "1.0.0", root=self.root)
        self.run_stack("start")
        def ready():
            return sum(p["value"] is not None for p in self.request("telemetry", target="river")["points"]) == 54
        self.eventually(ready)
        inventory = self.request("service-inventory", target="river")["sites"][0]
        self.assertEqual([(item["id"], item["gatewayId"]) for item in inventory["devices"]],
                         [("pv3", "pv-east"), ("pv4", "pv-west"), ("pv5", "pv-west")])
        self.assertEqual(set(records(self.config)), {"pv-east", "pv-west", "river"})
        draft = dict(schemaVersion=1, kind="gateway-point-draft", tenantId="other", instanceId="river",
                     gatewayId="pv-west", intervalMs=None, points=[
                         dict(siteId="river", deviceId="pv5", pointId="pv5.p", displayName="5 号机功率",
                              scale=1, lower=None, upper=200)])
        path = self.root / "draft.json"
        with patch("platform_stack.ROOT", self.root):
            write(path, draft)
            self.assertIn("pv-west", validate_draft(path, self.config))
            write(path, dict(draft, gatewayId="pv-east"))
            with self.assertRaises(ValueError):
                validate_draft(path, self.config)

    def test_isolation_replay_delegation_and_rollback(self):
        self.run_stack("start")
        def telemetry():
            return {p["id"]: p for p in self.request("telemetry")["points"]}
        self.eventually(lambda: sum(p["value"] is not None for p in telemetry().values()) == 36)
        self.assertEqual(telemetry()["pv2.p"]["gatewayId"], "pv-west")
        original = records(self.config)
        self.assertEqual(len(original), 7)
        architecture = self.request("architecture", target="test-ops")
        inventory = next(s["inventory"] for s in architecture["services"] if s["id"] == "test-solar")
        self.assertEqual([d["gatewayId"] for d in inventory["sites"][0]["devices"]], ["pv-east", "pv-west"])
        summary = self.request("enterprise-operations", target="test-hub")["sites"]
        self.assertEqual([(s["id"], s["onlineDevices"]) for s in summary], [("test-solar", 2)])
        policies = self.request("enterprise-notifications", target="test-hub")["sites"]
        policy = dict(targets=[dict(id="test-solar", revision=policies[0]["revision"])],
                      settings=dict(policies[0]["settings"], includeRecovery=not policies[0]["settings"]["includeRecovery"]))
        saved = self.request("enterprise-notifications", target="test-hub", method="PUT", data=policy)
        self.assertEqual(saved["sites"][0]["status"], "saved")
        stale = self.request("enterprise-notifications", target="test-hub", method="PUT", data=policy)
        self.assertEqual(stale["sites"][0]["status"], "conflict")
        self.request("edge-collection", method="POST", data=dict(action="pause", gatewayId="unbound"), status=400)
        self.request("edge-collection", method="POST", data=dict(action="pause", gatewayId="pv-west"))
        self.eventually(lambda: telemetry()["pv2.p"]["value"] is None)
        points = telemetry()
        self.assertIsNotNone(points["pv1.p"]["value"])
        self.assertEqual(sum(p["value"] is None for p in points.values()), 18)
        summary = self.request("enterprise-operations", target="test-hub")["sites"][0]
        self.assertEqual(summary["onlineDevices"], 1)
        self.assertIsNone(summary["powerKw"])
        self.run_stack("restart", "--only", "pv-west")
        status = self.request("edge-collection")["channels"][1]["outbox"]
        self.assertTrue(status["paused"])
        self.assertGreater(status["pending"], 0)
        self.request("edge-collection", method="POST", data=dict(action="resume", gatewayId="pv-west"))
        self.eventually(lambda: self.request("edge-collection")["channels"][1]["backfill"]["frames"] >= status["pending"])
        self.eventually(lambda: telemetry()["pv2.p"]["value"] is not None)
        west = self.request("history?point=pv2.p&hours=1&recent=1")
        self.assertTrue(any(p.get("backfilled") for p in west["recent"]))
        daily = self.request("history?point=pv2.p&hours=24&resolution=5m")
        self.assertIsNotNone(daily["today"]["energyKwh"])
        self.assertFalse(self.request("history?point=pv1.p&hours=1&recent=1").get("backfillRanges"))
        build_release("test-solar", "0.0.102", root=self.root)
        for version in ("0.0.102", "0.0.101"):
            activate_release("test-solar", version, root=self.root, rollback=version == "0.0.101")
            self.run_stack("restart", "--only", "test-solar")
            self.assertEqual(self.request("management/v1/manifest")["release"], version)
            self.assertTrue(self.request("history?point=pv2.p&hours=1&recent=1")["backfillRanges"])
            running = records(self.config)
            for other in ("test-hub", "test-ops", "monitor", "pv-east"):
                self.assertEqual(running[other]["run"], original[other]["run"])
        self.run_stack("stop", "--only", "test-hub")
        before = telemetry()["pv1.p"]["time"]
        self.eventually(lambda: telemetry()["pv1.p"]["time"] > before)
