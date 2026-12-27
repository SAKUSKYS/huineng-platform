"""Exercise project releases with a disposable launcher, ports and data."""
from contextlib import closing, ExitStack
import json
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

from platform_stack import Deployment, HOST, ROOT, records
from project_release import activate_release, build_release, read, write
from service_health import local_response


class ProjectRunnerTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.config = self.root / "deploy.json"
        self.ports = {}
        with ExitStack() as stack:
            for name in ("provider", "east", "west", "gateway", "monitor"):
                sock = stack.enter_context(socket.socket())
                sock.bind((HOST, 0))
                self.ports[name] = sock.getsockname()[1]
        self.spec = dict(monitorPort=self.ports["monitor"], services=[
            dict(role="provider", id="provider", name="主平台", port=self.ports["provider"]),
            *[dict(role="customer", id=name, tenantId=name, tenantName=name, name=name,
                   projectId=f"park-{name}", port=self.ports[name]) for name in ("east", "west")],
            dict(role="gateway", id="gateway", customerId="east", name="网关", port=self.ports["gateway"]),
        ])
        self.write()

    def write(self):
        self.config.write_text(json.dumps(self.spec), encoding="utf-8")

    def prepare(self):
        for file in ("platform_stack.py", "project_release.py", "service_health.py", "site_link.py", "api_catalog.py"):
            shutil.copy(ROOT / file, self.root)
        for folder in ("supervision", "gateway", "provider"):
            shutil.copytree(ROOT / folder, self.root / folder, ignore=shutil.ignore_patterns(
                "__pycache__", ".qa", "tests", "data"))
        # Pinpoint accidental use of the launcher's server, client or cached health module.
        (self.root / "server.py").write_text("raise AssertionError('workspace server')", encoding="utf-8")
        with (self.root / "gateway/client.py").open("a", encoding="utf-8") as file:
            file.write("\nimport sys\nassert 'server' not in sys.modules, 'workspace client'\n")
        with (self.root / "service_health.py").open("a", encoding="utf-8") as file:
            file.write("\n_original = report\ndef report(role, *args, **kwargs):\n"
                       "    assert role != 'customer', 'workspace health'\n"
                       "    return _original(role, *args, **kwargs)\n")
        self.addCleanup(self.launch, "stop")

    def publish(self, name, version):
        project = f"park-{name}"
        folder = self.root / "projects" / project
        web = folder / "web"
        web.mkdir(parents=True, exist_ok=True)
        spec = dict(projectId=project, name=name, frontendVersion=version, backendVersion=version,
                    schemaVersion="1", managementApi="v1", webSource=f"projects/{project}/web")
        (folder / "project.json").write_text(json.dumps(spec), encoding="utf-8")
        for page in ("index.html", "sso.html"):
            (web / page).write_text(f"<title>{name} {version}</title>", encoding="utf-8")
        build_release(project, version, root=self.root)
        return activate_release(project, version, root=self.root)

    def command(self, *args):
        return [sys.executable, "-X", "utf8", str(self.root / "platform_stack.py"),
                *args, "--config", str(self.config)]

    def launch(self, *args, expected=0):
        result = subprocess.run(self.command(*args), capture_output=True, encoding="utf-8", timeout=60)
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def get(self, name, path="/api/management/v1/manifest"):
        with local_response(self.ports[name], "GET", path, 4) as response:
            self.assertEqual(response.status, 200)
            return response.read().decode()

    def test_project_binding_and_data_boundaries(self):
        with patch("platform_stack.ROOT", self.root):
            for index, changes in [(0, dict(projectId="main")), (1, dict(projectId="../west")),
                                   (1, dict(projectId=None)), (1, dict(dist="dist")),
                                   (1, dict(projectId="park-west")),
                                   (2, dict(db="releases/park-east/1.0.0/web/leak.db"))]:
                with self.subTest(changes=changes), patch.dict(self.spec["services"][index], changes):
                    self.write()
                    with self.assertRaises(ValueError):
                        Deployment(self.config)

    def test_switch_only_one_customer_and_reject_broken_release(self):
        self.prepare()
        east = self.publish("east", "1.0.0")
        previous = self.publish("west", "1.0.0")
        self.launch("start")
        initial = records(self.config)
        self.assertEqual(set(initial), set(self.ports))
        with local_response(self.ports["east"], "GET", "/", 4) as response:
            self.assertNotIn("frame-src 'none'", response.getheader("Content-Security-Policy", ""))
        self.assertTrue(json.loads(self.get("east", "/api/session"))["serviceTicketsDemo"])
        self.assertEqual(json.loads(self.get("east"))["projectId"], "park-east")
        new = self.publish("west", "2.0.0")
        self.assertIn("版本未生效", self.launch("status", "--only", "west", expected=1))
        self.launch("start", "--only", "west", expected=1)
        self.assertEqual(json.loads(self.get("west"))["release"], "1.0.0")
        self.assertIn("west 1.0.0", self.get("west", "/"))
        self.launch("restart", "--only", "west")
        self.launch("status", "--only", "west")
        now = records(self.config)
        for name in initial.keys() - {"west"}:
            self.assertEqual(now[name], initial[name])
        self.assertNotEqual(initial["west"]["signature"], now["west"]["signature"])
        self.assertEqual(json.loads(self.get("west"))["digest"], new.manifest["digest"])
        self.assertIn("west 2.0.0", self.get("west", "/"))
        self.assertFalse(list(new.runtime.rglob("*.pyc")))

        (east.runtime / "gateway/client.py").write_text("raise RuntimeError", encoding="utf-8")
        status = self.launch("status", expected=1)
        self.assertIn("项目版本无效", status)
        self.assertIn("park-west@2.0.0", status)
        self.launch("restart", "--only", "east", expected=1)
        self.assertEqual(records(self.config), now)
        activate_release("park-west", "1.0.0", root=self.root)
        self.launch("restart", "--only", "west")
        self.assertEqual(json.loads(self.get("west"))["digest"], previous.manifest["digest"])
        self.assertIn("west 1.0.0", self.get("west", "/"))
        self.assertEqual(records(self.config)["east"], initial["east"])
        self.spec["services"][2]["tenantName"] = "修改后的客户"
        self.write()
        self.assertIn("整组 restart", self.launch("restart", "--only", "west", expected=1))

    def test_workspace_customer_and_release_share_only_the_launcher(self):
        self.prepare()
        template = self.publish("east", "1.0.0")
        shutil.copytree(template.runtime, self.root, dirs_exist_ok=True)
        shutil.copytree(template.web, self.root / "dist")
        del self.spec["services"][1]["projectId"]
        self.spec["services"].pop()  # no gateway needed
        self.write()
        self.launch("start", "--only", "east")
        initial = records(self.config)["east"]
        self.assertEqual(json.loads(self.get("east"))["mode"], "workspace")
        self.publish("west", "1.0.0")
        self.launch("start", "--only", "west")
        self.assertEqual(json.loads(self.get("west"))["mode"], "release")
        self.assertEqual(records(self.config)["east"], initial)

    def test_managed_upgrade_backup_and_failure_recovery_only_restart_the_customer(self):
        self.prepare()
        script = self.root / "scripts/upgrade_project.py"
        script.parent.mkdir()
        shutil.copyfile(ROOT / "scripts/upgrade_project.py", script)
        shutil.copyfile(ROOT / "scripts/backup_project.py", script.with_name("backup_project.py"))
        old = self.publish("east", "1.0.0")
        self.publish("west", "1.0.0")
        self.launch("start")
        initial = records(self.config)
        folder = self.root / "projects/park-east"
        database = self.root / "data/instances/east/huineng.sqlite3"
        with closing(sqlite3.connect(database)) as db, db:
            db.execute("CREATE TABLE upgrade_marker(value TEXT)")
            db.execute("INSERT INTO upgrade_marker VALUES ('east')")

        def upgrade(version, success, *options):
            result = subprocess.run([sys.executable, "-B", "-X", "utf8", str(script), "park-east",
                                     version, "--config", str(self.config), *options], cwd=self.root, capture_output=True,
                                    encoding="utf-8", timeout=60)
            output = result.stdout + result.stderr
            self.assertEqual(result.returncode == 0, success, output)
            return output

        package = build_release("park-east", "1.1.0", self.root)
        switched = upgrade("1.1.0", True)
        self.assertIn(package.manifest["digest"], switched)
        self.assertIn("gateway 新实时帧已签收，待补传 0 帧", switched)
        current = records(self.config)
        selected = (folder / "active.json").read_bytes()
        self.assertIn("运行复核通过", upgrade("1.1.0", True, "--verify-only"))
        self.assertIn("未切换", upgrade("1.0.0", False, "--verify-only"))
        self.assertEqual(records(self.config), current)
        self.assertEqual((folder / "active.json").read_bytes(), selected)
        self.assertNotEqual(current["east"]["run"], initial["east"]["run"])
        pointer = (folder / "active.json").read_bytes()
        backups = list(database.parent.glob(".upgrade-*/business.sqlite3"))
        self.assertEqual(len(backups), 1)
        with closing(sqlite3.connect(backups[0])) as db:
            self.assertEqual(db.execute("SELECT * FROM upgrade_marker").fetchall(), [("east",)])
            self.assertEqual(db.execute("PRAGMA quick_check").fetchall(), [("ok",)])
        self.assertFalse(list((self.root / "data/instances/west").glob(".upgrade-*")))

        spec = read(folder / "project.json")
        write(folder / "project.json", spec | dict(runtimeSource="projects/park-east/runtime"))
        shutil.copytree(old.runtime, folder / "runtime")
        (folder / "runtime/server.py").write_text("raise RuntimeError('deliberate failure')", encoding="utf-8")
        build_release("park-east", "2.0.0", self.root)
        self.assertIn("已恢复 east 原版本 1.1.0", upgrade("2.0.0", False))
        restored = records(self.config)
        self.assertNotEqual(restored["east"]["run"], current["east"]["run"])
        self.assertEqual((folder / "active.json").read_bytes(), pointer)
        self.assertEqual(json.loads(self.get("east"))["digest"], package.manifest["digest"])
        for name in initial.keys() - {"east"}:
            self.assertEqual(restored[name], initial[name])
        self.assertEqual(len(list(database.parent.glob(".upgrade-*/business.sqlite3"))), 2)

        # A worker can start and answer health probes yet report the wrong
        # package. Its committed data must survive the automatic software rollback.
        server = folder / "runtime/server.py"
        shutil.copyfile(old.runtime / "server.py", server)
        with server.open("a", encoding="utf-8") as source:
            source.write("""
_original = HuinengServer.management_manifest
def mismatched(self):
    with closing(sqlite3.connect(self.store.path)) as db, db:
        db.execute("INSERT INTO upgrade_marker VALUES ('new write')")
    return dict(_original(self), digest='0' * 64)
HuinengServer.management_manifest = mismatched
""")
        build_release("park-east", "2.1.0", self.root)
        error = upgrade("2.1.0", False)
        self.assertIn("实际运行版本或摘要不匹配", error)
        self.assertIn("已恢复 east 原版本 1.1.0", error)
        self.assertEqual((folder / "active.json").read_bytes(), pointer)
        with closing(sqlite3.connect(database)) as db:
            self.assertIn(("new write",), db.execute("SELECT * FROM upgrade_marker").fetchall())
        restored = records(self.config)
        for name in initial.keys() - {"east"}:
            self.assertEqual(restored[name], initial[name])

        (folder / "web/index.html").write_text(
            '<script id="project-modules" type="application/json">{}</script>', encoding="utf-8")
        write(folder / "project.json", spec | dict(modules=["points"], home="points", profile="solar",
              inventory=dict(siteId="east", name="东站", devices=["pv1", "pv2"], excludePoints=[])))
        build_release("park-east", "3.0.0", self.root)
        self.assertIn("网关绑定", upgrade("3.0.0", False))
        self.assertEqual(records(self.config), restored)
        self.assertEqual((folder / "active.json").read_bytes(), pointer)
        self.assertEqual(len(list(database.parent.glob(".upgrade-*/business.sqlite3"))), 3)

    def test_delivery_timeout_keeps_the_new_healthy_release_for_read_only_recheck(self):
        self.prepare()
        scripts = self.root / "scripts"
        scripts.mkdir()
        for name in ("upgrade_project.py", "backup_project.py"):
            shutil.copyfile(ROOT / "scripts" / name, scripts / name)
        self.publish("east", "1.0.0")
        self.publish("west", "1.0.0")
        self.launch("start")
        initial = records(self.config)
        build_release("park-east", "1.1.0", self.root)
        # Inject only the final acceptance failure into the temporary launcher.
        program = """
import sys
from unittest.mock import patch
from scripts import upgrade_project as upgrade
with patch.object(upgrade, "confirm_delivery", side_effect=ValueError("gateway 待补传 5 帧")):
    upgrade.upgrade("park-east", "1.1.0", sys.argv[1])
"""
        trial = subprocess.run([sys.executable, "-B", "-X", "utf8", "-c", program, str(self.config)],
                               cwd=self.root, capture_output=True, encoding="utf8", timeout=50)
        self.assertNotEqual(trial.returncode, 0)
        self.assertIn("已切换，采集验收未通过", trial.stderr)
        self.assertIn("--verify-only", trial.stderr)
        self.assertEqual(json.loads(self.get("east"))["release"], "1.1.0")
        active = records(self.config)
        for name in initial.keys() - {"east"}:
            self.assertEqual(initial[name], active[name])
        verify = subprocess.run([sys.executable, "-B", "-X", "utf8", str(scripts / "upgrade_project.py"),
                                 "park-east", "1.1.0", "--verify-only", "--config", str(self.config)],
                                cwd=self.root, capture_output=True, encoding="utf8", timeout=40)
        self.assertEqual(verify.returncode, 0, verify.stderr)
        self.assertIn("运行复核通过", verify.stdout)
        self.assertEqual(active, records(self.config))
        self.assertEqual(len(list((self.root / "data/instances/east").glob(".upgrade-*/snapshot.json"))), 1)

    def test_foreground_uses_the_release(self):
        self.prepare()
        self.publish("west", "1.0.0")
        with subprocess.Popen(self.command("run", "--only", "west"), stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, encoding="utf-8") as process:
            try:
                deadline = time.monotonic() + 10
                while time.monotonic() < deadline:
                    if process.poll() is not None:
                        self.fail(process.stdout.read())
                    try:
                        self.assertEqual(json.loads(self.get("west"))["release"], "1.0.0")
                        return
                    except OSError:
                        time.sleep(0.1)
                self.fail("Foreground worker did not start")
            finally:
                process.terminate()
