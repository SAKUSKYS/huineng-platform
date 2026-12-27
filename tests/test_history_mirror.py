"""Offline by default. Real MySQL test requires an explicitly disposable empty schema."""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import history_statistics as stats
from scripts import history_mirror as mirror


NOW = 1_797_000_000_000
DAY = 86_400_000
OWNER = dict(tenantId="test", instanceId="local", projectId="room", bindingDigest="first",
             schemaVersion="1", channels=[dict(id="active", mode="ingest")])


class Mirror(unittest.TestCase):
    def setUp(self):
        path = Path(self.enterContext(TemporaryDirectory())) / "source.db"
        self.db = db = self.enterContext(closing(sqlite3.connect(path, timeout=.1)))
        self.writer = self.enterContext(closing(sqlite3.connect(path, timeout=.1)))
        db.execute("PRAGMA trusted_schema=OFF")
        stats.ensure_schema(db)
        db.execute("CREATE TABLE received_stream(id INTEGER PRIMARY KEY,gateway TEXT,mode TEXT)")
        db.execute("CREATE TABLE received_channel(stream INTEGER PRIMARY KEY,customer TEXT,route TEXT)")
        with db:
            db.execute("INSERT INTO received_stream VALUES(1,'retired','ingest'),(2,'active','ingest')")
            db.execute("INSERT INTO received_channel VALUES(2,'local','east')")
            stats.accumulate(db, 1, [("retired", NOW, 9)])
            stats.accumulate(db, 2, [("p", NOW, 3), ("P", NOW, 1)])

    def install(self):
        mirror.install(self.db, OWNER, "local")
        return mirror.binding(self.db, OWNER)[1]

    def test_transactional_and_coalesced(self):
        db = self.db
        self.assertEqual(mirror.status(db), {"enabled": False})
        self.install()
        readings = [(str(i), NOW, i) for i in range(300)]
        stats.accumulate(db, 2, readings)
        self.assertEqual(mirror.status(db)["pending"], 2)
        db.rollback()
        self.assertEqual(mirror.status(db)["pending"], 0)
        with db:
            stats.accumulate(db, 1, readings)
        self.assertEqual(mirror.status(db)["pending"], 0)
        with db:
            stats.accumulate(db, 2, readings)
            stats.accumulate(db, 2, readings, replay=True)
        self.assertEqual(mirror.status(db)["pending"], 2)
        ticket, keys = mirror.claim(db, 2)
        self.assertEqual(len(keys), 2)
        with self.writer:
            stats.reclassify(self.writer, 2, [("p", NOW)])
        mirror.settle(db, mirror.state(db), ticket, just_committed=True)
        self.assertEqual(mirror.status(db)["pending"], 2)
        with db:
            db.execute("DELETE FROM history_bucket WHERE stream=2")
        mirror.disable(db)
        self.assertFalse(mirror.installed(db))
        self.assertTrue(db.execute("SELECT 1 FROM history_bucket WHERE stream=1").fetchone())
        with db:
            stats.accumulate(db, 2, readings)

    def test_seed_and_failure_recovery(self):
        db = self.db
        streams = self.install()
        mirror.seed(db, mirror.state(db), streams, 1)
        self.assertFalse(mirror.status(db)["seeded"])
        with db:
            stats.accumulate(db, 2, [("p", NOW - DAY, 2)], replay=True)
        mirror.seed(db, mirror.state(db), streams, 8)
        self.assertTrue(mirror.status(db)["seeded"])
        self.assertEqual(mirror.status(db)["pending"], 4)
        ticket, _ = mirror.claim(db, 4)
        with self.assertRaises(mirror.Review):
            mirror.settle(db, mirror.state(db), "foreign")
        mirror.settle(db, mirror.state(db), mirror.START)
        self.assertEqual(mirror.status(db)["pending"], 4)
        self.assertNotEqual(mirror.claim(db, 4)[0], ticket)
        with patch.object(mirror, "connect", side_effect=ConnectionError("private")):
            with self.assertRaisesRegex(mirror.Review, "连接"):
                mirror.run(db, OWNER, "sync", 16)
        self.assertEqual(mirror.status(db)["phase"], "offline")
        self.assertNotIn("private", str(mirror.status(db)))

    def test_old_copy_taken_during_flight_must_resend_and_busy_beat_is_nonfatal(self):
        db = self.db
        streams = self.install()
        mirror.seed(db, mirror.state(db), streams, 32)
        ticket, keys = mirror.claim(db, 16)
        with closing(sqlite3.connect(":memory:")) as snapshot:
            db.backup(snapshot)
            with self.writer:
                stats.accumulate(self.writer, 2, [("p", NOW + 1, 8)])
            mirror.settle(snapshot, mirror.state(snapshot), ticket)
            self.assertEqual(mirror.state(snapshot)["head"], ticket)
            self.assertEqual(mirror.claim(snapshot, 16)[1], keys)
        with self.writer:
            self.writer.execute("BEGIN IMMEDIATE")
            mirror.beat(db, "offline")
        mirror.beat(db, "offline")
        self.assertEqual(mirror.status(db)["phase"], "offline")

    def test_seed_seeks_to_the_tail_of_each_active_stream(self):
        db = self.db
        with db:
            stats.accumulate(db, 2, [("p", NOW+i*60000, i) for i in range(5000)])
        streams = self.install()
        s = dict(mirror.state(db), cursor_stream=2, cursor_step=60000, cursor_bucket=NOW+4990*60000)
        db.set_progress_handler(lambda: 1, 5000)
        try:
            mirror.seed(db, s, streams, 2)
        finally:
            db.set_progress_handler(None, 0)
        self.assertEqual(mirror.status(db)["pending"], 2)

    def test_scope_excludes_deployment_version_but_checks_project_and_route(self):
        self.install()
        db = self.db
        scope = mirror.state(db)["scope"]
        self.assertEqual(mirror.binding(db, dict(OWNER, release="other"))[0], scope)
        for key in ("schemaVersion", "bindingDigest", "tenantId", "projectId"):
            self.assertNotEqual(mirror.binding(db, dict(OWNER, **{key: "other"}))[0], scope)
        with self.assertRaises(mirror.Review):
            mirror.binding(db, dict(OWNER, instanceId="other"))
        db.execute("UPDATE received_channel SET route='west'")
        self.assertNotEqual(mirror.binding(db, OWNER)[0], scope)
        db.execute("UPDATE received_stream SET mode='other'")
        with self.assertRaises(mirror.Review):
            mirror.binding(db, OWNER)

    @unittest.skipUnless(os.environ.get("HN_TEST_EMPTY_MIRROR") == "1", "requires disposable MySQL 8")
    def test_innodb_interruption_and_reconciliation(self):
        db = self.db
        with db:
            stats.accumulate(db, 2, [(f"p{i}", NOW, i + .1) for i in range(520)])
        mirror.run(db, OWNER, "init", 1)
        with closing(mirror.connect()) as conn:
            streams = mirror.attach(db, OWNER, conn)
            mirror.transfer(db, conn, streams)
            self.assertEqual(mirror.verify(db, conn, streams), 1044)
            with db:
                stats.reclassify(db, 2, [("p", NOW)])
                stats.accumulate(db, 2, [("p", NOW - DAY, 1.5)], replay=True)
            with self.assertRaises(BlockingIOError):
                mirror.verify(db, conn, streams)
            original = conn.commit
            def lost_response():
                # A second SQLite writer must be free to commit while MySQL is in flight.
                with self.writer:
                    stats.accumulate(self.writer, 2, [("p", NOW + 1, 4)])
                original()
                raise ConnectionError("lost acknowledgement")
            with patch.object(conn, "commit", side_effect=lost_response):
                with self.assertRaises(ConnectionError):
                    mirror.transfer(db, conn, streams)
            self.assertTrue(mirror.state(db)["flight"])
        with closing(mirror.connect()) as conn:
            streams = mirror.attach(db, OWNER, conn)
            self.assertEqual(mirror.transfer(db, conn, streams), 4)
            self.assertEqual(mirror.verify(db, conn, streams), 1046)
            with closing(conn.cursor()) as cur:
                cur.execute("SELECT sample_count,replay_count,value_total FROM hn_live_bucket "
                            "WHERE point_id='p' AND step_ms=60000 ORDER BY bucket_at")
                self.assertEqual(cur.fetchall(), [(1, 1, 1.5), (2, 1, 7.0)])
            old = self.enterContext(closing(sqlite3.connect(":memory:")))
            db.backup(old)
            with db:
                stats.prune(db, 2, NOW + 405 * DAY, DAY)
            with patch.object(conn, "commit", side_effect=ConnectionError()):
                with self.assertRaises(ConnectionError):
                    mirror.transfer(db, conn, streams)
            conn.rollback()
            self.assertEqual(mirror.transfer(db, conn, streams), 4)
            self.assertEqual(mirror.verify(db, conn, streams), 0)
            with self.assertRaises(mirror.Review):
                mirror.transfer(old, conn, streams)
            conn.rollback()
        with db:
            stats.accumulate(db, 2, [(f"s{i}", NOW, 2.0) for i in range(520)])
        with closing(mirror.connect()) as conn:
            streams = mirror.attach(db, OWNER, conn)
            mirror.transfer(db, conn, streams)
            with closing(conn.cursor()) as cur:
                cur.execute("UPDATE hn_live_bucket SET value_total=3 WHERE point_id='s0'")
            conn.commit()
            with self.assertRaisesRegex(mirror.Review, "逐行"):
                mirror.verify(db, conn, streams)
        with self.assertRaises(mirror.Review):
            mirror.run(db, dict(OWNER, projectId="other"), "sync", 8)
        self.assertEqual(mirror.status(db)["phase"], "review")
