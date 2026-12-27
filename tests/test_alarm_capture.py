"""Exercise capture durability and isolation from mutable history on disposable stores."""
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import alarm_capture as archive
from received_samples import ReceivedSamples
from server import DocumentStore, ROOT


T = 1_800_000_000_000
POINT = "in1.ia"


class CaptureTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        self.docs = DocumentStore(folder / "station.db", ROOT / "seed.json")
        self.reopen()

    def reopen(self):
        self.store = ReceivedSamples(self.docs, "meter", "simulation")
        self.store.point_scope = frozenset({POINT})

    def frame(self, offset, value):
        time = T + offset
        return dict(gatewayId="meter", customerId="park", mode=self.store.mode,
                    scenario="normal" if value is not None else "offline", sentAt=time,
                    samples={POINT: [time, value]} if value is not None else {})

    def send(self, offset, value):
        self.assertTrue(self.store.accept(self.frame(offset, value)))

    def capture(self, shift=0, now=400_000):
        with self.store.read() as db:
            alarm_id, = db.execute("SELECT id FROM simulation_alarm WHERE start=? AND point_id=?",
                                   (T + shift, POINT)).fetchone()
            return archive.read(db, self.store, alarm_id, POINT, T + shift, "A", T + now)

    def test_window_survives_restart_and_trend_expiry(self):
        for at in range(-122_000, 302_001, 2000):
            self.send(at, 207 if at == 0 else 98)
            if at == 12_000:
                self.reopen()
        report = self.capture()
        self.assertFalse(report["truncated"])
        self.assertEqual(report["state"], "closed")
        self.assertEqual([s["time"] - T for s in report["samples"]], list(range(-120_000, 300_001, 2000)))
        self.assertFalse(any(s["breakBefore"] for s in report["samples"]))
        later = 8 * 86_400_000
        self.send(later, 95)
        self.reopen()
        self.assertEqual(report["samples"], self.capture(now=later)["samples"])
        with self.store.read() as db:
            self.assertFalse(db.execute("SELECT 1 FROM received_sample WHERE time<=?", (T + 300_000,)).fetchone())
        expired = archive.RETENTION + 800_000
        self.assertEqual(self.capture(now=expired)["state"], "unavailable")
        self.send(expired, 90)
        with self.store.read() as db:
            for table in ("alarm_capture", "alarm_capture_sample", "alarm_scene_event", "alarm_scene_frame"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)

    def test_replays_before_and_after_trigger_do_not_rewrite_evidence(self):
        for mode in ("simulation", "ingest"):
            with self.subTest(mode=mode):
                self.store = ReceivedSamples(self.docs, "meter", mode)
                self.store.point_scope = frozenset({POINT})
                # Start the second stream on a different clock in the same database.
                shift = 100_000 if mode == "ingest" else 0
                self.send(shift - 9000, 190)
                self.send(shift - 2000, 196)
                self.assertTrue(self.store.accept_backfill([self.frame(shift - 5000, 201)], T + shift))
                self.send(shift, 222)
                self.send(shift + 1000, None)
                self.send(shift + 2000, 196)
                original = self.capture(shift)["samples"]
                self.assertEqual([s["value"] for s in original], [190, 196, 222, 196])
                self.assertEqual([s["breakBefore"] for s in original], [False, False, False, True])
                self.assertTrue(self.store.accept_backfill([self.frame(shift + 1500, 201)], T + shift + 4000))
                self.assertEqual(self.capture(shift)["samples"], original)

    def test_overlapping_windows_share_values_and_keep_distinct_edges(self):
        self.send(-119_000, 101)
        self.send(0, 206)
        self.send(1000, 199)
        self.send(2000, 210)
        self.send(300_000, 88)
        self.send(302_000, 89)
        self.assertEqual([r["value"] for r in self.capture()["samples"]], [101, 206, 199, 210, 88])
        self.assertEqual([r["value"] for r in self.capture(2000)["samples"]], [206, 199, 210, 88, 89])
        with self.store.read() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM alarm_capture_sample").fetchone()[0], 6)
        with patch.object(archive, "LIMIT", 3):
            limited = self.capture(2000)
            self.assertTrue(limited["truncated"])
            self.assertEqual(len(limited["samples"]), 3)
            self.assertIn(T + 2000, [r["time"] for r in limited["samples"]])

    def test_capture_and_delivery_roll_back_together(self):
        self.send(-2000, 195)
        with self.docs.write() as db:
            db.execute("""CREATE TRIGGER reject_capture BEFORE INSERT ON alarm_capture_sample
                          BEGIN SELECT RAISE(ABORT, 'failed write'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.send(0, 210)
        self.assertEqual(self.store.latest_frame()["sentAt"], T - 2000)
        with self.docs.write() as db:
            for table in ("alarm_capture", "simulation_alarm", "alarm_capture_sample"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)
            db.execute("DROP TRIGGER reject_capture")
        self.send(0, 210)
        self.send(0, 210)
        self.assertEqual([s["value"] for s in self.capture()["samples"]], [195, 210])
