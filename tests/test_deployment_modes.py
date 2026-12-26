"""Start exported centre and field installations in disposable, isolated trees."""
from contextlib import ExitStack
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from zipfile import ZipFile

from platform_stack import Deployment, HOST, ROOT, records
from project_release import activate_release, build_release, read, write
from scripts.export_server import COMMON, GATEWAY, PROVIDER_SITE, SERVER, export_server
from service_health import local_response


class DeploymentModes(unittest.TestCase):
    def setUp(self):
        work = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.source = work / "source"
        self.installed = work / "installed"
        self.config = self.source / "deploy/local.json"
        self.config.parent.mkdir(parents=True)
        self.field = read(ROOT / "deploy/standalone.example.json")
        self.center = read(ROOT / "deploy/center.example.json")

    def test_reject_mixed_or_implicit_modes(self):
        provider = self.center["services"]
        customer, gateway = self.field["services"]
        for spec in (
                dict(services=provider), dict(services=[customer, gateway]),
                self.center | dict(deploymentMode="other"),
                self.center | dict(services=[*provider, customer]),
                self.field | dict(services=[*provider, customer, gateway]),
                self.field | dict(services=[customer]),
                self.field | dict(services=[customer, gateway | dict(customerId="other")]),
                self.field | dict(monitorDb="data/monitor.sqlite3"),
                self.field | dict(monitorPort=18733)):
            with self.subTest(spec=spec):
                write(self.config, spec)
                with self.assertRaises(ValueError):
                    Deployment(self.config)
        write(self.config, self.field)
        result = subprocess.run([sys.executable, "-B", "-X", "utf8", "-m", "supervision",
                                 "--config", str(self.config), "--db", str(self.source / "unused.db")],
                                cwd=ROOT, capture_output=True, encoding="utf-8", timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("standalone", result.stderr)
        self.assertFalse((self.source / "unused.db").exists())

    def command(self, *args):
        result = subprocess.run([sys.executable, "-E", "-s", "-B", "-X", "utf8", *args],
                                cwd=self.installed, capture_output=True, encoding="utf-8", timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def publish_field(self):
        folder = self.source / "projects/power-room"
        (folder / "web").mkdir(parents=True)
        (folder / "web/index.html").write_text(
            '<meta http-equiv="Content-Security-Policy" content="frame-src http://127.0.0.1:18732">',
            encoding="utf-8")
        write(folder / "project.json", dict(
            projectId="power-room", name="isolated", frontendVersion="1.0.0", backendVersion="1.0.0",
            managementApi="v1", schemaVersion="1", home="overview", modules=["overview"],
            inventory=dict(siteId="FIELD-01", name="isolated", devices=["in1"], excludePoints=[])))
        build_release("power-room", "1.0.0", root=self.source)
        activate_release("power-room", "1.0.0", root=self.source)

    def install(self, spec):
        field = spec["deploymentMode"] == "standalone"
        resources = (*COMMON, *GATEWAY) if field else (
            *SERVER, *("provider/site/" + name for name in PROVIDER_SITE))
        for name in resources:
            target = self.source / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        self.ports = {}
        with ExitStack() as stack:
            for entry in [*spec["services"], *([] if field else [{"id": "monitor"}])]:
                sock = stack.enter_context(socket.socket())
                sock.bind((HOST, 0))
                self.ports[entry["id"]] = entry["port"] = sock.getsockname()[1]
        if not field:
            spec["monitorPort"] = self.ports["monitor"]
        write(self.config, spec)
        for name in ("deploy/local.links.local.json", "deploy/field.link.local.json",
                     "deploy/.runtime/received.json", "data/old.db"):
            (self.source / name).parent.mkdir(parents=True, exist_ok=True)
            write(self.source / name, dict(secret="PRIVATE_FIXTURE"))
        with ZipFile(export_server(self.source.parent / "server.zip", root=self.source)) as archive:
            for name in archive.namelist():
                self.assertFalse(name.startswith(("deploy/.runtime/", "data/", "control/")))
                self.assertFalse(name.endswith(".local.json"))
                self.assertNotIn(b"PRIVATE_FIXTURE", archive.read(name))
            self.assertIn("site_link.py", archive.namelist())
            archive.extractall(self.installed)
        (self.installed / "data").mkdir()
        (self.installed / "deploy/.runtime").mkdir()
        self.assertEqual(self.command("deploy/linux/check.py").count("huineng@"), len(self.ports))
        self.addCleanup(self.command, "platform_stack.py", "stop")
        return self.command("scripts/deployment_tree.py")

    def api(self, service, path, payload=None):
        port = self.ports[service]
        headers = {"Origin": f"http://{HOST}:{port}", "Content-Type": "application/json"} if payload else {}
        body = json.dumps(payload).encode() if payload else None
        with local_response(port, "POST" if payload else "GET", path, 6, headers=headers, body=body) as response:
            result = json.load(response)
            self.assertEqual(response.status, 200, result)
            return result

    def test_standalone_requires_no_centre_or_link(self):
        self.publish_field()
        tree = self.install(self.field)
        self.assertIn("standalone", tree)
        self.assertNotIn("监测库", tree)
        for name in ("provider", "website", "supervision/monitor.py", "supervision/server.py"):
            self.assertFalse((self.installed / name).exists())
        self.command("platform_stack.py", "start", "--only", "field-room")
        config = self.installed / "deploy/local.json"
        self.assertEqual(set(records(config)), {"field-room"})
        with local_response(self.ports["field-room"], "GET", "/", 5) as response:
            self.assertEqual(response.status, 200)
            self.assertIn("18732", response.read().decode())
            self.assertEqual(response.getheader("Content-Security-Policy"), "frame-src 'none'")
        self.assertFalse(self.api("field-room", "/api/session")["serviceTicketsDemo"])
        manifest = self.api("field-room", "/api/management/v1/manifest")
        self.assertEqual((manifest["projectId"], manifest["release"]), ("power-room", "1.0.0"))
        self.command("platform_stack.py", "start", "--only", "field-gateway")
        initial = records(config)
        self.assertEqual(set(initial), {"field-room", "field-gateway"})
        deadline = time.monotonic() + 8
        while not self.api("field-gateway", "/api/delivery")["connected"]:
            self.assertLess(time.monotonic(), deadline, "未收到现场客户站确认")
            time.sleep(.2)
        session = self.api("field-room", "/api/session/setup",
                           dict(username="testadmin", name="现场", password="Fixture-password-123"))
        self.assertEqual(session["mode"], "authenticated")
        self.assertFalse(session["serviceTicketsDemo"])
        self.command("platform_stack.py", "restart", "--only", "field-room")
        self.assertEqual(records(config)["field-gateway"], initial["field-gateway"])
        self.assertEqual(self.api("field-room", "/api/session")["mode"], "login")
        self.assertEqual(self.api("field-room", "/api/service-inventory")["access"], "restricted")
        self.assertFalse((self.installed / "data/supervision.sqlite3").exists())

    def test_centre_without_local_projects(self):
        tree = self.install(self.center)
        self.assertIn("监测库", tree)
        for name in ("gateway", "projects", "releases", "website"):
            self.assertFalse((self.installed / name).exists())
        self.command("platform_stack.py", "start")
        self.assertEqual(set(records(self.installed / "deploy/local.json")), {"provider", "monitor"})
        topology = self.api("provider", "/api/topology")
        self.assertEqual(topology["sites"], [])
        self.assertEqual({s["id"] for s in topology["infrastructure"]}, set(self.ports))
        services = self.api("monitor", "/api/service-status")["services"]
        self.assertEqual({s["id"] for s in services}, set(self.ports))

    def test_centre_can_host_website_without_demo(self):
        self.center["services"].append(dict(role="website", id="website", name="官网"))
        shutil.copytree(ROOT / "website", self.source / "website", ignore=shutil.ignore_patterns("__pycache__"))
        self.install(self.center)
        self.command("platform_stack.py", "start", "--only", "website")
        with local_response(self.ports["website"], "GET", "/", 5) as response:
            self.assertEqual(response.status, 200)
            self.assertNotIn("127.0.0.1:", response.read().decode())
