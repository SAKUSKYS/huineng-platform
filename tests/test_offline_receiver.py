"""Signed simulation recovery against disposable station databases."""

from concurrent.futures import ThreadPoolExecutor
from email.message import Message
from io import BytesIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from gateway.client import signed_post
from gateway.model import POINT_IDS
from gateway.protocol import SIGNATURE, decode, encode, now_ms, signature
from gateway_receiver import BACKFILL_PATH, PUSH_PATH, GatewayReceiver, ReceiverError, STALE_MS
from monitoring import DEMAND_HISTORY_STEP, HOUR
from received_samples import RETENTION, ReceivedSamples
from server import DocumentStore, Handler, HuinengServer, ROOT
from service_health import local_response


T = 1_800_000_000_000
IDENTITY = dict(gatewayId="meter", customerId="park", mode="simulation")
ENERGY = dict(solarKw=40, loadKw=60, batteryKw=-5, gridKw=25, soc=71.25)


def frame(at, value=1):
    if value is None:
        return dict(IDENTITY, sentAt=at, samples={}, scenario="offline")
    samples = {p: [at, 0] for p in POINT_IDS}
    for p in ("in1.p", "out1.i", "pv1.p"):
        samples[p][1] = value
    return dict(IDENTITY, sentAt=at, samples=samples, scenario="normal", energy=dict(ENERGY, solarKw=value))


