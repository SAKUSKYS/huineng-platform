"""Exercise a standalone gateway against a disposable customer HTTP endpoint."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from queue import Queue
from secrets import token_hex
from threading import Thread
import time
import unittest
from unittest.mock import patch

from gateway.client import GatewayClient, GatewayUnavailable, signed_post
from gateway.energy import energy_frame
from gateway.model import POINT_IDS, sampled_values
from gateway.protocol import (DEMO_HISTORY_COUNT, DEMO_HISTORY_PATH, DEMO_HISTORY_WINDOW,
                              FRESH_MS, MAX_BATCH_BYTES, SIGNATURE, decode, encode, now_ms, signature)
from gateway.server import GatewayServer
from service_health import local_response


class Receiver(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        key = self.server.key
        if (self.path != "/internal/telemetry" or self.headers.get_content_type() != "application/json"
                or "Origin" in self.headers or self.headers.get(SIGNATURE) != signature(key, raw)):
            return self.send_error(400)
        frame = decode(raw)
        self.server.frames.put(frame)
        mode = self.server.response
        body = encode(dict(ok=True, sentAt=frame["sentAt"] - (mode == "wrong_time")))
        self.send_response(409 if mode == "reject" else 200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header(SIGNATURE, "bad" if mode == "bad_signature" else signature(key, raw, body))
        self.end_headers()
        self.wfile.write(body)


class PushSourceTests(unittest.TestCase):
    def start(self, service):
        self.enterContext(service)
        thread = Thread(target=service.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(service.shutdown)
        return service

    def setup_pair(self, mode="simulation", interval_ms=80, response="ok"):
        self.secret = token_hex(32)
        self.receiver = self.start(ThreadingHTTPServer(("127.0.0.1", 0), Receiver))
        self.receiver.key = self.secret.encode("ascii")
        self.receiver.frames = Queue()
        self.receiver.response = response
        self.gateway = self.start(GatewayServer(0, instance_id="meter", customer_id="park", mode=mode,
                                                secret=self.secret, customer_port=self.receiver.server_port,
                                                interval_ms=interval_ms))
        self.client = GatewayClient("park", dict(id="meter", mode=mode, secret=self.secret,
                                                 port=self.gateway.server_port))

    def request(self, path="/api/delivery", data=None, **headers):
        with local_response(self.gateway.server_port, "GET" if data is None else "POST", path, 2,
                            headers={"Content-Type": "application/json", **headers},
                            body=None if data is None else encode(data)) as response:
            return response.status, decode(response.read())

    def next_frame(self, scenario="normal"):
        deadline = time.monotonic() + 3
        while True:
            frame = self.receiver.frames.get(timeout=max(0, deadline - time.monotonic()))
            if frame["scenario"] == scenario:
                return frame

    def test_periodic_without_reads_and_shutdown(self):
        self.setup_pair()
        first, second = self.next_frame(), self.next_frame()
        self.assertGreater(second["sentAt"], first["sentAt"])
        for frame in (first, second):
            self.assertEqual((frame["gatewayId"], frame["customerId"], frame["mode"]),
                             ("meter", "park", "simulation"))
            self.assertEqual(set(frame["samples"]), set(POINT_IDS))
            values = sampled_values(frame["sentAt"], "normal")
            self.assertEqual(frame["samples"], {k: [frame["sentAt"], v] for k, v in values.items()})
            self.assertEqual(frame["energy"], energy_frame(frame["sentAt"], values["in1.p"]))
        self.assertEqual(self.request("/api/snapshot", {})[0], 404)
        self.assertEqual(self.request("/api/scenario", {})[0], 401)
        self.assertEqual(self.request("/api/scenario", {}, Origin="http://other")[0], 403)
        self.gateway.shutdown()
        self.assertFalse(self.gateway.publisher.worker.is_alive())
        self.assertFalse(self.gateway.publisher.status()["connected"])

    def test_prelaunch_history_is_scoped_signed_and_bounded(self):
        self.setup_pair()
        first = self.next_frame()["sentAt"]
        step = 300_000
        start = (first // step - DEMO_HISTORY_COUNT) * step
        points = ["ess1.p", "ess1.soc"]
        request = dict(customerId="park", gatewayId="meter", mode="simulation", timestamp=now_ms(),
                       nonce=token_hex(16), first=first, points=points, start=start, step=step, count=DEMO_HISTORY_COUNT)
        def query(**changes):
            return signed_post(self.client.port, DEMO_HISTORY_PATH, self.client.key, request | changes)
        data = query()
        self.assertLessEqual(len(encode(data)), MAX_BATCH_BYTES)
        self.assertEqual(set(data["values"]), set(points))
        for i in (0, DEMO_HISTORY_COUNT - 1):
            sample = sampled_values(start + i * step, "normal")
            for p in points:
                self.assertEqual(data["values"][p][i], sample[p])
        self.assertEqual(self.request(DEMO_HISTORY_PATH, request)[0], 401)
        self.assertEqual(self.request(DEMO_HISTORY_PATH, request, Origin="http://other")[0], 403)
        for changes in (dict(customerId="other"), dict(gatewayId="other"), dict(mode="ingest"),
                        dict(points=["in1.u"]), dict(points=["pv1.p", "ess1.p"]), dict(points=[]),
                        dict(step=10_000), dict(count=True), dict(count=DEMO_HISTORY_COUNT + 1),
                        dict(start=start + 1), dict(start=start - DEMO_HISTORY_WINDOW),
                        dict(first=start + (DEMO_HISTORY_COUNT - 1) * step), dict(first=first + 60_000)):
            with self.subTest(changes=changes), self.assertRaises(GatewayUnavailable):
                query(**changes)

    def test_invalid_history_reply_is_never_cached(self):
        self.setup_pair()
        first = self.next_frame()["sentAt"]
        step = 300_000
        start = (first // step - 1) * step
        def history():
            return self.client.demo_history(["ess1.soc"], first, range(start, start + step, step))
        for values in ({"ess1.soc": [None]}, {"ess1.soc": []}, {"ess1.soc": [101]}, {"ess1.p": [50]}):
            reply = dict(start=start, step=step, values=values)
            with patch.object(self.gateway, "demo_history", return_value=reply):
                self.assertEqual(history(), [])
        self.assertEqual(history(), [(start, (sampled_values(start, "normal")["ess1.soc"],))])

    def test_ingest_gateway_has_no_prelaunch_route(self):
        self.setup_pair(mode="ingest")
        self.assertEqual(self.request(DEMO_HISTORY_PATH, {})[0], 404)

    def test_control_requires_signed_ack_and_offline_heartbeats_continue(self):
        self.setup_pair(interval_ms=120)
        self.next_frame()
        sent = self.client.set_scenario("overload")
        overload = self.next_frame("overload")
        self.assertEqual(overload["sentAt"], sent)
        self.assertGreater(overload["samples"]["out1.i"][1], 150)
        self.client.set_scenario("offline")
        offline = self.next_frame("offline")
        self.assertEqual(offline["samples"], {})
        self.assertNotIn("energy", offline)
        self.assertEqual(self.next_frame("offline")["samples"], {})
        stats = self.request()[1]
        self.assertTrue(stats["connected"])
        self.assertEqual(stats["scenario"], "offline")
        self.assertNotIn(self.secret, str(stats))
        self.assertNotIn("samples", stats)
        for failure in ("bad_signature", "wrong_time", "reject"):
            self.receiver.response = failure
            with self.assertRaises(GatewayUnavailable):
                self.client.set_scenario("normal")
            self.assertEqual(self.request()[1]["scenario"], "offline")
        self.receiver.response = "ok"
        self.client.set_scenario("normal")
        self.assertGreaterEqual(self.request()[1]["failures"], 3)

    def test_auto_retry_does_not_depend_on_request_or_resend_old_frame(self):
        self.setup_pair(response="reject", interval_ms=2000)
        failed = self.next_frame()
        self.receiver.response = "ok"
        retried = self.next_frame()
        self.assertGreater(retried["sentAt"], failed["sentAt"])
        self.assertLess(retried["sentAt"] - failed["sentAt"], 1800)
        with self.gateway.publisher.send_lock:
            stats = self.request()[1]
            self.assertTrue(stats["connected"])
            self.assertGreaterEqual(stats["failures"], 1)
            with patch("gateway.publisher.now_ms", return_value=stats["lastDeliveredAt"] + 8000):
                self.assertFalse(self.request()[1]["connected"])
                self.assertEqual(self.request("/api/service-health")[1]["status"], "degraded")

    def test_ingest_never_backfills_or_refreshes_device_timestamps(self):
        sample = self.enterContext(patch("gateway.server.sampled_values"))
        self.setup_pair(mode="ingest", interval_ms=200)
        self.assertEqual(self.next_frame(None)["samples"], {})
        at = now_ms() - 100
        data = dict(customerId="park", timestamp=at, values={"out1.i": 23.5})
        self.assertEqual(self.request("/api/ingest", data, Authorization="Bearer " + self.secret)[0], 200)
        for _ in range(2):
            frame = self.next_frame(None)
            self.assertEqual(frame["samples"], {"out1.i": [at, 23.5]})
            self.assertEqual(frame["mode"], "ingest")
            self.assertNotIn("energy", frame)
        self.assertEqual(self.gateway.sample(at + FRESH_MS, None), {})
        self.assertEqual(self.request("/api/scenario", {})[0], 404)
        sample.assert_not_called()

    def test_microgrid_uses_same_frame_incomer_for_all_load_scenarios(self):
        self.setup_pair(interval_ms=2000)
        normal = self.next_frame()
        for scenario in ("overload", "lighting_overload", "cooling_overload", "normal"):
            with self.subTest(scenario=scenario):
                self.client.set_scenario(scenario)
                frame = self.next_frame(scenario)
                energy = frame["energy"]
                self.assertEqual(energy["loadKw"], frame["samples"]["in1.p"][1])
                self.assertAlmostEqual(energy["gridKw"] + energy["solarKw"] + energy["batteryKw"], energy["loadKw"])
                if scenario != "normal":
                    self.assertGreater(energy["loadKw"], normal["energy"]["loadKw"])

    def test_energy_matches_park_schedule_and_power_balance(self):
        midnight = 1797436800000  # 2026-12-17, Beijing
        frames = [energy_frame(midnight + i * 900_000, 66.0) for i in range(97)]
        self.assertEqual(frames[0]["gridKw"], 66.0)
        self.assertEqual(frames[48], dict(solarKw=247.173, loadKw=66.0, batteryKw=-77.5,
                                          gridKw=-103.673, soc=58.354))
        self.assertEqual(frames[76]["batteryKw"], 78.262)
        self.assertEqual(frames[0]["solarKw"], 0)
        self.assertEqual(frames[0]["soc"], frames[-1]["soc"])
        for frame in frames:
            self.assertTrue(0 <= frame["solarKw"] <= 350 and 0 <= frame["soc"] <= 100)
            self.assertAlmostEqual(frame["solarKw"] + frame["batteryKw"] + frame["gridKw"], frame["loadKw"])
