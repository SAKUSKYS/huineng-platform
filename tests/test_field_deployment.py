"""Export a clean single-site server and pair independent outbound field gateways."""
from dataclasses import replace
import json
import os
import shutil
import socket
import subprocess
import sys
from threading import Event, Thread
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from gateway.catalog import point_ids
from gateway.field import load_config
from gateway.protocol import now_ms
from project_release import activate_release, build_release, write
from scripts.export_server import ROOT, export_server
from supervision.config import configuration
from tests import test_export_server
from tests.test_field_collection import eventually, running
from tests.test_multi_gateway import configuration as dual_gateway


class FieldDeploymentTests(unittest.TestCase):
    def setUp(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.channels = [dict(id=k, port=18885) for k in ("east", "west")]
        self.site = dict(role="customer", name="厂区", tenantId="park", tenantName="厂区", id="plant",
                         port=self.port, projectId="power-room", fieldChannels=self.channels)
        self.spec = dict(deploymentMode="standalone", services=[self.site])

    def test_invalid_channel_lists(self):
        configuration(config=self.spec)
        for channels in ([], self.channels * 2, [dict(id="east", port=0)],
                         [dict(id="unknown", port=123, secret="not-allowed")]):
            with self.assertRaises(ValueError):
                configuration(config=dict(self.spec, services=[dict(self.site, fieldChannels=channels)]))
        with self.assertRaises(ValueError):
            configuration(config=dict(self.spec, deploymentMode="local"))
        local = dict(role="gateway", customerId="plant", id="local", port=18881, name="站内")
        with self.assertRaises(ValueError):
            configuration(config=dict(self.spec, services=[self.site, local]))

    def install(self):
        fx = test_export_server.ExportTests()
        self.addCleanup(fx.doCleanups)
        fx.setUp()
        for script in ("scripts/field_pair.py", "scripts/export_server.py"):
            (fx.root / script).parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / script, fx.root / script)
        write(fx.config, self.spec)
        folder = fx.root / "projects/power-room"
        (folder / "web/index.html").write_text(
            '<script id="project-modules" type="application/json">{}</script>', encoding="utf-8")
        bindings = [row["bindings"][0] for row in dual_gateway()["channels"]]
        write(folder / "project.json", dict(
            projectId="power-room", frontendVersion="1.1.0", backendVersion="1.1.0", mode="customer",
            setupStatus="ready", managementApi="v1", schemaVersion="1", profile="solar",
            modules=["points", "history"], home="points",
            inventory=dict(siteId="lab", name="园区", devices=["pv1", "pv2"], bindings=bindings, excludePoints=[])))
        build_release("power-room", "1.1.0", root=fx.root)
        activate_release("power-room", "1.1.0", root=fx.root)
        self.server = fx.root.parent / "installed"
        with ZipFile(export_server(fx.archive, root=fx.root)) as archive:
            self.assertFalse(any(name.endswith(".local.json") or name.startswith("deploy/.runtime/")
                                 for name in archive.namelist()))
            archive.extractall(self.server)
        self.out = fx.root.parent / "paired"

    def command(self, *args, success=True, cwd=None):
        result = subprocess.run([sys.executable, "-B", "-X", "utf8", *args], cwd=cwd or self.server,
                                capture_output=True, encoding="utf-8", timeout=45)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result.stdout

    def check_mirror(self, gateways):
        """Opt-in. Run only against a dedicated, disposable empty MySQL 8 schema."""
        def mirror(action, **kw):
            return self.command("scripts/history_mirror.py", action, "power-room", **kw)

        def send():
            for i, gateway in enumerate(gateways, 1):
                sent = gateway.publisher.last_delivered
                gateway.ingest(dict(customerId="plant", timestamp=now_ms(), values={f"pv{i}.p": 18*i}))
                eventually(lambda: gateway.publisher.last_delivered != sent)

        mirror("init")
        with socket.socket() as unavailable:
            unavailable.bind(("127.0.0.1", 0))
            with patch.dict(os.environ, HN_MIRROR_PORT=str(unavailable.getsockname()[1])):
                mirror("sync", success=False)
            send()
            pending = json.loads(mirror("status"))
            self.assertEqual(pending["phase"], "offline")
            self.assertGreaterEqual(pending["pending"], 4)
        child = subprocess.Popen([sys.executable, "-B", "-X", "utf8", "scripts/history_mirror.py", "run",
                                  "power-room"], cwd=self.server)
        try:
            eventually(lambda: json.loads(mirror("status"))["pending"] == 0)
            send()
            eventually(lambda: json.loads(mirror("status"))["pending"] == 0)
            self.assertIsNone(child.poll())
        finally:
            child.terminate()
            child.wait(timeout=10)
        mirror("verify")
        self.assertTrue(json.loads(mirror("status"))["verified"])
        if os.environ.get("HN_TEST_EMPTY_FIELD_READER") == "1":
            self.check_reader(send, mirror)
        mirror("disable")
        self.assertFalse(json.loads(mirror("status"))["enabled"])

    def check_reader(self, send, mirror):
        from scripts.rehearse_customer import Client, credential
        from scripts.history_mirror import connect
        from contextlib import closing

        url = "/api/history-statistics?point="
        client = Client(self.port)
        client.call(url + "pv1.p", expected=401)
        client.call("/api/session/setup", dict(username="owner-test", password=credential(), name="管理员"))
        base = client.call(url + "pv1.p")
        self.assertEqual(base["storage"]["mode"], "local")
        script = "scripts/history_read_service.py"
        from platform_stack import exclusive
        writer_lock, = self.server.rglob("*.mirror.lock")
        with exclusive(writer_lock.with_name(writer_lock.name.removesuffix(".mirror.lock") + ".reader-mode.lock")):
            self.command(script, "local", "power-room", success=False)
        for mode in ("compare", "prefer"):
            env = dict(os.environ)
            for k in ("HN_MIRROR_USER", "HN_MIRROR_PASSWORD"):
                env.pop(k, None)
            proc = subprocess.Popen([sys.executable, "-B", "-X", "utf8", script, mode, "power-room"],
                                    cwd=self.server, env=env)
            try:
                eventually(lambda: client.call(url + "pv1.p")["storage"]["mode"] == mode)
                for point, gateway in (("pv1.p", "east"), ("pv2.p", "west")):
                    for days in (1, 7, 30, 90, 365):
                        result = client.call(url + point + "&days=" + str(days))
                        self.assertEqual(result["gatewayId"], gateway)
                        self.assertGreater(result["summary"]["count"], 0)
                        self.assertEqual(result["storage"], dict(mode=mode, state="matched",
                                         servedBy="mysql" if mode == "prefer" else "sqlite"))
                if mode == "prefer":
                    with closing(connect()) as writer, closing(writer.cursor()) as cur:
                        cur.execute("UPDATE hn_live_bucket SET value_total=value_total+1 WHERE point_id='pv1.p'")
                        writer.commit()
                    fallback = client.call(url + "pv1.p")
                    self.assertEqual(fallback["storage"]["reason"], "mismatch")
                    self.assertEqual(fallback["summary"], base["summary"])
                    self.assertEqual(fallback["storage"]["servedBy"], "sqlite")
                    # Unrelated channel remains eligible on the same station.
                    self.assertEqual(client.call(url + "pv2.p")["storage"]["servedBy"], "mysql")
                    send()
                    self.assertEqual(client.call(url + "pv2.p")["storage"]["reason"], "lag")
                    mirror("sync")
                    self.assertEqual(client.call(url + "pv2.p")["storage"]["servedBy"], "mysql")
                self.command(script, "local", "power-room")
                proc.wait(timeout=5)
                self.assertEqual(proc.returncode, 0)
                self.assertEqual(client.call(url + "pv1.p")["storage"]["mode"], "local")
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=5)

    def test_export_pair_and_start(self):
        self.install()
        pair = ("scripts/field_pair.py", "--deployment", "deploy/local.json", "--output", self.out, "--url",
                f"http://127.0.0.1:{self.port}")
        self.command(*pair)
        self.command(*pair, success=False)
        self.command("platform_stack.py", "start")
        self.addCleanup(self.command, "platform_stack.py", "stop")
        configs, gateways = [], []
        for i, name in enumerate(("east", "west"), 1):
            field = self.out / f"{i:02d}-{name}" / "现场端"
            config = load_config(field / "field.local.json")
            configs.append(config)
            self.assertEqual([b["deviceId"] for b in config.bindings], [f"pv{i}"])
            self.command("-m", "gateway.field", "--config", "field.local.json", "--check", cwd=field)
            gateway = self.enterContext(running(replace(config, port=0).server()))
            gateways.append(gateway)
            gateway.ingest(dict(customerId="plant", timestamp=now_ms(), values={f"pv{i}.p": 17*i}))
            eventually(lambda: gateway.publisher.last_delivered)
        self.assertNotEqual(configs[0].secret, configs[1].secret)
        self.assertNotEqual(configs[0].ingest_token, configs[1].ingest_token)
        self.assertEqual(json.loads(self.command("scripts/history_mirror.py", "status", "power-room")),
                         {"enabled": False})
        if os.environ.get("HN_TEST_EMPTY_FIELD_MIRROR") == "1":
            self.check_mirror(gateways)
        self.command("scripts/backup_project.py", "create", "power-room")
        snapshot, = self.server.rglob("snapshot.json")
        owner = json.loads(snapshot.read_text(encoding="utf-8"))["station"]
        self.assertEqual(owner["channels"], [dict(id=k, mode="ingest") for k in ("east", "west")])
        self.command("scripts/backup_project.py", "verify", "power-room", snapshot.parent)
        self.command("platform_stack.py", "restart", "--only", "plant")
        for cfg in configs:
            cfg.check()
        stopped = Event()

        def source():
            while not stopped.wait(.25):
                for i, gateway in enumerate(gateways, 1):
                    values = {key: 16*i if key.endswith(".p") else 0 for key in point_ids([f"pv{i}"])}
                    gateway.ingest(dict(customerId="plant", timestamp=now_ms(), values=values))

        feeder = Thread(target=source)
        feeder.start()
        try:
            report = self.command("scripts/upgrade_project.py", "power-room", "1.1.0", "--verify-only")
            for name in ("east", "west"):
                self.assertIn(name, report)
        finally:
            stopped.set()
            feeder.join()
