"""Field replay receipt semantics without network requests or deployed queues."""

from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from gateway.client import GatewayUnavailable
from gateway.model import POINT_IDS
from gateway.outbox import Outbox, RETENTION_MS
from gateway.publisher import Publisher


T = 1_800_000_000_000


def ack(at, *, point="in1.p", reason="written", measured=None):
    item = dict(pointId=point, sentAt=at, time=measured if measured is not None else at, reason=reason)
    counts = dict(written=0, duplicate=0, expired=0, skipped=0)
    counts[reason] = 1
    return dict(ok=True, sentAt=T, accepted=[at], pointReview=dict(
        receivedAt=T + 1, total=1, **counts, details=[] if reason == "skipped" else [item], truncated=False))


class GatewayPointReviewTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "field.db"
        for module in ("gateway.outbox", "gateway.publisher"):
            self.enterContext(patch(module + ".now_ms", return_value=T))
        self.receiver = Mock(url="http://127.0.0.1:1")
        self.receiver.status.return_value = {"lastError": None}
        self.gateway = SimpleNamespace(instance_id="edge", customer_id="site", mode="ingest", latest={},
                                       lock=Lock(), last_received=None, receiver=self.receiver, key=b"test")
        self.open_queue()

    def open_queue(self):
        self.publisher = Publisher(self.gateway, None, 2000, self.path)
        self.publisher.last_delivered = T
        self.queue = self.publisher.outbox
        self.addCleanup(self.queue.close)

    def enqueue(self, at, samples=None):
        self.queue.append(dict(self.queue.identity, scenario=None, sentAt=at,
                               samples={"in1.p": [at, 10]} if samples is None else samples))

    def assert_replay_recovers(self, at):
        self.assertEqual(self.queue.status()["oldestAt"], at)
        self.publisher._sample(None, {"in1.p": [T, 9]})
        self.assertTrue(self.queue.status()["healthy"])  # A new append cleared the transient I/O flag.
        self.assertFalse(self.publisher.status()["outbox"]["healthy"])
        self.assertNotIn("private error", str(self.publisher.status()))
        with patch("gateway.publisher.now_ms", return_value=T + 1):
            frame = self.publisher._sample(None, {"in1.p": [T, 9]})
        self.assertFalse(frame["fieldStatus"]["healthy"])
        self.receiver.post.return_value = ack(at)
        self.publisher._replay()
        self.assertTrue(self.publisher.status()["outbox"]["healthy"])
        self.assertEqual(self.queue.status()["replayed"], 1)

    def test_replay_batch_read_fault_survives_new_samples_until_retry(self):
        at = T - 10
        self.enqueue(at)
        # The expiry check in batch() writes even when nothing has expired.
        self.queue.db.execute("PRAGMA query_only=ON")
        with self.assertRaises(GatewayUnavailable):
            self.publisher._replay()
        self.queue.db.execute("PRAGMA query_only=OFF")
        self.receiver.post.assert_not_called()
        self.assert_replay_recovers(at)

    def test_replay_confirmation_fault_survives_new_samples_until_retry(self):
        at = T - 10
        self.enqueue(at)
        self.receiver.post.return_value = ack(at)
        self.queue.db.execute("""CREATE TRIGGER fail_confirm BEFORE DELETE ON edge_frames
                                 BEGIN SELECT RAISE(ABORT, 'private error'); END""")
        with self.assertRaises(GatewayUnavailable):
            self.publisher._replay()
        self.queue.db.execute("DROP TRIGGER fail_confirm")
        self.assert_replay_recovers(at)

    def test_terminal_gap_survives_success_restart_and_duplicate_confirmation(self):
        at = T - RETENTION_MS + 1
        self.enqueue(at, {"in1.p": [at - 1, 10]})
        self.enqueue(T - 10)
        success = ack(T - 10)
        success["pointReview"]["receivedAt"] = T + 2
        self.receiver.post.side_effect = [ack(at, reason="expired", measured=at - 1), success]
        self.publisher._replay()
        self.assertEqual(self.queue.status()["pending"], 1)
        self.publisher._replay()
        self.queue.confirm([at], replay_at=T, review=ack(at)["pointReview"])
        self.queue.close()
        self.open_queue()
        status = self.publisher.status()["outbox"]
        self.assertEqual((status["pending"], status["expired"], status["replayed"], status["retries"]),
                         (0, 0, 2, 0))
        self.assertTrue(status["healthy"])
        self.assertEqual(status["pointReview"], dict(reviewedFrames=2, unreviewedFrames=0, total=2,
                         written=1, duplicate=0, expired=1, skipped=0, lastReceivedAt=T+2, lastExpiredAt=T+1))
        self.assertEqual(self.queue.db.execute("SELECT count(*) FROM edge_point_review").fetchone()[0], 1)
        for customer, url in (("other", self.receiver.url), ("site", "http://127.0.0.1:2")):
            with self.assertRaises(ValueError):
                Outbox(self.path, "edge", customer, mode="ingest", destination=url)

    def test_partial_expiry_in_flight_cannot_attribute_the_whole_batch_to_one_frame(self):
        at = T - RETENTION_MS + 1
        self.enqueue(at)
        self.enqueue(T - 10)

        def reply_during_sampling(*args):
            self.enqueue(T + 1)
            receipt = ack(at)
            receipt["accepted"].append(T - 10)
            review = receipt["pointReview"]
            review.update(total=2, written=2)
            review["details"].extend(ack(T - 10)["pointReview"]["details"])
            return receipt

        self.receiver.post.side_effect = reply_during_sampling
        self.publisher._replay()
        status = self.queue.status()
        self.assertEqual((status["pending"], status["expired"], status["replayed"]), (1, 1, 1))
        self.assertEqual(status["pointReview"]["unreviewedFrames"], 1)
        self.assertEqual(status["pointReview"]["written"], 0)

    def test_lost_reply_legacy_migration_and_scope_skip_do_not_claim_writes(self):
        for at in range(T - 4, T):
            self.enqueue(at)
        self.queue.confirm([T - 4], replay_at=T)
        self.queue.db.execute("DROP TABLE edge_point_review")
        self.queue.close()
        self.open_queue()
        self.receiver.post.side_effect = [
            GatewayUnavailable(), ack(T - 3, reason="duplicate"),
            dict(ok=True, sentAt=T, accepted=[T-2]), ack(T - 1, reason="skipped")]
        with self.assertRaises(GatewayUnavailable):
            self.publisher._replay()
        self.assertTrue(self.publisher.status()["outbox"]["retrying"])
        self.assertEqual(self.queue.status()["pending"], 3)
        for _ in range(3):
            self.publisher._replay()
        status = self.publisher.status()["outbox"]
        self.assertEqual((status["pending"], status["retries"], status["replayed"]), (0, 1, 4))
        self.assertTrue(status["healthy"])
        self.assertEqual(status["pointReview"], dict(reviewedFrames=2, unreviewedFrames=2, total=2,
                         written=0, duplicate=1, expired=0, skipped=1, lastReceivedAt=T+1, lastExpiredAt=None))
        live = self.publisher._sample(None, {"in1.p": [T, 9]})
        self.assertEqual(set(live["fieldStatus"]), {"pending", "oldestAt", "latestAt", "bytes",
                         "replayed", "expired", "lastReplayAt", "retries", "healthy"})

    def test_invalid_review_keeps_frame_and_rolls_back_failed_confirmation(self):
        at = T - 10
        self.enqueue(at)
        receipt = ack(at)
        review = receipt["pointReview"]
        detail, = review["details"]
        for change in (dict(total=True), dict(expired=1), dict(written=-1), dict(truncated=True),
                       dict(receivedAt=T-1), dict(details=[None]), dict(details=[detail, detail]),
                       *(dict(details=[detail | patch_]) for patch_ in (
                           dict(pointId="out1.i"), dict(time=at+1), dict(reason="expired"),
                           dict(sentAt=at+1), dict(reason=[])))):
            with self.subTest(change=change), self.assertRaises(GatewayUnavailable):
                self.receiver.post.return_value = receipt | {"pointReview": review | change}
                self.publisher._replay()
        self.receiver.post.return_value = receipt
        self.queue.db.execute("""CREATE TRIGGER fail_review BEFORE UPDATE ON edge_point_review
                                 BEGIN SELECT RAISE(ABORT, 'test'); END""")
        with self.assertRaises(GatewayUnavailable):
            self.publisher._replay()
        self.queue.close()
        self.open_queue()
        status = self.queue.status()
        self.assertEqual((status["pending"], status["replayed"], status["pointReview"]["total"]), (1, 0, 0))
        self.queue.db.execute("DROP TRIGGER fail_review")
        self.publisher._replay()
        self.assertEqual(self.queue.status()["pointReview"]["written"], 1)

    def test_bounded_details_limit_does_not_truncate_counts(self):
        at = T - 10
        samples = {p: [at, 1] for p in POINT_IDS}
        self.enqueue(at, samples)
        receipt = ack(at)
        details = [dict(pointId=p, sentAt=at, time=at, reason="written") for p in samples]
        receipt["pointReview"].update(total=len(samples), written=len(samples), truncated=True,
                                      details=details[:21])
        self.receiver.post.return_value = receipt
        with self.assertRaises(GatewayUnavailable):
            self.publisher._replay()
        receipt["pointReview"]["details"] = details[:20]
        self.publisher._replay()
        review = self.queue.status()["pointReview"]
        self.assertEqual(review["written"], len(samples))
        self.assertNotIn("details", review)
