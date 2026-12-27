"""Only disposable loopback simulation and SQLite stores, no devices or real credentials."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch

from gateway.client import GatewayClient, GatewayUnavailable, signed_post
from gateway.local_controls import CONTROL_PATH, SWITCH_POINTS, LocalControls
from gateway.model import MEASURES, POINT_IDS, sampled_values
from gateway.point_table import EDITABLE, TABLE_PATH, PointTable, model_signature, read_simulator_settings
from gateway.protocol import now_ms, valid_reading
from gateway.server import GatewayServer
from received_samples import ReceivedSamples, RETENTION
from server import DocumentStore, HuinengServer, Handler, ROOT


def publish(version=0, **changes):
    return dict(dict(action="publish", actor="运维", note="模拟温度倍率调整",
                     requestId=token_hex(16), expectedVersion=version,
                     entries=[dict(pointId="out1.temp", scale=1.1, offset=-1)]), **changes)


def rollback(current, version):
    return dict(action="rollback", actor="运维", note="恢复旧点表",
                requestId=token_hex(16), expectedVersion=current, version=version)


def switch(sample, point="out1.s", expected=1, **changes):
    return dict(dict(requestId=token_hex(16), pointId=point, expected=expected,
                     target=1 - expected, sampleTime=sample, expiresAt=now_ms() + 5000), **changes)


class GatewayControls(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.db = self.root / "settings.sqlite3"
        self.key = token_hex(32)
        self.enterContext(patch.object(Handler, "log_request"))

    def start(self, server):
        self.enterContext(server)
        thread = Thread(target=server.serve_forever, args=(.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        return server

    def pair(self, *, cache=False):
        config = dict(id="meter", port=1, secret=self.key, push=True, mode="simulation", intervalMs=120)
        self.station = self.start(HuinengServer(0, self.root / "station.db", instance_id="park", gateway=config))
        self.gateway = self.start(GatewayServer(
            0, instance_id="meter", customer_id="park", secret=self.key, interval_ms=120,
            customer_port=self.station.server_port, point_table_path=self.db,
            outbox_path=self.root / "queue.db" if cache else None))
        self.client = GatewayClient("park", dict(config, port=self.gateway.server_port))
        return self.wait_frame()

    def wait_frame(self, predicate=lambda frame: True):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            frame = self.station.monitoring.latest_frame()
            if (frame and predicate(frame) and self.gateway.publisher.last_delivered
                    and self.gateway.publisher.last_delivered >= frame["sentAt"] and now_ms() > frame["sentAt"]):
                return frame
            time.sleep(.01)
        self.fail("No matching signed live frame")

    def test_acknowledgement_is_followed_by_physical_simulation_and_restoration(self):
        frame = self.pair()
        self.assertNotIn("pointTableVersion", frame)
        self.assertEqual({p: v for p, (_, v) in frame["samples"].items()},
                         sampled_values(frame["sentAt"], "normal"))
        for point in sorted(SWITCH_POINTS):
            cmd = switch(frame["sentAt"], point)
            reply = self.client.control(cmd)
            self.assertTrue(reply["accepted"], reply)
            self.assertEqual(self.client.control(cmd), reply)
            self.assertFalse(self.client.control(dict(cmd, pointId="out2.s" if point == "out1.s"
                                                       else "out1.s"))["accepted"])
            frame = self.wait_frame(lambda f: f["sentAt"] > reply["acceptedAt"])
            values = {p: v for p, (_, v) in frame["samples"].items()}
            base = sampled_values(frame["sentAt"], "normal")
            self.assertEqual(base.keys(), values.keys())
            self.assertTrue(all(valid_reading(p, v) for p, v in values.items()))
            self.assertTrue(all(values[p] == base[p] for p in values if p.startswith(("pv1.", "ess1.", "out4."))))
            if point == "out1.s":
                self.assertTrue(all(values[p] == base[p] for p in values if p.startswith(("out2.", "out3."))))
            for measure in ("s", "i", "ia", "ib", "ic", "p", "q", "pf", "kva", "f", "vab"):
                self.assertEqual(values[point[:-1] + measure], 0)
            self.assertEqual(values["in1.p"], round(sum(values[f"out{n}.p"] for n in (1, 2, 3)), 1))
            self.assertEqual(frame["energy"]["loadKw"], values["in1.p"])
        self.assertEqual([values[p] for p in ("in1.p", "in1.i", "hv-t1.ia", "hv-in.p", "out1.rpm",
                                              "out2.dimming", "out3.flow")], [0] * 7)
        self.assertEqual(LocalControls(self.db, "meter", "park").opened, SWITCH_POINTS)
        with self.assertRaises(GatewayUnavailable):
            self.client.set_scenario("overload")
        for point in sorted(SWITCH_POINTS):
            reply = self.client.control(switch(frame["sentAt"], point, 0))
            self.assertTrue(reply["accepted"])
            frame = self.wait_frame(lambda f: f["sentAt"] > reply["acceptedAt"])
        self.assertEqual({p: v for p, (_, v) in frame["samples"].items()},
                         sampled_values(frame["sentAt"], "normal"))
        self.client.set_scenario("overload")
        frame = self.wait_frame(lambda f: f["scenario"] == "overload")
        self.assertFalse(self.client.control(switch(frame["sentAt"]))["accepted"])

    def test_controls_reject_stale_conflicting_concurrent_and_unauthenticated_requests(self):
        frame = self.pair()
        sample = frame["sentAt"]
        for command in (switch(sample, expected=0), switch(sample, expiresAt=sample + 1),
                        switch(sample - 1), switch(sample - 8000)):
            self.assertFalse(self.client.control(command)["accepted"])
        for command in (switch(sample, "in1.s"), switch(sample, "hv-t1.s"), switch(sample, target=False)):
            with self.assertRaises(GatewayUnavailable):
                self.client.control(command)
        port = self.gateway.server_port
        envelope = dict(customerId="park", gatewayId="meter", timestamp=now_ms(), mode="simulation",
                        endpoint=CONTROL_PATH, nonce=token_hex(16), command=switch(sample))
        for key, data in ((b"wrong", envelope), (self.gateway.key, dict(envelope, customerId="other")),
                          (self.gateway.key, dict(envelope, timestamp=now_ms() - 2100)),
                          (self.gateway.key, dict(envelope, endpoint=TABLE_PATH))):
            with self.assertRaises(GatewayUnavailable):
                signed_post(port, CONTROL_PATH, key, data)
        with ThreadPoolExecutor(4) as pool:
            replies = list(pool.map(self.client.control, [switch(sample) for _ in range(4)]))
        self.assertEqual(sum(r["accepted"] for r in replies), 1)
        self.assertEqual(self.gateway.local_controls.opened, {"out1.s"})
        with self.assertRaises(ValueError):
            LocalControls(self.db, "other", "park")

    def test_publish_concurrency_restoration_and_rollback_are_immutable(self):
        self.pair()
        self.assertEqual(self.client.point_table(dict(action="status")),
                         dict(ok=True, version=0, entries=[], history=[], editable=list(EDITABLE)))
        commands = [publish() for _ in range(4)]
        with ThreadPoolExecutor(4) as pool:
            replies = list(pool.map(self.client.point_table, commands))
        self.assertEqual(sum(r["ok"] for r in replies), 1)
        self.assertTrue(all(r["status"] == 409 for r in replies if not r["ok"]))
        first = next(cmd for cmd, reply in zip(commands, replies) if reply["ok"])
        version = self.client.point_table(first)
        self.assertEqual(version["version"], 1)
        self.assertEqual(self.client.point_table(dict(first, actor="他人"))["status"], 409)
        frame = self.wait_frame(lambda f: f.get("pointTableVersion") == 1)
        expected = sampled_values(frame["sentAt"], "normal")
        expected["out1.temp"] = round(expected["out1.temp"] * 1.1 - 1, 6)
        self.assertEqual({p: v for p, (_, v) in frame["samples"].items()}, expected)
        self.assertEqual(self.station.receiver.committed()["delivery"]["pointTableVersion"], 1)
        self.assertEqual(self.gateway.publisher.status()["pointTable"],
                         dict(version=1, conflict=False, acknowledgedVersion=1))
        self.assertEqual(PointTable(self.db, "meter", "park").execute(dict(action="status"), now_ms()), version)
        with self.assertRaises(ValueError):
            PointTable(self.db, "meter", "another")
        self.assertEqual(self.client.point_table(rollback(1, 0))["version"], 2)
        frame = self.wait_frame(lambda f: f.get("pointTableVersion") == 2)
        self.assertEqual({p: v for p, (_, v) in frame["samples"].items()},
                         sampled_values(frame["sentAt"], "normal"))
        restored = self.client.point_table(rollback(2, 1))
        self.assertEqual(restored["entries"], first["entries"])
        self.assertEqual([h["restoredFrom"] for h in restored["history"]], [1, 0, None])
        self.assertEqual(self.client.point_table(first), restored)

    def test_table_validation_history_limit_and_failed_write(self):
        self.pair()
        entry = publish()["entries"][0]
        for entries in ([dict(entry, pointId="out1.s")], [dict(entry, pointId="in1.p")],
                        [dict(entry, scale=0)], [dict(entry, offset=-3)], [dict(entry, offset=True)],
                        [dict(entry, scale=1.0000001)], [entry, entry], [entry] * 17, None):
            self.assertEqual(self.client.point_table(publish(entries=entries))["status"], 400)
        for command in (publish(expectedVersion=True), publish(actor=" "), publish(note="x" * 121),
                        publish(requestId=""), publish(extra=False)):
            self.assertEqual(self.client.point_table(command)["status"], 400)
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("""CREATE TRIGGER fail AFTER INSERT ON simulator_table
                          BEGIN SELECT RAISE(ABORT, 'test'); END""")
        with self.assertRaises(GatewayUnavailable):
            self.client.point_table(publish())
        self.assertEqual(self.gateway.point_table.version, 0)
        self.assertEqual(self.gateway.point_table.transforms, ())
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("DROP TRIGGER fail")
        entries = [dict(pointId=p, scale=.5, offset=-2) for p in EDITABLE[:16]]
        for index in range(11):
            state = self.client.point_table(publish(index, actor="试" * 64, note="验" * 120, entries=entries))
        self.assertEqual([r["version"] for r in state["history"]], list(range(11, 1, -1)))
        self.assertEqual(self.client.point_table(rollback(11, 1))["status"], 404)
        self.assertEqual(self.client.point_table(rollback(11, 11))["status"], 409)
        self.assertEqual(self.client.point_table(rollback(11, 0))["entries"], [])

    def test_versions_survive_disconnected_queue_and_signed_replay(self):
        frame = self.pair(cache=True)
        self.client.edge_link("pause")
        self.assertFalse(self.client.control(switch(frame["sentAt"]))["accepted"])
        self.assertEqual(self.client.point_table(publish())["version"], 1)
        queue = self.gateway.publisher.outbox

        def queued(version):
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline:
                batch = queue.batch(now_ms() + 1, now_ms())
                for item in batch["frames"]:
                    if item.get("pointTableVersion") == version:
                        return item
                time.sleep(.02)
            self.fail("No matching queued frame")

        initial = queued(1)
        self.assertEqual(self.client.point_table(rollback(1, 0))["version"], 2)
        restored = queued(2)
        self.assertEqual(queued(1), initial)
        for item, calibrated in ((initial, True), (restored, False)):
            at = item["sentAt"]
            base = sampled_values(at, "normal")["out1.temp"]
            self.assertEqual(item["samples"]["out1.temp"], [at, round(base * 1.1 - 1, 6) if calibrated else base])
        self.client.edge_link("resume")
        self.wait_frame(lambda f: f.get("pointTableVersion") == 2 and f["sentAt"] > restored["sentAt"])
        deadline = time.monotonic() + 4
        while queue.status()["replayed"] < 2 and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertGreaterEqual(queue.status()["replayed"], 2)
        self.assertEqual(self.station.receiver.committed()["delivery"]["pointTableVersion"], 2)
        for invalid in (0, -1, True, 1.5, "1", 2**53):
            with self.assertRaises(ValueError):
                self.station.receiver.validate(dict(restored, pointTableVersion=invalid))

    def test_ingest_and_pull_have_no_control_route_or_configuration(self):
        for mode, port in (("simulation", None), ("ingest", 1)):
            with self.subTest(mode=mode), GatewayServer(
                    0, instance_id="meter", customer_id="park", mode=mode, secret=self.key,
                    customer_port=port, point_table_path=self.db) as gateway:
                self.assertIsNone(gateway.local_controls)
                self.assertIsNone(gateway.point_table)
                self.assertFalse(self.db.exists())
        client = GatewayClient("park", dict(id="meter", port=1, secret=self.key, mode="ingest"))
        with patch("gateway.client.signed_post") as call:
            with self.assertRaises(GatewayUnavailable):
                client.control(switch(now_ms() - 1))
            with self.assertRaises(GatewayUnavailable):
                client.point_table(publish())
            call.assert_not_called()

    def test_restart_restores_breakers_and_table_before_first_sample(self):
        def gateway():
            return GatewayServer(0, instance_id="meter", customer_id="park", secret=self.key,
                                 customer_port=1, point_table_path=self.db)

        self.assertEqual(read_simulator_settings(self.db, "meter", "park"), (frozenset(), frozenset()))
        self.assertFalse(self.db.exists())
        with gateway() as first:
            sample = now_ms() - 100
            first.sample(sample, "normal")
            first.publisher.last_delivered = sample
            first.publisher.awaiting_live = False
            cmd = switch(sample)
            receipt = first.local_controls.execute(cmd, first.publisher, now_ms)
            self.assertTrue(receipt["accepted"])
            first.point_table.execute(publish(), now_ms())
        self.assertEqual(read_simulator_settings(self.db, "meter", "park"),
                         (frozenset({"out1.s"}), frozenset({"out1.temp"})))
        with self.assertRaises(ValueError):
            read_simulator_settings(self.db, "meter", "another")
        invalid = self.root / "malformed.db"
        invalid.write_bytes(b"invalid")
        with self.assertRaises(ValueError):
            read_simulator_settings(invalid, "meter", "park")
        with gateway() as again:
            self.assertEqual(again.local_controls.execute(cmd, again.publisher, now_ms), receipt)
            frame = again.publisher._sample("normal")
            self.assertEqual(frame["pointTableVersion"], 1)
            self.assertEqual(frame["samples"]["out1.s"][1], 0)
            self.assertEqual(frame["samples"]["out1.p"][1], 0)
            temp = sampled_values(frame["sentAt"], "normal")["out1.temp"]
            self.assertEqual(frame["samples"]["out1.temp"][1], round(temp * 1.1 - 1, 6))

    def test_model_change_disables_incompatible_calibration_but_preserves_sampling(self):
        options = dict(instance_id="meter", customer_id="park", secret=self.key,
                       point_table_path=self.db, customer_port=1)
        with GatewayServer(0, **options) as initial:
            state = initial.point_table.execute(publish(), now_ms())
        points = [dict(pointId=p, name=MEASURES[p.split(".")[1]][0],
                       unit=MEASURES[p.split(".")[1]][1], editable=p in EDITABLE)
                  for p in POINT_IDS if p.startswith("out1.")]
        original = {"out1": model_signature(points)}
        self.assertEqual(state["history"][0]["schemas"], original)
        with patch.dict(MEASURES, temp=("设备温度", "K")), GatewayServer(0, **options) as changed:
            state = changed.point_table.execute(dict(action="status"), now_ms())
            self.assertIn("conflict", state)
            self.assertEqual(changed.publisher.status()["pointTable"],
                             dict(version=1, conflict=True, acknowledgedVersion=None))
            self.assertEqual(state["history"][0]["schemas"], original)
            frame = changed.publisher._sample("normal")
            self.assertNotIn("pointTableVersion", frame)
            self.assertEqual(sampled_values(frame["sentAt"], "normal")["out1.temp"],
                             frame["samples"]["out1.temp"][1])
            self.assertTrue(changed.point_table.execute(rollback(1, 0), now_ms())["ok"])
            conflict = changed.point_table.execute(rollback(2, 1), now_ms())
            self.assertEqual(conflict["status"], 409)
            new = changed.point_table.execute(publish(2), now_ms())
            self.assertNotIn("conflict", new)
            self.assertEqual(changed.publisher.status()["pointTable"],
                             dict(version=3, conflict=False, acknowledgedVersion=None))
            self.assertNotEqual(new["history"][0]["schemas"], original)

    def test_point_table_readback_tracks_receipts_not_edits(self):
        with GatewayServer(0, instance_id="meter", customer_id="park", secret=self.key,
                           point_table_path=self.db, customer_port=1) as gateway:
            sender = gateway.publisher
            frame = sender._sample("normal")
            gateway.point_table.execute(publish(), now_ms())
            with patch.object(sender, "_post", return_value=dict(ok=True, sentAt=frame["sentAt"])):
                sender._post_live(frame)
            self.assertEqual(sender.status()["pointTable"],
                             dict(version=1, conflict=False, acknowledgedVersion=0))

    def test_prelaunch_demo_history_never_applies_current_table(self):
        self.pair()
        state = self.client.point_table(publish(entries=[dict(pointId="pv1.u", scale=1.5, offset=.5)]))
        self.assertTrue(state["ok"])
        frame = self.wait_frame(lambda f: f.get("pointTableVersion") == 1)
        old = frame["sentAt"] // 300_000 * 300_000 - 1_800_000
        times = range(old, old + 1_500_000, 300_000)
        actual = self.client.demo_history(("pv1.u",), frame["sentAt"], times)
        self.assertEqual(actual, [(t, (sampled_values(t, "normal")["pv1.u"],)) for t in times])

    def test_short_calibration_and_load_edges_survive_rollover_backfill_and_restart(self):
        docs = DocumentStore(self.root / "site.db", ROOT / "seed.json")
        at = 1_800_000_000_000

        def reopen():
            store = ReceivedSamples(docs, "meter", "simulation")
            store.point_scope = frozenset({"out1.temp", "out1.s", "out1.i", "out1.p", "in1.p"})
            return store

        def frame(ms, version, closed=1):
            values = {"out1.temp": 15 + version, "out1.s": closed, "out1.i": 20 * closed,
                      "out1.p": 10 * closed, "in1.p": 30 + 10 * closed}
            item = dict(customerId="park", gatewayId="meter", mode="simulation", scenario="normal",
                        sentAt=at + ms, samples={p: [at + ms, v] for p, v in values.items()})
            return dict(item, pointTableVersion=version) if version else item

        store = reopen()
        for ms, version, closed in ((0, 0, 1), (500, 0, 1), (1000, 1, 1), (1500, 1, 0),
                                    (2000, 2, 0), (2500, 2, 1), (3500, 2, 1), (6000, 4, 1),
                                    (7000, 4, 1), (11_000, 4, 1)):
            self.assertTrue(store.accept(frame(ms, version, closed)))
        store = reopen()
        replay = [frame(4000, 2), frame(4500, 3), frame(5000, 3), frame(5500, 4)]
        for _ in range(2):
            self.assertTrue(store.accept_backfill(replay, at + 12_000))
        self.assertFalse(store.accept_backfill([frame(5000, 4)], at + 12_000))
        self.assertEqual(store.latest_frame(), frame(11_000, 4))
        with store.read() as db:
            rows = db.execute("SELECT sent,version FROM received_table_version ORDER BY sent").fetchall()
        self.assertEqual(rows, [(at + 1000, 1), (at + 2000, 2), (at + 4500, 3), (at + 5500, 4)])
        for point, expected in (("out1.temp", {500: 15, 1000: 16, 1500: 16, 2000: 17, 4500: 18, 5500: 19}),
                                ("out1.i", {1000: 20, 1500: 0, 2000: 0, 2500: 20}),
                                ("in1.p", {1000: 40, 1500: 30, 2000: 30, 2500: 40})):
            hist = store.history(point, "", 24, at + 12_000)
            values = {item["time"] - at: item["value"] for item in hist["samples"]}
            self.assertEqual({t: values[t] for t in expected}, expected)
        self.assertTrue(store.accept(frame(RETENTION + 6300, 4)))
        with store.read() as db:
            self.assertEqual(db.execute("SELECT sent,version FROM received_table_version").fetchall(),
                             [(at + 7000, 4)])


if __name__ == "__main__":
    unittest.main()
