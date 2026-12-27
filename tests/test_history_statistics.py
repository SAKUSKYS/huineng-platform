"""Lossless extrema/weighted means from station receipts, never from a plotted curve."""

from contextlib import closing, redirect_stdout
from datetime import datetime
from io import StringIO
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from gateway.model import POINT_IDS
from monitoring import BEIJING, DAY, HOUR, MINUTE
from received_samples import RETENTION, ReceivedSamples
from server import DocumentStore, ROOT
from scripts.storage_report import report


T = int(datetime(2026, 8, 1, tzinfo=BEIJING).timestamp()) * 1000
POINT = "in1.p"


def frame(sent, value, *, at=None):
    samples = {} if value is None else {POINT: [at if at is not None else sent, value]}
    return dict(sentAt=sent, samples=samples, scenario="offline" if value is None else "normal")


class StatisticsTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.docs = DocumentStore(root / "station.db", ROOT / "seed.json")
        self.store = ReceivedSamples(self.docs, "meter", "ingest")

    def read(self, now, days=1, date=None):
        return self.store.history_statistics(POINT, "kW", days, date, now)

    def test_peaks_before_compaction_sparse_mean_and_beijing_boundaries(self):
        for offset, value in ((-1, 2000), (0, 0), (2000, 48), (4000, 6), (6000, -2),
                              (8000, 8), (MINUTE, None), (HOUR, 48)):
            self.assertTrue(self.store.accept(frame(T + offset, value)))
        result = self.read(T + HOUR)
        self.assertEqual(result["start"], T)
        self.assertEqual(len(result["buckets"]), 61)
        first, gap = result["buckets"][:2]
        self.assertEqual((first["min"], first["max"], first["count"], first["avg"]), (-2, 48, 5, 12))
        self.assertEqual(first["maxAt"], T + 2000)
        self.assertEqual(first["minAt"], T + 6000)
        self.assertEqual((gap["count"], gap["avg"], gap["min"], gap["max"]), (0, None, None, None))
        self.assertEqual(result["summary"]["avg"], 18)
        self.assertEqual(result["summary"]["maxAt"], T + 2000)
        self.assertFalse(result["stale"])
        self.assertTrue(self.read(T + HOUR + self.store.stale_ms)["stale"])
        # The short chart has already replaced the peak within the ten-second bucket.
        with self.store.read() as db:
            self.assertIsNone(db.execute("SELECT value FROM received_sample WHERE time=?", (T+2000,)).fetchone())
        old = self.read(T + HOUR, 1, "2026-07-31")
        self.assertEqual((len(old["buckets"]), old["end"], old["summary"]["count"]), (1440, T, 1))
        day = self.read(T + HOUR, 365)["buckets"][-1]
        self.assertEqual((day["time"], day["avg"], day["maxAt"], day["count"]), (T, 18, T+2000, 6))
        by_hour = self.read(T + HOUR, 30)["buckets"][-2:]
        self.assertEqual([r["count"] for r in by_hour], [5, 1])

    def test_device_time_and_offline_reclassification_after_restart_and_compaction(self):
        for offset, at, value in [(10, 1, 10), (3000, 2200, 70), (4100, 4100, 20), (6100, 4100, 20)]:
            self.assertTrue(self.store.accept(frame(T+offset, value, at=T+at)))
        self.store = ReceivedSamples(self.docs, "meter", "ingest")
        repeated = frame(T+3100, 70, at=T+2200)
        self.assertEqual(self.store.review_backfill([repeated], T+6500)["duplicate"], 1)
        self.assertFalse(self.store.accept_backfill([frame(T+2450, 60, at=T+2200)], T+6800))
        replay = [frame(T+2500, 70, at=T+2200), frame(T+2600, 13, at=T+2550)]
        for _ in range(2):
            self.assertTrue(self.store.accept_backfill(replay, T+7000))
        summary = self.read(T+7000)["summary"]
        self.assertEqual((summary["count"], summary["backfillCount"], summary["avg"]), (4, 2, 28.25))
        self.assertEqual((summary["firstAt"], summary["lastAt"]), (T+1, T+4100))
        self.assertEqual(self.read(T+7000, 90)["summary"], summary)
        self.assertEqual(self.store.latest_frame()["sentAt"], T+6100)

    def test_late_live_repetition_of_replayed_reading(self):
        self.store.accept(frame(T+5000, None))
        self.store.accept_backfill([frame(T+4000, 3, at=T+3500)], T+5500)
        self.assertFalse(self.store.accept(frame(T+6000, 4, at=T+3500)))
        self.assertTrue(self.store.accept(frame(T+6500, 3, at=T+3500)))
        summary = self.read(T+6600)["summary"]
        self.assertEqual((summary["count"], summary["backfillCount"]), (1, 1))

    def test_failed_receipt_is_atomic(self):
        self.store.accept(frame(T+1000, 1))
        with self.docs.write() as db:
            db.execute("""CREATE TRIGGER fail_statistics AFTER INSERT ON received_delivery
                          BEGIN SELECT RAISE(ABORT, 'no receipt'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.accept(frame(T+2000, 2))
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.accept_backfill([frame(T, 0)], T+3000)
        self.assertEqual(self.read(T+3000)["summary"]["count"], 1)
        with self.docs.write() as db:
            db.execute("DROP TRIGGER fail_statistics")
        self.assertTrue(self.store.accept_backfill([frame(T, 0)], T+3000))
        self.assertEqual(self.read(T+3000)["summary"]["count"], 2)

    def test_distinct_streams_simulation_scope_replay_and_missing(self):
        self.store.accept(frame(T+5000, 1000))
        self.store = ReceivedSamples(self.docs, "meter", "simulation")
        self.store.point_scope = frozenset([POINT])
        def complete(t, v):
            data = frame(t, v)
            if v is not None:
                data["samples"].update({p: [t, 0] for p in POINT_IDS if p != POINT})
            return data
        self.store.accept(complete(T+5000, 10))
        batch = [complete(T, 10), complete(T+1000, None), complete(T+2000, 4)]
        for _ in range(2):
            self.assertTrue(self.store.accept_backfill(batch, T+6000))
        self.assertTrue(self.store.accept(complete(T+5000, 10)))
        data = self.read(T+7000)
        stats = data["summary"]
        self.assertEqual((data["gatewayId"], data["source"]), ("meter", "simulation"))
        self.assertEqual((stats["count"], stats["backfillCount"], stats["maxAt"], stats["avg"]), (3, 2, T, 8))
        with self.assertRaises(ValueError):
            self.store.history_statistics("out1.p", "", 1, None, T+6000)
        with self.store.read() as db:
            self.assertEqual(db.execute("SELECT distinct point FROM history_bucket").fetchall(), [(POINT,)])
        self.store = ReceivedSamples(self.docs, "other", "simulation")
        self.assertEqual(self.read(T+8000, 7)["summary"]["count"], 0)

    def test_retention_for_short_history_minutes_hours_and_device_receipts(self):
        self.store.accept(frame(T, 15))
        self.store.accept(frame(T+RETENTION+MINUTE, 20))
        self.assertEqual(self.read(T+30*DAY, 1, "2026-08-01")["summary"]["avg"], 15)
        with self.store.read() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM history_device_receipt WHERE minute=?", (T,)).fetchone())
        self.store.accept(frame(T+31*DAY, 25))
        with self.store.read() as db:
            self.assertEqual(db.execute("SELECT step FROM history_bucket WHERE bucket=?", (T,)).fetchall(), [(HOUR,)])
        self.assertEqual(self.read(T+31*DAY, 30, "2026-08-01")["summary"]["min"], 15)
        self.store.accept(frame(T+400*DAY, 50))
        with self.store.read() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM history_bucket WHERE bucket=?", (T,)).fetchone())
        for days, date in [(1, "2026-08-01"), (7, "2026-08-01"), (365, "2027-07-31"),
                           (1, "2026-07-32"), (7, "20260801"), (2, None)]:
            with self.assertRaises(ValueError, msg=str((days, date))):
                self.read(T+400*DAY, days, date)

    def test_online_backup_preserves_buckets_and_replay_provenance(self):
        destination = self.docs.path.with_name("backup.db")
        self.store.accept(frame(T+5000, 20))
        self.store.accept_backfill([frame(T+1000, 4)], T+6000)
        with self.store.read() as db, closing(sqlite3.connect(destination)) as copy:
            db.backup(copy)
            self.assertEqual(copy.execute("PRAGMA quick_check").fetchall(), [("ok",)])
        result = self.read(T+6000)
        self.store.accept(frame(T+7000, 80))
        self.store = ReceivedSamples(DocumentStore(destination, ROOT / "seed.json"), "meter", "ingest")
        self.assertEqual(result, self.read(T+6000))
        self.assertEqual(self.store.review_backfill([frame(T+2000, 4, at=T+1000)], T+7000)["duplicate"], 1)
        output = StringIO()
        with redirect_stdout(output):
            report(destination, True)
        self.assertEqual(output.getvalue().count("有效样本 2 条，其中补传 1 条"), 2)

    def test_upgrade_does_not_recreate_peaks_from_decimated_history(self):
        self.store.accept(frame(T, 80))
        with self.docs.write() as db:
            db.execute("DROP TABLE history_bucket")
            db.execute("DROP TABLE history_device_receipt")
        self.store = ReceivedSamples(self.docs, "meter", "ingest")
        self.assertEqual(self.read(T+1)["summary"]["count"], 0)
        self.store.accept(frame(T+2000, 30))
        self.assertEqual(self.read(T+3000)["summary"]["avg"], 30)
