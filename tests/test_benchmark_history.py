"""Regression checks for the isolated gateway/history benchmark."""
import unittest

from gateway.model import POINT_IDS
from scripts.benchmark_history import latency, run


class HistoryLoadTest(unittest.TestCase):
    def test_percentiles_and_limits(self):
        self.assertEqual(latency(list(range(100, 0, -1))),
                         dict(count=100, p50=50, p95=95, p99=99, max=100))
        with self.assertRaises(ValueError):
            latency([])
        for invalid in (dict(seconds=0), dict(minutes=1441), dict(readers=5), dict(interval=1)):
            with self.subTest(options=invalid), self.assertRaises(ValueError):
                run(**invalid)

    def test_online_backup_late_samples_and_catch_up(self):
        result = run(seconds=1, minutes=3, readers=2, interval=100, incremental=True)
        traffic = result["stats"]
        self.assertEqual(traffic["points"], len(POINT_IDS))
        self.assertEqual(traffic["replayFrames"], 6)
        self.assertEqual(traffic["retriedFrames"], 3)
        self.assertEqual(traffic["uniqueSamples"], len(POINT_IDS) * (traffic["liveFrames"] + 6))
        self.assertGreater(result["pushMs"]["count"], 0)
        self.assertGreater(result["queryMs"]["count"], 0)
        self.assertEqual(result["backupMs"]["count"], 3)
        self.assertEqual(result["incremental"]["verifiedVersions"], [1, 3, 1])
        self.assertGreaterEqual(result["incremental"]["revisedBuckets"], 3 * len(POINT_IDS))
