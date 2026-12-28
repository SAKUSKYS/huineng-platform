"""Server archives are tested entirely outside the running deployment."""
from contextlib import ExitStack
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from project_release import activate_release, build_release, resolve_release, write
from scripts.export_server import GATEWAY, PROVIDER_SITE, ROOT, SERVER, export_server
from service_health import local_response
from website.server import ASSETS, PAGES


class ExportTests(unittest.TestCase):
    def setUp(self):
        work = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.root = work / "source"
        self.archive = work / "server.zip"
        self.config = self.root / "deploy/local.json"
        for name in (*SERVER, *GATEWAY, *("provider/site/" + item for item in PROVIDER_SITE)):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, path)
        self.spec = dict(services=[dict(role="provider", name="主平台", id="provider", port=18732)])
        for name, project, port in (("customer", "enterprise-demo", 18731), ("room", "power-room", 18741)):
            self.spec["services"].extend([
                dict(role="customer", name=name, id=name, port=port, tenantId=name, tenantName=name,
                     projectId=project, db=f"data/{name}/station.db"),
                dict(role="gateway", id=name+"-gw", name="网关", port=port+4, customerId=name),
            ])
            folder = self.root / "projects" / project
            (folder / "web").mkdir(parents=True)
            write(folder / "project.json", dict(projectId=project, name=project, frontendVersion="1.0.0",
                                                backendVersion="1.0.0", managementApi="v1", schemaVersion="1"))
            (folder / "web/index.html").write_text(project, encoding="utf-8")
            build_release(project, "1.0.0", root=self.root)
            activate_release(project, "1.0.0", root=self.root)
        write(self.config, self.spec)

    def license_fixture(self):
        hsl = {"LICENSE", "LICENSES/HSL-NC-1.0.md", "LICENSES/HSL-Commercial-1.0.md"}
        platform = hsl | {"THIRD_PARTY_NOTICES.md"}
        center = platform | {"许可文件/huineng-ops/" + name for name in platform}
        customer = ({"许可文件/huineng-edge/" + name for name in hsl}
                    | {"许可文件/huineng-models/" + name for name in platform}
                    | {"src/symbols/artwork.ts", "src/symbols/qelectrotech/vt.svg"}
                    | {"src/symbols/powsybl/" + name for name in (
                        "2-windings-transformer-winding1.svg", "2-windings-transformer-winding2.svg",
                        "arrow-down.svg", "breaker-closed.svg", "breaker-open.svg", "ground.svg",
                        "load-break-switch-closed.svg", "load-break-switch-open.svg")}
                    | {"public/noto-sans-sc-license.html", "src/symbols/powsybl/LICENSE-MPL-2.0.txt",
                       "src/symbols/qelectrotech/NOTICE.md", "src/symbols/qelectrotech/ELEMENTS.LICENSE"})
        excluded = {"许可文件/huineng-docs/LICENSE", "许可文件/huineng-site/LICENSE",
                    "许可文件/huineng-platform/LICENSE", "许可文件/huineng-edge/THIRD_PARTY_NOTICES.md",
                    "许可文件/huineng-ops/LICENSES/合同.pdf", "LICENSES/商业授权确认单.md",
                    "src/symbols/private.ts", "src/symbols/powsybl/private.svg",
                    "内部资料/签署件.pdf", "licensing/商业授权确认单.md", "src/symbols/qelectrotech/private.txt"}
        # Review files in a restored 1.0 workspace do not change the delivery license.
        for prefix in ("", "许可文件/huineng-ops/", "许可文件/huineng-models/", "许可文件/huineng-edge/"):
            excluded.update(prefix + name for name in (
                "CONTRIBUTING.md", "LICENSES/HSL-1.1-ROOT-DRAFT.md", "LICENSES/HSL-1.1-ADOPTION.md",
                "LICENSES/HSL-NC-1.1.md", "LICENSES/HSL-Commercial-1.1.md", "LICENSES/HSL-Contributor-1.1.md",
                "LICENSES/DEVELOPMENT-HANDOFF-HSL-1.1.md"))
        for name in center | customer | excluded:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(name.encode("utf-8") + b"\r\n")
        return center, customer, excluded

    def test_license_scope_by_deployment(self):
        center, customer, excluded = self.license_fixture()
        provider, site, gateway = self.spec["services"][:3]
        for mode, services, expected in (
                ("center", [provider], center),
                ("standalone", [site, gateway], center | customer),
                ("local", [provider, site], center | customer)):
            with self.subTest(mode=mode):
                write(self.config, dict(deploymentMode=mode, services=services))
                output = self.archive.with_name(mode + ".zip")
                with ZipFile(export_server(output, root=self.root)) as archive:
                    self.assertEqual(set(archive.namelist()) & (center | customer | excluded), expected)
                    for name in expected:
                        self.assertEqual(archive.read(name), (self.root / name).read_bytes())

    def test_incomplete_or_linked_license_refuses_export(self):
        self.license_fixture()
        notice = self.root / "许可文件/huineng-ops/THIRD_PARTY_NOTICES.md"
        notice.unlink()
        with self.assertRaises(FileNotFoundError):
            export_server(self.archive, root=self.root)
        external = self.root.parent / "private.md"
        external.write_bytes(b"DO_NOT_EXPORT")
        notice.hardlink_to(external)
        with self.assertRaises(ValueError):
            export_server(self.archive, root=self.root)
        self.assertFalse(self.archive.exists())

    def test_only_selected_releases_and_server_files(self):
        build_release("power-room", "2.0.0", root=self.root)
        legacy_notice = "public/noto-sans-sc-license.html"
        (self.root / "public").mkdir()
        (self.root / legacy_notice).write_bytes(b"original notice")
        for filename in ("data/customer/station.db", "deploy/.runtime/channel.key", "gateway/latest.log",
                         "src/symbols/artwork.ts", "src/symbols/powsybl/ground.svg",
                         "provider/site/credentials.json", "projects/power-room/web/private.js",
                         "projects/unused/active.json", "node_modules/example.js", "dist/index.html"):
            path = self.root / filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("DO_NOT_EXPORT", encoding="utf-8")
        export_server(self.archive, root=self.root)
        installed = self.root.parent / "installed"
        with ZipFile(self.archive) as archive:
            self.assertIsNone(archive.testzip())
            self.assertNotIn("LICENSE", archive.namelist())
            self.assertEqual(archive.read(legacy_notice), b"original notice")
            self.assertEqual(json.loads(archive.read("deploy/local.json")), self.spec)
            for name in archive.namelist():
                self.assertNotIn(b"DO_NOT_EXPORT", archive.read(name))
                self.assertFalse(name.startswith(("data/", "deploy/.runtime/", "website/", "control/")))
                self.assertNotIn("2.0.0", name)
                if name.startswith("projects/"):
                    self.assertTrue(name.endswith(("/active.json", "/locks/1.0.0.json")))
            self.assertIn("gateway/publisher.py", archive.namelist())
            self.assertIn("gateway/operation_log.py", archive.namelist())
            self.assertIn("gateway/operation_printer.py", archive.namelist())
            self.assertIn("deploy/linux/huineng@.service", archive.namelist())
            archive.extractall(installed)
        for project in ("enterprise-demo", "power-room"):
            release = resolve_release(project, root=installed)
            self.assertEqual(release.manifest["release"], "1.0.0")
            lock = installed / "projects" / project / "locks/1.0.0.json"
            self.assertEqual(json.loads(lock.read_text(encoding="utf-8"))["digest"], release.manifest["digest"])
        (installed / "data").mkdir()
        (installed / "deploy/.runtime").mkdir()
        result = subprocess.run([sys.executable, "-B", "-X", "utf8", "deploy/linux/check.py"],
                                cwd=installed, capture_output=True, encoding="utf-8", timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.count("huineng@"), 6)

    def test_refuse_external_config_private_fields_and_damaged_release(self):
        external = self.root.parent / "elsewhere.json"
        write(external, self.spec)
        with self.assertRaises(ValueError):
            export_server(self.archive, external, root=self.root)
        for field in ({"monitorDb": "../outside.sqlite3"}, {"password": "private"}):
            write(self.config, self.spec | field)
            with self.assertRaises(ValueError):
                export_server(self.archive, root=self.root)
        write(self.config, self.spec)
        package = resolve_release("power-room", root=self.root)
        (package.runtime / "server.py").write_text("changed", encoding="utf-8")
        with self.assertRaises(ValueError):
            export_server(self.archive, root=self.root)
        self.assertFalse(self.archive.exists())
        self.archive.write_bytes(b"existing")
        with self.assertRaises(ValueError):
            export_server(self.archive, root=self.root)
        self.assertEqual(self.archive.read_bytes(), b"existing")

    def test_export_multi_gateway_site_and_scoped_enterprise_grant(self):
        provider, hub, main, site, first = self.spec["services"]
        site.update(tenantId=hub["tenantId"], tenantName=hub["tenantName"], enterpriseAccess=dict(
            instance=hub["id"], project=hub["projectId"], scopes=["summary", "notifications"]))
        second = first | dict(id="room-west", port=18746)
        self.spec["services"].append(second)
        write(self.config, self.spec)
        folder = self.root / "projects/power-room"
        (folder / "web/index.html").write_text(
            '<script id="project-modules" type="application/json">{}</script>', encoding="utf-8")
        bindings = [dict(deviceId=f"pv{i}", gatewayId=g["id"], address="1", model="solar-inverter",
                         name=f"{i}号逆变器", ratedKw=100) for i, g in enumerate([first, second], 1)]
        write(folder / "project.json", dict(
            projectId=site["projectId"], frontendVersion="1.1.0", backendVersion="1.1.0",
            managementApi="v1", schemaVersion="1", profile="solar", modules=["points"], home="points",
            inventory=dict(siteId="lab", name="测试站", devices=["pv1", "pv2"], bindings=bindings, excludePoints=[])))
        build_release(site["projectId"], "1.1.0", root=self.root)
        activate_release(site["projectId"], "1.1.0", root=self.root)
        with ZipFile(export_server(self.archive, root=self.root)) as archive:
            self.assertEqual(json.loads(archive.read("deploy/local.json")), self.spec)
            self.assertIn("gateway/catalog.py", archive.namelist())
            self.assertIn("releases/power-room/1.1.0/runtime/multi_gateway.py", archive.namelist())
            self.assertNotIn("projects/power-room/locks/1.0.0.json", archive.namelist())
        site["enterpriseAccess"]["secret"] = "do not export"
        write(self.config, self.spec)
        with self.assertRaises(ValueError):
            export_server(self.archive.with_name("unsafe.zip"), root=self.root)

    def test_seven_service_archive_with_website_and_independent_status(self):
        center, customer, excluded = self.license_fixture()
        shutil.copytree(ROOT / "website", self.root / "website", ignore=shutil.ignore_patterns("__pycache__"))
        (self.root / "website/site/assets/private.js").write_text("private", encoding="utf-8")
        # Put the specialist first, so only the explicit demo binding can produce the correct link.
        self.spec["services"].reverse()
        self.spec["services"].append(dict(id="website", role="website", name="官网"))
        ports = {}
        with ExitStack() as stack:
            for entry in [*self.spec["services"], {"id": "monitor"}]:
                sock = stack.enter_context(socket.socket())
                sock.bind(("127.0.0.1", 0))
                ports[entry["id"]] = entry["port"] = sock.getsockname()[1]
        self.spec["monitorPort"] = ports["monitor"]
        write(self.config, self.spec)
        export_server(self.archive, root=self.root)
        installed = self.root.parent / "installed"
        with ZipFile(self.archive) as archive:
            self.assertEqual(set(archive.namelist()) & (center | customer | excluded), center | customer)
            self.assertEqual({n for n in archive.namelist() if n.startswith("website/site/")},
                             {"website/site/" + name for name in ASSETS})
            archive.extractall(installed)
        (installed / "data").mkdir()
        (installed / "deploy/.runtime").mkdir()

        def run(*args):
            proc = subprocess.run([sys.executable, "-B", "-X", "utf8", *args], cwd=installed,
                                  capture_output=True, encoding="utf-8", timeout=70)
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            return proc.stdout

        def get(service, path, **headers):
            with local_response(ports[service], "GET", path, 5, headers=headers) as response:
                self.assertEqual(response.status, 200)
                return response.read().decode()

        self.assertEqual(run("deploy/linux/check.py").count("huineng@"), 7)
        self.addCleanup(run, "platform_stack.py", "stop")
        run("platform_stack.py", "start")
        for page in PAGES:
            html = get("website", "/" + page)
            self.assertIn("综合站演示", html)
            self.assertIn(f'http://127.0.0.1:{ports["customer"]}/', html)
            for service in ("provider", "monitor", "room"):
                self.assertNotIn(f'127.0.0.1:{ports[service]}', html)
        self.assertNotIn("127.0.0.1:", get("website", "/", **{"X-Forwarded-Host": "example.invalid"}))
        self.assertIn("汇能节点状态", get("monitor", "/"))
        self.assertEqual({s["id"] for s in json.loads(get("monitor", "/api/service-status"))["services"]}, set(ports))
        run("platform_stack.py", "stop", "--only", "provider")
        self.assertEqual(json.loads(get("website", "/api/service-health"))["status"], "healthy")
        self.assertIn("汇能节点状态", get("monitor", "/"))
