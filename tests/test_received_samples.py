"""Disposable station databases, without listeners or a sampling process."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from gateway.model import DEVICE_NAMES, POINT_IDS
from gateway.protocol import FRESH_MS
from inspections import InspectionStore
from monitoring import HOUR, MonitoringStore, ensure_alarm_schema
from operations import OperationsError, OperationsStore
from received_samples import ENERGY_BUCKET, RETENTION, ReceivedSamples
from server import DocumentStore, ROOT


T = 500_000 * HOUR
POINT = "out1.i"


def batch(sent, value, *, gateway="meter", ingest=False, measured=None):
    return {"gatewayId": gateway, "customerId": "park", "mode": "ingest" if ingest else "simulation",
            "scenario": None if ingest else ("offline" if value is None else "normal"),
            "sentAt": sent, "samples": {} if value is None else {POINT: [measured or sent, value]}}


class ReceivedSamplesTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.docs = DocumentStore(root / "station.db", ROOT / "seed.json")
        self.store = ReceivedSamples(self.docs, "meter", "simulation")

    def history(self, at, store=None, **kwargs):
        result = (store or self.store).history(POINT, "A", 1, at, **kwargs)
        times = [s["time"] for s in result["samples"]]
        self.assertEqual(times, sorted(set(times)))
        self.assertEqual([times[0], times[-1]], [at - HOUR, at])
        self.assertEqual(result["transport"], "push")
        if kwargs:
            self.assertEqual(result["stepMs"], kwargs["resolution"])
        return {s["time"]: s["value"] for s in result["samples"]}

    def test_no_seed_no_downgrade_or_invented_readings(self):
        self.store.check_timeout(T)
        self.assertIsNone(self.store.latest_frame())
        self.assertEqual(self.store.stats(), {"frames": 0, "firstSampleAt": None, "lastReceivedAt": None})
        self.assertEqual(self.store.alarms(T)["events"], [])
        self.assertEqual(set(self.history(T).values()), {None})
        sample = Mock(side_effect=AssertionError("cannot sample"))
        with self.assertRaisesRegex(ValueError, "启动器"):
            MonitoringStore(self.docs, T, sample, DEVICE_NAMES)
        sample.assert_not_called()
        with self.docs.write() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM sqlite_master WHERE name='simulation_scenario'").fetchone())

    def test_concurrent_retries_no_refresh_and_atomic_rollback(self):
        frame = batch(T, 151)
        with patch("received_samples.now_ms", return_value=T + 1), ThreadPoolExecutor(4) as executor:
            self.assertTrue(all(executor.map(self.store.accept, [frame] * 6)))
        self.assertFalse(self.store.accept(batch(T - 1, 100)))
        self.assertFalse(self.store.accept(batch(T, 100)))
        self.assertTrue(self.store.accept(frame))
        self.assertEqual(self.store.stats(), {"frames": 1, "firstSampleAt": T, "lastReceivedAt": T + 1})
        with self.docs.write() as db:
            db.execute("""CREATE TRIGGER test_interrupt BEFORE INSERT ON received_frame
                          BEGIN SELECT RAISE(ABORT, 'test'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.accept(batch(T + 1, 1))
        self.assertIsNone(self.store.alarms(T + 2)["events"][0]["end"])
        with closing(sqlite3.connect(self.docs.path)) as db:
            self.assertEqual(self.store.latest_frame(db), frame)
            self.assertEqual(self.store.stats(db)["frames"], 1)
        self.assertNotIn(1, self.history(T + 2).values())

    def test_alarm_lifecycle_without_browser_and_with_restart(self):
        self.store.accept(batch(T, 150))
        self.store.accept(batch(T + 1000, 151))
        self.store.check_timeout(T + 8999)
        self.assertEqual(len(self.store.alarms(T + 8999)["events"]), 1)
        self.store.check_timeout(T + 9000)
        self.store.check_timeout(T + 9100)
        again = ReceivedSamples(self.docs, "meter", "simulation")
        events = again.alarms(T + 9100)["events"]
        self.assertEqual([(e["pointId"], e["start"], e["end"]) for e in events],
                         [(None, T + 9000, None), (POINT, T, None)])
        again.accept(batch(T + 10_000, None))
        again.accept(batch(T + 11_000, 140))
        self.assertEqual([e["end"] for e in again.alarms(T + 11_000)["events"]], [T + 11_000] * 2)
        # A missed watchdog tick must not erase an actual outage on reconnect.
        again.accept(batch(T + 22_000, 0))
        latest = again.alarms(T + 22_000)["events"][0]
        self.assertEqual((latest["start"], latest["end"]), (T + 19_000, T + 22_000))
        rows = self.history(T + 23_000, resolution=300_000)
        self.assertIsNone(rows[T + 19_000])
        self.assertEqual(rows[T + 22_000], 0)
        self.assertIsNone(rows[T + 23_000])

    def test_sparse_history_zero_and_explicit_disconnect_in_same_bucket(self):
        for offset, value in [(123, 0), (234, None), (321, 12), (32_123, 35)]:
            self.store.accept(batch(T + offset, value))
        rows = self.history(T + 33_000)
        self.assertEqual({t: value for t, value in rows.items() if value is not None},
                         {T + 123: 0, T + 321: 12, T + 32_123: 35})
        for offset in (234, 8321, 10_000, 20_000):
            self.assertIsNone(rows[T + offset])
        events = self.store.alarms(T + 33_000)["events"]
        self.assertEqual([(e["start"], e["end"]) for e in events],
                         [(T + 8321, T + 32_123), (T + 234, T + 321)])

    def test_ingest_repeated_points_expire_even_with_new_heartbeats(self):
        store = ReceivedSamples(self.docs, "meter", "ingest")
        for offset in range(0, FRESH_MS, 2000):
            self.assertTrue(store.accept(batch(T + offset, 160, ingest=True, measured=T)))
        self.assertFalse(store.accept(batch(T + 29_000, 130, ingest=True, measured=T)))
        store.check_timeout(T + FRESH_MS)
        self.assertEqual(store.alarms(T + FRESH_MS)["events"][0]["start"], T + FRESH_MS)
        rows = self.history(T + FRESH_MS, store)
        self.assertEqual([(t, v) for t, v in rows.items() if v is not None], [(T, 160)])
        self.assertTrue(store.accept(batch(T + FRESH_MS + 2, 10, ingest=True)))
        self.assertTrue(all(e["end"] == T + FRESH_MS + 2 for e in store.alarms(T + FRESH_MS + 2)["events"]))
        self.assertEqual(self.store.alarms(T + FRESH_MS)["events"], [])

    def test_legacy_and_other_gateway_alarms_cannot_be_addressed(self):
        with self.docs.write() as db:
            ensure_alarm_schema(db)
            db.execute("""INSERT INTO simulation_alarm(point_id,device,message,level,start)
                          VALUES (?, 'demo', 'demo', 1, ?)""", (POINT, T - 1))
        InspectionStore(self.docs, DEVICE_NAMES.values())
        other = ReceivedSamples(self.docs, "other", "simulation")
        other.accept(batch(T, 150, gateway="other"))
        self.store.accept(batch(T, 160))
        ops = OperationsStore(self.docs, DEVICE_NAMES.values(), alarm_source=self.store)
        events = self.store.alarms(T)["events"]
        self.assertEqual(len(events), 1)
        event = events[0]["id"]
        self.assertTrue(self.store.owns_alarm(event))
        for forbidden in ("simulation-1", other.alarms(T)["events"][0]["id"]):
            with self.assertRaises(OperationsError):
                ops.alarm(forbidden)
            with self.assertRaises(OperationsError):
                ops.record_alarm("acknowledge", {"id": forbidden}, T)
            with self.assertRaises(OperationsError):
                ops.create_order({"alarmId": forbidden, "title": "告警", "description": "排查"}, T)
        ops.record_alarm("acknowledge", {"id": event}, T)
        order, _ = ops.create_order({"alarmId": event, "title": "告警", "description": "排查"}, T)
        self.store.accept(batch(T + 1, 50))
        item = ops.summaries(self.store.alarms(T + 1))["events"][0]
        self.assertEqual((item["end"], item["acknowledgedAt"], item["workOrderId"]), (T + 1, T, order["id"]))
        self.assertIsNone(other.alarms(T + 1)["events"][0]["end"])
        legacy = OperationsStore(self.docs, DEVICE_NAMES.values())
        self.assertIsNone(legacy.alarm("simulation-1")["end"])
        with self.assertRaises(OperationsError):
            legacy.alarm(event)

    def test_compaction_and_retention(self):
        for offset in range(100):
            self.store.accept(batch(T + offset, offset))
        self.assertEqual(self.store.stats()["frames"], 100)
        with self.docs.write() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM received_sample").fetchone()[0], 2)
        self.store.accept(batch(T + RETENTION + 99, 72))
        self.assertEqual(self.store.stats()["frames"], 2)
        self.assertEqual(self.store.stats()["firstSampleAt"], T + 99)
        with self.docs.write() as db:
            self.assertEqual(db.execute("SELECT min(time) FROM received_sample").fetchone()[0], T + 99)

    def test_dense_frame_history_survives_restart_rollover_edges_and_outages(self):
        def push(offset, switch=1, current=25):
            sent = T + offset
            frame = batch(sent, current)
            frame["samples"] = {p: [sent, 0] for p in POINT_IDS}
            frame["samples"][POINT][1] = current
            frame["samples"]["pv1.s"][1] = switch
            frame["samples"]["ess1.soc"][1] = offset / 1000
            self.assertTrue(self.store.accept(frame))

        def readings(point, at, hours=1):
            rows = self.store.history(point, "", hours, T + at)["samples"]
            return {s["time"] - T: s["value"] for s in rows if s["time"] >= T}

        for offset in (0, 2000, 4000):
            push(offset)
        with self.store.read() as db:
            # No rewrite for ordinary frames within one ten-second bucket.
            self.assertEqual(db.execute("SELECT count(*), max(time) FROM received_sample").fetchone(),
                             (len(POINT_IDS), T))
        self.store = ReceivedSamples(self.docs, "meter", "simulation")
        self.assertEqual(readings("ess1.soc", 4000), {0: 0, 4000: 4})
        self.assertEqual(self.store.history("ess1.soc", "%", 1, T + 4000, include_recent=True)["recent"],
                         [dict(time=T + offset, value=offset / 1000) for offset in (0, 2000, 4000)])
        self.assertNotIn(4000, readings("ess1.soc", 3999))
        push(6000, 0, 150)
        push(8000, 1, 25)
        push(10000)
        push(12000)
        self.assertEqual(readings("ess1.soc", 12000), {0: 0, 8000: 8, 12000: 12})
        self.assertEqual(readings("pv1.s", 12000, 168), {0: 1, 4000: 1, 6000: 0, 8000: 1, 12000: 1})
        self.assertEqual(readings(POINT, 12000)[6000], 150)
        self.store.check_timeout(T + 20000)
        self.assertIsNone(readings("ess1.soc", 20000)[20000])
        push(23000)
        push(25000)
        self.store.accept(batch(T + 26000, None))
        push(27000)
        rows = readings("ess1.soc", 27000, 168)
        self.assertEqual(rows, {0: 0, 12000: 12, 20000: None, 23000: 23, 25000: 25, 26000: None, 27000: 27})

    def test_recent_window_uses_original_times_and_expires_ingest_heartbeats(self):
        store = ReceivedSamples(self.docs, "meter", "ingest")
        for offset in range(0, 30000, 2000):
            frame = batch(T + offset, 0, ingest=True, measured=T - 10)
            store.accept(frame)
        store.accept(batch(T + 30000, None, ingest=True))
        store.accept(batch(T + 32000, 41, ingest=True, measured=T + 31000))
        result = store.history(POINT, "A", 1, T + 40000, include_recent=True)
        self.assertEqual(result["recent"], [
            dict(time=T - 10, value=0), dict(time=T + 29990, value=None), dict(time=T + 30000, value=None),
            dict(time=T + 31000, value=41), dict(time=T + 40000, value=None),
        ])
        self.assertEqual(self.store.history(POINT, "A", 1, T + 40000, include_recent=True)["recent"], [])

    def test_recent_window_bounded_and_upgrade_keeps_only_committed_frame(self):
        with patch("received_samples.MAX_RECENT_FRAMES", 3):
            for offset in range(6):
                self.store.accept(batch(T + offset, offset))
        def recent(at):
            return self.store.history(POINT, "A", 1, at, include_recent=True)["recent"]
        self.assertEqual(recent(T + 5), [dict(time=T + offset, value=offset) for offset in (3, 4, 5)])
        with self.docs.write() as db:
            db.execute("DROP TABLE received_recent")
        self.store = ReceivedSamples(self.docs, "meter", "simulation")
        self.assertEqual(recent(T + 5), [dict(time=T + 5, value=5)])
        self.store.accept(batch(T + 300006, 7))
        self.assertEqual(recent(T + 300006), [dict(time=T + 300006, value=7)])
        with self.store.read() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM received_recent").fetchone()[0], 1)

    def test_energy_marks_short_outage_inside_a_bucket_and_after_restart(self):
        energy = dict(solarKw=0, loadKw=4, batteryKw=-1, gridKw=5, soc=70)
        at = T + ENERGY_BUCKET - 4000
        for offset, value in [(0, 90), (500, 92), (1000, None), (2000, 90)]:
            frame = batch(at + offset, value)
            self.store.accept(frame if value is None else frame | {"energy": energy})
        self.assertEqual(self.store.energy_history(1, at + 2000), [
            dict(energy, timestamp=at), dict(energy, timestamp=at + 500),
            dict(energy, timestamp=at + 2000, gapBefore=True)])
        # Both outage edges survive replacement of the live endpoint.
        self.store.accept(batch(at + 4000, 90) | {"energy": energy})
        self.store.accept(batch(at + 5000, 150) | {"energy": energy})
        other = ReceivedSamples(self.docs, "other", "simulation")
        other.accept(batch(at + 4200, None, gateway="other"))
        other.accept(batch(at + 4500, 90, gateway="other"))
        again = ReceivedSamples(self.docs, "meter", "simulation")
        self.assertEqual(again.energy_history(1, at + 5000), [
            dict(energy, timestamp=at), dict(energy, timestamp=at + 500),
            dict(energy, timestamp=at + 2000, gapBefore=True), dict(energy, timestamp=at + 4000),
            dict(energy, timestamp=at + 5000)])
        self.assertEqual(again.energy_history(1, at + HOUR + 1000), [
            dict(energy, timestamp=at + 2000), dict(energy, timestamp=at + 4000), dict(energy, timestamp=at + 5000)])
        self.assertEqual(again.latest_frame()["energy"], energy)

    def test_energy_timeout_edges_survive_watchdog_and_new_live_frames(self):
        energy = dict(solarKw=0, loadKw=4, batteryKw=-1, gridKw=5, soc=70)
        for offset in (0, 500, 1000, 10_000, 11_000, 12_000):
            if offset == 10_000:
                self.store.check_timeout(T + 9100)
            self.store.accept(batch(T + offset, 90) | {"energy": dict(energy, loadKw=offset)})
        rows = self.store.energy_history(1, T + 12_000)
        self.assertEqual([(s["timestamp"] - T, s["loadKw"], s.get("gapBefore")) for s in rows],
                         [(0, 0, None), (1000, 1000, None), (10_000, 10_000, True), (12_000, 12_000, None)])

    def test_energy_bucket_migration_preserves_streams_and_existing_outages(self):
        energy = dict(solarKw=0, loadKw=4, batteryKw=-1, gridKw=5, soc=70)
        other = ReceivedSamples(self.docs, "other", "simulation")
        self.store.accept(batch(T + 1500, None))
        self.store.accept(batch(T + 2000, 25))
        with self.docs.write() as db:
            db.execute("DROP TABLE received_energy")
            db.execute("""CREATE TABLE received_energy (
                stream INTEGER NOT NULL, bucket INTEGER NOT NULL, time INTEGER NOT NULL, energy TEXT NOT NULL,
                PRIMARY KEY (stream, bucket)) WITHOUT ROWID""")
            for stream, at in [(self.store.stream, T), (self.store.stream, T + ENERGY_BUCKET), (other.stream, T + 3000)]:
                db.execute("INSERT INTO received_energy VALUES (?, ?, ?, ?)",
                           (stream, at // ENERGY_BUCKET, at, json.dumps(energy)))
        for _ in range(2):
            migrated = ReceivedSamples(self.docs, "meter", "simulation")
            self.assertEqual(migrated.energy_history(1, T + HOUR),
                             [dict(energy, timestamp=T), dict(energy, timestamp=T + ENERGY_BUCKET, gapBefore=True)])
            self.assertEqual(other.energy_history(1, T + HOUR), [dict(energy, timestamp=T + 3000)])

    def test_energy_keeps_first_real_time_and_live_frame_without_backfill(self):
        self.assertEqual(self.store.energy_history(168, T), [])
        self.store.accept(batch(T, 0))
        for offset in (120, 121, 2 * ENERGY_BUCKET + 300, 2 * ENERGY_BUCKET + 400):
            energy = dict(solarKw=0, loadKw=4, batteryKw=-1, gridKw=5, soc=70)
            self.store.accept(batch(T + offset, 0) | {"energy": energy})
        rows = self.store.energy_history(1, T + HOUR)
        self.assertEqual([s["timestamp"] - T for s in rows], [120, 121, 2 * ENERGY_BUCKET + 300, 2 * ENERGY_BUCKET + 400])
        self.assertEqual([s.get("gapBefore") for s in rows], [None, None, True, None])
        self.assertTrue(all(s["batteryKw"] == -1 and s["solarKw"] == 0 for s in rows))
        self.assertEqual(self.store.latest_frame()["energy"], energy)
        self.store.accept(batch(T + RETENTION + HOUR, None))
        self.assertEqual(self.store.energy_history(168, T + RETENTION + HOUR), [])
        with self.docs.write() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM received_energy").fetchone()[0], 0)
