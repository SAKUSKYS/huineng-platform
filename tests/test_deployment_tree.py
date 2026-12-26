"""The deployment listing works without running servers, resources or databases."""

from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts import deployment_tree as tree


class DeploymentTreeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.config = self.root / "本机.json"
        self.spec = json.loads((tree.ROOT / "deploy/multi-customer.example.json").read_text(encoding="utf-8"))
        self.spec["monitorDb"] = str(self.root / "monitor.sqlite3")
        for service in self.spec["services"][1:]:
            service["db"] = str(self.root / service["id"] / "station.db")
        self.spec["services"][1]["dist"] = str(self.root / "外部前端")
        self.write()

    def write(self):
        self.config.write_text(json.dumps(self.spec), encoding="utf-8")

    def command(self, expected=0):
        result = subprocess.run([sys.executable, "-X", "utf8", str(tree.ROOT / "scripts/deployment_tree.py"),
                                 "--config", self.config.name], cwd=self.root,
                                capture_output=True, encoding="utf-8", timeout=10)
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        return result.stdout if expected == 0 else result.stderr

    def test_groups_instances_and_displays_locations_from_any_working_directory(self):
        output = self.command()
        self.assertIn("未检查在线状态", output)
        self.assertEqual(output.count("园区示例客户 [PARK]"), 1)
        self.assertEqual(output.count("平台实例"), 3)
        self.assertLess(output.index("[PARK]"), output.index("[park-east]"))
        self.assertLess(output.index("[park-west]"), output.index("[PLANT]"))
        self.assertLess(output.index("[plant]"), output.index("独立监测"))
        for service in self.spec["services"]:
            self.assertIn(f"[{service['id']}]  http://127.0.0.1:{service['port']}/", output)
            if service["role"] == "customer":
                self.assertIn(service["db"], output)
        for value in ("前端目录  dist", "provider/site", str(self.root / "外部前端"),
                      "127.0.0.1:18833/", "检查间隔  10 秒", self.spec["monitorDb"]):
            self.assertIn(value, output)
        self.assertEqual(list(self.root.iterdir()), [self.config])

    def test_website_is_separate_from_the_tenant_tree(self):
        self.spec["services"].append(dict(id="website", name="汇能智能官网", role="website", port=18830))
        self.write()
        output = self.command()
        self.assertIn("汇能智能官网 [website]  http://127.0.0.1:18830/", output)
        self.assertLess(output.index("website/site"), output.index("服务方  "))

    def test_default_option_never_opens_databases_or_network(self):
        self.assertEqual(tree.DEFAULT_CONFIG, tree.ROOT / "deploy/local.json")
        with (patch.object(tree, "DEFAULT_CONFIG", self.config), patch("sqlite3.connect") as database,
              patch("socket.socket") as network, redirect_stdout(StringIO()) as output):
            tree.main([])
        self.assertIn("本机部署清单", output.getvalue())
        database.assert_not_called()
        network.assert_not_called()

    def test_missing_malformed_and_invalid_configuration(self):
        self.spec["services"][1]["port"] = self.spec["monitorPort"]
        self.write()
        self.assertIn("端口均须唯一", self.command(2))
        self.config.write_text("{", encoding="utf-8")
        self.assertIn("JSON 格式错误", self.command(2))
        self.config.unlink()
        self.assertIn("无法读取部署配置", self.command(2))
