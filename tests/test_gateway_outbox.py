"""Disposable simulator databases and authenticated loopback controls."""

from contextlib import closing
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
import unittest
from unittest.mock import patch

from gateway.client import GatewayClient, GatewayUnavailable, signed_post
from gateway.outbox import MAX_BYTES, MAX_FRAMES, RETENTION_MS
from gateway.protocol import decode, encode, now_ms
from gateway.server import GatewayServer
from service_health import local_response


LIVE = "/internal/telemetry"
REPLAY = "/internal/telemetry-backfill"
LINK = "/internal/edge-link"


class OutboxTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "field" / "meter.sqlite"
        self.secret = token_hex(32)
        self.options = dict(instance_id="meter", customer_id="park", secret=self.secret, interval_ms=35,
                            customer_port=1, outbox_path=self.path)
        self.calls = []

    def gateway(self, **changes):
        return GatewayServer(0, **(self.options | changes))

    def start(self, gateway):
        thread = Thread(target=gateway.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(gateway.shutdown)
        return GatewayClient("park", dict(id="meter", secret=self.secret, port=gateway.server_port))

    def receive(self, port, path, key, data):
        self.calls.append((path, decode(encode(data))))
        reply = dict(ok=True, sentAt=data["sentAt"])
        if path == REPLAY:
            reply["accepted"] = [f["sentAt"] for f in data["frames"]]
        return reply

    def wait_for(self, check):
        deadline = time.monotonic() + 4
        while not check():
            if time.monotonic() >= deadline:
                self.fail("timed out waiting for delivery")
            time.sleep(0.01)

    def test_pause_sampling_across_restart_live_first_then_ordered_replay(self):
        self.enterContext(patch("gateway.publisher.signed_post", side_effect=self.receive))
        first = self.enterContext(self.gateway(interval_ms=15))
        client = self.start(first)
        self.wait_for(lambda: first.publisher.status()["connected"])
        self.assertTrue(client.edge_link("pause")["paused"])
        before = len(self.calls)
        with self.assertRaises(GatewayUnavailable):
            client.set_scenario("offline")
        self.wait_for(lambda: first.publisher.status()["outbox"]["pending"] > MAX_FRAMES)
        first.shutdown()
        previous = first.publisher.status()["outbox"]
        self.assertGreater(previous["bytes"], 0)
        self.assertEqual(len(self.calls), before)
        first.server_close()
        second = self.enterContext(self.gateway(interval_ms=6000))
        self.assertEqual(second.publisher.status()["outbox"], previous)
        client = self.start(second)
        self.assertTrue(client.edge_link("status")["paused"])
        self.wait_for(lambda: second.publisher.status()["outbox"]["pending"] > previous["pending"])
        self.assertEqual(len(self.calls), before)
        health = second.service_health()
        self.assertEqual(health["status"], "degraded")
        collector = next(c for c in health["components"] if c["key"] == "collector")
        self.assertEqual(collector["status"], "degraded")
        self.assertIn("上报已暂停", collector["message"])
        self.assertIn("本地缓存", collector["message"])
        self.assertFalse(client.edge_link("resume")["paused"])
        self.wait_for(lambda: second.publisher.status()["outbox"]["pending"] == 0)
        self.assertEqual(second.service_health()["status"], "healthy")
        stats = second.publisher.status()["outbox"]
        self.assertEqual(self.calls[before][0], LIVE)
        live = self.calls[before][1]
        self.assertGreater(live["sentAt"], previous["latestAt"])
        frames = []
        for path, batch in self.calls[before:]:
            if path == LIVE:
                live = batch
            else:
                self.assertEqual(path, REPLAY)
                self.assertLessEqual(len(batch["frames"]), MAX_FRAMES)
                self.assertLessEqual(len(encode(batch)), MAX_BYTES)
                self.assertLess(batch["frames"][-1]["sentAt"], live["sentAt"])
                frames.extend(batch["frames"])
        times = [frame["sentAt"] for frame in frames]
        self.assertGreater(len(times), MAX_FRAMES)
        self.assertEqual(times, sorted(set(times)))
        self.assertEqual(times[0], previous["oldestAt"])
        self.assertEqual(stats["replayed"] - previous["replayed"], len(times))
        self.assertIsInstance(stats["lastReplayAt"], int)
        self.assertEqual(stats["bytes"], 0)
        self.assertTrue(all(f["energy"]["loadKw"] == f["samples"]["in1.p"][1] for f in frames))
        at = client.set_scenario("offline")
        self.assertEqual(second.publisher.scenario, "offline")
        offline = next(f for path, f in self.calls if path == LIVE and f["sentAt"] == at)
        self.assertEqual(offline["samples"], {})
        self.assertNotIn("energy", offline)

    def test_slow_lost_ack_does_not_block_sampling_or_regenerate_readings(self):
        slow = Event()
        release = Event()

        def slow_once(*args):
            reply = self.receive(*args)
            if not slow.is_set():
                slow.set()
                release.wait(3)
                raise GatewayUnavailable
            return reply

        self.enterContext(patch("gateway.publisher.signed_post", side_effect=slow_once))
        self.enterContext(patch("gateway.publisher.Publisher._receiver_ready", return_value=True))
        gateway = self.enterContext(self.gateway())
        self.start(gateway)
        self.addCleanup(release.set)
        self.assertTrue(slow.wait(2))
        self.wait_for(lambda: gateway.publisher.status()["outbox"]["pending"] >= 4)
        self.assertEqual(len(self.calls), 1)
        collector = next(c for c in gateway.service_health()["components"] if c["key"] == "collector")
        self.assertEqual(collector["status"], "degraded")
        self.assertIn("上报链路未确认", collector["message"])
        with patch("gateway.server.now_ms", return_value=now_ms() + 20000):
            collector = next(c for c in gateway.service_health()["components"] if c["key"] == "collector")
            self.assertEqual(collector["status"], "down")
        with closing(sqlite3.connect(self.path)) as db:
            self.assertGreaterEqual(db.execute("SELECT count(*) FROM edge_frames").fetchone()[0], 4)
        release.set()
        self.wait_for(lambda: gateway.publisher.status()["outbox"]["replayed"] >= 3)
        self.assertEqual([p for p, _ in self.calls[:3]], [LIVE, LIVE, REPLAY])
        self.assertEqual(self.calls[0][1], self.calls[2][1]["frames"][0])
        self.assertEqual(gateway.publisher.status()["outbox"]["retries"], 1)

    def test_bad_replay_ack_cannot_clear_queue_partial_ack_clears_only_confirmed(self):
        with self.gateway() as gateway:
            publisher = gateway.publisher
            originals = [publisher._sample("normal"), publisher._sample("offline")]
            times = [f["sentAt"] for f in originals]
            with patch("gateway.publisher.signed_post", side_effect=self.receive):
                publisher.send("normal")

            for bad in (dict(ok=False), dict(sentAt=0), dict(accepted=[True]), dict(accepted=[]),
                        dict(accepted=times + [times[0]]), dict(accepted=[publisher.last_delivered])):
                def invalid(*args):
                    return self.receive(*args) | bad
                with (self.subTest(bad=bad), patch("gateway.publisher.signed_post", side_effect=invalid),
                      self.assertRaises(GatewayUnavailable)):
                    publisher._replay()
                self.assertEqual(publisher.status()["outbox"]["pending"], 2)
            self.assertFalse(publisher.status()["outbox"]["healthy"])

            def partial(*args):
                return self.receive(*args) | dict(accepted=[times[0]])
            with patch("gateway.publisher.signed_post", side_effect=partial):
                publisher._replay()
            self.assertEqual(publisher.status()["outbox"]["oldestAt"], times[1])
            with patch("gateway.publisher.signed_post", side_effect=self.receive):
                publisher._replay()
            self.assertEqual(self.calls[-1][1]["frames"], [originals[1]])
        with self.gateway() as restarted:
            queue = restarted.publisher.status()["outbox"]
            self.assertEqual((queue["pending"], queue["replayed"], queue["retries"]), (0, 2, 6))

    def test_expiry_collision_and_identity(self):
        at = now_ms() - RETENTION_MS
        with self.gateway() as gateway:
            publisher = gateway.publisher
            with patch("gateway.publisher.now_ms", return_value=at):
                publisher._sample("normal")
                with self.assertRaises(GatewayUnavailable):
                    publisher._sample("offline")
            self.assertEqual(publisher.status()["outbox"]["pending"], 1)
            publisher._sample("normal")
            self.assertEqual(publisher.status()["outbox"]["expired"], 1)
        for changes in (dict(customer_id="other"), dict(instance_id="other"),
                        dict(mode="ingest"), dict(customer_port=None)):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.gateway(**changes)
        with self.gateway() as restarted:
            queue = restarted.publisher.status()["outbox"]
            self.assertEqual((queue["pending"], queue["expired"]), (1, 1))

    def test_storage_failure_rejects_uncommitted_delivery_and_retains_existing_queue(self):
        with self.gateway() as gateway, patch("gateway.publisher.signed_post", side_effect=self.receive):
            publisher = gateway.publisher
            original = publisher._sample("normal")
            publisher.outbox.db.execute("PRAGMA query_only=ON")
            with self.assertRaises(GatewayUnavailable):
                publisher.send("overload")
            queue = publisher.status()["outbox"]
            self.assertEqual(self.calls, [])
            self.assertFalse(queue["healthy"])
            self.assertNotIn(str(self.path), queue["error"])
            self.assertEqual(queue["oldestAt"], original["sentAt"])
            publisher.outbox.db.execute("PRAGMA query_only=OFF")
            publisher.send("normal")
            publisher._replay()
            queue = publisher.status()["outbox"]
            self.assertTrue(queue["healthy"])
            self.assertEqual((queue["pending"], queue["replayed"]), (0, 1))

    def test_controls_are_scoped_signed_and_read_only_status_is_sanitized(self):
        self.enterContext(patch("gateway.publisher.signed_post", side_effect=self.receive))
        gateway = self.enterContext(self.gateway())
        self.start(gateway)
        request = dict(customerId="park", gatewayId="meter", mode="simulation", action="pause",
                       timestamp=now_ms(), nonce=token_hex(16))
        port = gateway.server_port
        for changes in (dict(timestamp=now_ms()-5000), dict(nonce="bad"), dict(mode="ingest"),
                        dict(action="bad"), dict(gatewayId="other"), dict(scenario="normal")):
            with self.subTest(changes=changes), self.assertRaises(GatewayUnavailable):
                signed_post(port, LINK, gateway.key, request | changes)
        with self.assertRaises(GatewayUnavailable):
            signed_post(port, LINK, b"bad", request)
        self.assertFalse(gateway.publisher.status()["outbox"]["paused"])
        self.assertTrue(signed_post(port, LINK, gateway.key, request)["outbox"]["paused"])
        with self.assertRaises(GatewayUnavailable):
            signed_post(port, LINK, gateway.key, request)
        with local_response(port, "GET", "/", 1) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers.get_content_type(), "text/html")
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertIn("frame-ancestors 'none'", response.getheader("Content-Security-Policy"))
            self.assertIn(b"/api/delivery", response.read())
        with local_response(port, "GET", "/", 1, headers={"Origin": "http://other"}) as response:
            self.assertEqual(response.status, 403)
        with local_response(port, "GET", "/api/delivery", 1) as response:
            status = decode(response.read())
            self.assertTrue(status["outbox"]["paused"])
            for secret in (self.secret, "samples", str(self.path), "energy"):
                self.assertNotIn(secret, str(status))
        legacy = self.enterContext(self.gateway(outbox_path=None))
        with self.assertRaises(GatewayUnavailable):
            self.start(legacy).edge_link("pause")
        self.assertNotIn("outbox", legacy.publisher.status())
        with local_response(legacy.server_port, "GET", "/", 1) as response:
            self.assertEqual(response.status, 404)
