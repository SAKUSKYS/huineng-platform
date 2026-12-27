"""Lossless extrema/weighted means from station receipts, never from a plotted curve."""

from contextlib import closing, redirect_stdout
from datetime import datetime
from io import StringIO
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from gateway.model import POINT_IDS
from history_statistics import accumulate, quality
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

    def quality(self, now, day=None):
        return quality([self.store], frozenset({POINT, "in1.i"}), day, now)

    def intervals(self, now=T+MINUTE, day=None):
        return self.quality(now, day)["channels"][0]["intervals"]

    def test_subminute_clock_ignores_heartbeat_and_counts_true_zero(self):
        for sent, at in ((1000, 100), (2000, 100), (4000, 200), (7000, 200),
                         (34500, 32729), (50000, 32729), (62800, 62728)):
            self.assertTrue(self.store.accept(frame(T+sent, 0, at=T+at)))
        self.assertFalse(self.intervals(T+59000)["byPoint"])
        actual = self.intervals(T+120000)
        pair = [T+200, T+32729]
        self.assertEqual(actual, dict(thresholdMs=30000, incomplete=[],
                                      byPoint={POINT: dict(count=1, latest=[pair], longest=pair)}))
        self.assertEqual(self.quality(T+120000)["channels"][0]["points"][1]["minutes"], "11")
        # A duplicate or a full replay must repair the interval once, with
        # no dependence on the current state of the gateway or a browser.
        for _ in range(2):
            self.assertTrue(self.store.accept_backfill([frame(T+20000, 0, at=T+15000)], T+64000))
            self.assertEqual(self.intervals(T+120000)["byPoint"], {})
            self.assertEqual(self.intervals(T+120000)["incomplete"], [])

    def test_replay_times_before_first_live_and_reclassification_are_unique(self):
        self.assertTrue(self.store.accept(frame(T+49000, 1, at=T+48000)))
        batch = [frame(T+500, 1), frame(T+48300, 1, at=T+48000)]
        self.assertTrue(self.store.accept_backfill(batch, T+62000))
        self.store = ReceivedSamples(self.docs, "meter", "ingest")
        self.assertEqual(self.intervals()["byPoint"][POINT]["latest"], [[T+500, T+48000]])
        self.assertTrue(self.store.accept_backfill([frame(T+23000, 0)], T+63000))
        self.assertEqual(self.intervals()["byPoint"], {})
        self.assertEqual(self.intervals()["incomplete"], [])

    def test_replay_only_minutes_and_overlapping_channel_point_names(self):
        self.store.accept(frame(T+2*MINUTE, None))
        at = [T+100, T+40000, T+61000, T+93000]
        self.assertTrue(self.store.accept_backfill([frame(t, 0) for t in at], T+2*MINUTE+1))
        self.assertEqual(self.intervals(T+2*MINUTE)["byPoint"][POINT]["latest"], [at[2:], at[:2]])
        other = ReceivedSamples(self.docs, "other", "ingest")
        other.accept(frame(T+9000, 0))
        allowed = quality([other], {POINT}, None, T+2*MINUTE)["channels"][0]
        self.assertEqual(allowed["intervals"]["byPoint"], {})
        self.assertNotIn(POINT, str(quality([self.store], {"in1.i"}, None, T+2*MINUTE)))

    def test_receipt_arriving_between_snapshot_and_hour_is_deferred_then_repaired(self):
        self.store.accept(frame(T+1000, 3))
        self.store.accept(frame(T+51000, 4))
        read = self.store.device_clock

        def insert_late(*args):
            self.store.device_clock = read
            self.assertTrue(self.store.accept_backfill([frame(T+24000, 2)], T+55000))
            return read(*args)

        self.store.device_clock = insert_late
        self.assertEqual(self.intervals(), dict(thresholdMs=30000, byPoint={}, incomplete=[POINT]))
        self.assertEqual(self.intervals(), dict(thresholdMs=30000, byPoint={}, incomplete=[]))

    def test_cache_reuses_unaffected_hours_and_respects_scope(self):
        for t in (T+100, T+47000, T+HOUR+50, T+HOUR+45000):
            self.store.accept(dict(sentAt=t, samples={POINT: [t, 0], "in1.i": [t, 1]}, scenario="normal"))
        end = T + 2*HOUR
        pair = [T+47000, T+HOUR+50]
        self.assertEqual(self.intervals(end)["byPoint"][POINT]["longest"], pair)
        self.assertEqual(self.intervals(end)["byPoint"][POINT]["count"], 3)
        self.assertEqual(self.store.device_clock.cache_info().hits, 2)
        self.store.accept_backfill([frame(T+24000, 4)], end+100)
        changed = self.intervals(end)
        self.assertEqual(self.store.device_clock.cache_info().hits, 3)
        self.assertEqual(changed["byPoint"][POINT]["count"], 2)
        self.assertEqual(changed["byPoint"]["in1.i"]["count"], 3)
        scoped = quality([self.store], {POINT}, None, end)
        self.assertNotIn("in1.i", str(scoped))
        self.assertEqual(self.store.device_clock.cache_info().hits, 3)

    def test_intervals_midnight_boundaries_and_retention(self):
        self.store.accept(frame(T-30000, 3))
        self.store.accept(frame(T, 4))
        self.store.accept(frame(T+30000, 5))
        self.store.accept(frame(T+60000, 6))
        previous = self.intervals(T+MINUTE, "2026-07-31")
        self.assertFalse(previous["byPoint"])
        result = self.intervals()["byPoint"][POINT]
        self.assertEqual(result["latest"], [[T, T+30000], [T-30000, T]])
        self.assertEqual(result["longest"], result["latest"][0])
        self.assertEqual(self.intervals(T+2*MINUTE)["byPoint"][POINT]["count"], 3)
        self.assertEqual(self.intervals(T+RETENTION-1, "2026-08-01")["byPoint"][POINT]["count"], 2)
        self.assertIsNone(self.intervals(T+RETENTION, "2026-08-01"))

    def test_limit_recent_pairs_without_losing_peak_or_total(self):
        self.store.accept(frame(T, 0))
        for i in range(13):
            self.store.accept(frame(T+100000+30000*i, i))
        row = self.intervals(T+10*MINUTE)["byPoint"][POINT]
        self.assertEqual((row["count"], len(row["latest"])), (13, 8))
        self.assertEqual(row["longest"], [T, T+100000])
        self.assertEqual(row["latest"][0], [T+430000, T+460000])
        self.assertNotIn(row["longest"], row["latest"])

    def test_partial_records_do_not_create_intervals_from_decimated_chart(self):
        for t in [T+1, T+50000]:
            self.store.accept(frame(t, 1))
        with self.docs.write() as db:
            db.execute("DELETE FROM history_device_receipt")
        self.assertEqual(self.intervals(), dict(thresholdMs=30000, byPoint={}, incomplete=[POINT]))

    def test_upgrade_in_middle_of_hour_uses_only_observed_clocks(self):
        self.store = ReceivedSamples(self.docs, "feed", "simulation")
        self.store.point_scope = frozenset([POINT])
        self.store.accept(frame(T+1000, 1))
        self.store.accept(frame(T+60000, 2))
        # Pre-statistics delivered frames remain in the project database.
        with self.docs.write() as db:
            db.execute("DELETE FROM history_bucket")
        start = T + 30*MINUTE + 2
        for t in (start, start+32000, T+HOUR, T+HOUR+1000):
            self.store.accept(frame(t, 0))
        actual = self.intervals(T+HOUR+MINUTE)
        self.assertEqual(actual["incomplete"], [])
        self.assertEqual(actual["byPoint"][POINT]["latest"],
                         [[start+32000, T+HOUR], [start, start+32000]])
        with self.docs.write() as db:
            db.execute("DELETE FROM received_delivery WHERE sent=?", (start,))
        self.assertEqual(self.intervals(T+HOUR+MINUTE)["incomplete"], [POINT])

    def test_frame_clock_excludes_empty_frames_and_replay_repairs_an_interval(self):
        self.store = ReceivedSamples(self.docs, "upstream", "simulation")
        self.store.point_scope = frozenset([POINT])
        for offset, value in [(500, 0), (20000, None), (47000, 10)]:
            self.assertTrue(self.store.accept(frame(T+offset, value)))
        self.assertEqual(self.intervals()["byPoint"][POINT]["latest"], [[T+500, T+47000]])
        self.assertTrue(self.store.accept_backfill([frame(T+21000, 4)], T+70000))
        self.assertEqual(self.intervals(), dict(thresholdMs=30000, byPoint={}, incomplete=[]))

    def test_no_evidence_does_not_imply_a_lost_day(self):
        def channel():
            return self.quality(T + 4 * MINUTE)["channels"][0]

        self.assertIsNone(channel()["observedFrom"])
        self.assertTrue(all(r["minutes"] == "" for r in channel()["points"]))
        for t in (T-100, T+10):
            self.store.accept(dict(sentAt=t, samples={"out2.p": [t, 0]}, scenario="normal"))
        self.store.accept(frame(T+4*MINUTE, 3))
        # Do not leak the age of an out-of-scope device or count the open minute.
        self.assertIsNone(channel()["observedFrom"])
        self.assertEqual({row["point"] for row in channel()["points"]}, {POINT, "in1.i"})
        self.assertNotIn("out2.p", str(channel()))
        self.assertFalse(next(row for row in channel()["points"] if row["point"] == POINT)["stale"])

    def test_minute_coverage_cross_hour_and_backfill_repair(self):
        start = T + HOUR - MINUTE
        for offset, value in ((5, 0), (10, 2), (3*MINUTE+5, 4), (4*MINUTE+20, 6)):
            self.assertTrue(self.store.accept(frame(start+offset, value)))

        def report():
            result = self.quality(start+4*MINUTE+200)
            self.assertEqual(result["start"], T)
            self.assertEqual(result["end"], start+4*MINUTE)
            channel, = result["channels"]
            self.assertEqual(channel["observedFrom"], start)
            self.assertEqual(channel["gatewayId"], "meter")
            self.assertTrue(channel["connected"])
            missing, row = channel["points"]
            self.assertEqual(missing["minutes"], "0000")
            self.assertTrue(missing["stale"])
            return row

        self.assertEqual(report()["minutes"], "1001")
        batch = [frame(start+100, 0), frame(start+MINUTE, 5), frame(start+MINUTE+100, 0)]
        for attempt in range(2):
            self.assertTrue(self.store.accept_backfill(batch, start+4*MINUTE+90))
            self.assertEqual(report(), dict(point=POINT, count=6, backfillCount=3, minutes="2201", stale=False))
        stale = self.quality(start+5*MINUTE)["channels"][0]
        self.assertFalse(stale["connected"])
        self.assertTrue(stale["points"][1]["stale"])
        self.assertEqual(stale["points"][1]["minutes"], "22011")

    def test_day_boundary_and_whole_day_without_samples(self):
        self.store.accept(frame(T-1, 0))
        self.store.accept(frame(T+DAY, 0))
        report = self.quality(T+DAY+1, "2026-08-01")
        self.assertEqual(report["end"], T+DAY)
        self.assertTrue(all(p["minutes"] == "0"*1440 for p in report["channels"][0]["points"]))
        self.assertEqual(self.quality(T+DAY+1)["channels"][0]["points"][1]["minutes"], "")
        self.assertEqual(self.quality(T+DAY, "2026-07-31")["channels"][0]["points"][1]["minutes"], "1")

    def test_minute_map_matches_direct_samples_for_arbitrary_cutoffs(self):
        positions = {i: "2" if i % 3 else "1" for i in range(19, 1440) if i % 7 != 0}
        with self.docs.write() as db:
            for marker in ("1", "2"):
                accumulate(db, self.store.stream,
                           ((POINT, T + i*MINUTE + 1, 3) for i, code in positions.items() if code == marker),
                           replay=marker == "2")
        for end in (1, 19, 20, 59, 60, 61, 81, 97, 123, 1304, 1439, 1440):
            report = self.quality(T + end*MINUTE, "2026-08-01")
            channel = report["channels"][0]
            row = channel["points"][1]
            expected = "".join(positions.get(i, "0") for i in range(19, end))
            self.assertEqual(row["minutes"], expected)
            self.assertEqual(row["count"], len(expected) - expected.count("0"))
            self.assertEqual(row["backfillCount"], expected.count("2"))
            self.assertEqual(channel["observedFrom"], T+19*MINUTE if expected else None)
