"""Standalone field channel tests. No deployed database, hardware or external HTTP."""
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zlib

from gateway.catalog import MAX_FIELD_BYTES, MAX_FIELD_POINTS, point_ids, queue_route
from gateway.client import GatewayUnavailable
from gateway.field import initialize, load_config
from gateway.outbox import MAX_BYTES, MAX_FRAMES
from gateway.protocol import FRESH_MS, MAX_BATCH_BYTES, SIGNATURE, decode, encode, key_bytes, now_ms, signature
from gateway.transport import PROBE
from service_health import local_response
from tests.test_field_collection import running


def row(device, **changes):
    model = "solar-inverter" if device.startswith("pv") else "battery-storage"
    return dict(deviceId=device, gatewayId="gw-1", address="meter-" + device, name="设备 " + device,
                ratedKw=80, model=model) | changes


class FieldBindings(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "channel.json"
        initialize(self.path)
        self.base = decode(self.path.read_bytes())
        self.rows = [row("pv2"), row("pv5")]

    def config(self, **changes):
        self.path.write_bytes(encode(self.base | changes))
        return replace(load_config(self.path), port=0)

    @staticmethod
    def sample(at, **values):
        return dict(customerId="station-1", timestamp=at, values=values)

    def test_config_scope_and_legacy_compatibility(self):
        self.assertEqual(self.config().bindings, ())
        for invalid in ([], None, {}, [None], [{}], [row("pv2"), row("ess3")], [row("pv3"), row("pv3")],
                        [row("pv2", gatewayId="other")], [row("pv3", address="x"), row("pv2", address="x")],
                        [row("ess2", dcKwp=180)], [row("pv3", model="battery-storage")], [row("in1")],
                        [row("pv1", ratedKw=False)], [row("pv1", token="foreign")],
                        [row(f"pv{i}") for i in range(1, 19)]):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.config(bindings=invalid)
        with self.assertRaises(ValueError):
            self.config(mode="simulation", bindings=self.rows)
        self.assertEqual(self.config(bindings=self.rows).bindings, tuple(self.rows))

    def test_batch_ownership_and_per_device_freshness(self):
        config = self.config(bindings=self.rows)
        with config.server() as gateway:
            at = now_ms() - 200
            for point, value in [("pv1.p", 20), ("in1.i", 22), ("ess1.soc", 10), ("pv5.soc", 40),
                                 ("pv5.eff", 107), ("pv2.s", 2), ("pv2.p", True), ("pv2.p.extra", 1)]:
                with self.subTest(point=point), self.assertRaises(ValueError):
                    gateway.ingest(self.sample(at, **{"pv5.p": 80, point: value}))
            self.assertEqual(gateway.latest, {})
            self.assertEqual(gateway.publisher.outbox.status()["pending"], 0)
            with patch("gateway.server.bound_values", side_effect=AssertionError):
                self.assertTrue(gateway.ingest(self.sample(at, **{"pv2.p": 31.75, "pv2.irr": 640})))
                self.assertEqual(gateway.sample(at, None), {"pv2.p": (at, 31.75), "pv2.irr": (at, 640)})
            self.assertFalse(gateway.ingest(self.sample(at, **{"pv2.p": 32, "pv5.p": 120})))
            self.assertNotIn("pv5.p", gateway.latest)
            info = gateway.publisher.status()["field"]
            self.assertEqual([r["freshPoints"] for r in info["devices"]], [2, 0])
            self.assertEqual(info["catalogPoints"], len(point_ids(["pv2", "pv5"])))
            for private in [config.secret, config.ingest_token, self.rows[0]["address"], "31.75"]:
                self.assertNotIn(private, str(info))
            with patch("gateway.publisher.now_ms", return_value=at + FRESH_MS):
                self.assertEqual(gateway.publisher.status()["field"]["devices"][0]["freshPoints"], 0)

    def test_partial_coverage_degrades_an_acknowledged_channel(self):
        with self.config(bindings=self.rows).server() as gateway:
            pub = gateway.publisher
            at = now_ms() - 300
            with patch.object(pub.worker, "is_alive", return_value=True):
                pub.last_delivered = now_ms()
                pub.awaiting_live = False
                gateway.ingest(self.sample(at, **{"pv2.p": 31.75}))
                report = gateway.service_health()
                self.assertEqual(report["status"], "degraded")
                self.assertIn("部分绑定设备", report["components"][-1]["message"])
                self.assertNotIn("pv2", str(report))
                self.assertNotIn("31.75", str(report))
                gateway.ingest(self.sample(at, **{"pv5.p": 16}))
                self.assertEqual(gateway.service_health()["status"], "healthy")
                with patch("gateway.publisher.now_ms", return_value=at + FRESH_MS):
                    self.assertEqual(gateway.service_health()["status"], "degraded")

    def test_storage_alias_keeps_direction_and_rejects_wrong_channel(self):
        cfg = self.config(bindings=[row("ess23")])
        with cfg.server() as gateway:
            at = now_ms() - 200
            self.assertTrue(gateway.ingest(self.sample(at, **{"ess23.idc": -18, "ess23.pdc": -20, "ess23.soc": 73})))
            with self.assertRaises(ValueError):
                gateway.ingest(self.sample(at+1, **{"ess23.i": -18}))
        with cfg.server() as prior:
            self.assertEqual(prior.latest["ess23.idc"], [at, -18])
            self.assertFalse(prior.ingest(self.sample(at, **{"ess23.idc": 7})))

    def test_confirmed_queue_keeps_ownership_on_restart(self):
        cfg = self.config(bindings=self.rows)
        with cfg.server() as gateway:
            at = now_ms() - 150
            gateway.ingest(self.sample(at, **{"pv2.p": 41}))
            queue = gateway.publisher.outbox
            queue.confirm([queue.last_sample])
            self.assertFalse(queue.status()["pending"])
        for changes in [{}, {"bindings": [row("pv5")]}, {"bindings": [row("pv2", address="9"), row("pv5")]},
                        {"bindings": self.rows, "receiverUrl": "http://127.0.0.1:18888"}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                with self.config(**changes).server():
                    self.fail("Prior ownership must survive an empty queue")
        # Cosmetic changes cannot reroute data or reset monotonic high-water marks.
        with self.config(bindings=[row("pv5"), row("pv2", name="新名称", ratedKw=90)]).server() as gateway:
            self.assertEqual(gateway.latest["pv2.p"], [at, 41])
            self.assertFalse(gateway.ingest(self.sample(at, **{"pv2.p": 52})))

    def test_legacy_queue_cannot_be_claimed_by_bound_channel(self):
        with self.config().server() as gateway:
            gateway.ingest(self.sample(now_ms(), **{"pv1.p": 22}))
        with self.assertRaises(ValueError):
            self.config(bindings=[row("pv1")]).server()

    def test_restored_point_must_belong_to_channel(self):
        cfg = self.config(bindings=self.rows)
        with cfg.server() as gateway:
            at = now_ms() - 100
            gateway.ingest(self.sample(at, **{"pv2.p": 58}))
            with gateway.publisher.outbox.db as db:
                db.execute("UPDATE edge_route SET readings=?", (encode({"pv1.p": [at, 100]}),))
        with self.assertRaises(ValueError):
            cfg.server()

    def test_replay_cannot_forward_foreign_or_stale_samples(self):
        cfg = self.config(bindings=self.rows)
        with cfg.server() as gateway:
            gateway.ingest(self.sample(now_ms() - 100, **{"pv5.p": 10}))
            q = gateway.publisher.outbox
            at = q.last_sample
            frame = q.batch(at+1, at+2)["frames"][0]
            self.assertNotIn("fieldStatus", frame)
            self.assertEqual(frame["bindingDigest"], queue_route(self.rows))
            for change in [dict(bindingDigest=queue_route([row("pv5")])), dict(samples={"pv1.i": [at, 7]}),
                           dict(samples={"pv2.p": [at - FRESH_MS, 85]}), dict(scenario="normal"),
                           dict(samples={"pv5.i": [at, -1]})]:
                with self.subTest(change=change), q.db as db:
                    db.execute("UPDATE edge_frames SET body=?", (zlib.compress(encode(frame | change)),))
                    with self.assertRaises(GatewayUnavailable):
                        q.batch(at+1, at+2)
                    self.assertEqual(q.status()["pending"], 1)

    def test_whole_channel_frame_budget_and_backfill_envelope(self):
        devices = [f"ess{n}" for n in range(10000, 10014)]
        points = point_ids(devices)
        self.assertLessEqual(len(points), MAX_FIELD_POINTS)
        values = {k: (1 if k.endswith(".s") else 2.2250738585072014e-308) for k in points}
        self.assertLess(len(encode(values)), MAX_BATCH_BYTES)
        with self.config(bindings=[row(d) for d in devices]).server() as gateway:
            at = now_ms() - 300
            for i in range(MAX_FRAMES):
                self.assertTrue(gateway.ingest(self.sample(at+i, **values)))
            frame = gateway.publisher.live
            self.assertGreater(len(encode(frame)), MAX_BATCH_BYTES)
            self.assertLessEqual(len(encode(frame)), MAX_FIELD_BYTES)
            batch = gateway.publisher.outbox.batch(frame["sentAt"]+1, now_ms())
            self.assertLessEqual(len(encode(batch)), MAX_BYTES)
            self.assertTrue(all(f["bindingDigest"] == frame["bindingDigest"] for f in batch["frames"]))
            self.assertEqual(len(batch["frames"]), MAX_FRAMES)

    def test_signed_probe_live_replay_and_local_ingest(self):
        key = key_bytes(self.base["secret"])
        log = []

        class Sink(BaseHTTPRequestHandler):
            def log_request(self, *args):
                pass

            def do_POST(self):
                raw = self.rfile.read(int(self.headers["Content-Length"]))
                if self.headers.get(SIGNATURE) != signature(key, raw):
                    return self.send_error(401)
                packet = decode(raw)
                log.append((self.path, packet))
                result = dict(ok=True, sentAt=packet["sentAt"])
                if self.path == PROBE:
                    result["nonce"] = packet["nonce"]
                if self.path == "/internal/telemetry-backfill":
                    result["accepted"] = [frame["sentAt"] for frame in packet["frames"]]
                reply = encode(result)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(reply)))
                self.send_header(SIGNATURE, signature(key, raw, reply))
                self.end_headers()
                self.wfile.write(reply)

        sink = self.enterContext(running(ThreadingHTTPServer(("127.0.0.1", 0), Sink)))
        cfg = self.config(bindings=self.rows, receiverUrl=f"http://127.0.0.1:{sink.server_port}")
        cfg.check()
        digest = queue_route(self.rows)
        self.assertEqual(log[0][1]["bindingDigest"], digest)
        self.assertNotIn("samples", log[0][1])
        self.assertFalse(cfg.outbox_path.exists())
        gateway = cfg.server()
        gateway.publisher.set_link_paused(True)
        with running(gateway):
            publisher = gateway.publisher
            publisher.check()
            headers = {"Content-Type": "application/json", "Authorization": "Bearer " + cfg.ingest_token}
            at = now_ms() - 300
            for values, expected in [({"pv2.p": 11, "pv3.p": 52}, 400), ({"pv2.p": 11}, 200)]:
                with local_response(gateway.server_port, "POST", "/api/ingest", 3, headers=headers,
                                    body=encode(self.sample(at, **values))) as response:
                    self.assertEqual(response.status, expected)
            with local_response(gateway.server_port, "GET", "/api/delivery", 3) as response:
                data = decode(response.read())
                self.assertEqual(data["devices"], ["pv2", "pv5"])
                self.assertEqual(data["field"]["freshPoints"], 1)
            with publisher.sample_lock:
                fresh = publisher._sample(None)
            publisher._post_live(fresh)
            publisher._replay()
        self.assertEqual([path for path, _ in log], [PROBE, PROBE, "/internal/telemetry", "/internal/telemetry-backfill"])
        self.assertEqual(log[1][1]["bindingDigest"], digest)
        live = log[-2][1]
        self.assertEqual(live["samples"], {"pv2.p": [at, 11]})
        self.assertIsNone(live["scenario"])
        self.assertNotIn("energy", live)
        self.assertEqual(live["bindingDigest"], digest)
        self.assertIn("fieldStatus", live)
        frames = log[-1][1]["frames"]
        self.assertTrue(any(f["samples"] == live["samples"] for f in frames))
        for f in frames:
            self.assertEqual(f["bindingDigest"], digest)
            self.assertNotIn("fieldStatus", f)
