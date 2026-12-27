"""Create projects only from disposable releases and template files."""
import json
from itertools import combinations
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from project_release import ROOT, RUNTIME_FILES, build_release, read, verify, write
from scripts.site_template import create_site
from supervision.config import configuration


class SiteTemplateTests(unittest.TestCase):
    def test_customer_batch_preflight_and_atomic_output(self):
        from scripts.customer_batch import prepare, unique
        plan = [dict(project=f"tenant-{i}", template="solar", name=f"厂区{i}", tenant="parks",
                     port=19001+i, gatewayPort=19101+i) for i in range(2)]
        out = self.root / "staged"
        first = prepare(plan, root=self.root)
        self.assertEqual(len(first), 2)
        self.assertFalse(out.exists())
        self.assertFalse((self.root / "projects/tenant-0").exists())
        for invalid in [dict(project="tenant-0"),dict(gatewayPort=19001),dict(project="../a"),
                        dict(sourceDigest="0"*64),dict(token="unexpected"),dict(port=True)]:
            with self.assertRaises(ValueError):
                prepare([plan[0],dict(plan[1],**invalid)],out,root=self.root)
            self.assertFalse(out.exists())
        with self.assertRaises(ValueError):
            unique([("a",1),("a",2)])
        plan[0]["sourceDigest"] = first[0]["sourceDigest"]
        self.assertEqual(prepare(plan,out,root=self.root), first)
        self.assertEqual(read(out/"batch.json")["projects"],first)
        self.assertFalse(list(out.rglob("secret.local.json")))
        for row in plan:
            path = out / "projects" / row["project"]
            self.assertEqual(read(path/"project.json")["setupStatus"],"pending")
            self.assertFalse((path/"active.json").exists())
        with self.assertRaises(ValueError):
            prepare(plan,out,root=self.root)

    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.template = dict(id="solar", name="光伏模板", sourceProject="base", sourceRelease="1.2.3",
                             modules=["solar-monitoring"], home="solar-monitoring")
        self.definition = self.root / "templates/solar.json"
        self.definition.parent.mkdir()
        write(self.definition, self.template)
        source = self.root / "projects/base"
        (source / "web").mkdir(parents=True)
        spec = dict(projectId="base", frontendVersion="3.0.0", backendVersion="2.1.0", managementApi="v1",
                    schemaVersion="1", name="来源站", modules=["overview", "solar-monitoring"], home="overview",
                    inventory=dict(siteId="old", name="来源站", devices=["in1"], excludePoints=["in1.i"]))
        write(source / "project.json", spec)
        (source / "web/index.html").write_text(
            '<script id="project-modules" type="application/json">{"home":"overview"}</script>', encoding="utf-8")
        self.source = build_release("base", "1.2.3", root=self.root)
        # No access to the source project's mutable state should be necessary.
        (source / "web/index.html").write_text("unreleased", encoding="utf-8")
        write(source / "active.json", dict(projectId="base", release="9.9.9"))
        write(source / "project.json", {})
        for name in ("projects/base/web/secret.local.json", "data/instances/base/station.db", "deploy/.runtime/key"):
            path = self.root / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text("private", encoding="utf-8")

    def test_frozen_copy_is_independent_and_escapes_embedded_json(self):
        name = '电站</script><script>bad()</script>'
        with (patch("socket.socket", side_effect=AssertionError), patch("sqlite3.connect", side_effect=AssertionError)):
            target = create_site("solar", "demo-a", name, root=self.root, port=22001)
        self.assertEqual({p.name for p in target.iterdir()}, {"README.md", "project.json", "runtime", "web"})
        spec = read(target / "project.json")
        self.assertEqual(spec["sourceRelease"], "1.2.3")
        self.assertEqual(spec["initialRelease"], "1.0.0")
        self.assertEqual(spec["availableModules"], ["overview", "solar-monitoring"])
        self.assertEqual(spec["runtimeSource"], "projects/demo-a/runtime")
        self.assertEqual(spec["webSource"], "projects/demo-a/web")
        self.assertEqual(spec["mode"], "demo")
        self.assertEqual(spec["inventory"], dict(siteId="demo-a", name=name, devices=["in1"], excludePoints=["in1.i"]))
        modules = read(target / "web/project-modules.json")
        self.assertEqual(modules, dict(home="solar-monitoring", modules=["solar-monitoring"], name=name))
        html = (target / "web/index.html").read_text(encoding="utf-8")
        self.assertEqual(html.count("</script>"), 1)
        self.assertEqual(json.loads(html.split(">", 1)[1].split("</script>")[0]), modules)
        self.assertFalse((target / "web/secret.local.json").exists())
        self.assertEqual((target / "runtime/server.py").read_bytes(), (self.source.runtime / "server.py").read_bytes())
        with (target / "runtime/server.py").open("a", encoding="utf-8") as script:
            script.write("\n# independent")
        issued = build_release("demo-a", "1.0.0", root=self.root)
        self.assertTrue((issued.runtime / "server.py").read_bytes().endswith(b"# independent"))
        self.assertEqual(read(issued.web / "project-modules.json"), modules)
        verify(self.source.runtime.parent, "base", "1.2.3")
        with self.assertRaises(ValueError):
            create_site("solar", "demo-a", "不覆盖", root=self.root)
        self.assertTrue((target / "runtime/server.py").read_bytes().endswith(b"# independent"))

    def test_customer_is_pending_and_deployment_is_only_an_example(self):
        target = create_site("solar", "new-site", "新站", root=self.root, mode="customer",
                             port=22001, gateway_port=22002, tenant="TENANT-A")
        spec = read(target / "project.json")
        self.assertEqual((spec["mode"], spec["setupStatus"]), ("customer", "pending"))
        example = read(target / "deployment.example.json")
        self.assertEqual(example["deploymentMode"], "standalone")
        targets, _, _ = configuration(config=example)
        self.assertEqual([item.role for item in targets], ["customer", "gateway"])
        customer, gateway = example["services"]
        self.assertEqual(gateway["mode"], "ingest")
        self.assertEqual((customer["projectId"], customer["tenantId"], customer["port"]), ("new-site", "TENANT-A", 22001))
        self.assertEqual(customer["db"], "data/instances/new-site/huineng.sqlite3")
        self.assertEqual((gateway["customerId"], gateway["port"]), ("new-site", 22002))
        instructions = (target / "README.md").read_text(encoding="utf-8")
        self.assertIn("待配置", instructions)
        self.assertIn("standalone", instructions)
        self.assertIn("check --config projects/new-site/deployment.example.json", instructions)
        self.assertFalse((target / "active.json").exists())
        self.assertFalse((self.root / "deploy/local.json").exists())
        self.assertFalse((self.root / "releases/new-site").exists())
        with self.assertRaisesRegex(ValueError, "待配置"):
            build_release("new-site", "1.0.0", root=self.root)

    def test_incomplete_customer_and_demo_fragment_keep_previous_behavior(self):
        target = create_site("solar", "unassigned", "待分配站", mode="customer", root=self.root,
                             port=22001, gateway_port=22002)
        self.assertFalse((target / "deployment.example.json").exists())
        self.assertEqual(read(target / "project.json")["setupStatus"], "pending")
        demo = create_site("solar", "demo-fragment", "示例站", root=self.root,
                           port=22001, gateway_port=22002, tenant="DEMO")
        fragment = read(demo / "deployment.example.json")
        self.assertEqual(set(fragment), {"services"})
        self.assertEqual(fragment["services"][1]["mode"], "simulation")

    def test_refuse_unknown_modules_paths_and_invalid_material(self):
        for changes in (dict(modules=["missing"], home="missing"), dict(home="overview"),
                        dict(modules=["solar-monitoring"] * 2), dict(sourceProject="../base"),
                        dict(sourceRelease="../1.2.3"), dict(id="mismatch"), dict(db="data/site.db")):
            write(self.definition, self.template | changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                create_site("solar", "demo-a", "新站", root=self.root)
        write(self.definition, self.template)
        for kwargs in (dict(project_id="../demo-a"), dict(template_id="../solar"), dict(name=" "), dict(mode="live"),
                       dict(port=20, gateway_port=20), dict(tenant="../bad"), dict(port=65536)):
            args = dict(template_id="solar", project_id="demo-a", name="测试") | kwargs
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                create_site(**args, root=self.root)
        (self.source.web / "index.html").write_text("changed", encoding="utf-8")
        with self.assertRaises(ValueError):
            create_site("solar", "demo-a", "新站", root=self.root)
        self.assertFalse((self.root / "projects/demo-a").exists())

    def scene_sources(self, *, overrides=None):
        # Build tiny test bundles from the same manifests as the browser. No
        # existing release, tenant directory, deployment or active pointer is read.
        # Test HTML must create and verify its own pins independently of local builds.
        for file in RUNTIME_FILES:
            (self.root / file).parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(ROOT / file, self.root / file)
        self.enterContext(patch("project_release.ROOT", self.root))
        catalog = read(ROOT / "projects/scene-modules.json")
        write(self.root / "projects/scene-modules.json", catalog)
        templates, projects = {}, {}
        for template_id in ("enterprise", "power-room", "solar", "storage"):
            template = read(ROOT / f"templates/{template_id}.json")
            templates[template_id] = template
            write(self.root / f"templates/{template_id}.json", template)
            project_id = template["sourceProject"]
            spec = read(ROOT / f"projects/{project_id}/project.json")
            spec.update((overrides or {}).get(template_id, {}))
            projects[template_id] = spec
            directory = self.root / "projects" / project_id
            directory.mkdir()
            write(directory / "project.json", spec)

        # A specialist's own release number and its upstream pin are independent.
        # Freeze each distinct upstream once. Shared pins must agree on all four
        # technical versions, as enforced by the real inherited release builder.
        base = projects["enterprise"]
        parent = base["projectId"]
        baselines = {templates["enterprise"]["sourceRelease"]: base}
        for template_id, spec in projects.items():
            if template_id != "enterprise":
                self.assertTrue(spec["inheritRelease"])
                self.assertEqual(spec["sourceProject"], parent)
                baselines.setdefault(spec["sourceRelease"], spec)
        web = self.root / base["webSource"]
        web.mkdir()
        write(web / "project-modules.json", dict(home=base["home"], modules=base["modules"]))
        (web / "index.html").write_text('<script id="project-modules" type="application/json">{}</script>',
                                       encoding="utf-8")
        technical = ("frontendVersion", "backendVersion", "managementApi", "schemaVersion")
        frozen = {}
        # Build the enterprise template last so the mutable workspace ends up
        # pointing at its own technical versions, not those of an older child.
        for release, spec in reversed(baselines.items()):
            write(self.root / "projects" / parent / "project.json", base | {k: spec[k] for k in technical})
            write(web / "baseline.json", {"release": release})
            frozen[release] = build_release(parent, release, root=self.root)
        for template_id, template in templates.items():
            if template_id == "enterprise":
                continue
            release = projects[template_id]["sourceRelease"]
            package = build_release(template["sourceProject"], template["sourceRelease"], root=self.root)
            self.assertEqual(package.manifest["sourceDigest"], frozen[release].manifest["digest"])
            self.assertEqual(read(package.web / "baseline.json"), {"release": release})
        return catalog

    def test_facility_preview_and_release_open_the_same_specialist_home(self):
        from project_release import FACILITY_TEMPLATES
        self.scene_sources()
        release = read(self.root / "templates/enterprise.json")["sourceRelease"]
        for key, kind in FACILITY_TEMPLATES.items():
            spec = read(ROOT / f"templates/{key}.json")
            self.assertEqual(spec["sourceRelease"],release)
            write(self.root / f"templates/{key}.json",spec)
            project = create_site(key,"plant-"+key,"厂区专项",root=self.root)
            preview = read(project / "web/project-modules.json")
            self.assertEqual(preview["facility"],kind)
            self.assertEqual(preview["home"],"overview")
            self.assertTrue({"history","devices","alarms","accounts"} <= set(preview["modules"]))
            self.assertNotIn("project-hub",preview["modules"])
            package = build_release("plant-"+key,"1.0.0",root=self.root)
            self.assertEqual(read(package.web / "project-modules.json"),preview)

    def test_specialist_templates_keep_their_own_frozen_baselines(self):
        old = dict(sourceRelease="0.0.1", frontendVersion="0.0.2", backendVersion="0.0.3")
        self.scene_sources(overrides={"power-room": old, "storage": old})
        current = read(self.root / "templates/enterprise.json")["sourceRelease"]
        solar_project = read(self.root / "templates/solar.json")["sourceProject"]
        solar = read(self.root / "projects" / solar_project / "project.json")["sourceRelease"]
        self.assertNotEqual(current, old["sourceRelease"])
        for scene, template_id, upstream in (("distribution", "power-room", old["sourceRelease"]),
                                              ("storage", "storage", old["sourceRelease"]),
                                              ("solar", "solar", solar),
                                              ("solar,storage", "enterprise", current)):
            with self.subTest(scene=scene):
                template = read(self.root / f"templates/{template_id}.json")
                project, release = template["sourceProject"], template["sourceRelease"]
                package = self.root / "releases" / project / release
                site = "copy-" + template_id
                target = create_site("enterprise", site, site, scenes=scene, root=self.root)
                spec = read(target / "project.json")
                self.assertEqual((spec["templateId"], spec["sourceProject"], spec["sourceRelease"]),
                                 (template_id, project, release))
                self.assertEqual(read(target / "web/baseline.json"), {"release": upstream})
                manifest = read(package / "release.json")
                for key in ("frontendVersion", "backendVersion", "managementApi", "schemaVersion"):
                    self.assertEqual(spec[key], manifest[key])
                write(target / "web/baseline.json", {"changed": site})
                verify(package, project, release)
                self.assertEqual(read(self.root / f"templates/{template_id}.json"), template)

    def test_conflicting_technical_versions_on_same_pin_are_rejected(self):
        pin = {"sourceRelease": "0.0.1", "frontendVersion": "0.0.2"}
        with self.assertRaisesRegex(ValueError, "技术版本与指定基线不一致"):
            self.scene_sources(overrides={"power-room": pin, "storage": pin | {"frontendVersion": "0.0.3"}})

    def test_all_scene_combinations_and_specialist_inventory(self):
        catalog = self.scene_sources()
        common = set(read(self.root / "templates/enterprise.json")["modules"]) - {"project-hub"}
        common.difference_update(*catalog.values())
        specialists = {"distribution": "power-room", "solar": "solar", "storage": "storage"}
        for count in range(1, len(catalog) + 1):
            for scenes in combinations(catalog, count):
                with self.subTest(scenes=scenes):
                    site = "child-" + "-".join(scenes)
                    target = create_site("enterprise", site, "组合演示站", scenes=scenes, root=self.root)
                    spec = read(target / "project.json")
                    self.assertEqual(spec["scenes"], list(scenes))
                    self.assertNotIn("subprojects", spec)
                    self.assertNotIn("project-hub", spec["availableModules"])
                    expected = common.union(*(catalog[key] for key in scenes))
                    if scenes == ("solar",):
                        expected.remove("automation")
                    self.assertEqual(set(spec["modules"]), expected)
                    self.assertEqual(read(target / "web/project-modules.json")["modules"], spec["modules"])
                    if count == 1 and scenes[0] in specialists:
                        template = read(self.root / f"templates/{specialists[scenes[0]]}.json")
                        source = read(self.root / "projects" / template["sourceProject"] / "project.json")
                        self.assertEqual(spec["home"], template["home"])
                        self.assertEqual(spec["profile"], scenes[0])
                        self.assertEqual(spec["inventory"], source["inventory"] | dict(siteId=site, name="组合演示站"))
                    else:
                        self.assertEqual(spec["home"], catalog[scenes[0]][0])
                        self.assertEqual(spec["sourceProject"], "enterprise-demo")
                        self.assertNotIn("profile", spec)
                        self.assertNotIn("inventory", spec)
                    issued = build_release(site, "1.0.0", root=self.root)
                    self.assertEqual(issued.manifest["modules"], spec["modules"])
                    self.assertNotIn("subprojects", issued.manifest)

    def test_scene_validation_and_pending_customer(self):
        self.scene_sources()
        for selection in ("", "solar,,storage", "solar,solar", "wind", "project-hub", [], False):
            with self.subTest(selection=selection), self.assertRaises(ValueError):
                create_site("enterprise", "child", "示例", scenes=selection, root=self.root)
        with self.assertRaisesRegex(ValueError, "enterprise"):
            create_site("storage", "child", "示例", scenes="solar", root=self.root)
        with patch("socket.socket", side_effect=AssertionError), patch("sqlite3.connect", side_effect=AssertionError):
            target = create_site("enterprise", "child", "待接入", mode="customer", scenes="storage, solar",
                                 root=self.root, port=23001, gateway_port=23002, tenant="SITE")
        spec = read(target / "project.json")
        self.assertEqual((spec["home"], spec["setupStatus"]), ("storage", "pending"))
        self.assertEqual(read(target / "deployment.example.json")["services"][1]["mode"], "ingest")
        self.assertFalse((target / "active.json").exists())
        with self.assertRaisesRegex(ValueError, "待配置"):
            build_release("child", "1.0.0", root=self.root)

    def test_cli_in_standalone_workspace(self):
        for file in ("scripts/site_template.py", "project_release.py", "service_health.py",
                     "supervision/__init__.py", "supervision/config.py"):
            target = self.root / file
            target.parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / file, target)
        command = [sys.executable, "-B", "-X", "utf8", str(self.root / "scripts/site_template.py")]
        for args, expected in ((["list"], "base@1.2.3"), (["create", "solar", "site-b", "--name", "乙站"], "未启动")):
            result = subprocess.run(command + args, capture_output=True, encoding="utf-8", timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(expected, result.stdout)
        self.assertEqual(read(self.root / "projects/site-b/project.json")["name"], "乙站")
        self.scene_sources()
        result = subprocess.run(command + ["create", "enterprise", "site-c", "--name", "丙站", "--scenes", "solar,storage"],
                                capture_output=True, encoding="utf-8", timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        spec = read(self.root / "projects/site-c/project.json")
        self.assertEqual(spec["home"], "solar-monitoring")
        self.assertIn("storage-analysis", spec["modules"])
        self.assertNotIn("microgrid", spec["modules"])
        result = subprocess.run(command + ["create", "power-room", "factory-room", "--name", "一号配电房",
                                          "--mode", "customer", "--tenant", "FACTORY",
                                          "--port", "22001", "--gateway-port", "22002"],
                                capture_output=True, encoding="utf-8", timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        example = read(self.root / "projects/factory-room/deployment.example.json")
        self.assertEqual(example["deploymentMode"], "standalone")
        targets, _, _ = configuration(config=example)
        self.assertEqual([(item.id, item.port) for item in targets],
                         [("factory-room", 22001), ("factory-room-gateway", 22002)])
        self.assertEqual(targets[1].mode, "ingest")
