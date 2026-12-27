"""Launcher preflight against disposable, verified release trees. No service starts."""

from contextlib import closing, redirect_stdout
import io
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import platform_stack
import project_release
from station_rules import ensure_schema


class StationRollbackTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(platform_stack, "ROOT", self.root))
        self.config = self.root / "test.json"
        self.db = self.root / "site" / "data.db"
        self.db.parent.mkdir()
        self.binding = self.db.parent / ".huineng-instance.json"
        self.binding.write_text(json.dumps(dict(instanceId="east", tenantId="park")), encoding="utf-8")
        self.config.write_text(json.dumps(dict(deploymentMode="standalone", services=[
            dict(role="customer", id="east", projectId="east-project", name="东站", port=18741,
                 tenantId="park", tenantName="园区", db=str(self.db)),
            dict(role="gateway", id="meter", name="网关", customerId="east", mode="ingest", port=18742),
        ])), encoding="utf-8")
        (self.root / "projects/east-project").mkdir(parents=True)
        self.release("1.0.0", old=True)
        self.release("2.0.0")
        self.select("1.0.0")

    def release(self, version, *, old=False, modules=("automation", "alarms"), **extra):
        base = self.root / "releases/east-project" / version
        (base / "web").mkdir(parents=True)
        (base / "web/index.html").touch()
        files = project_release.BASE_RUNTIME_FILES if old else project_release.RUNTIME_FILES
        for name in files:
            path = base / "runtime" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        info = dict(projectId="east-project", release=version, backendVersion=version,
                    frontendVersion=version, schemaVersion="1", managementApi="v1", **extra)
        if modules:
            info.update(modules=list(modules), home=modules[0])
        info["digest"] = project_release.checksum(base, info)
        project_release.write(base / "release.json", info)

    def select(self, version):
        project_release.activate_release("east-project", version, self.root)
        self.stack = platform_stack.Deployment(self.config)
        self.site = self.stack.selected("east")[0]

    def schema(self, *, legacy=False):
        with closing(sqlite3.connect(self.db)) as db, db:
            db.executescript("""
                CREATE TABLE draft(doc);
                CREATE TABLE published(doc);
                CREATE TABLE received_stream(id INTEGER PRIMARY KEY, gateway TEXT, mode TEXT);
                INSERT INTO received_stream VALUES
                    (1,'meter','ingest'), (2,'meter','simulation'), (3,'unrelated','ingest');
            """)
            if not legacy:
                ensure_schema(db)

    def rule(self, *, stream=1, enabled=1, alarm=None):
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("""
                INSERT INTO station_rule(id,stream,version,name,enabled,point_id,operator,threshold,
                    recovery,hold_seconds,level,updated_at,updated_by,alarm_id)
                VALUES (lower(hex(randomblob(16))),?,1,'过流',?,'in1.ia','gt',205,204,0,2,1,'admin',?)
            """, (stream, enabled, alarm))

    def cli(self, action):
        with patch.object(sys, "argv", ["platform_stack.py", action, "--config", str(self.config),
                                        "--only", "east"]), redirect_stdout(io.StringIO()):
            return platform_stack.main()

    def test_restart_refuses_before_stop_and_worker_claim_is_read_only(self):
        self.schema()
        self.rule()
        before = {p.name: p.read_bytes() for p in self.db.parent.iterdir()}
        with patch.object(platform_stack, "listening", return_value=False), \
                patch.object(platform_stack, "stop") as stop, \
                patch.object(platform_stack.Deployment, "start") as start:
            for action in ("check", "start", "restart"):
                with self.subTest(action=action), self.assertRaisesRegex(ValueError, "east.*站端规则.*处理.*停用"):
                    self.cli(action)
            stop.assert_not_called()
            start.assert_not_called()
        with self.assertRaisesRegex(ValueError, "目标版本不支持"):
            self.stack.validate_database(self.site, claim=True)
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.db.parent.iterdir()})
        self.select("2.0.0")
        self.stack.validate_database(self.site, claim=True)

    def test_combination_never_becomes_a_single_threshold_after_rollback(self):
        self.schema()
        self.rule(stream=3)
        self.rule(enabled=0)
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("UPDATE station_rule SET condition_set='{}' WHERE stream=3")
        self.select("2.0.0")
        self.stack.validate_database(self.site)
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("UPDATE station_rule SET condition_set='{}' WHERE stream=1")
        with self.assertRaisesRegex(ValueError, "组合规则"):
            self.stack.validate_database(self.site)
        self.release("2.1.0")
        folder = self.root / "releases/east-project/2.1.0"
        (folder / "runtime/station_rules.py").write_bytes(Path("station_rules.py").read_bytes())
        info = json.loads((folder / "release.json").read_bytes())
        info.pop("digest")
        info["digest"] = project_release.checksum(folder, info)
        project_release.write(folder / "release.json", info)
        self.select("2.1.0")
        self.stack.validate_database(self.site)

    def test_active_alarm_even_if_disabled_and_each_module_is_required(self):
        self.schema()
        self.rule(enabled=0, alarm=47)
        for version, modules in [("2.0.1", ("automation",)), ("2.0.2", ("alarms",))]:
            self.release(version, modules=modules)
            self.select(version)
            with self.assertRaisesRegex(ValueError, "未恢复"):
                self.stack.validate_database(self.site)
        self.release("2.0.3", inventory={"devices": ["in1"]})
        self.select("2.0.3")
        with self.assertRaisesRegex(ValueError, "未恢复"):
            self.stack.validate_database(self.site)
        self.release("2.0.4", inventory={"devices": ["in1"]}, profile="distribution")
        self.select("2.0.4")
        self.stack.validate_database(self.site)
        self.release("2.0.5", modules=None)
        self.select("2.0.5")
        self.stack.validate_database(self.site)

    def test_new_and_legacy_databases_are_not_modified(self):
        self.stack.validate_database(self.site)
        self.assertFalse(self.db.exists())
        self.schema(legacy=True)
        before = self.db.read_bytes()
        self.stack.validate_database(self.site)
        self.assertEqual(self.db.read_bytes(), before)

    def test_no_rules_disabled_and_unrelated_streams_are_compatible(self):
        self.schema()
        self.stack.validate_database(self.site)
        self.rule(enabled=0)
        self.rule(stream=2, alarm=18)
        self.rule(stream=3)
        self.stack.validate_database(self.site)
        self.rule()
        self.stack.validate_database(self.stack.selected("meter")[0])
        with self.assertRaisesRegex(ValueError, "停用规则"):
            self.stack.validate_database(self.site)

    def test_ownership_check_wins_and_status_and_stop_stay_available(self):
        self.schema()
        self.rule()
        self.binding.write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "已绑定其他客户"):
            self.stack.validate_database(self.site)
        with patch.object(platform_stack.Deployment, "validate_database", side_effect=AssertionError), \
                patch.object(platform_stack, "stop") as stop:
            self.assertEqual(self.cli("status"), 1)
            self.assertEqual(self.cli("stop"), 0)
            stop.assert_called_once_with(self.config.resolve(), "east")


if __name__ == "__main__":
    unittest.main()
