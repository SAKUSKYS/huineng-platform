"""Independent versions, copies and rollbacks. Only disposable workspaces are written."""
from contextlib import redirect_stdout
from http.client import HTTPConnection
import io
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch

from gateway.catalog import point_ids
import project_release as releases
from scripts.init_projects import initialize
from scripts.site_template import template_spec


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.work = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.root = self.work / "one"
        self.project = self.make_site("east")

    def test_pre_metering_packages_keep_their_own_dependencies(self):
        runtime = self.work / "runtime"
        runtime.mkdir()
        server = runtime / "server.py"
        for module in ("station_watch", "mobile_access", "operation_security"):
            server.write_text(f"import {module}\n", encoding="utf-8")
            self.assertNotIn("metering.py", releases.runtime_files(runtime))
        server.write_text("import station_watch\n", encoding="utf-8")
        self.assertIn("gateway/watch_payload.py", releases.runtime_files(runtime))
        # A missing file in a new build must still be rejected by verification.
        server.write_text("import metering\nimport station_watch\n", encoding="utf-8")
        self.assertIn("metering.py", releases.runtime_files(runtime))
        self.assertNotIn("analysis_records.py", releases.runtime_files(runtime))
        server.write_text("import analysis_records\nimport metering\n", encoding="utf-8")
        self.assertIn("analysis_records.py", releases.runtime_files(runtime))
        self.assertNotIn("history_reader.py", releases.runtime_files(runtime))
        server.write_text("import history_reader\n", encoding="utf-8")
        self.assertIn("history_reader.py", releases.runtime_files(runtime))
        self.assertNotIn("alarm_capture.py", releases.runtime_files(runtime))
        server.write_text("import alarm_capture\n", encoding="utf-8")
        self.assertIn("alarm_capture.py", releases.runtime_files(runtime))
        self.assertNotIn("calculated_points.py", releases.runtime_files(runtime))
        server.write_text("import calculated_points\n", encoding="utf-8")
        self.assertIn("calculated_points.py", releases.runtime_files(runtime))
        self.assertNotIn("feeder_review.py", releases.runtime_files(runtime))
        server.write_text("import feeder_review\n", encoding="utf-8")
        self.assertIn("feeder_review.py", releases.runtime_files(runtime))
        self.assertNotIn("circuit_diagnostics.py", releases.runtime_files(runtime))
        server.write_text("import circuit_diagnostics\n", encoding="utf-8")
        self.assertIn("circuit_diagnostics.py", releases.runtime_files(runtime))
        self.assertNotIn("workorder_costs.py", releases.runtime_files(runtime))
        server.write_text("import workorder_costs\n", encoding="utf-8")
        self.assertIn("workorder_costs.py", releases.runtime_files(runtime))
        self.assertNotIn("device_care.py", releases.runtime_files(runtime))
        server.write_text("import device_care\n", encoding="utf-8")
        self.assertIn("device_care.py", releases.runtime_files(runtime))

    def make_site(self, name):
        project = self.root / "projects" / name
        (project / "web").mkdir(parents=True)
        releases.write(project / "project.json", dict(
            projectId=name, frontendVersion="3.0.0", backendVersion="2.0.0",
            managementApi="v1", schemaVersion="1", modules=["points"], home="points"))
        (project / "web/index.html").write_text(
            '<script id="project-modules" type="application/json">{}</script>', encoding="utf-8")
        return project

    def test_open_tab_assets_survive_one_upgrade_only(self):
        from server import HuinengServer

        web = self.project / "web"
        assets = web / "assets"
        assets.mkdir()
        names = ["Analysis-DnegO-ty.js", "Analysis-z4TngdFr.css", "plain.js",
                 "config-12345678.json", "private-12345678.html"]
        for name in names:
            (assets / name).write_bytes(b"old")
        (web / "old.html").write_bytes(b"old")
        previous = releases.build_release("east", "1.0.0", self.root)
        releases.activate_release("east", "1.0.0", self.root)
        self.assertIsNone(releases.previous_web_assets(previous, self.root))
        for name in names:
            (assets / name).unlink()
        (web / "old.html").unlink()
        (assets / "Home-AbCdEf01.js").write_bytes(b"current")
        package = releases.build_release("east", "1.0.1", self.root)
        releases.activate_release("east", "1.0.1", self.root)
        fallback = releases.previous_web_assets(package, self.root)
        self.assertEqual(fallback[0], previous.web)
        with patch("project_release.time.time", return_value=fallback[1] - 60):
            releases.activate_release("east", "1.0.1", self.root)
            self.assertEqual(releases.previous_web_assets(package, self.root), fallback)
        self.assertIsNone(releases.previous_web_assets(previous, self.root))
        with HuinengServer(0, self.work / "test.db", dist=package.web) as app:
            app.previous_assets = fallback
            thread = Thread(target=app.serve_forever, daemon=True)
            thread.start()

            def check(path, status, expected=None):
                conn = HTTPConnection("127.0.0.1", app.server_port, timeout=4)
                try:
                    conn.request("GET", "/" + path)
                    res = conn.getresponse()
                    self.assertEqual(res.status, status, path)
                    body = res.read()
                    if expected is not None:
                        self.assertEqual(body, expected)
                finally:
                    conn.close()
            try:
                check("assets/Home-AbCdEf01.js", 200, b"current")
                for name in names[:2]:
                    check("assets/" + name, 200, b"old")
                for name in names[2:]:
                    check("assets/" + name, 404)
                check("old.html", 404)
                check("assets/missing-abcdefgh.css", 404)
                app.previous_assets = (fallback[0], time.time() - 1)
                check("assets/" + names[0], 404)
                check("assets/Home-AbCdEf01.js", 200, b"current")
            finally:
                app.shutdown()
                thread.join()
        with patch("project_release.time.time", return_value=fallback[1] + 1):
            self.assertIsNone(releases.previous_web_assets(package, self.root))
        releases.activate_release("east", "1.0.0", self.root, rollback=True)
        self.assertIsNone(releases.previous_web_assets(previous, self.root))
        releases.activate_release("east", "1.0.1", self.root)
        (previous.web / "assets" / names[0]).write_bytes(b"tampered")
        self.assertIsNone(releases.previous_web_assets(package, self.root))
        self.assertEqual(releases.resolve_release("east", self.root), package)

    def test_copied_lock_rejects_same_version_with_different_bytes(self):
        package = releases.build_release("east", "1.0.0", self.root)
        other = self.work / "two"
        project = other / "projects/east"
        shutil.copytree(self.project, project)
        lock = project / "locks/1.0.0.json"
        original = lock.read_bytes()
        source = project / "web/index.html"
        source.write_text("different", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "版本锁"):
            releases.build_release("east", "1.0.0", other)
        self.assertEqual(original, lock.read_bytes())
        self.assertFalse((other / "releases/east/1.0.0").exists())
        self.assertFalse((project / "active.json").exists())
        releases.build_release("east", "1.0.1", other)
        shutil.copyfile(self.project / "web/index.html", source)
        rebuilt = releases.build_release("east", "1.0.0", other)
        self.assertEqual(package.manifest, rebuilt.manifest)
        self.assertEqual(original, lock.read_bytes())
        with self.assertRaisesRegex(ValueError, "已存在"):
            releases.build_release("east", "1.0.0", other)

    def test_preflight_rejects_a_missing_lock_and_rehashed_replacement(self):
        package = releases.build_release("east", "1.0.0", self.root)
        lock = self.project / "locks/1.0.0.json"
        lock.unlink()
        with self.assertRaisesRegex(ValueError, "版本锁"):
            releases.activate_release("east", "1.0.0", self.root)
        releases.record_lock(self.project, package.manifest)
        (package.web / "index.html").write_text("changed", encoding="utf-8")
        base = package.web.parent
        info = releases.read(base / "release.json")
        del info["digest"]
        info["digest"] = releases.checksum(base, info)
        releases.write(base / "release.json", info)
        with self.assertRaisesRegex(ValueError, "版本锁"):
            releases.preflight_release("east", "1.0.0", self.root)
        self.assertFalse((self.project / "active.json").exists())

    def test_legacy_pointer_and_template_pin_cannot_be_silently_replaced(self):
        pointer = self.project / "active.json"
        releases.write(pointer, dict(projectId="east", schemaVersion="1", release="1.0.0", digest="0" * 64))
        with self.assertRaisesRegex(ValueError, "指针锁定"):
            releases.build_release("east", "1.0.0", self.root)
        self.assertFalse((self.project / "locks/1.0.0.json").exists())
        old = releases.build_release("east", "1.1.0", self.root)
        templates = self.root / "templates"
        templates.mkdir()
        releases.write(templates / "east.json", dict(id="east", sourceProject="east", name="东站",
                       sourceRelease="1.2.0", legacyRelease="1.1.0", modules=["points"], home="points"))
        self.assertEqual(template_spec(self.root, "east")["sourceRelease"], old.manifest["release"])
        current = releases.build_release("east", "1.2.0", self.root)
        current.web.parent.rename(self.root / "unavailable")
        self.assertEqual(template_spec(self.root, "east")["sourceRelease"], "1.2.0")

    def test_single_project_switch_and_rollback_do_not_touch_other_site_or_data(self):
        other = self.make_site("west")
        for project in ("east", "west"):
            releases.build_release(project, "1.0.0", self.root)
            releases.activate_release(project, "1.0.0", self.root)
        active = self.project / "active.json"
        before = active.read_bytes()
        neighbour = (other / "active.json").read_bytes()
        releases.build_release("east", "1.1.0", self.root)
        releases.preflight_release("east", "1.1.0", self.root)
        self.assertEqual(before, active.read_bytes())
        releases.activate_release("east", "1.1.0", self.root)
        self.assertEqual(releases.resolve_release("east", self.root).manifest["release"], "1.1.0")
        with self.assertRaisesRegex(ValueError, "低于"):
            releases.activate_release("east", "1.1.0", self.root, rollback=True)
        (self.root / "releases/east/1.1.0/web/index.html").write_text("broken", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "完整性校验"):
            releases.resolve_release("east", self.root)
        releases.activate_release("east", "1.0.0", self.root, rollback=True)
        self.assertEqual(before, active.read_bytes())
        spec = self.project / "project.json"
        releases.write(spec, releases.read(spec) | {"schemaVersion": "2"})
        releases.build_release("east", "2.0.0", self.root)
        with self.assertRaisesRegex(ValueError, "数据库格式"):
            releases.activate_release("east", "2.0.0", self.root)
        self.assertEqual(before, active.read_bytes())
        self.assertEqual(neighbour, (other / "active.json").read_bytes())
        self.assertFalse((self.root / "data").exists())

    def test_candidate_is_checked_against_its_deployment_before_selection(self):
        releases.build_release("east", "1.0.0", self.root)
        config = self.root / "deployment.json"
        releases.write(config, dict(deploymentMode="standalone", services=[
            dict(id="site", role="customer", projectId="east", name="站点", port=18741,
                 tenantId="A", tenantName="甲", db="data/east/site.db"),
            dict(id="meter", role="gateway", name="网关", customerId="site", port=18745, mode="ingest")]))
        with patch("platform_stack.ROOT", self.root):
            releases.preflight_release("east", "1.0.0", self.root, config=config)
            self.assertFalse((self.root / "data").exists())
            binding = self.root / "data/east/.huineng-instance.json"
            binding.parent.mkdir(parents=True)
            releases.write(binding, dict(instanceId="other", tenantId="B"))
            with self.assertRaisesRegex(ValueError, "绑定其他客户"):
                releases.activate_release("east", "1.0.0", self.root, config=config)
        self.assertFalse((self.project / "active.json").exists())

    def test_multi_device_inventory_and_gateway_bindings(self):
        path = self.project / "project.json"
        spec = releases.read(path)
        for profile, code, model in (("solar", "pv", "solar-inverter"), ("storage", "ess", "battery-storage")):
            devices = [code + "1", code + "2"]
            bindings = [dict(deviceId=d, name=d, model=model, gatewayId="gw-" + d, address="1", ratedKw=80)
                        for d in devices]
            inventory = dict(name="东站", siteId="east", devices=devices, excludePoints=[devices[1] + ".q"],
                             bindings=bindings)
            releases.write(path, spec | dict(inventory=inventory, profile=profile))
            package = releases.build_release("east", "1.0.0" if code == "pv" else "1.0.1", self.root)
            self.assertEqual(package.manifest["inventory"], inventory)
            for file in ("multi_gateway.py", "gateway/catalog.py"):
                self.assertTrue((package.runtime / file).is_file())
            for invalid in (dict(devices=["pv1", "ess1"]), dict(devices=devices * 2),
                            dict(excludePoints=list(point_ids([devices[1]]))), dict(bindings=[bindings[0]] * 2)):
                releases.write(path, spec | dict(inventory=inventory | invalid, profile=profile))
                with self.subTest(profile=profile, invalid=invalid), self.assertRaises(ValueError):
                    releases.build_release("east", "2.0.0", self.root)

    def test_new_workspace_initialization_keeps_existing_versions_and_old_pins(self):
        projects = ("enterprise-demo", "power-room", "solar-station", "storage-station")
        (self.root / "deploy").mkdir()
        releases.write(self.root / "deploy/local.json", dict(
            services=[dict(role="customer", projectId=p) for p in projects]))
        for project in projects:
            target = self.root / "projects" / project
            source = releases.ROOT / "projects" / project
            initial = releases.read(source / "project.json")["initialRelease"]
            # The tiny HTML fixture has different bytes from the installed build.
            # Carry only pre-existing versions into this fresh workspace.
            shutil.copytree(source / "locks", target / "locks", ignore=shutil.ignore_patterns(f"{initial}.json"))
            shutil.copyfile(source / "project.json", target / "project.json")
        base = releases.read(self.root / "projects/enterprise-demo/project.json")
        web = self.root / base["webSource"]
        web.mkdir()
        releases.write(web / "project-modules.json", releases.check_modules(base))
        (web / "index.html").write_text(
            '<script id="project-modules" type="application/json">{}</script>', encoding="utf-8")
        shutil.copytree(releases.ROOT / "templates", self.root / "templates")
        for file in releases.RUNTIME_FILES:
            (self.root / file).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(releases.ROOT / file, self.root / file)
        with patch.object(releases, "ROOT", self.root), redirect_stdout(io.StringIO()):
            initialize(self.root)
            initialize(self.root)
        for project, name in zip(projects, ("enterprise", "power-room", "solar", "storage")):
            current = releases.resolve_release(project, self.root).manifest
            template = template_spec(self.root, name)
            self.assertEqual(current["release"], template["sourceRelease"])
            legacy = releases.read(self.root / f"templates/{name}.json")["legacyRelease"]
            self.assertNotEqual(current["release"], legacy)
            lock = Path("projects") / project / "locks" / f"{legacy}.json"
            self.assertEqual((self.root / lock).read_bytes(), (releases.ROOT / lock).read_bytes())
            if project != "enterprise-demo":
                self.assertEqual(current["sourceDigest"], releases.resolve_release("enterprise-demo", self.root).manifest["digest"])
