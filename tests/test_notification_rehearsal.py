"""No live station or provider. Reboot tests spawn only an offline Python interpreter."""

from collections import Counter
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts.notification_rehearsal import LEASE_MS, _Fixture, _LocalSink, _tick, rehearse


ROOT = Path(__file__).resolve().parents[1]


class NotificationRehearsalTests(unittest.TestCase):
    def test_isolated_routing_statuses_and_no_external_messages(self):
        with patch("socket.socket", side_effect=AssertionError("network is forbidden")):
            result = rehearse()
        self.assertEqual(result["mode"], "offline-rehearsal")
        self.assertEqual(result["externalMessages"], 0)
        self.assertEqual(result["stationStatuses"], ["unconnected", "unconnected", "skipped"])
        self.assertEqual({job["id"] for job in result["jobs"]}, {
            "event-1/A/email", "event-1/A/wecom", "event-1/B/email", "event-1/B/sms",
            "event-1/B/dingtalk", "event-2/A/email", "event-2/A/wecom",
        })
        self.assertEqual((result["assigned"], result["testAccepted"], result["permanent"],
                          result["exhausted"], result["retries"], result["replayed"]), (7, 5, 1, 1, 3, 1))
        for secret in ("@example.invalid", "0000000", "demo:anonymous"):
            self.assertNotIn(secret, json.dumps(result))

    def test_retry_schedule_terminal_receipts_and_distinct_keys(self):
        result = rehearse()
        records = result["receipts"]
        self.assertEqual(len({(r["job"], r["attempt"]) for r in records}), len(records))
        self.assertEqual(Counter(r["outcome"] for r in records),
                         {"testAccepted": 5, "temporary": 4, "permanent": 1})
        for job in result["jobs"]:
            receipts = [r for r in records if r["job"] == job["id"]]
            self.assertEqual([r["time"] for r in receipts], [0, 1000, 3000][:job["attempt"]])
            self.assertEqual(job["receipt"], "local-" + str(receipts[-1]["id"]))
            self.assertEqual([r["outcome"] for r in receipts[:-1]], ["temporary"] * (job["attempt"] - 1))
            final = receipts[-1]["outcome"]
            self.assertEqual(job["state"], "exhausted" if final == "temporary" else final)
        self.assertEqual(sum(r["calls"] > 1 for r in records), 1)

    def test_ack_lost_after_sink_commit_real_worker_restart(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            store, sink = _Fixture(root), _LocalSink(root)
            store.seed()
            store.enqueue()
            _tick(store, sink, 0, lose_reply=True)
            while _tick(store, sink, 0):
                pass
            self.assertFalse(_tick(store, sink, LEASE_MS - 1))
            code = """
from pathlib import Path
import sys
from scripts.notification_rehearsal import _Fixture, _LocalSink, _tick, LEASE_MS
root = Path(sys.argv[1])
store = _Fixture(root)
store.enqueue()
print(_tick(store, _LocalSink(root), LEASE_MS))
"""
            run = subprocess.run([sys.executable, "-B", "-X", "utf8", "-c", code, directory],
                                 cwd=ROOT, capture_output=True, text=True, check=True, timeout=20)
            self.assertEqual(run.stdout.strip(), "True")
            with store.write() as db:
                row = db.execute("SELECT state,attempt,receipt FROM trial_job WHERE id='event-1/A/email'").fetchone()
                self.assertEqual(tuple(row), ("testAccepted", 1, "local-1"))
                self.assertEqual(db.execute("SELECT count(*) FROM trial_job").fetchone()[0], 7)
            self.assertEqual(sink.record("event-1/A/email", 2, 1000), (1, "testAccepted"))
            self.assertFalse(_tick(store, sink, LEASE_MS))

    def test_cli_json_is_deterministic_and_has_no_live_path_argument(self):
        cmd = [sys.executable, "-B", "-X", "utf8", "scripts/notification_rehearsal.py"]
        first = subprocess.run(cmd + ["--json"], cwd=ROOT, capture_output=True, check=True, timeout=20)
        self.assertEqual(json.loads(first.stdout), rehearse())
        bad = subprocess.run(cmd + ["--db", "existing.db"], cwd=ROOT, capture_output=True, timeout=20)
        self.assertEqual(bad.returncode, 2)


if __name__ == "__main__":
    unittest.main()
