"""Independent device, queue and receiver age limits, using only disposable loopback services."""

from contextlib import contextmanager
from pathlib import Path
from secrets import token_hex
from socketserver import BaseServer
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from gateway.protocol import encode
from gateway.server import GatewayServer
from gateway.transport import Receiver
from server import Handler, HuinengServer
from service_health import local_response


T = 1_800_000_000_000
WEEK = 604_800_000


@contextmanager
def http_only(server):
    # Serve real requests without autonomous sampling or watchdog threads.
    with server:
        worker = Thread(target=BaseServer.serve_forever, args=(server, .01))
        worker.start()
        try:
            yield server
        finally:
            BaseServer.shutdown(server)
            worker.join()


class FieldSampleAgeTests(unittest.TestCase):
    def setUp(self):
        self.now = T
        for module in ("gateway.server", "gateway.outbox", "gateway.publisher",
                       "gateway_receiver", "received_samples"):
            self.enterContext(patch(module + ".now_ms", new=lambda: self.now))
        self.enterContext(patch.object(Handler, "log_request"))
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.secret, self.token = token_hex(24), token_hex(24)
        self.site = self.enterContext(http_only(HuinengServer(
            0, self.root / "station.db", instance_id="park",
            gateway=dict(id="edge", mode="ingest", port=1, secret=self.secret,
                         push=True, intervalMs=2000))))

    def gateway(self):
        return GatewayServer(0, instance_id="edge", customer_id="park", secret=self.secret,
                             mode="ingest", ingest_token=self.token, outbox_path=self.root / "edge.db",
                             receiver=Receiver(f"http://127.0.0.1:{self.site.server_port}"))

    def upload(self, app, measured, expected=200):
        data = dict(customerId="park", timestamp=measured, values={"in1.p": 12.5})
        with local_response(app.server_port, "POST", "/api/ingest", 4, body=encode(data),
                            headers={"Content-Type": "application/json",
                                     "Authorization": "Bearer " + self.token}) as response:
            self.assertEqual(response.status, expected, response.read())

    def test_first_upload_age(self):
        with http_only(self.gateway()) as app:
            for age in (-1, 30_000, 30_001, 7_200_000):
                with self.subTest(age_ms=age):
                    self.upload(app, T - age, 400)
                    self.assertEqual(app.publisher.outbox.status()["pending"], 0)
                    self.assertFalse(app.latest)
            self.upload(app, T - 29_999)
            self.assertEqual(app.publisher.outbox.status()["pending"], 1)
            self.assertEqual(app.latest["in1.p"], (T - 29_999, 12.5))

    def recover(self, elapsed, lag=0):
        with http_only(self.gateway()) as app:
            app.publisher.set_link_paused(True)
            self.upload(app, T - lag)
            self.assertEqual(app.publisher.outbox.status()["pending"], 1)
            self.assertIsNone(self.site.monitoring.latest_frame())
        self.now += elapsed
        with self.gateway() as restarted:
            publisher = restarted.publisher
            publisher.set_link_paused(False)
            publisher.send(None)  # First live heartbeat after restart.
            publisher._replay()
            stats = publisher.outbox.status()
            self.assertEqual(stats["pending"], 0)
            self.assertEqual(self.site.monitoring.latest_frame()["samples"], {})
            with self.site.monitoring.read() as db:
                rows = db.execute("SELECT time, value, received_at FROM received_ingest_replay "
                                  "WHERE point='in1.p'").fetchall()
            return stats["expired"], stats["replayed"], [tuple(row) for row in rows]

    def test_frame_one_millisecond_before_expiry(self):
        self.assertEqual(self.recover(WEEK - 1), (0, 1, [(T, 12.5, T + WEEK - 1)]))
        backfill = self.site.edge_collection("status", local=True)["backfill"]
        self.assertEqual(backfill["pointReview"]["written"], 1)
        self.assertNotIn("lastGapReview", backfill)

    def test_frame_at_expiry(self):
        self.assertEqual(self.recover(WEEK), (1, 0, []))
        self.assertNotIn("pointReview", self.site.edge_collection("status", local=True)["backfill"])

    def test_acknowledged_frame_can_contain_expired_reading(self):
        # One millisecond elapsed between measurement and durable capture.
        self.assertEqual(self.recover(WEEK - 1, lag=1), (0, 1, []))
        backfill = self.site.edge_collection("status", local=True)["backfill"]
        self.assertEqual(backfill["pointReview"], backfill["lastGapReview"])
        self.assertEqual(backfill["pointReview"], dict(
            receivedAt=self.now, total=1, written=0, duplicate=0, expired=1, skipped=0, truncated=False,
            details=[dict(pointId="in1.p", time=T - 1, sentAt=T, reason="expired")]))
