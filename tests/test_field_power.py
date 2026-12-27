"""Bound field gateways integrate actual device samples, never the heartbeat clock."""
import unittest
from unittest.mock import patch

from gateway.catalog import queue_route
from gateway.client import GatewayUnavailable
from gateway.protocol import now_ms
from gateway_receiver import BACKFILL_PATH, PUSH_PATH
from monitoring import HOUR, beijing_day, day_start, report_metrics
from received_samples import ReceivedSamples
from tests import test_field_channels


class FieldPowerTests(unittest.TestCase):
    def start(self, storage=False):
        session = test_field_channels.RemoteChannels()
        self.addCleanup(session.doCleanups)
        session.start(storage)
        self.config = session.configs[0]
        self.station = session.site.monitoring
        self.store = self.station.stores["east"]
        self.point = "ess1.p" if storage else "pv1.p"
        self.base = dict(customerId="park", gatewayId="east", mode="ingest")
        self.midnight = day_start(beijing_day(now_ms()))
        self.t = self.midnight + 12 * HOUR
        for module in ("gateway_receiver", "received_samples", "multi_gateway"):
            self.enterContext(patch(module + ".now_ms", side_effect=lambda: self.t))

    def frame(self, sent, value, at=None):
        samples = {} if value is None else {self.point: [sent if at is None else at, value]}
        return dict(self.base, bindingDigest=queue_route(self.config.bindings), scenario=None,
                    sentAt=sent, samples=samples)

    def live(self, *args):
        self.config.receiver.post(PUSH_PATH, self.config.secret.encode(), self.frame(*args))

    def replay(self, frames):
        packet = dict(self.base, sentAt=self.t, frames=frames)
        return self.config.receiver.post(BACKFILL_PATH, self.config.secret.encode(), packet)["pointReview"]

    def today(self):
        return self.station.history(self.point, "kW", 24, self.t)["today"]

    def report(self, start):
        return report_metrics(self.station.daily_samples(self.point, start), start,
                              max_interval=self.station.stale_ms, storage=self.station.storage)

    def test_repeat_and_replay_repair_without_filling_from_heartbeat(self):
        self.start()
        t = self.t
        self.live(t - 4000, 1000, t - 24000)
        self.live(t, 1000, t - 24000)
        self.assertIsNone(self.today()["energyKwh"])
        self.assertEqual(self.report(self.midnight)["sampleCount"], 1)
        frames = [self.frame(at, 1000) for at in range(t - 44000, t - 24000, 4000)]
        self.assertEqual(self.replay(frames)["written"], 5)
        self.assertEqual(self.replay(frames)["written"], 0)
        self.assertEqual(self.today()["energyKwh"], 5.556)
        report = self.report(self.midnight)
        self.assertEqual((report["sampleCount"], report["coveredMs"]), (6, 20000))
        self.assertAlmostEqual(report["energyKwh"], 1000 * 20 / 3600)
        self.assertEqual(self.station.stores["west"].power_rows("pv2.p", self.midnight, t), [])

    def test_reclassification_and_conflict_are_atomic(self):
        self.start()
        t = self.t
        self.live(t, 20, t - 4000)
        frames = [self.frame(t - 8000, 100), self.frame(t - 4000, 20)]
        with self.assertRaises(GatewayUnavailable):
            self.replay([frames[0], self.frame(t - 4000, 21)])
        self.assertIsNone(self.today()["energyKwh"])
        self.replay(frames)
        self.assertEqual(self.store.power_rows(self.point, t - 8000, t), [(t - 8000, 100), (t - 4000, 20)])
        self.assertEqual(self.today()["energyKwh"], .067)
        self.assertEqual(self.report(self.midnight)["sampleCount"], 2)

    def test_replayed_gaps_and_late_matching_reading(self):
        self.start()
        t = self.t
        self.live(t, 90)
        self.replay([self.frame(t - 6000, 90), self.frame(t - 3000, None)])
        self.assertIsNone(self.today()["energyKwh"])
        self.assertEqual(self.report(self.midnight)["coveredMs"], 0)
        self.replay([self.frame(t - 2000, 90, t - 3000)])
        self.assertEqual(self.today()["energyKwh"], .15)

    def test_storage_uses_device_clock_across_midnight_and_outages(self):
        self.start(storage=True)
        t = self.t = self.midnight + 14000
        self.live(t, 0, t - 6000)
        self.replay([self.frame(t - 31000, 400), self.frame(t - 15000, -900, t - 16000),
                     self.frame(t - 4000, 450, t - 10000)])
        totals = self.today()
        self.assertEqual((totals["chargeKwh"], totals["dischargeKwh"]), (1, .5))
        report = self.report(self.midnight)
        self.assertEqual((report["coveredMs"], report["sampleCount"]), (8000, 2))
        self.assertEqual((report["chargeKwh"], report["dischargeKwh"]), (1, .5))
        self.assertEqual(self.report(self.midnight - 24 * HOUR)["chargeKwh"], .5)

    def test_upgrade_ignores_legacy_heartbeat_values_and_retains_device_time(self):
        self.start()
        t, store = self.t, self.store
        self.live(t - 4000, 90, t - 9000)
        self.live(t, 90, t - 9000)
        self.replay([self.frame(t - 13000, 90)])
        with store.documents.write() as db:
            db.execute("DROP INDEX history_power_receipts")
            db.executemany("INSERT INTO received_power VALUES (?,?,?,?)",
                           [(store.stream, self.point, sent, 90) for sent in (t - 4000, t)])
        for _ in range(2):
            fresh = ReceivedSamples(store.documents, "east", "ingest", gateway=store.gateway,
                                    devices=store.devices, point_ids=store.catalog,
                                    route=queue_route(self.config.bindings))
            self.assertEqual(fresh.power_rows(self.point, t - 20000, t), [(t - 13000, 90), (t - 9000, 90)])
            self.assertEqual(fresh.power_rows(self.point, t - 9000, t - 9000), [(t - 9000, 90)])
