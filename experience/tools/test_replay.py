"""Run with python -B -X utf8 -m unittest experience.tools.test_replay."""

import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

# Discovery prepends tools/, whose monitoring.py is an export script. Resolve
# the platform's monitoring module before importing the gateway receiver.
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from experience.tools import replay
from gateway.energy import energy_frame
from gateway.model import MEASURES, POINT_IDS, bound_values, sampled_values
from received_samples import power_summary


class ReplayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with TemporaryDirectory() as tmp:
            output = Path(tmp) / "samples"
            with patch("socket.socket", side_effect=AssertionError("不应连接网络")), \
                    patch("sqlite3.connect", side_effect=AssertionError("不应连接数据库")):
                replay.export_replays(output)
            cls.samples = {key: json.loads((output / f"{key}.json").read_bytes()) for key in replay.PROJECTS}
            cls.long = {key: json.loads((output / f"{key}-history.json").read_bytes()) for key in replay.PROJECTS}
            cls.reports = {key: json.loads((output / f"{key}-reports.json").read_bytes()) for key in replay.PROJECTS}

    def test_public_sample_scope(self):
        self.assertEqual(set(self.samples), {"enterprise", "power", "solar", "storage"})
        enterprise = self.samples["enterprise"]["telemetry"]
        self.assertEqual([p["id"] for p in enterprise["points"]], list(POINT_IDS))
        power = self.samples["power"]["telemetry"]
        excluded = {"out1.rpm", "out1.torque", "out1.vibration", "out2.dimming", "out2.lux",
                    "out3.supply", "out3.ret", "out3.flow"}
        self.assertEqual({p["id"] for p in power["points"]},
                         {p for p in POINT_IDS if not p.startswith(("pv1.", "ess1."))} - excluded)
        storage = self.samples["storage"]["telemetry"]
        self.assertEqual({p["id"] for p in storage["points"]}, {p for p in POINT_IDS if p.startswith("ess1.")})
        solar = self.samples["solar"]["telemetry"]
        owners = {"pv1": "pv-east", "pv2": "pv-west"}
        self.assertEqual({c["gatewayId"] for c in solar["delivery"]["channels"]}, set(owners.values()))
        self.assertEqual({p["id"].split(".")[0] for p in solar["points"]}, set(owners))
        for p in solar["points"]:
            self.assertEqual(p["gatewayId"], owners[p["id"].split(".")[0]])

    def test_snapshot_evidence(self):
        for payload in self.samples.values():
            snapshot = payload["telemetry"]
            self.assertEqual(snapshot["source"], "simulation")
            self.assertEqual(snapshot["scenario"], "normal")
            self.assertEqual(snapshot["timestamp"], 1781578800000)
            delivery = snapshot["delivery"]
            for link in [delivery, *delivery.get("channels", [])]:
                self.assertTrue(link["connected"])
                self.assertEqual(link["mode"], snapshot["source"])
                self.assertEqual(link["lastReceivedAt"], snapshot["timestamp"])
                self.assertEqual(link["sentAt"], snapshot["timestamp"])
                self.assertEqual(link["intervalMs"], 2_000)
            for point in snapshot["points"]:
                self.assertEqual(point["time"], snapshot["timestamp"])
                self.assertEqual(point["lastValid"], dict(time=point["time"], value=point["value"]))
                self.assertIsNone(point["staleReason"])
                self.assertEqual(point["quality"], "good")
                self.assertEqual((point["name"], point["unit"]), MEASURES[point["id"].split(".")[1]])

    def test_time_series_matches_gateway(self):
        for profile, payload in self.samples.items():
            snapshot = payload["telemetry"]
            start = snapshot["timestamp"]
            self.assertEqual([row["timestamp"] for row in payload["history"]],
                             list(range(start - 86_400_000, start, 300_000)))
            self.assertEqual([row["timestamp"] for row in payload["frames"]],
                             [start + i * 2_000 for i in range(1, 121)])
            ids = [p["id"] for p in snapshot["points"]]
            first = dict(timestamp=start, values=[p["value"] for p in snapshot["points"]], energy=snapshot["energy"])
            for row in [*payload["history"], first, *payload["frames"]]:
                t = row["timestamp"]
                if profile == "solar":
                    values = bound_values(t, snapshot["site"]["bindings"])
                    summary = dict(solarKw=round(values["pv1.p"] + values["pv2.p"], 3))
                else:
                    values = sampled_values(t, "normal")
                    if profile == "enterprise":
                        summary = energy_frame(t, values["in1.p"])
                    elif profile == "power":
                        summary = dict(loadKw=values["in1.p"])
                    else:
                        summary = dict(batteryKw=values["ess1.p"], soc=values["ess1.soc"])
                self.assertEqual(row["values"], [values[p] for p in ids])
                self.assertEqual(row["energy"], dict(timestamp=t, **summary))

    def test_reject_unknown_profile_and_lossy_compaction(self):
        with self.assertRaises(KeyError):
            replay.build_replay("../other")
        readings = sampled_values(replay.START_MS, "normal")
        for value in (None, 160):
            with patch.object(replay, "sampled_values", return_value={**readings, "out1.i": value}):
                with self.assertRaisesRegex(ValueError, "out1.i"):
                    replay.build_replay("power")

    def test_weekly_columns_match_gateway(self):
        for profile, payload in self.samples.items():
            snapshot = payload["telemetry"]
            start = snapshot["timestamp"]
            archive = payload["archive"]
            self.assertEqual(archive["times"], list(range(start - 7 * replay.DAY, start - replay.DAY, 300_000)))
            self.assertEqual(set(archive["points"]), {p["id"] for p in snapshot["points"]
                                                       if p["id"].endswith(replay.WEEKLY)})
            for i in (0, 1, 287, 888, len(archive["times"]) - 1):
                t = archive["times"][i]
                source = (bound_values(t, snapshot["site"]["bindings"]) if profile == "solar"
                          else sampled_values(t, "normal"))
                values = {p: column[i] for p, column in archive["points"].items()}
                self.assertEqual(values, {p: source[p] for p in values})
                energy = {k: column[i] for k, column in archive["energy"].items()}
                self.assertEqual(dict(timestamp=t, **energy), replay._energy(profile, t, values))

    def test_replay_summaries_match_platform(self):
        for payload in self.samples.values():
            archive = payload["archive"]
            snapshot = payload["telemetry"]
            for meter, summary in payload["summaries"].items():
                i = next(i for i, p in enumerate(snapshot["points"]) if p["id"] == meter)
                pairs = list(zip(archive["times"], archive["points"][meter]))
                pairs.extend((row["timestamp"], row["values"][i]) for row in payload["history"])
                pairs.append((snapshot["timestamp"], snapshot["points"][i]["value"]))
                self.assertEqual(len(summary["states"]), len(payload["frames"])+1)
                for index, state in enumerate(summary["states"]):
                    if index:
                        row = payload["frames"][index-1]
                        pairs.append((row["timestamp"], row["values"][i]))
                    if index in (0, 1, 60, 120):
                        expected = power_summary(pairs, pairs[-1][0], 300_000, storage=meter.startswith("ess"))
                        self.assertEqual((summary["closed"] + state["tail"])[-672:], expected["trend"])
                        for key in ("today", "yesterday"):
                            self.assertEqual(state[key], expected[key])
                            self.assertEqual(state[key]["coverage"], 1)

    def test_lazy_history_matches_its_station_and_cadence(self):
        for profile, history in self.long.items():
            payload = self.samples[profile]
            telemetry = payload["telemetry"]
            self.assertEqual(history["source"], "simulation")
            self.assertEqual(history["projectId"], telemetry["site"]["projectId"])
            hourly, fine = history["segments"]
            self.assertEqual(hourly["stepMs"], 3600000)
            self.assertEqual(fine["stepMs"], 300000)
            midnight = replay.START_MS - 11 * 3600000
            self.assertEqual(hourly["start"], midnight - 365 * replay.DAY)
            self.assertEqual(hourly["end"], fine["start"])
            self.assertEqual(fine["start"], midnight - 90 * replay.DAY)
            self.assertEqual(fine["end"], payload["archive"]["times"][0])
            for segment in (hourly, fine):
                points = segment["points"]
                self.assertEqual(set(points), set(payload["archive"]["points"]))
                count = (segment["end"] - segment["start"]) // segment["stepMs"]
                self.assertTrue(all(len(values) == count for values in points.values()))
                for i in (0, count // 2, count - 1):
                    t = segment["start"] + segment["stepMs"] * i
                    values = (bound_values(t, telemetry["site"]["bindings"]) if profile == "solar"
                              else sampled_values(t, "normal"))
                    self.assertEqual({p: column[i] for p, column in points.items()}, {p: values[p] for p in points})

    def test_midnight_rollover_and_gap(self):
        midnight = replay.START_MS - 11 * 3600_000
        start = midnight - 2_000
        archive = {"times": [], "points": {"pv1.p": []}}
        history = [(start-600_000, 200), (start-300_000, None)]
        current = [(start, 10), (midnight, 20), (midnight+2_000, 40)]
        summary = replay._rollup("pv1.p", archive, history, current)
        before, edge, after = summary["states"]
        self.assertEqual(before["tail"], [None])
        self.assertEqual(edge["tail"], [15, None])
        self.assertEqual(after["tail"], [15, 30])
        self.assertEqual(edge["today"]["coverage"], 0)
        self.assertIsNone(edge["today"]["energyKwh"])
        self.assertEqual(after["today"]["coverage"], 1)
        self.assertIsNone(after["yesterday"]["energyKwh"])
        storage = replay._rollup("ess1.p", {"times": [], "points": {"ess1.p": []}}, [], current)
        self.assertEqual(storage["states"][-1]["tail"], [10, 20])

    def test_replay_report_index(self):
        numbers = set()
        for profile, index in self.reports.items():
            snapshot = self.samples[profile]["telemetry"]
            meters = {p["id"] for p in snapshot["points"] if p["id"].endswith(".p")}
            self.assertEqual(index["projectId"], snapshot["site"]["projectId"])
            self.assertEqual(len(index["items"]), 90 * len(meters))
            for item in index["items"]:
                self.assertNotIn(item["id"], numbers)
                numbers.add(item["id"])
                self.assertIn(item["pointId"], meters)
                self.assertEqual(item["trigger"], "replay")
                self.assertEqual(item["generatedAt"], snapshot["timestamp"])
                self.assertEqual(item["sampleCount"], 288)
                self.assertEqual(item["coveredMs"], replay.DAY)
                self.assertEqual(item["status"], "ready")
                self.assertNotIn("hours", item)
            for meter in meters:
                dates = [item["date"] for item in index["items"] if item["pointId"] == meter]
                self.assertEqual(len(set(dates)), 90)
                self.assertEqual(dates[0], "2026-06-15")
                self.assertEqual(dates[-1], "2026-03-18")


if __name__ == "__main__":
    unittest.main()
