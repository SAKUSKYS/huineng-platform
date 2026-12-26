"""Only simulation catalog checks. No gateway or user database is needed."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from platform_stack import ROOT
from project_release import activate_release, build_release, write
from scripts.validate_gateway_draft import MAX_BYTES, validate_draft


class GatewayDraftTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.enterContext(patch("platform_stack.ROOT", self.root))
        self.config = self.root / "config.json"
        self.draft = self.root / "draft.json"
        self.spec = dict(services=[
            dict(role="provider", id="provider", port=18732, name="主平台"),
            dict(role="customer", id="park", tenantId="P", tenantName="园区", name="园区站", port=18731),
            dict(role="gateway", id="gw", customerId="park", name="园区网关", port=18735),
            dict(role="customer", id="room", tenantId="R", tenantName="配电房", name="配电房站", port=18741,
                 projectId="power-room"),
            dict(role="gateway", id="room-gw", customerId="room", name="配电房网关", port=18745),
        ])
        write(self.config, self.spec)
        self.point = dict(siteId="LOCAL-PARK-01", deviceId="in1", pointId="in1.p", displayName="进线功率",
                          scale=1, lower=None, upper=1000)
        self.data = dict(schemaVersion=1, kind="gateway-point-draft", tenantId="P", instanceId="park",
                         gatewayId="gw", intervalMs=None, points=[self.point])

    def check(self, **changes):
        write(self.draft, self.data | changes)
        return validate_draft(self.draft, self.config)

    def test_read_only_project_scope_uses_release_not_source(self):
        project = self.root / "projects/power-room"
        (project / "web").mkdir(parents=True)
        (project / "web/index.html").write_text("room", encoding="utf-8")
        write(project / "project.json", dict(projectId="power-room", frontendVersion="1.0.0", backendVersion="1.0.0",
              managementApi="v1", schemaVersion="1", home="points", modules=["points"],
              inventory=dict(siteId="ROOM-01", name="配电房", devices=["in1", "out1"], excludePoints=["out1.rpm"])))
        build_release("power-room", "1.0.0", root=self.root)
        activate_release("power-room", "1.0.0", root=self.root)
        write(project / "project.json", {})
        scope = dict(tenantId="R", instanceId="room", gatewayId="room-gw")
        room = self.point | dict(siteId="ROOM-01")
        with (patch("socket.socket", side_effect=AssertionError), patch("sqlite3.connect", side_effect=AssertionError)):
            self.assertIn("power-room@1.0.0", self.check(**scope, points=[room]))
            self.assertIn("变更 0 个测点", self.check(**scope, points=[], intervalMs=2000))
            with self.assertRaises(ValueError):
                self.check(**scope)
            for device, point in (("pv1", "pv1.p"), ("out1", "out1.rpm")):
                row = self.point | dict(deviceId=device, pointId=point)
                self.assertIn("离线校验通过", self.check(points=[row]))
                with self.assertRaises(ValueError):
                    self.check(**scope, points=[row | dict(siteId="ROOM-01")])
        self.assertFalse((self.root / "data").exists())

    def test_strict_schema_and_gateway_binding(self):
        for changes in (dict(extra="x"), dict(schemaVersion=True), dict(kind="gateway-config"), dict(tenantId="R"),
                        dict(instanceId="room"), dict(gatewayId="room-gw"), dict(points=[]), dict(points={}),
                        dict(points=[self.point, self.point]), dict(points=[self.point] * 500),
                        *(dict(intervalMs=n) for n in (True, 99, 7501, 2000.0, "100"))):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.check(**changes)
        self.spec["services"][2]["mode"] = "ingest"
        write(self.config, self.spec)
        with self.assertRaisesRegex(ValueError, "仿真模式"):
            self.check()

    def test_numbers_names_device_and_status(self):
        for interval, scale in ((100, 0.000001), (7500, 1_000_000)):
            self.check(intervalMs=interval, points=[self.point | dict(scale=scale, lower=-10**9, upper=10**9,
                                                                      displayName="点" * 40)])
        self.check(points=[self.point | dict(pointId="in1.s", scale=None, upper=None)])
        for fields in (dict(other=None), dict(siteId="ROOM-01"), dict(pointId="in1.unknown"), dict(deviceId="out1"),
                       dict(pointId="in1.s"), dict(pointId="in1.s", scale=None, lower=0, upper=None),
                       dict(lower=-10**9-1), dict(upper=10**9+1), dict(lower=1000), dict(lower=1001),
                       dict(lower=float("nan")), dict(upper=float("inf")), dict(lower=False),
                       *(dict(scale=n) for n in (True, 0, -1, None, "1", 0.0000001, 1_000_001, float("inf"))),
                       *(dict(displayName=s) for s in ("", " ", "\n", "点/名", "点\\名", "点" * 41))):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                self.check(points=[self.point | fields])

    def test_cli_rejects_invalid_json_and_reports_no_delivery(self):
        command = [sys.executable, "-B", "-X", "utf8", str(ROOT / "scripts/validate_gateway_draft.py"),
                   str(self.draft), "--config", str(self.config)]
        valid = json.dumps(self.data, ensure_ascii=False).encode()
        for raw, expected in ((valid, 0), (b'{"tenantId": "P",' + valid[1:], 2),
                              (b" " * MAX_BYTES + valid, 2), (b"\xff", 2)):
            self.draft.write_bytes(raw)
            proc = subprocess.run(command, cwd=self.root, capture_output=True, encoding="utf-8", timeout=15)
            self.assertEqual(proc.returncode, expected, proc.stdout + proc.stderr)
            self.assertIn("未下发", proc.stdout + proc.stderr)
            self.assertNotIn("Traceback", proc.stderr)
