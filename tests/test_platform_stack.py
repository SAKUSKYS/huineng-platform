"""End-to-end rehearsal on isolated ports and files, including two different customers."""
from contextlib import ExitStack
import json
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler

from platform_stack import Deployment, ROOT, listening, records


def ports(count):
    with ExitStack() as sockets:
        result = []
        for _ in range(count):
            server = sockets.enter_context(socket.socket())
            server.bind(("127.0.0.1", 0))
            result.append(server.getsockname()[1])
        return result


class StackTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.config = self.directory / "platform.json"
        self.provider, self.one, self.two, self.monitor = ports(4)
        self.spec = {
            "monitorPort": self.monitor, "monitorDb": str(self.directory / "monitor.sqlite3"),
            "intervalSeconds": 2, "timeoutSeconds": 1,
            "services": [
                {"id": "provider", "name": "主平台", "port": self.provider, "role": "provider"},
                *[{"id": name, "name": name, "tenantId": name, "tenantName": name, "role": "customer",
                   "port": port, "db": str(self.directory / name / "station.sqlite3")}
                  for name, port in [("east", self.one), ("west", self.two)]],
            ],
        }
        self.write()

    def write(self):
        self.config.write_text(json.dumps(self.spec), encoding="utf-8")

    def command(self, *args, config=None, expected=0):
        proc = subprocess.run([sys.executable, "-X", "utf8", str(ROOT / "platform_stack.py"),
                               *args, "--config", str(config or self.config)], cwd=ROOT,
                              capture_output=True, encoding="utf-8", timeout=70)
        self.assertEqual(proc.returncode, expected, proc.stdout + proc.stderr)
        return proc.stdout + proc.stderr

    def get(self, port, path="/api/service-status"):
        with build_opener(ProxyHandler({})).open(f"http://127.0.0.1:{port}{path}", timeout=5) as response:
            return json.load(response)

    def sample(self, service, status, via=None):
        deadline = time.monotonic() + 14
        while time.monotonic() < deadline:
            result = self.get(via or self.monitor)
            states = {s["id"]: s["status"] for s in result["services"]}
            if states[service] == status:
                return result
            time.sleep(0.3)
        self.fail(f"Expected {service} {status}, got {states}")

    def test_status_lists_site_roots_and_gateway_health_urls(self):
        used = {self.provider, self.one, self.two, self.monitor}
        east, west = sorted(set(range(18741, 18747)) - used)[:2]
        for customer, mode, port in (("east", "simulation", east), ("west", "ingest", west)):
            self.spec["services"].append(dict(id=f"gw-{customer}", name=mode, role="gateway",
                                              customerId=customer, mode=mode, port=port))
        self.write()
        output = self.command("status", expected=1)
        urls = [line.split()[-1] for line in output.splitlines()]
        self.assertCountEqual(urls, [
            *(f"http://127.0.0.1:{port}/" for port in (self.provider, self.one, self.two, self.monitor)),
            f"http://127.0.0.1:{east}/api/service-health",
            f"http://127.0.0.1:{west}/api/service-health",
        ])

    def test_separate_database_and_static_paths(self):
        first, second = self.spec["services"][1:]
        for path in (first["db"], str(self.directory / "east/other.db"), self.spec["monitorDb"],
                     str(ROOT / "provider/site/test.sqlite3")):
            second["db"] = path
            self.write()
            with self.assertRaises(ValueError):
                Deployment(self.config)

    def test_monitor_can_start_with_a_damaged_customer_and_stop_with_broken_config(self):
        self.spec["services"][1]["dist"] = str(self.directory / "no-dist")
        self.write()
        self.addCleanup(self.command, "stop")
        self.command("check", expected=1)
        self.command("start", "--only", "monitor")
        self.assertTrue(self.get(self.monitor, "/api/health")["ok"])
        self.config.write_text("{", encoding="utf-8")
        self.command("stop")
        self.assertFalse(listening(self.monitor))

    def test_only_original_station_can_adopt_a_legacy_database(self):
        legacy = self.directory / "legacy" / "yundian.sqlite3"
        legacy.parent.mkdir()
        with ExitStack() as stack:
            db = sqlite3.connect(legacy)
            stack.callback(db.close)
            db.executescript("CREATE TABLE draft(doc); CREATE TABLE published(doc);")
        before = legacy.read_bytes()
        east = self.spec["services"][1]
        east["db"] = str(legacy)
        self.write()
        with patch("platform_stack.LEGACY", (legacy.with_name("huineng.sqlite3"), legacy)):
            plan = Deployment(self.config)
            with self.assertRaises(ValueError):
                plan.validate_database(plan.customers[0], claim=True)
            east.update(id="customer", tenantId="LOCAL-PARK")
            self.write()
            plan = Deployment(self.config)
            plan.validate_database(plan.customers[0], claim=True)
            owner = json.loads((legacy.parent / ".huineng-instance.json").read_text(encoding="utf-8"))
            self.assertEqual(owner, {"instanceId": "customer", "tenantId": "LOCAL-PARK"})
            self.assertEqual(legacy.read_bytes(), before)

    @unittest.skipUnless((ROOT / "dist/index.html").is_file(), "Run npm build before the full deployment test")
    def test_other_config_cannot_reuse_a_listener_or_a_locked_customer_directory(self):
        self.addCleanup(self.command, "stop")
        self.command("start", "--only", "east")
        original = records(self.config)
        other = self.directory / "other.json"
        self.addCleanup(self.command, "stop", config=other)
        # Same service ID and port but a different DB. Neither status nor start may claim it.
        customer = self.spec["services"][1]
        old_db = customer["db"]
        customer["db"] = str(self.directory / "new" / "station.db")
        other.write_text(json.dumps(self.spec), encoding="utf-8")
        self.command("status", "--only", "east", config=other, expected=1)
        self.command("start", config=other, expected=1)
        self.assertFalse(listening(self.provider))
        self.assertFalse(Path(customer["db"]).exists())
        self.command("stop", config=other)
        customer.update(port=ports(1)[0], db=old_db)
        other.write_text(json.dumps(self.spec), encoding="utf-8")
        self.command("start", "--only", "east", config=other, expected=1)
        self.assertEqual(original, records(self.config))
        self.command("status", "--only", "east")
        self.command("stop")
        customer.update(tenantId="new-owner")
        other.write_text(json.dumps(self.spec), encoding="utf-8")
        self.command("start", "--only", "east", config=other, expected=1)
        self.assertFalse(listening(customer["port"]))

    @unittest.skipUnless((ROOT / "dist/index.html").is_file(), "Run npm build before the full deployment test")
    def test_reconfigure_ports_remove_instance_and_preflight_foreign_port(self):
        east, west = self.spec["services"][1:]
        west.update(tenantId=east["tenantId"], tenantName=east["tenantName"])
        self.write()
        self.addCleanup(self.command, "stop")
        self.command("start")
        initial = records(self.config)
        with socket.socket() as external:
            external.bind(("127.0.0.1", 0))
            external.listen()
            east["port"] = external.getsockname()[1]
            self.write()
            self.command("restart", expected=1)
            self.assertEqual(initial, records(self.config))
            self.assertTrue(self.get(self.monitor, "/api/health")["ok"])
        east["port"], self.spec["monitorPort"] = ports(2)
        self.spec["services"].pop()
        self.spec["monitorDb"] = str(self.directory / "new-monitor" / "history.db")
        self.write()
        self.command("start", expected=1)
        self.command("restart", "--only", "east", expected=1)
        self.assertEqual(initial, records(self.config))
        self.command("restart")
        self.command("status")
        self.assertEqual(set(records(self.config)), {"east", "provider", "monitor"})
        self.assertFalse(any(listening(port) for port in (self.one, self.two, self.monitor)))
        current = self.sample("east", "healthy", via=self.provider)
        self.assertEqual(len(current["services"]), 3)
        self.spec["monitorPort"] = self.monitor
        self.write()
        self.command("stop")
        self.assertFalse(listening(east["port"]))

    @unittest.skipUnless((ROOT / "dist/index.html").is_file(), "Run npm build before the full deployment test")
    def test_full_stack_outages_and_history(self):
        plan = Deployment(self.config)
        self.addCleanup(self.command, "stop")
        self.command("start")
        self.command("status")
        first = self.sample("west", "healthy", via=self.provider)
        self.assertEqual(len(first["services"]), 4)
        self.assertTrue(all(s["status"] == "healthy" for s in first["services"]))
        self.assertTrue(all(p.is_file() for p in plan.databases.values()))
        old = [plan.record(t).read_bytes() for t in plan.targets]
        self.command("start")
        self.assertEqual(old, [plan.record(t).read_bytes() for t in plan.targets])
        self.command("stop", "--only", "east")
        outage = self.sample("east", "down", via=self.provider)
        services = {item["id"]: item for item in outage["services"]}
        self.assertEqual(services["west"]["status"], "healthy")
        self.assertEqual(services["west"]["tenantId"], "west")
        self.assertIsNone(services["east"]["summary"])
        self.command("start", "--only", "east")
        recovered = self.sample("east", "healthy", via=self.provider)
        self.assertIn(("east", "down", "healthy"), [(e["serviceId"], e["fromStatus"], e["toStatus"])
                                                     for e in recovered["events"]])
        self.command("stop", "--only", "provider")
        self.sample("provider", "down")
        self.assertEqual(self.get(self.one, "/api/health"), {"ok": True})
        self.command("start", "--only", "provider")
        self.sample("provider", "healthy")
        self.command("stop", "--only", "monitor")
        with self.assertRaises(HTTPError) as failure:
            self.get(self.provider)
        self.assertEqual(failure.exception.code, 502)
        self.assertEqual(self.get(self.two, "/api/health"), {"ok": True})
        self.command("start", "--only", "monitor")
        history = self.sample("provider", "healthy", via=self.provider)
        self.assertTrue(any(e["serviceId"] == "east" and e["toStatus"] == "down" for e in history["events"]))
