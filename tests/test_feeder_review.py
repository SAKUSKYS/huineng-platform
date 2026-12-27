"""Voltage and switch reports, using only disposable station databases."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import feeder_review
from received_samples import ReceivedSamples
from server import DocumentStore, ROOT


T = 1_800_000_000_000


class FeederReviewTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        self.documents = DocumentStore(folder / "station.db", ROOT / "seed.json")
        self.use("ingest")

    def use(self, mode, gateway="meter", points=("out1.vab", "out1.s")):
        self.gateway = gateway
        self.store = ReceivedSamples(self.documents, gateway, mode)
        self.store.point_scope = frozenset(points)

    def frame(self, offset, voltage, state=1, measured=None, version=None):
        sent = T + offset
        measured = sent if measured is None else T + measured
        samples = {p: [measured, v] for p, v in (("out1.vab", voltage), ("out1.s", state)) if v is not None}
        frame = dict(gatewayId=self.gateway, customerId="park", mode=self.store.mode,
                     sentAt=sent, samples=samples, scenario=None)
        if self.store.mode == "simulation":
            frame["scenario"] = "normal" if samples else "offline"
            if version is not None:
                frame["pointTableVersion"] = version
        return frame

    def send(self, *args, **kwargs):
        self.assertTrue(self.store.accept(self.frame(*args, **kwargs)))

    def report(self, offset, *, days=1, template=False, permitted=None, stores=None):
        if permitted is None:
            permitted = self.store.point_scope
        with self.store.read() as db:
            db.execute("BEGIN")
            result = feeder_review.review(db, stores or [self.store], permitted, {"out1": "动力"},
                                          T + offset, days, template)
            json.dumps(result, allow_nan=False)
            self.assertEqual(db.total_changes, 0)
            return result

    def test_short_loss_and_switch_inside_one_history_bucket(self):
        for mode in ("simulation", "ingest"):
            with self.subTest(mode=mode):
                self.use(mode)
                for i, (voltage, state) in enumerate([(398, 1), (0, 0), (0, 0), (396, 1), (395, 1)]):
                    self.send(i * 2000, voltage, state)
                result = self.report(8000)
                row, = result["devices"]
                self.assertEqual((row["name"], row["source"], row["gatewayId"]), ("动力", mode, "meter"))
                self.assertEqual((row["voltage"], row["switchState"], row["stale"]), (395, 1, False))
                self.assertEqual((row["outages"], row["outageMs"]), (1, 4000))
                self.assertEqual((row["opens"], row["closes"]), (1, 1))
                self.assertEqual((row["observedMs"], row["reliability"]), (8000, 50))
                self.assertAlmostEqual(row["coverage"], 8000 * 100 / feeder_review.DAY)
                self.assertCountEqual([e["kind"] for e in result["events"]], ["outage", "open", "close"])
                outage, = [e for e in result["events"] if e["kind"] == "outage"]
                self.assertEqual((outage["start"], outage["end"]), (T + 2000, T + 6000))
                self.assertFalse(outage["backfill"])
                self.assertFalse(result["truncated"])
                self.assertEqual(self.report(8000, days=7)["devices"][0]["coverage"], row["coverage"] / 7)

    def test_single_zero_repeated_heartbeat_is_not_second_observation(self):
        self.send(0, 399)
        self.send(1000, 0)
        self.send(2000, 0, measured=1000)
        pending = self.report(2000)
        self.assertEqual(pending["events"][0]["durationMs"], 0)
        self.assertIsNone(pending["events"][0]["end"])
        self.send(3000, 395)
        result = self.report(3000)
        event, = result["events"]
        self.assertEqual((event["kind"], event["reason"]), ("uncertain", "boundary"))
        row, = result["devices"]
        self.assertEqual((row["outages"], row["outageMs"], row["observedMs"]), (0, 0, 1000))

    def test_continuous_zero_at_window_boundary_and_open_ended(self):
        self.use("simulation")
        for offset in range(0, 30_000, 2000):
            self.send(offset, 0)
        row, = self.report(29_000)["devices"]
        self.assertIsNone(row["reliability"])
        self.assertEqual(row["coverage"], 0)
        with self.store.read() as db:
            count, = db.execute("SELECT count(*) FROM received_sample WHERE stream=? AND point='out1.vab'",
                                (self.store.stream,)).fetchone()
            self.assertLessEqual(count, 4)
        self.send(30_000, 396)
        event, = self.report(30_000)["events"]
        self.assertEqual((event["kind"], event["reason"]), ("uncertain", "boundary"))
        self.send(32_000, 0)
        self.send(34_000, 0)
        row, = self.report(50_000)["devices"]
        self.assertEqual((row["stale"], row["voltageTime"], row["voltage"]), (True, T + 34_000, 0))
        self.assertEqual(row["outages"], 0)

    def test_offline_and_open_are_not_power_losses(self):
        self.send(0, 398, 1)
        self.send(2000, 398, 0)
        self.send(4000, None, None)
        row, = self.report(4000)["devices"]
        self.assertTrue(row["stale"])
        self.assertEqual((row["voltageTime"], row["switchTime"]), (T + 2000, T + 2000))
        self.send(6000, 398, 1)
        self.send(8000, None, 1)
        result = self.report(8000)
        row, = result["devices"]
        self.assertFalse(row["stale"])
        self.assertIsNone(row["voltage"])
        self.assertEqual((row["outages"], row["opens"], row["closes"]), (0, 1, 0))
        event, = result["events"]
        self.assertEqual(event["kind"], "open")

    def test_gap_or_table_change_breaks_both_series(self):
        for case in ("missing", "timeout", "version"):
            with self.subTest(case=case):
                self.use("simulation", case)
                self.send(0, 398)
                self.send(1000, 0)
                self.send(2000, 0)
                if case == "missing":
                    self.send(3000, None, None)
                end = 12_000 if case == "timeout" else 4000
                self.send(end, 397, 0, version=int(case == "version"))
                result = self.report(end)
                event, = result["events"]
                self.assertEqual((event["kind"], event["reason"]), ("uncertain", "gap"))
                self.assertIsNone(event["end"])
                row, = result["devices"]
                self.assertEqual((row["outages"], row["opens"]), (0, 0))

    def test_both_backfill_formats_recover_without_changing_live_values(self):
        for mode in ("simulation", "ingest"):
            with self.subTest(mode=mode):
                self.use(mode)
                self.send(0, 397, 1)
                self.send(6000, 395, 1)
                self.assertFalse(self.report(6000)["events"])
                batch = [self.frame(2000, 0, 0), self.frame(4000, 0, 0)]
                for _ in range(2):
                    self.assertTrue(self.store.accept_backfill(batch, T + 6500))
                result = self.report(7000)
                self.assertEqual(len(result["events"]), 3)
                self.assertTrue(all(e["backfill"] for e in result["events"]))
                row, = result["devices"]
                self.assertEqual((row["voltage"], row["switchState"], row["backfillCount"]), (395, 1, 4))
                self.assertEqual((row["outages"], row["outageMs"]), (1, 4000))

    def test_template_and_project_read_scope(self):
        self.use("simulation", "hv", ("hv-in.s", "hv-pt.uab", "hv-t1.s", "in1.u"))
        upstream = self.store
        frame = self.frame(0, 400)
        frame["samples"] = {k: [T, v] for k, v in zip(("hv-in.s", "hv-pt.uab", "hv-t1.s", "in1.u"),
                                                     (1, 10.2, 1, 400))}
        self.assertTrue(upstream.accept(frame))
        self.use("ingest")
        self.send(0, 397)
        self.send(1000, 0, 0)
        visible = upstream.point_scope | {"out1.s"}
        stores = [upstream, self.store]
        result = self.report(1000, template=True, stores=stores, permitted=visible)
        by_id = {d["id"]: d for d in result["devices"]}
        self.assertEqual({key: d["parent"] for key, d in by_id.items()},
                         {"hv-in": None, "hv-pt": "hv-in", "hv-t1": "hv-in", "in1": "hv-t1", "out1": "in1"})
        self.assertEqual(by_id["hv-pt"]["unit"], "kV")
        self.assertEqual(by_id["hv-pt"]["gatewayId"], "hv")
        self.assertIsNone(by_id["out1"]["voltagePoint"])
        self.assertIsNone(by_id["out1"]["coverage"])
        self.assertNotIn("out1.vab", json.dumps(result))
        result = self.report(1000, stores=stores, permitted=visible)
        self.assertFalse(any(d["parent"] for d in result["devices"]))
        result = self.report(1000, stores=stores, template=True, permitted={"out1.s"})
        self.assertIsNone(result["devices"][0]["parent"])
        self.assertEqual(self.report(1000, permitted=set())["devices"], [])

    def test_window_only_uses_admitted_observations(self):
        self.send(0, 397)
        self.send(1000, 0, 0)
        self.send(2000, 0, 0)
        self.send(3000, 395)
        report = self.report(feeder_review.DAY + 1000)
        self.assertEqual(report["start"], T + 1000)
        row, = report["devices"]
        self.assertEqual((row["outages"], row["opens"], row["closes"]), (0, 0, 1))
        event, = [e for e in report["events"] if e["kind"] == "uncertain"]
        self.assertEqual(event["reason"], "boundary")
        report = self.report(-100)
        self.assertEqual(report["events"], [])
        self.assertIsNone(report["devices"][0]["voltage"])
        upstream = self.store
        self.use("simulation", "other")
        self.assertEqual(self.report(3000, stores=[self.store, upstream])["devices"], [])

    def test_event_limit_and_dense_series_limit(self):
        with self.documents.write() as db:
            db.executemany("INSERT INTO received_sample VALUES (?, 'out1.s', ?, ?, 1)",
                           ((self.store.stream, T + i, i % 2) for i in range(12_000)))
        report = self.report(12_000, days=7)
        self.assertEqual(len(report["events"]), feeder_review.EVENT_LIMIT)
        self.assertEqual(report["events"][0]["start"], T + 11_999)
        self.assertTrue(report["truncated"])
        self.assertFalse(report["partial"])
        row, = report["devices"]
        self.assertEqual(row["opens"] + row["closes"], 11_999)
        report = self.report(12_000)
        self.assertTrue(report["partial"])
        self.assertTrue(report["truncated"])
        row, = report["devices"]
        self.assertLess(row["opens"] + row["closes"], 11_999)
        self.assertTrue(row["stale"])
        self.assertIsNone(row["switchState"])
        for days in (0, 2, 30, 1.0, True):
            with self.assertRaises(ValueError):
                self.report(12_000, days=days)
