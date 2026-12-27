"""Never open a developer or deployed station. All recovery roots belong to this test."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from scripts import backup_project as backup

OFFICER = SimpleNamespace(role="customer", id="room", tenant_id="north")
RELEASE = dict(projectId="north-room", release="1.3.0", schemaVersion="1", digest="a" * 64)


class TestBackup(unittest.TestCase):
    def setUp(self):
        base = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.origin = base / "source"
        self.origin.mkdir()
        self.root = base / "new"
        self.root.mkdir()
        self.config = self.root / "deploy/local.json"
        self.config.parent.mkdir()
        self.config.write_text("{}", encoding="utf-8")
        self.enterContext(patch.object(backup.manager, "ROOT", self.root))
        self.enterContext(patch.object(backup.manager, "DEFAULT_CONFIG", self.config))
        self.active = self.origin / "huineng.sqlite3"
        self.output = self.root / "data/instances/room/huineng.sqlite3"
        self.live = self.enterContext(closing(sqlite3.connect(self.active)))
        self.live.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA wal_autocheckpoint=0;
            CREATE TABLE draft(p);
            CREATE TABLE published(p);
            CREATE TABLE customer_account(id INTEGER PRIMARY KEY);
            CREATE TABLE customer_session(id INTEGER);
            CREATE TABLE ops_work_order(id INTEGER PRIMARY KEY);
            CREATE TABLE history_bucket(step INTEGER, n INTEGER, replayed INTEGER);
            INSERT INTO customer_account VALUES (32);
            INSERT INTO customer_session VALUES (15);
            INSERT INTO ops_work_order VALUES (451);
            INSERT INTO history_bucket VALUES (60000,10,5), (60000,12,4), (3600000,22,9);
        """)
        self.plan = SimpleNamespace(
            config=self.config, mode="standalone", customers=[OFFICER], runtime=backup.manager.runtime(self.config),
            databases={"room": self.active}, gateway_groups={"room": [SimpleNamespace(id="gw", mode="ingest")]},
            channel_bindings=lambda target: {}, binding_digest=backup.manager.Deployment.binding_digest,
            validate_database=lambda target: None, lock=lambda target: self.output.parent / ".huineng-instance.lock",
            release_for=lambda target: SimpleNamespace(manifest=RELEASE))
        self.owner = backup.identity(self.plan, OFFICER)
        self.path = backup.create(self.plan, OFFICER)
        self.folder = self.path.parent
        self.plan.databases = {"room": self.output}

    def staged(self):
        return backup.source(self.folder, self.owner, restore=True)

    def test_consistent_wal_snapshot_and_fresh_sessions(self):
        self.live.execute("INSERT INTO customer_account VALUES(34)")
        self.live.commit()
        data, receipt = self.staged()
        before = data.read_bytes()
        counts = backup.recover(self.plan, OFFICER, data, receipt)
        self.assertEqual(counts["账号"], 1)
        self.assertEqual(counts["分钟补传"], 9)
        self.assertEqual(counts["分钟样本"], 22)
        self.assertEqual(counts["小时样本"], 22)
        self.assertNotIn("测点告警留档", counts)
        self.assertEqual(data.read_bytes(), before)
        self.assertEqual(self.live.execute("SELECT * FROM customer_session").fetchall(), [(15,)])
        self.assertEqual(backup.read(self.output.with_name(backup.BINDING)), dict(instanceId="room", tenantId="north"))
        with closing(sqlite3.connect(self.output)) as db:
            self.assertEqual(db.execute("SELECT * FROM customer_session").fetchall(), [])
            self.assertEqual(db.execute("SELECT * FROM ops_work_order").fetchall(), [(451,)])
            self.assertEqual(db.execute("SELECT * FROM customer_account").fetchall(), [(32,)])
        saved = self.output.read_bytes()
        with self.assertRaisesRegex(ValueError, "禁止覆盖"):
            backup.recover(self.plan, OFFICER, data, receipt)
        self.assertEqual(saved, self.output.read_bytes())

    def test_recovery_reports_shared_readings_and_missing_trigger_on_its_own_stream(self):
        import alarm_capture
        alarm_capture.ensure_schema(self.live)
        self.live.executemany("INSERT INTO alarm_capture VALUES (?,?,?,?,?,?,?,?,?)", [
            (1, 8, "out1.i", 1000, 0, 4000, None, 1, 0),
            (2, 8, "out1.i", 2000, 0, 5000, None, 1, 0),
            (3, 9, "out1.i", 1000, 0, 4000, None, 1, 0)])
        self.live.executemany("INSERT INTO alarm_capture_sample VALUES (?,?,?,?,?)", [
            (8, "out1.i", 1000, 155.5, 0), (8, "out1.i", 2000, 149.5, 1),
            (9, "out2.i", 1000, 45.0, 0), (9, "out1.i", 2000, 12.0, 0)])
        self.live.commit()
        self.plan.databases = {"room": self.active}
        snapshot = backup.create(self.plan, OFFICER)
        self.plan.databases = {"room": self.output}
        data, receipt = backup.source(snapshot.parent, self.owner, restore=True)
        counts = backup.inspect_copy(data)
        self.assertEqual(counts["测点告警留档"], 3)
        self.assertEqual(counts["留档读数"], 4)
        self.assertEqual(counts["缺少触发读数"], 1)
        self.assertEqual(backup.recover(self.plan, OFFICER, data, receipt), counts)
        with closing(sqlite3.connect(self.output)) as db:
            self.assertEqual(db.execute("""SELECT at,value,interrupted FROM alarm_capture_sample
                WHERE stream=8 AND point='out1.i' ORDER BY at""").fetchall(), [(1000, 155.5, 0), (2000, 149.5, 1)])

    def test_restored_account_can_read_its_own_plans_templates_and_meter_ledger(self):
        from functools import partial
        from time import time_ns
        from urllib.parse import urlencode
        from tests import test_customer_accounts as auth
        from tests.test_analysis_records import PLAN, RESPONSES, TEMPLATES, SCOPE, CURRENT_SITE_ID, plan, response, template
        from tests.test_analysis_records import ELECTRICITY_BILL, bill
        from tests.test_metering import REGISTER, BOOK, meter
        from tests.test_analysis_settings import TARIFFS, SOLAR, STORAGE, tariff, solar, storage
        from tests.test_analysis_dashboards import DASHBOARDS, layout
        from secrets import token_hex

        site = auth.CustomerAccountTests()
        self.enterContext(patch.object(auth, "HuinengServer", partial(auth.HuinengServer, instance_id=OFFICER.id)))
        site.setUp()
        self.addCleanup(site.doCleanups)
        account = site.setup_admin()
        site.stop_server()
        connection = dict(id="meter", port=1, mode="ingest", push=True, secret=token_hex(32))
        site.start_server(gateway=connection)
        stored = {}
        for path, value in ((TARIFFS, tariff()), (SOLAR, solar()), (STORAGE, storage()), (DASHBOARDS, layout())):
            scope = {} if path in (TARIFFS, DASHBOARDS) else {"source":"ingest"}
            payload = dict(scope, siteId=CURRENT_SITE_ID, revision=0, value=value)
            status, record, _ = site.signed(account, "POST", path, payload)
            self.assertEqual(status, 200, record)
            stored[path + "?" + urlencode(scope)] = record
        for path, value in ((PLAN, plan()), (RESPONSES, response(capturedAt=time_ns() // 1_000_000)),
                            (TEMPLATES, [template(), template("abc-2", "夜班")]), (ELECTRICITY_BILL, bill())):
            body = dict(SCOPE[path], siteId=CURRENT_SITE_ID, revision=0, value=value)
            status, record, _ = site.signed(account, "POST", path, body)
            self.assertEqual(status, 200, record)
            stored[path + "?" + urlencode(SCOPE[path])] = record
        result = site.signed(account, "POST", REGISTER, meter(siteId=CURRENT_SITE_ID, revision=0))
        self.assertEqual(result[0], 201)
        stored[BOOK] = site.signed(account, "GET", BOOK)[1]

        self.plan.databases = {"room": site.database}
        folder = backup.create(self.plan, OFFICER).parent
        data, receipt = backup.source(folder, self.owner, restore=True)
        self.plan.databases = {"room": self.output}
        counts = backup.recover(self.plan, OFFICER, data, receipt)
        for key, expected in (("报表模板", 2), ("需求响应方案", 1), ("负荷计划", 1), ("表计", 1),
                              ("分时电价", 1), ("光伏参数", 1), ("储能参数", 1), ("个人看板", 2), ("月度电费底稿", 1)):
            self.assertEqual(counts[key], expected)
        site.stop_server()
        site.database = self.output
        site.start_server(gateway=connection)
        self.assertEqual(site.signed(account, "GET", BOOK)[0], 401)
        fresh = site.log_in(auth.ADMIN["username"], auth.ADMIN["password"])
        for url, expected in stored.items():
            self.assertEqual(site.signed(fresh, "GET", url)[1], expected)

    def test_wal_commit_during_a_paged_copy_belongs_to_next_backup(self):
        self.plan.databases["room"] = self.active
        self.live.execute("CREATE TABLE padding(data BLOB)")
        self.live.execute("INSERT INTO padding VALUES(zeroblob(3145728))")
        self.live.commit()
        connect = sqlite3.connect
        live = self.live
        committed = []

        class ConcurrentWriter(sqlite3.Connection):
            def backup(self, target, *, progress, **options):
                def step(status, remaining, total):
                    if remaining and not committed:
                        with live:
                            live.execute("INSERT INTO ops_work_order VALUES (452)")
                        committed.append(True)
                    progress(status, remaining, total)
                return super().backup(target, progress=step, **options)

        def opened(path, **kwargs):
            return connect(path, factory=ConcurrentWriter if kwargs.get("uri") else sqlite3.Connection, **kwargs)

        with patch.object(backup.sqlite3, "connect", side_effect=opened):
            previous = backup.create(self.plan, OFFICER)
        self.assertTrue(committed)
        self.assertEqual(backup.inspect_copy(previous)["工单"], 1)
        self.assertEqual(backup.inspect_copy(backup.create(self.plan, OFFICER))["工单"], 2)

    def test_ownership_and_release_are_checked_individually(self):
        for key in ("projectId", "tenantId", "instanceId", "channels", "bindingDigest", "schemaVersion"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "不匹配"):
                backup.source(self.folder, dict(self.owner, **{key: "other"}), restore=False)
        for key in ("release", "digest"):
            altered = dict(self.owner, **{key: "other"})
            backup.source(self.folder, altered, restore=False)
            with self.assertRaisesRegex(ValueError, "相同"):
                backup.source(self.folder, altered, restore=True)
        self.assertFalse(self.output.parent.exists())

    def test_bounded_metadata_only_and_verify_recording(self):
        data, receipt = self.staged()
        index = self.origin / backup.INDEX
        recent = backup.read(index)
        self.assertEqual(recent["owner"]["tenantId"], OFFICER.tenant_id)
        self.assertIsNone(recent["copies"][0]["verifiedAt"])
        before = {p.name: p.read_bytes() for p in self.folder.iterdir()}
        backup.record_snapshot(self.active, data, receipt, verified=True)
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.folder.iterdir()})
        rows = backup.read(index)["copies"]
        self.assertEqual(len(rows), 1)
        self.assertIsNotNone(rows[0]["verifiedAt"])
        self.assertNotIn(str(self.origin), index.read_text("utf-8"))
        with self.assertRaisesRegex(ValueError, "原始备份"):
            backup.record_snapshot(self.output, data, receipt, verified=True)
        self.plan.databases["room"] = self.active
        for _ in range(9):
            backup.create(self.plan, OFFICER)
        self.assertEqual(len(backup.read(index)["copies"]), 8)
        self.assertTrue(data.is_file())

    def test_failed_checks_do_not_publish_a_database(self):
        data, receipt = self.staged()
        with self.assertRaisesRegex(ValueError, "内容已变化"):
            backup.recover(self.plan, OFFICER, data, dict(receipt, sha256="other"))
        self.assertFalse(self.output.parent.exists())
        with patch.object(self.plan, "validate_database", side_effect=ValueError("rules incompatible")):
            with self.assertRaisesRegex(ValueError, "incompatible"):
                backup.recover(self.plan, OFFICER, data, receipt)
        self.assertFalse(self.output.parent.exists())
        self.assertEqual(list(self.output.parent.parent.iterdir()), [])
        with self.assertRaisesRegex(ValueError, "独立安装包"):
            self.plan.mode = "local"
            backup.recover(self.plan, OFFICER, data, receipt)

    def test_restore_refuses_prior_runtime_and_external_paths(self):
        with patch.dict(self.plan.databases, room=self.active):
            with self.assertRaisesRegex(ValueError, "标准业务库路径"):
                backup.destination(self.plan, OFFICER)
        (self.plan.runtime / "channels").mkdir(parents=True)
        with self.assertRaisesRegex(ValueError, "禁止覆盖"):
            backup.destination(self.plan, OFFICER)
        self.assertFalse(self.output.parent.exists())

    def test_changed_database_and_incomplete_or_unclean_copies(self):
        wal = self.folder / (backup.DATABASE + "-wal")
        wal.touch()
        with self.assertRaisesRegex(ValueError, "临时文件"):
            self.staged()
        wal.unlink()
        content = self.path.read_bytes()
        self.path.write_bytes(content[:-1] + bytes([content[-1] ^ 1]))
        with self.assertRaisesRegex(ValueError, "摘要"):
            self.staged()
        self.path.write_bytes(content[:100])
        with self.assertRaisesRegex(ValueError, "长度"):
            self.staged()
        (self.folder / backup.RECEIPT).unlink()
        with self.assertRaisesRegex(ValueError, "普通文件"):
            self.staged()

    def test_different_database_without_customer_schema(self):
        other = self.origin / "other.db"
        with closing(sqlite3.connect(other)) as db:
            db.execute("CREATE TABLE service_samples(id integer)")
        with self.assertRaisesRegex(ValueError, "客户业务库"):
            backup.inspect_copy(other)

    def test_upgrade_keeps_original_metadata_and_the_restorable_receipt(self):
        self.plan.databases["room"] = self.active
        upgrade = backup.create(self.plan, OFFICER, upgrade=dict(release="1.4.0", digest="b" * 64))
        self.assertNotEqual(upgrade, self.path)
        self.assertIn(".upgrade-north-room-", upgrade.parent.name)
        metadata = json.loads((upgrade.parent / "upgrade.json").read_text("utf-8"))
        self.assertEqual(metadata["previousDigest"], RELEASE["digest"])
        self.assertEqual(metadata["target"], "1.4.0")
        self.assertEqual(backup.source(upgrade.parent, self.owner, restore=True)[0], upgrade)


if __name__ == "__main__":
    unittest.main()
