"""Meter statistics on an isolated, read-only station snapshot."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import circuit_diagnostics
from received_samples import ReceivedSamples
from server import DocumentStore, ROOT


T = 1_800_000_000_000


class DiagnosticTests(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        docs = DocumentStore(folder / "station.db", ROOT / "seed.json")
        self.store = ReceivedSamples(docs, "meter", "ingest")
        self.store.point_scope = frozenset(("in1.s", "in1.kva", "in1.u", "in1.temp"))

    @staticmethod
    def frame(t, state, load=80, voltage=395, temp=36):
        at = T + t
        values = {"in1.s": state, "in1.kva": load, "in1.u": voltage, "in1.temp": temp}
        return dict(gatewayId="meter", customerId="park", mode="ingest", sentAt=at, scenario=None,
                    samples={k: [at, v] for k, v in values.items() if v is not None})

    def send(self, *args):
        self.assertTrue(self.store.accept(self.frame(*args)))

    def report(self, t=6000, permitted=None, device="in1", days=1):
        with self.store.read() as db:
            db.execute("BEGIN")
            data = circuit_diagnostics.review(db, [self.store],
                    self.store.point_scope if permitted is None else permitted, {},
                    T+t, days, False, device)
            self.assertEqual(db.total_changes, 0)
            json.dumps(data, allow_nan=False)
            return data

    def test_weighted_values_and_switch_cycles(self):
        # Exercise actual stored bucket boundaries with unequal time steps.
        self.send(-2000, 0, 30, 395, -5)
        self.send(0, 1, 50)
        self.send(3000, 0, 0)
        self.send(4000, 1, 100)
        self.send(6000, 0, 70)
        result = self.report()
        self.assertFalse(result["template"])
        self.assertEqual(result["transformerPoint"], "in1.kva")
        self.assertEqual(result["switching"]["cycles"], 2)
        self.assertEqual(result["switching"]["closes"], 2)
        self.assertEqual(result["switching"]["opens"], 2)
        metrics = {m["point"]: m for m in result["metrics"]}
        self.assertEqual(metrics["in1.temp"]["minimum"], -5)
        load = metrics["in1.kva"]
        # Input history is decimated. Count the persisted values only.
        with self.store.read() as db:
            pairs = db.execute("""SELECT time,value FROM received_sample WHERE stream=? AND
                               point='in1.kva' ORDER BY time""", (self.store.stream,)).fetchall()
        self.assertEqual(load["samples"], len(pairs))
        self.assertEqual(load["observedMs"], 8000)
        squared = sum(left[1]**2*(right[0]-left[0]) for left, right in zip(pairs, pairs[1:]))
        self.assertAlmostEqual(load["rms"], (squared / 8000)**0.5)
        self.assertEqual(load["current"], 70)

    def test_replay_restores_loaded_segments_but_never_becomes_current(self):
        self.send(0, 0, 30)
        self.send(6000, 0, 55)
        batch = [self.frame(1000, 1, 40), self.frame(4000, 0, 0)]
        self.assertTrue(self.store.accept_backfill(batch, T+7000))
        result = self.report(7000)
        self.assertEqual(result["switching"]["cycles"], 1)
        metric, = [m for m in result["metrics"] if m["point"] == "in1.kva"]
        self.assertEqual((metric["loadedMs"], metric["backfillCount"]), (4000, 2))
        self.assertEqual((metric["current"], metric["sampleAt"]), (55, T+6000))
        self.assertAlmostEqual(metric["mean"], 25)
        self.assertAlmostEqual(metric["rms"], 950**0.5)
        self.assertAlmostEqual(metric["loadedRms"], 1425**0.5)
        self.assertEqual((metric["maximum"], metric["peakAt"]), (55, T+6000))
        result = self.report(14_000)
        self.assertTrue(result["stale"])
        self.assertTrue(all(m["stale"] for m in result["metrics"]))

    def test_no_cycles_or_averages_across_gap(self):
        self.send(0, 0)
        self.send(2000, 1)
        self.send(4000, None, None, None, None)
        self.send(6000, 0)
        data = self.report()
        self.assertEqual(data["switching"]["cycles"], 0)
        self.assertEqual(data["switching"]["opens"], 0)
        self.assertEqual(data["switching"]["closes"], 1)
        self.assertEqual(data["switching"]["observedMs"], 2000)
        self.assertTrue(all(m["observedMs"] == 2000 for m in data["metrics"]))

    def test_access_scope_empty_and_single_sample(self):
        empty = self.report()
        self.assertTrue(empty["stale"])
        self.assertIsNone(empty["metrics"][0]["mean"])
        self.send(0, 1, 0)
        result = self.report(permitted={"in1.u"})
        self.assertIsNone(result["switching"])
        self.assertIsNone(result["transformerPoint"])
        self.assertEqual([m["point"] for m in result["metrics"]], ["in1.u"])
        self.assertIsNone(result["metrics"][0]["mean"])
        for params in ({"device": "out1"}, {"device":"../../"}, {"permitted":{"in1.temp"}}):
            with self.assertRaises(KeyError):
                self.report(**params)
        with self.assertRaises(ValueError):
            self.report(days=30)
