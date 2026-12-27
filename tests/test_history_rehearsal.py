"""Temporary SQLite backups. No network unless HN_REHEARSAL_* explicitly opts into local MySQL."""
from contextlib import closing, redirect_stdout
import hashlib
from io import StringIO
import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from history_statistics import accumulate, ensure_schema
from scripts import backup_project
from scripts import history_rehearsal as rehearsal


def fixture(root):
    source = root / "station.sqlite3"
    site = SimpleNamespace(id="plant", tenant_id="org")
    gateways = [SimpleNamespace(id=name, mode=mode) for name, mode in (("east", "ingest"), ("west", "simulation"))]
    package = SimpleNamespace(manifest=dict(projectId="solar", release="1.0.0", digest="a" * 64, schemaVersion="1"))
    plan = SimpleNamespace(databases={site.id: source}, gateway_groups={site.id: gateways},
                           release_for=lambda *_: package, validate_database=lambda *_: None,
                           channel_bindings=lambda *_: {}, binding_digest=rehearsal.digest)
    with closing(sqlite3.connect(source)) as db, db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
            CREATE TABLE received_stream (id INTEGER PRIMARY KEY, gateway TEXT, mode TEXT, frame TEXT);
            CREATE TABLE received_channel (stream INTEGER PRIMARY KEY, customer TEXT);
            CREATE TABLE private_data (note TEXT);
            INSERT INTO private_data VALUES ('not exported');
        """)
        ensure_schema(db)
        for stream, channel in enumerate(gateways, 1):
            db.execute("INSERT INTO received_stream VALUES (?,?,?,?)", (stream, channel.id, channel.mode, "private"))
            db.execute("INSERT INTO received_channel VALUES (?,?)", (stream, site.id))
            # Same point/time on two streams. Case-distinct identifiers and
            # signed fractions exercise the target collation and DOUBLE transport.
            for i in range(4):
                at = 1700000000000 + i * 60000
                accumulate(db, stream, [("pv1.p", at, -.1 * stream), ("pv1.P", at + 1, 1/3)])
                accumulate(db, stream, [("pv1.p", at + 2, 4.125)], replay=True)
        db.commit()
        return backup_project.create(plan, site).parent


def fail_second_batch():
    original = rehearsal.Target.check

    def crash(target, i, batch, *args):
        if (i, batch) == (2, 2):
            raise InterruptedError()
        original(target, i, batch, *args)

    return patch.object(rehearsal.Target, "check", crash)


class RehearsalTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.src = fixture(self.root)
        self.out = self.root / "trial.rehearsal.sqlite3"

    def run_job(self, **kwargs):
        with rehearsal.destination(self.out, verify=kwargs.get("verify", False)) as target:
            return rehearsal.transfer(self.src, target, batch_size=3, **kwargs)

    def sql(self, sql):
        with closing(sqlite3.connect(self.out)) as db, db:
            return db.execute(sql).fetchall()

    def test_read_only_snapshot_and_streams(self):
        before = {p: p.read_bytes() for p in self.src.iterdir()}
        result = self.run_job()
        self.assertEqual(result["status"], "verified")
        self.assertEqual(result["tables"]["hn_history_stream"]["rows"], 2)
        self.assertEqual(self.sql("SELECT stream_id, source_mode FROM hn_history_stream ORDER BY 1"),
                         [(1, "ingest"), (2, "simulation")])
        self.assertEqual(self.sql("""SELECT stream_id,sum(sample_count),sum(replay_count) FROM hn_history_bucket
                                    WHERE step_ms=60000 GROUP BY stream_id ORDER BY 1"""), [(1, 12, 4), (2, 12, 4)])
        self.assertEqual({t for t, in self.sql("SELECT name FROM sqlite_schema WHERE type='table'")}, rehearsal.NAMES)
        self.assertNotIn(b"private", self.out.read_bytes())
        self.assertEqual(before, {p: p.read_bytes() for p in self.src.iterdir()})
        self.assertEqual(self.run_job(verify=True)["tables"], result["tables"])
        self.assertEqual(self.run_job()["newBatches"], 0)

    def test_pause_then_resume_then_verify(self):
        self.assertEqual(self.run_job(stop_after=3)["status"], "paused")
        with self.assertRaises(ValueError):
            self.run_job(verify=True)
        result = self.run_job()
        self.assertEqual(result["checkedBatches"], 3)
        self.assertGreater(result["newBatches"], 0)
        self.assertEqual(result["tables"], self.run_job(verify=True)["tables"])

    def test_rollback_precedes_checkpoint_and_allows_retry(self):
        with fail_second_batch(), self.assertRaises(InterruptedError):
            self.run_job()
        self.assertEqual(self.sql("SELECT count(*) FROM hn_history_bucket"), [(3,)])
        self.assertEqual(self.run_job()["checkedBatches"], 2)

    def test_changed_data_or_identity_never_overwrites(self):
        self.run_job(stop_after=2)
        original = self.out.read_bytes()
        with rehearsal.destination(self.out) as target, self.assertRaises(ValueError):
            rehearsal.transfer(self.src, target, batch_size=7)
        self.assertEqual(self.out.read_bytes(), original)
        path = self.src / "snapshot.json"
        metadata = json.loads(path.read_text("utf-8"))
        metadata["station"]["tenantId"] = "other"
        path.write_text(json.dumps(metadata), "utf-8")
        with self.assertRaises(ValueError):
            self.run_job()
        self.assertEqual(self.out.read_bytes(), original)

    def test_recheck_all_completed_batches(self):
        self.run_job(stop_after=3)
        self.sql("UPDATE hn_history_bucket SET value_total=value_total+1 WHERE batch_no=1")
        with self.assertRaises(ValueError):
            self.run_job()
        self.assertEqual(self.sql("SELECT count(*) FROM hn_history_bucket"), [(6,)])

    def test_wrong_channel_station_is_rejected_even_with_valid_digest(self):
        path = self.src / "business.sqlite3"
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("PRAGMA journal_mode=DELETE")
            db.execute("UPDATE received_channel SET customer='elsewhere' WHERE stream=2")
        manifest = self.src / "snapshot.json"
        meta = json.loads(manifest.read_text("utf-8"))
        meta.update(sha256=hashlib.sha256(path.read_bytes()).hexdigest(), bytes=path.stat().st_size)
        manifest.write_text(json.dumps(meta), "utf-8")
        with self.assertRaisesRegex(ValueError, "不属于该站点"):
            self.run_job()
        self.assertFalse(self.sql("SELECT name FROM sqlite_schema"))

    def test_missing_table_never_auto_rebuilt_after_commit(self):
        self.run_job()
        self.sql("DROP TABLE hn_history_bucket")
        with self.assertRaises(ValueError):
            self.run_job()
        self.assertFalse(self.sql("SELECT 1 FROM sqlite_schema WHERE name='hn_history_bucket'"))

    def test_unrelated_db_invalid_backup_and_missing_rows(self):
        self.sql("CREATE TABLE kept (id INT)")
        with self.assertRaises(ValueError):
            self.run_job()
        self.assertEqual(self.sql("SELECT name FROM sqlite_schema"), [("kept",)])
        self.out = self.root / "second.rehearsal.sqlite3"
        self.run_job()
        self.sql("DELETE FROM hn_history_bucket WHERE batch_no=3")
        with self.assertRaises(ValueError):
            self.run_job(verify=True)
        with (self.src / "business.sqlite3").open("ab") as handle:
            handle.write(b"x")
        with self.assertRaises(ValueError):
            self.run_job()

    def test_sql_preview_and_destination_constraints(self):
        output = StringIO()
        with redirect_stdout(output):
            self.assertEqual(rehearsal.main(["--ddl"]), 0)
        ddl = output.getvalue()
        self.assertIn("ENGINE=InnoDB", ddl)
        self.assertNotIn("DROP ", ddl)
        self.assertNotIn("UPDATE ", ddl)
        for schema, port, user in [("mysql", 15000, "trial"), ("hn_rehearsal_xy", 3306, "trial"),
                                   ("hn_rehearsal_xy", 15000, "root")]:
            with self.subTest(schema=schema), self.assertRaises(ValueError):
                with rehearsal.destination(schema=schema, port=port, user=user):
                    self.fail("unsafe destination")


@unittest.skipUnless(os.environ.get("HN_REHEARSAL_MYSQL_TEST") == "1", "Requires an isolated empty MySQL 8 schema")
class MySQLTest(unittest.TestCase):
    def test_mysql_interruption_resume_and_cross_engine_comparison(self):
        cfg = dict(schema=os.environ["HN_REHEARSAL_SCHEMA"], port=int(os.environ["HN_REHEARSAL_PORT"]),
                   user=os.environ["HN_REHEARSAL_USER"])
        folder = Path(self.enterContext(TemporaryDirectory())).resolve()
        src = fixture(folder)
        with rehearsal.destination(folder / "reference.rehearsal.sqlite3") as db:
            expected = rehearsal.transfer(src, db, batch_size=3)
        with rehearsal.destination(**cfg) as db:
            self.assertEqual(rehearsal.transfer(src, db, batch_size=3, stop_after=2)["status"], "paused")
        with fail_second_batch(), self.assertRaises(InterruptedError), rehearsal.destination(**cfg) as db:
            rehearsal.transfer(src, db, batch_size=3)
        with rehearsal.destination(**cfg) as db:
            result = rehearsal.transfer(src, db, batch_size=3)
            self.assertEqual(result["tables"], expected["tables"])
            self.assertEqual(result["checkedBatches"], 2)
        with rehearsal.destination(**cfg, verify=True) as db:
            verified = rehearsal.transfer(src, db, batch_size=3, verify=True)
            self.assertEqual(verified["tables"], expected["tables"])
            self.assertEqual(verified["newBatches"], 0)