class OfflineReceiverTests(unittest.TestCase):
    def setUp(self):
        path = Path(self.enterContext(TemporaryDirectory())) / "station.db"
        self.docs = DocumentStore(path, ROOT / "seed.json")
        self.client = SimpleNamespace(key=b"x" * 32, gateway_id="meter", customer_id="park", mode="simulation")
        self.receiver = GatewayReceiver(self.docs, self.client, 2000)
        self.store = self.receiver.monitoring
        self.clock = self.enterContext(patch("gateway_receiver.now_ms", return_value=T))
        self.enterContext(patch("received_samples.now_ms", new=self.clock))

    def handler(self, body, **headers):
        raw = encode(body) if isinstance(body, dict) else body
        message = Message()
        for key, val in ({"Host": "localhost:8801", "Content-Type": "application/json",
                          "Content-Length": str(len(raw)), SIGNATURE: signature(self.client.key, raw)} | headers).items():
            message[key] = val
        return SimpleNamespace(headers=message, server=SimpleNamespace(server_port=8801), connection=Mock(),
                               client_address=("127.0.0.1", 50123), rfile=BytesIO(raw))

    def envelope(self, *frames):
        return dict(IDENTITY, sentAt=self.clock.return_value, frames=list(frames))

    def replay(self, *frames):
        body = self.envelope(*frames)
        body["mode"] = self.client.mode
        raw, signed = self.receiver.receive_backfill(self.handler(body))
        self.assertEqual(signed, signature(self.client.key, encode(body), raw))
        result = decode(raw)
        review = result.pop("pointReview")
        self.assertEqual(result, dict(ok=True, sentAt=body["sentAt"], accepted=[f["sentAt"] for f in frames]))
        self.assertEqual(review["total"], sum(len(f["samples"]) for f in frames))
        self.assertEqual(review["total"], sum(review[k] for k in ("written", "duplicate", "expired", "skipped")))
        self.assertLessEqual(len(review["details"]), 20)
        self.assertEqual(review["truncated"], len(review["details"]) < review["total"] - review["skipped"])
        return review

    def reject(self, status, body, **headers):
        with self.assertRaises(ReceiverError) as exc:
            self.receiver.receive_backfill(self.handler(body, **headers))
        self.assertEqual(exc.exception.status, status)

    def test_bounded_signed_envelope_and_original_frames(self):
        sample = frame(T - 30_000)
        body = self.envelope(sample)
        self.reject(409, body)
        self.receiver.receive(self.handler(frame(T - 500)))
        with self.assertRaises(ReceiverError) as exc:
            self.receiver.receive(self.handler(sample))
        self.assertEqual(exc.exception.status, 400)
        self.reject(401, body, **{SIGNATURE: "invalid"})
        self.reject(403, body, Origin="http://localhost:8801")
        self.reject(413, b"x" * (256 * 1024 + 1))
        self.reject(409, self.envelope(frame(T - 499)))
        for invalid in (b"[]", b'{"x":1,"x":1}', self.envelope(), self.envelope(None),
                        self.envelope(*[frame(T - 5000 + i) for i in range(13)]),
                        self.envelope(sample, sample), self.envelope(sample, frame(T - 40_000)),
                        self.envelope(frame(T - RETENTION)), self.envelope(frame(T + 1)),
                        dict(body, sentAt=T - STALE_MS), dict(body, sentAt=T + 1), dict(body, sentAt=True),
                        self.envelope(dict(sample, energy=dict(ENERGY, soc=101))),
                        self.envelope(dict(sample, samples=sample["samples"] | {"in1.p": [T - 31_000, 1]}))):
            self.reject(400, invalid)
        for fields in (dict(customerId="other"), dict(gatewayId="other"), dict(mode="ingest"), dict(extra=True)):
            self.reject(400, body | fields)
            self.reject(400, self.envelope(sample | fields))
        self.assertEqual(self.store.backfill_stats()["frames"], 0)
        self.replay(*[frame(T - 5000 + i) for i in range(12)])
        self.assertEqual(self.store.backfill_stats()["frames"], 12)
        self.receiver = GatewayReceiver(self.docs, SimpleNamespace(**(vars(self.client) | {"mode": "ingest"})), 2000)
        self.reject(400, body)

    def test_loopback_route_signatures_and_public_history(self):
        key = self.client.key
        config = dict(id="meter", mode="simulation", secret=key.decode(), port=1, push=True, intervalMs=2000)
        self.enterContext(patch.object(Handler, "log_request"))
        server = self.enterContext(HuinengServer(0, self.docs.path.with_name("http.db"),
                                                instance_id="park", gateway=config))
        thread = Thread(target=server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        port = server.server_port
        self.clock.return_value = current = now_ms()
        signed_post(port, PUSH_PATH, key, frame(current - 100))
        times = [current - 30_000 + i * 2000 for i in range(12)]
        body = self.envelope(*(frame(at) for at in times))
        result = signed_post(port, BACKFILL_PATH, key, body)
        review = result.pop("pointReview")
        self.assertEqual(review["written"], len(POINT_IDS) * len(times))
        self.assertTrue(review["truncated"])
        self.assertEqual(len(review["details"]), 20)
        self.assertEqual(result, dict(ok=True, sentAt=current, accepted=times))
        for path in ("/api/history?point=in1.p&hours=1", "/api/energy-history?hours=24"):
            with local_response(port, "GET", path, 2) as response:
                self.assertEqual(response.status, 200)
                result = json.load(response)
                self.assertEqual(result["backfillRanges"], [
                    dict(start=times[0], end=times[-1], receivedAt=current, count=len(times))])
                self.assertEqual(sum(bool(s.get("backfilled")) for s in result["samples"]), len(times))

    def test_legacy_snapshot_survives_first_new_push_and_replay(self):
        prior = frame(T - 5000)
        self.store.accept(prior)
        with self.docs.write() as db:
            db.execute("DROP TABLE received_delivery")
        self.receiver = GatewayReceiver(self.docs, self.client, 2000)
        self.receiver.receive(self.handler(frame(T - 100)))
        self.replay(prior)
        self.assertEqual(self.receiver.monitoring.backfill_stats()["frames"], 0)
        self.reject(409, self.envelope(frame(prior["sentAt"], 9)))

    def test_recovered_timeout_and_lost_live_ack_never_reopen_alarms(self):
        original = frame(T - 20_000, 5)
        self.store.accept(original)
        self.store.check_timeout(T - 10_000)
        live = frame(T - 1000, 7)
        self.receiver.receive(self.handler(live))
        alarms = self.store.alarms(T)
        self.assertEqual(len(alarms["events"]), 1)
        snapshot = self.receiver.committed()
        frames = [frame(T - offset, 201) for offset in (16_000, 10_000, 5000)]
        review = self.replay(original, *frames, live)
        self.assertEqual(review["duplicate"], 2 * len(POINT_IDS))
        self.assertEqual(review["written"], 3 * len(POINT_IDS))
        span = dict(start=T - 16_000, end=T - 5000, count=3, receivedAt=T)
        stats = self.store.backfill_stats()
        batch = stats.pop("pointReview")
        self.assertEqual(batch["total"], 3 * len(POINT_IDS))
        self.assertEqual(batch["duplicate"], 0)
        counted = dict(span, counts=dict(total=3 * len(POINT_IDS), written=3 * len(POINT_IDS),
                                         duplicate=0, expired=0, skipped=0))
        self.assertEqual(stats, dict(
            frames=3, firstSampleAt=span["start"], lastSampleAt=span["end"], lastReceivedAt=T, ranges=[counted]))
        self.assertEqual(self.store.alarms(T), alarms)
        self.assertEqual(self.receiver.committed(), snapshot)
        for point in ("out1.i", "in1.p"):
            result = self.store.history(point, "", 1, T, include_recent=True)
            self.assertEqual(result["backfillRanges"], [span])
            for key in ("samples", "recent"):
                readings = [s for s in result[key] if T - 20_000 <= s["time"] < T]
                self.assertEqual(readings, [
                    dict(time=original["sentAt"], value=5),
                    *[dict(time=f["sentAt"], value=201, backfilled=True, receivedAt=T) for f in frames],
                    dict(time=live["sentAt"], value=7)])
        result = self.store.energy_history_result(24, T)
        self.assertEqual(result["backfillRanges"], [span])
        self.assertEqual([s["timestamp"] for s in result["samples"] if s.get("backfilled")],
                         [f["sentAt"] for f in frames])
        self.assertTrue(all("gapBefore" not in s for s in result["samples"]))
        self.clock.return_value += 10_000
        self.receiver = GatewayReceiver(self.docs, self.client, 2000)
        with ThreadPoolExecutor(3) as pool:
            list(pool.map(lambda _: self.replay(original, *frames, live), range(3)))
        self.assertEqual(self.receiver.monitoring.backfill_stats()["pointReview"], batch)
        self.assertEqual(self.receiver.monitoring.backfill_stats()["ranges"], [counted])
        self.assertFalse(self.receiver.committed()["delivery"]["connected"])
        self.reject(409, self.envelope(frame(T - 25_000), frame(original["sentAt"], 4)))
        self.reject(409, self.envelope(frame(T - 25_000), frame(frames[0]["sentAt"], 4)))
        self.assertEqual(self.store.backfill_stats()["frames"], 3)

    def test_scope_prelaunch_cutoff_and_explicit_offline_frame(self):
        self.store.point_scope = {"pv1.p"}
        self.store.energy_points = {"solarKw": "pv1.p"}
        self.client.demo_history = Mock(return_value=[])
        self.receiver.receive(self.handler(frame(T - 1000)))
        review = self.replay(frame(T - 80_000), frame(T - 75_000, None), frame(T - 74_000))
        self.assertEqual(review["total"], len(POINT_IDS) * 2)
        self.assertEqual(review["skipped"], review["total"] - 2)
        self.assertEqual(review["written"], 2)
        self.assertFalse(review["truncated"])
        self.assertEqual({d["pointId"] for d in review["details"]}, {"pv1.p"})
        self.assertEqual(self.store.backfill_stats()["pointReview"], review)
        self.assertEqual(self.store.backfill_stats()["ranges"][0]["counts"]["skipped"], review["skipped"])
        other_scope = ReceivedSamples(self.docs, "meter", "simulation").backfill_stats()
        self.assertNotIn("pointReview", other_scope)
        self.assertNotIn("counts", other_scope["ranges"][0])
        result = self.store.history("pv1.p", "", 1, T, include_recent=True)
        self.assertEqual(result["backfillRanges"][0]["count"], 3)
        self.assertIn(dict(time=T - 75_000, value=None, backfilled=True, receivedAt=T), result["recent"])
        self.assertIn(dict(time=T - 66_000, value=None), result["samples"])
        self.assertNotIn("backfillRanges", self.store.history("ess1.p", "", 1, T))
        self.assertEqual(self.store.history("pv1.p", "", 168, T)["backfillRanges"], result["backfillRanges"])
        energy = self.store.energy_history_result(168, T)
        self.assertEqual(energy["backfillRanges"][0]["count"], 2)
        self.assertTrue(energy["samples"][1]["gapBefore"])
        self.assertTrue(all("loadKw" not in item for item in energy["samples"]))
        for call in self.client.demo_history.call_args_list:
            self.assertEqual(call.args[1], T - 80_000)
            self.assertLess(max(call.args[2]), T - 80_000)
        self.assertEqual(self.store.alarms(T)["events"], [])
        self.assertEqual(ReceivedSamples(self.docs, "other", "simulation").backfill_stats()["frames"], 0)

    def test_one_minute_recovery_closes_timeout_and_integrates_all_batches(self):
        for jitter in (0, 3):
            # Exercise both a reading exactly on the timeout and one just
            # after the timeout with its synthetic marker still in the DB.
            store = ReceivedSamples(self.docs, f"test-{jitter}", "simulation")
            start = T + HOUR
            end = start + 62_000
            store.accept(frame(start, 60))
            store.check_timeout(start + STALE_MS)
            store.accept(frame(end, 60))
            before = store.alarms(end)
            times = [start + i * 2000 + jitter for i in range(1, 31)]
            for i in range(0, len(times), 12):
                self.assertTrue(store.accept_backfill([frame(at, 120) for at in times[i:i+12]], end + i))
            self.assertEqual(store.alarms(end), before)
            ranges = store.backfill_stats()["ranges"]
            self.assertEqual([r["counts"]["written"] for r in ranges],
                             [n * len(POINT_IDS) for n in (6, 12, 12)])
            span = dict(start=times[0], end=times[-1], count=30, receivedAt=end + 24)
            for resolution in (None, DEMAND_HISTORY_STEP):
                result = store.history("in1.p", "kW", 1, end, resolution=resolution)
                self.assertEqual(result["backfillRanges"], [span])
                self.assertTrue(all(s["value"] is not None for s in result["samples"] if s["time"] >= start))
                self.assertEqual([s["time"] for s in result["recent"]], [start, *times, end])
                self.assertEqual([s["receivedAt"] for s in result["recent"] if s.get("backfilled")],
                                 [end] * 12 + [end + 12] * 12 + [end + 24] * 6)
            energy = store.energy_history_result(24, end)
            self.assertEqual(energy["backfillRanges"], [span])
            self.assertTrue(all("gapBefore" not in s for s in energy["samples"]))
            for point in ("in1.p", "pv1.p"):
                self.assertEqual(store.station_totals(point, end)["today"]["energyKwh"], 2.033)
            self.assertEqual(store.station_totals("ess1.p", end)["today"]["chargeKwh"], 0.086)
            with store.read() as db:
                self.assertEqual(db.execute("SELECT count(*) FROM received_series WHERE stream=?",
                                            (store.stream,)).fetchone()[0], 3 * len(POINT_IDS))
            store.accept(frame(RETENTION + times[13]))
            self.assertEqual(store.backfill_stats()["frames"], 17)
            whole, trimmed = store.backfill_stats()["ranges"]
            self.assertEqual(whole, ranges[0])
            self.assertEqual(trimmed["count"], 11)
            self.assertNotIn("counts", trimmed)
            # Trimming a prefix of a packed batch must preserve its later slots.
            retained = store.history("in1.p", "kW", 1, end)
            self.assertEqual([s["time"] for s in retained["samples"] if s.get("backfilled")], times[13:])
            self.assertTrue(all(s["value"] == 120 for s in retained["samples"] if s.get("backfilled")))

    def test_long_recovery_keeps_chart_and_ranges_small_without_losing_energy(self):
        self.client.demo_history = Mock(return_value=[])
        self.store.point_scope = {"pv1.p"}
        self.store.energy_points = {"solarKw": "pv1.p"}
        self.store.accept(frame(T, 0))
        end = T + 1441 * 2000
        self.store.accept(frame(end, 0))
        for offset in range(0, 1440, 12):
            frames = [frame(T + 2000 * (offset + i + 1), 100 if i == 5 else 0) for i in range(12)]
            self.assertTrue(self.store.accept_backfill(frames, end + offset))
        result = self.store.energy_history_result(168, end)
        self.assertLess(len(result["samples"]), 20)
        self.assertEqual(max(s["solarKw"] for s in result["samples"]), 100)
        self.assertEqual(result["backfillRanges"],
                         [dict(start=T + 2000, end=end - 2000, count=1440, receivedAt=end + 1428)])
        self.assertEqual(self.store.station_totals("pv1.p", end)["today"]["energyKwh"], 6.667)

    def test_late_device_sample_survives_recovery_and_compaction(self):
        self.client.mode = "ingest"
        store = GatewayReceiver(self.docs, self.client, 2000).monitoring
        def sample(sent, at, value):
            return dict(IDENTITY, mode="ingest", scenario=None, sentAt=T+sent,
                        samples={"in1.p":[T+at, value]})
        self.assertTrue(store.accept(sample(100,50,11)))
        self.assertTrue(store.accept(sample(300,50,11)))
        self.assertTrue(store.accept(sample(2000,200,22)))
        self.assertTrue(store.accept_backfill([sample(400,50,11),sample(500,200,22)], T+2100))
        self.assertTrue(store.accept(sample(2600,2550,33)))
        result = store.history("in1.p", "kW", 1, T+2700, include_recent=True)
        for section in ("samples","recent"):
            self.assertEqual([(s["time"],s["value"]) for s in result[section] if s.get("backfilled")],
                             [(T+200,22)])

    def test_device_time_conflicts_and_repeated_readings(self):
        identity = dict(IDENTITY, mode="ingest")
        self.client.mode = "ingest"
        self.receiver = GatewayReceiver(self.docs, self.client, 2000)
        store = self.receiver.monitoring
        def device_frame(sent, measured, value):
            return dict(identity, sentAt=sent, scenario=None, samples={"in1.p": [measured, value]})
        def backfill(*entries):
            return dict(identity, frames=list(entries), sentAt=T)
        live = device_frame(T - 500, T - 700, 54)
        self.receiver.receive(self.handler(live))
        first = device_frame(T - 6500, T - 7000, 42)
        second = device_frame(T - 4500, T - 7000, 42)
        self.reject(409, backfill(first, device_frame(T - 4600, T - 7000, 48)))
        self.assertEqual(store.backfill_stats()["frames"], 0)
        review = self.replay(first, second)
        self.assertEqual((review["written"], review["duplicate"]), (1, 1))
        self.assertEqual(review["details"], [
            dict(pointId="in1.p", time=T - 7000, sentAt=T - 4500, reason="duplicate"),
            dict(pointId="in1.p", time=T - 7000, sentAt=T - 6500, reason="written")])
        retry = self.replay(first, second)
        self.assertEqual((retry["written"], retry["duplicate"]), (0, 2))
        self.assertEqual(store.backfill_stats()["pointReview"], review)
        self.assertEqual(store.backfill_stats()["frames"], 2)
        self.reject(409, backfill(device_frame(T - 3900, T - 7000, 8)))
        self.assertEqual(store.backfill_stats()["pointReview"], review)
        result = store.history("in1.p","kW",1,T, include_recent=True)
        for section in ("samples","recent"):
            self.assertEqual([(s["time"], s["value"]) for s in result[section] if s.get("backfilled")],
                             [(T - 7000, 42)])
        self.assertEqual(store.point_window(T, lambda _: True)["points"]["in1.p"]["count"], 2)
        self.assertEqual(store.point_window(T, lambda _: False)["points"], {})
        self.assertEqual(store.latest_frame(), live)
        self.reject(400, backfill(dict(second, fieldStatus={})))

    def test_gap_review_survives_next_batch_restart_and_retries(self):
        self.client.mode = "ingest"
        self.receiver = GatewayReceiver(self.docs, self.client, 2000)
        store = self.receiver.monitoring

        def upload(sent, samples):
            return dict(IDENTITY, mode="ingest", scenario=None, sentAt=sent, samples=samples)

        start = T - RETENTION
        self.receiver.receive(self.handler(upload(T - 1000, {"in1.p": [T - 1500, 41]})))
        readings = {key: [start + 1, 0] for key in POINT_IDS[:30]}
        readings["ess1.soc"] = [start, 99]
        old = upload(start + 2, readings)
        gap = self.replay(old)
        self.assertEqual((gap["total"], gap["expired"], gap["written"]), (31, 1, 30))
        self.assertEqual(gap["details"][0], dict(pointId="ess1.soc", time=start,
                                                 sentAt=start + 2, reason="expired"))
        self.assertTrue(gap["truncated"])
        self.assertEqual(len(gap["details"]), 20)
        self.assertEqual(store.backfill_stats()["lastGapReview"], gap)
        self.clock.return_value += 1
        retry = self.replay(old)
        self.assertEqual((retry["expired"], retry["duplicate"], retry["written"]), (1, 30, 0))
        normal = self.replay(upload(T - 5000, {"in1.p": [T - 6000, 12]}))
        self.assertEqual(normal["written"], 1)
        store = ReceivedSamples(self.docs, "meter", "ingest")
        self.assertEqual(store.backfill_stats()["pointReview"], normal)
        self.assertEqual(store.backfill_stats()["lastGapReview"], gap)
        duplicate = self.replay(upload(T - 4000, {"in1.p": [T - 6000, 12]}))
        self.assertEqual((duplicate["written"], duplicate["duplicate"]), (0, 1))
        self.assertEqual(store.backfill_stats()["lastGapReview"], gap)
        self.assertNotIn("lastGapReview", ReceivedSamples(self.docs, "other", "ingest").backfill_stats())
        store.point_scope = {"in1.p"}
        self.assertNotIn("lastGapReview", store.backfill_stats())
        self.assertNotIn("pointReview", store.backfill_stats())
        store.point_scope = None
        self.clock.return_value = T + RETENTION - 1
        self.assertEqual(store.backfill_stats()["lastGapReview"], gap)
        self.clock.return_value += 1
        self.assertNotIn("lastGapReview", store.backfill_stats())
        self.assertEqual(store.backfill_stats()["pointReview"], duplicate)
        self.assertTrue(store.accept(upload(T + RETENTION + 1, {})))
        with store.read() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM received_point_review WHERE stream=?",
                                        (store.stream,)).fetchone()[0], 0)

    def test_two_batches_in_one_millisecond_have_distinct_counts(self):
        self.client.mode = "ingest"
        self.receiver = GatewayReceiver(self.docs, self.client, 2000)
        store = self.receiver.monitoring
        live = dict(IDENTITY, mode="ingest", sentAt=T - 1, scenario=None, samples={})
        self.receiver.receive(self.handler(live))
        start = T - RETENTION
        first = [dict(live, sentAt=start + i, samples={"in1.p": [start, 12]}) for i in range(1, 13)]
        second = [dict(live, sentAt=T - 1000 + i, samples={"in1.p": [T - 1000, 32]}) for i in range(12)]
        self.replay(*first)
        self.replay(*second)
        ranges = store.backfill_stats()["ranges"]
        self.assertEqual([r["receivedAt"] for r in ranges], [T, T])
        self.assertEqual([r["count"] for r in ranges], [12, 12])
        self.assertEqual([r["counts"] for r in ranges], [
            dict(total=12, written=1, duplicate=11, expired=0, skipped=0),
            dict(total=12, written=0, duplicate=0, expired=12, skipped=0)])
        self.assertEqual(self.replay(*second)["duplicate"], 12)
        self.assertEqual(ReceivedSamples(self.docs, "meter", "ingest").backfill_stats()["ranges"], ranges)
        other = ReceivedSamples(self.docs, "another", "ingest")
        self.assertTrue(other.accept(live))
        self.assertTrue(other.accept_backfill([dict(f, samples={}) for f in second], T))
        self.assertEqual(other.backfill_stats()["ranges"][0]["counts"]["total"], 0)
        self.assertEqual(store.backfill_stats()["ranges"], ranges)
        # A row removed by a previous runtime must also suppress partial counts.
        with self.docs.write() as db:
            db.execute("DELETE FROM received_delivery WHERE stream=? AND sent=?", (store.stream, T - 995))
        self.assertNotIn("counts", store.backfill_stats()["ranges"][0])

    def test_review_failure_rolls_back_readings_and_receipts(self):
        self.client.mode = "ingest"
        self.receiver = GatewayReceiver(self.docs, self.client, 2000)
        store = self.receiver.monitoring
        live = dict(IDENTITY, mode="ingest", sentAt=T - 1, scenario=None, samples={})
        self.receiver.receive(self.handler(live))
        item = dict(live, sentAt=T - 5000, samples={"in1.p": [T - 5000, 0]})
        with self.docs.write() as db:
            db.execute("""CREATE TRIGGER fail_review BEFORE INSERT ON received_batch_counts
                          BEGIN SELECT RAISE(ABORT, 'test'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.replay(item)
        self.assertEqual(store.backfill_stats()["frames"], 0)
        self.assertNotIn("pointReview", store.backfill_stats())
        self.assertEqual(store.latest_frame(), live)
        with self.docs.write() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM received_ingest_replay").fetchone()[0], 0)
            db.execute("DROP TRIGGER fail_review")
        self.assertEqual(self.replay(item)["written"], 1)

    def test_rollback_retention_and_range_limit(self):
        self.store.accept(frame(T))
        with self.docs.write() as db:
            db.execute("""CREATE TRIGGER fail_test BEFORE INSERT ON received_energy
                          BEGIN SELECT RAISE(ABORT, 'test'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.replay(frame(T - 2000))
        self.assertEqual(self.store.backfill_stats()["frames"], 0)
        with self.docs.write() as db:
            db.execute("DROP TRIGGER fail_test")
        for i in range(21):
            self.replay(frame(T - 2000 + i))
        stats = self.store.backfill_stats()
        self.assertEqual(stats["frames"], 21)
        self.assertEqual(len(stats["ranges"]), 20)
        self.assertTrue(all(r["counts"]["written"] == len(POINT_IDS) for r in stats["ranges"]))
        with self.store.read() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM received_batch_counts WHERE stream=?",
                                        (self.store.stream,)).fetchone()[0], 20)
        self.assertEqual(stats["ranges"][0]["start"], T - 1980)
        self.store.accept(frame(T + RETENTION))
        self.assertEqual(self.store.backfill_stats(), dict(
            frames=0, firstSampleAt=None, lastSampleAt=None, lastReceivedAt=None, ranges=[]))
        self.assertNotIn("backfillRanges", self.store.history("out1.i", "", 168, T + RETENTION))
