"""Gateway instruments, their physical relationships and the frame boundary."""

from math import hypot, sqrt
from secrets import token_hex
import unittest
from unittest.mock import patch

from gateway.energy import energy_frame, panel_irradiance
from gateway.model import (DEVICE_NAMES, LEGACY_POINT_IDS, MEASURES, POINT_IDS,
                           legacy_sampled_values, sampled_values)
from gateway.protocol import MAX_BATCH_BYTES, SCENARIOS, encode, valid_reading
from gateway.server import GatewayServer


MIDNIGHT = 1797436800000  # Beijing, 2026-12-17
HOUR = 3_600_000
NOON = MIDNIGHT + 12 * HOUR + 123


class GatewayDensityTests(unittest.TestCase):
    def test_catalog_extends_old_order_without_replacing_old_values(self):
        self.assertEqual(len(DEVICE_NAMES), 11)
        self.assertEqual(len(POINT_IDS), 196)
        self.assertEqual(len(set(POINT_IDS)), len(POINT_IDS))
        self.assertEqual(POINT_IDS[:45], LEGACY_POINT_IDS)
        self.assertEqual({p.split(".")[0] for p in POINT_IDS}, DEVICE_NAMES.keys())
        self.assertEqual({p.split(".")[1] for p in POINT_IDS}, MEASURES.keys())
        self.assertEqual(sampled_values(NOON, "offline"), {})
        for scenario in SCENARIOS - {"offline"}:
            values = sampled_values(NOON, scenario)
            self.assertEqual(values.keys(), set(POINT_IDS))
            self.assertEqual({k: values[k] for k in LEGACY_POINT_IDS}, legacy_sampled_values(NOON, scenario))
            self.assertTrue(all(valid_reading(k, v) for k, v in values.items()))
            for device in ("hv-spare", "out4"):
                for key, value in values.items():
                    if key.startswith(device + ".") and key != device + ".temp":
                        self.assertEqual(value, 0, key)

    def test_feeders_and_workshop_respond_to_faults(self):
        normal = sampled_values(NOON, "normal")
        for scenario, device, signal in (("overload", "out1", "torque"),
                                         ("lighting_overload", "out2", "lux"),
                                         ("cooling_overload", "out3", "flow")):
            values = sampled_values(NOON, scenario)
            for measure in ("temp", "thdi", "q", "kva", signal):
                key = f"{device}.{measure}"
                self.assertGreater(values[key], normal[key])
            for d in ("in1", "out1", "out2", "out3"):
                p, q, kva = (values[f"{d}.{m}"] for m in ("p", "q", "kva"))
                self.assertAlmostEqual(kva, hypot(p, q), delta=0.001)
                self.assertAlmostEqual(kva, sqrt(3) * values["in1.u"] * values[d + ".i"] / 1000, delta=0.001)
                self.assertAlmostEqual(values[d + ".pf"], p / kva, delta=0.001)
                self.assertEqual(values[d + ".f"], values["hv-pt.f"])
                a, b = values[d + ".ua"], values[d + ".ub"]
                self.assertAlmostEqual(values[d + ".vab"], sqrt(a*a + b*b + a*b), delta=0.01)
            load = 1.163 * values["out3.flow"] * (values["out3.ret"] - values["out3.supply"])
            self.assertAlmostEqual(load, 3.6 * values["out3.p"], delta=0.15)

    def test_full_day_matches_energy_and_converter_directions(self):
        for step in range(96):
            tick = MIDNIGHT + step * HOUR // 4
            values = sampled_values(tick, "normal")
            energy = energy_frame(tick, values["in1.p"])
            self.assertEqual(values["pv1.p"], energy["solarKw"])
            self.assertEqual(values["ess1.p"], energy["batteryKw"])
            self.assertEqual(values["ess1.soc"], energy["soc"])
            self.assertLess(values["ess1.vmin"], values["ess1.udc"] / 240)
            self.assertGreater(values["ess1.vmax"], values["ess1.udc"] / 240)
            self.assertLess(values["ess1.tmin"], values["ess1.tmax"])
            for device in ("pv1", "ess1"):
                dc = values[device + ".udc"] * values[device + ".idc"] / 1000
                self.assertAlmostEqual(values[device + ".pdc"], dc, delta=0.001)
                ac = sqrt(3) * values[device + ".u"] * values[device + ".i"] / 1000
                self.assertAlmostEqual(abs(values[device + ".p"]), ac, delta=0.001)
            if values["pv1.irr"] == 0:
                for field in ("i", "p", "udc", "idc", "pdc", "eff"):
                    self.assertEqual(values["pv1." + field], 0)
            else:
                self.assertAlmostEqual(values["pv1.p"], values["pv1.pdc"] * values["pv1.eff"] / 100, delta=0.01)
            if 40 <= step < 56:
                self.assertLess(values["ess1.p"], values["ess1.pdc"])
                self.assertLess(values["ess1.idc"], 0)
            elif 70 <= step < 84:
                self.assertGreater(values["ess1.pdc"], values["ess1.p"])
                self.assertGreater(values["ess1.idc"], 0)
            else:
                self.assertEqual(values["ess1.idc"], 0)

    def test_publisher_energy_is_sampled_once_and_fits_signed_transport(self):
        with (
            GatewayServer(0, instance_id="meter", customer_id="park", secret=token_hex(32), customer_port=1) as gateway,
            patch("gateway.publisher.now_ms", return_value=NOON),
            patch("gateway.publisher.signed_post", return_value=dict(ok=True, sentAt=NOON)) as post,
            patch("gateway.energy.panel_irradiance", wraps=panel_irradiance) as irradiance,
        ):
            gateway.publisher.send("lighting_overload")
            irradiance.assert_called_once()
            frame = post.call_args.args[-1]
            self.assertLess(len(encode(frame)), MAX_BATCH_BYTES)
            self.assertEqual(set(frame["samples"]), set(POINT_IDS))
            self.assertEqual({at for at, _ in frame["samples"].values()}, {NOON})
            self.assertEqual(frame["energy"], energy_frame(NOON, frame["samples"]["in1.p"][1]))
            for field, point in (("solarKw", "pv1.p"), ("batteryKw", "ess1.p"), ("soc", "ess1.soc")):
                self.assertEqual(frame["energy"][field], frame["samples"][point][1])

    def test_direct_snapshot_uses_client_whole_second_time(self):
        with (
            GatewayServer(0, instance_id="meter", customer_id="park", secret=token_hex(32)) as gateway,
            patch("gateway.server.now_ms", return_value=NOON),
        ):
            request = dict(gatewayId="meter", customerId="park", mode="simulation", timestamp=NOON,
                           scenario="normal", nonce=token_hex(16))
            self.assertEqual(gateway.snapshot(request), sampled_values(NOON // 1000 * 1000, "normal"))
            self.assertEqual(gateway.snapshot(request | {"scenario": "offline"}), {})

    def test_ingest_validates_new_instruments_and_never_synthesizes_neighbors(self):
        supplied = {"ess1.p": -60, "ess1.idc": -76.3, "pv1.panel": -3, "out3.q": -1.2}
        with GatewayServer(0, instance_id="meter", customer_id="park", secret=token_hex(32),
                           mode="ingest") as gateway, patch("gateway.server.now_ms", return_value=NOON):
            for bad in ({"ess1.soc": 101}, {"ess1.soh": -1}, {"in1.pf": 1.1}, {"pv1.irr": -5},
                        {"ess1.i": -1}, {"pv1.eff": True}, {"pv1.udc": float("nan")}):
                with self.assertRaises(ValueError):
                    gateway.ingest(dict(customerId="park", timestamp=NOON, values=supplied | bad))
            self.assertEqual(gateway.sample(NOON, None), {})
            gateway.ingest(dict(customerId="park", timestamp=NOON, values=supplied))
            self.assertEqual(gateway.sample(NOON + 1000, None), {k: (NOON, v) for k, v in supplied.items()})
