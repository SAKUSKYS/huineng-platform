"""Check the station alarm and historical replay paths using a disposable database."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from gateway_receiver import format_snapshot
from received_samples import ReceivedSamples
from server import DocumentStore, ROOT


T = 1_800_000_000_000
POINT = "in1.ia"


def frame(second, amps, *, sampled=None):
    measured = second if sampled is None else sampled
    return dict(gatewayId="meter", customerId="park", mode="ingest", scenario=None,
                sentAt=T + second * 1000, samples={POINT: [T + measured * 1000, amps]})


class AlarmSampleEvidenceTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.docs = DocumentStore(root / "station.db", ROOT / "seed.json")
        self.store = ReceivedSamples(self.docs, "meter", "ingest")

    def assert_live(self, expected, quality):
        current = self.store.latest_frame()
        self.assertEqual(current, expected)
        snapshot = format_snapshot(current["sentAt"], None, current["samples"], T, point_ids=[POINT])
        self.assertEqual(snapshot["points"][0]["quality"], quality)

    def test_threshold_heartbeat_and_recovery(self):
        self.assertTrue(self.store.accept(frame(0, 204)))
        self.assert_live(frame(0, 204), "good")
        self.assertEqual(self.store.alarms(T)["events"], [])
        self.assertTrue(self.store.accept(frame(2, 206)))
        self.assert_live(frame(2, 206), "alarm")
        event, = self.store.alarms(T + 2000)["events"]
        self.assertEqual((event["pointId"], event["start"], event["end"]), (POINT, T + 2000, None))

        # One retransmission of the frame, then a new heartbeat with the old measurement.
        self.assertTrue(self.store.accept(frame(2, 206)))
        self.assertTrue(self.store.accept(frame(3, 206, sampled=2)))
        self.assertEqual(self.store.alarms(T + 3000)["events"], [event])
        self.store = ReceivedSamples(self.docs, "meter", "ingest")
        self.assertTrue(self.store.accept(frame(4, 205)))
        self.assert_live(frame(4, 205), "good")
        self.assertEqual(self.store.alarms(T + 4000)["events"], [dict(event, end=T + 4000)])
        self.assertEqual(self.store.stats()["frames"], 4)
        window = self.store.point_window(T + 4000, lambda point: point == POINT)
        self.assertEqual(window["points"][POINT]["count"], 3)

    def test_replayed_excursion_is_history_only(self):
        for reading in (frame(0, 204), frame(2, 206), frame(4, 205), frame(6, 205)):
            self.assertTrue(self.store.accept(reading))
        before = self.store.alarms(T + 6000)["events"]
        self.assertEqual([(e["start"], e["end"]) for e in before], [(T + 2000, T + 4000)])
        for received in (T + 7000, T + 8000):
            self.assertTrue(self.store.accept_backfill([frame(5, 210)], received))
        self.store = ReceivedSamples(self.docs, "meter", "ingest")
        self.assertEqual(self.store.backfill_stats()["frames"], 1)
        history = self.store.history(POINT, "A", 1, T + 8000)
        self.assertEqual([(s["time"], s["value"], s["receivedAt"])
                          for s in history["samples"] if s.get("backfilled")],
                         [(T + 5000, 210, T + 7000)])
        self.assert_live(frame(6, 205), "good")
        self.assertEqual(self.store.alarms(T + 8000)["events"], before)

    def test_replayed_normal_sample_cannot_clear_a_live_alarm(self):
        self.assertTrue(self.store.accept(frame(0, 206)))
        self.assertTrue(self.store.accept(frame(4, 207)))
        event, = self.store.alarms(T + 4000)["events"]
        self.assertEqual((event["start"], event["end"]), (T, None))
        self.assertTrue(self.store.accept_backfill([frame(2, 204)], T + 5000))
        history = self.store.history(POINT, "A", 1, T + 5000)
        self.assertEqual([(s["time"], s["value"]) for s in history["samples"] if s.get("backfilled")],
                         [(T + 2000, 204)])
        self.assert_live(frame(4, 207), "alarm")
        self.assertEqual(self.store.alarms(T + 5000)["events"], [event])
