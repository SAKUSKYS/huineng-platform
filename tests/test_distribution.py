"""Single-site workbenches, isolated customer databases and signed gateway frames."""

from contextlib import closing, contextmanager
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from customer_accounts import BUILTIN_GROUPS
from gateway.energy import energy_frame
from gateway.model import DEVICE_NAMES, LEGACY_DEVICE_NAMES, sampled_values
from gateway.protocol import SIGNATURE, encode, now_ms, signature
from gateway.server import GatewayServer
from gateway_receiver import PUSH_PATH
from server import Handler, HOST, HuinengServer, MANIFEST, ROOT


SPEC = json.loads((ROOT / "projects/power-room/project.json").read_text(encoding="utf-8"))
INVENTORY = SPEC["inventory"]
OLD = dict(projectId="power-room", release="1.0.1", frontendVersion="1.0.1", backendVersion="0.6.1",
           schemaVersion="1", managementApi="v1", digest="a" * 64, inventory=INVENTORY,
           modules=["overview", "devices", "points", "history", "alarms", "display"])
ROOM = dict(SPEC, release=SPEC["initialRelease"], digest="b" * 64)


def clone(profile):
    path = (Path(__file__).with_name("fixtures") / "solar-single.json" if profile == "solar"
            else ROOT / f"projects/{profile}-station/project.json")
    spec = json.loads(path.read_text(encoding="utf-8"))
    return dict(spec, projectId=profile + "-copy", release=spec["initialRelease"], digest="c" * 64)


SOLAR, STORAGE = clone("solar"), clone("storage")


class DistributionTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.key = token_hex(32)
        self.auth = {}

    @contextmanager
    def station(self, release=ROOM, mode="simulation"):
        self.instance = release["projectId"]
        # Signed test pushes below control the first committed frame. The
        # history requests still go through a real independent loopback server.
        backend = self.enterContext(GatewayServer(0, instance_id=self.instance + "-gateway",
                                                  customer_id=self.instance, secret=self.key, mode=mode))
        runner = Thread(target=backend.serve_forever, args=(0.01,))
        runner.start()
        self.addCleanup(runner.join)
        self.addCleanup(backend.shutdown)
        self.gateway = backend
        gateway = dict(id=backend.instance_id, port=backend.server_port, mode=mode, secret=self.key, push=True)
        with HuinengServer(0, self.root / (self.instance + ".db"), instance_id=self.instance, gateway=gateway,
                           dist=self.root / "web") as server:
            server.project_release = release
            self.port = server.server_port
            thread = Thread(target=server.serve_forever, args=(0.01,))
            thread.start()
            try:
                yield server
            finally:
                server.shutdown()
                thread.join()

    def request(self, path, method="GET", body=None, expected=200, **headers):
        if path != PUSH_PATH:
            headers = dict(self.auth, Origin=f"http://{HOST}:{self.port}") | headers
        if body is not None:
            body = encode(body)
            headers["Content-Type"] = "application/json"
        with closing(HTTPConnection(HOST, self.port, timeout=4)) as client:
            client.request(method, path, body=body, headers=headers)
            with client.getresponse() as response:
                raw = response.read()
                self.assertEqual(response.status, expected, (path, raw[:200]))
                if expected == 302:
                    return response.getheader("Location")
                result = json.loads(raw)
                if path in ("/api/session/setup", "/api/session/login", "/api/session/password") and expected == 200:
                    self.auth = {"Cookie": response.getheader("Set-Cookie").split(";", 1)[0],
                                 "X-CSRF-Token": result["csrfToken"]}
                return result

    def push(self, at, scenario="normal"):
        readings = sampled_values(at, scenario)
        frame = dict(gatewayId=self.instance + "-gateway", customerId=self.instance, mode="simulation", scenario=scenario,
                     sentAt=at, samples={point: [at, value] for point, value in readings.items()})
        if readings:
            frame["energy"] = energy_frame(at, readings["in1.p"])
        self.request(PUSH_PATH, "POST", frame, **{SIGNATURE: signature(self.key.encode(), encode(frame))})
        return readings

    def test_renewable_inventory_and_simulated_history(self):
        for release, device, foreign, fields in ((SOLAR, "pv1", "ess1", {"solarKw": "p"}),
                                                  (STORAGE, "ess1", "pv1", {"batteryKw": "p", "soc": "soc"})):
            with self.subTest(device=device), self.station(release) as station:
                self.assertIsNone(self.request("/api/telemetry")["energy"])
                self.assertEqual(self.request("/api/energy-history")["samples"], [])
                at = now_ms() - 200
                readings = self.push(at)
                self.push(at)
                telemetry = self.request("/api/telemetry")
                expected = dict(timestamp=at, **{key: readings[device + "." + p] for key, p in fields.items()})
                self.assertEqual(telemetry["energy"], expected)
                self.assertEqual(telemetry["delivery"]["frames"], 1)
                ids = {p for p in readings if p.startswith(device + ".")}
                self.assertEqual({p["id"] for p in telemetry["points"]}, ids)
                frame = station.monitoring.latest_frame()
                self.assertEqual(set(frame["samples"]), ids)
                self.assertEqual(set(frame["energy"]), set(fields))
                site, = self.request("/api/service-inventory")["sites"]
                self.assertEqual(site["id"], release["inventory"]["siteId"])
                item, = site["devices"]
                self.assertEqual(item["id"], device)
                self.assertEqual({p["id"] for p in item["points"]}, ids)
                self.request("/api/history?point=" + foreign + ".p", expected=400)
                self.request("/api/energy-history?siteId=other", expected=404)
                for path in ("/api/live", "/api/example", "/api/draft"):
                    self.request(path, expected=404)
                with patch.object(station.site_forecasts, "get", return_value={}):
                    self.request("/api/site-solar?siteId=%40current-station", expected=200 if release == SOLAR else 404)
                before = station.store.path.read_bytes()
                result = self.request("/api/energy-history?hours=168")
                self.assertEqual(result["source"], "simulation")
                rows = result["samples"]
                self.assertGreaterEqual(len(rows), 2016)
                self.assertEqual(rows[-1], expected)
                self.assertTrue(all(set(r) == set(expected) for r in rows))
                self.assertTrue(all(0 < b["timestamp"] - a["timestamp"] <= 300000 for a, b in zip(rows, rows[1:])))
                self.assertGreater(max(row[next(iter(fields))] for row in rows), 0)
                for point in ids:
                    data = self.request("/api/history?hours=24&resolution=5m&point=" + point)
                    self.assertEqual((data["source"], data["transport"], data["stepMs"]), ("simulation", "push", 300000))
                    samples = {r["time"]: r["value"] for r in data["samples"] if r["value"] is not None}
                    self.assertGreaterEqual(len(samples), 288)
                    self.assertEqual(samples[at], readings[point])
                    tick = rows[-100]["timestamp"]
                    self.assertEqual(samples[tick], sampled_values(tick, "normal")[point])
                self.assertEqual(station.store.path.read_bytes(), before)
                self.request("/api/session/setup", "POST", dict(username="admin", name="管理员", password=token_hex(12)))
                self.assertEqual(self.request("/api/service-inventory")["access"], "restricted")
                self.assertEqual([d["id"] for d in self.request("/api/assets")["devices"]], [device])
                self.assertEqual(self.request("/api/workorders")["devices"], [DEVICE_NAMES[device]])
                self.request("/api/workorders", "POST", dict(title="检查", description="巡检", device=DEVICE_NAMES[foreign]), 400)
                self.push(at + 50, "offline")
                self.assertIsNone(self.request("/api/telemetry")["energy"])
                event, = self.request("/api/alarms")["events"]
                self.assertEqual(event["device"], site["name"])
                self.request("/api/workorders", "POST", dict(title="检查", description="通信", alarmId=event["id"]), 201)
                self.push(at + 100)
                self.assertTrue(self.request("/api/energy-history")["samples"][-1]["gapBefore"])

    def test_history_needs_a_gateway_and_does_not_bridge_outages(self):
        with self.station(SOLAR) as station:
            at = now_ms() - 1000
            self.push(at)
            store = station.monitoring
            with patch.object(self.gateway, "demo_history", wraps=self.gateway.demo_history) as query:
                before = store.energy_history(24, at)
                self.assertGreater(len(before), 280)
                calls = query.call_count
                self.assertEqual(calls, 2)
                self.assertEqual(store.energy_history(24, at), before)
                self.assertEqual(query.call_count, calls)
            self.gateway.shutdown()
            # A different, previously unread channel has no local fallback.
            rows = store.history("pv1.irr", "W/m²", 24, at)["samples"]
            self.assertEqual([r["time"] for r in rows if r["value"] is not None], [at])
            later = store.history("pv1.irr", "W/m²", 1, at + 2 * 3600000)["samples"]
            self.assertTrue(all(r["value"] is None for r in later))

    def test_gateway_reads_do_not_hold_the_station_database(self):
        with self.station(SOLAR) as station:
            at = now_ms() - 1000
            self.push(at)
            client = station.receiver.gateway
            history = client.demo_history

            def check_unlocked(*args):
                with closing(sqlite3.connect(station.store.path, timeout=0.5)) as connection:
                    connection.execute("BEGIN EXCLUSIVE")
                    connection.rollback()
                return history(*args)

            with patch.object(client, "demo_history", side_effect=check_unlocked) as query:
                station.monitoring.history("pv1.p", "kW", 1, at)
                station.monitoring.energy_history(24, at)
                self.assertEqual(query.call_count, 2)

    def test_no_simulation_in_ingest_or_after_an_outage(self):
        with self.station(SOLAR):
            at = now_ms() - 500
            self.push(at)
        with self.station(SOLAR) as station:
            later = at + 3600000
            rows = station.monitoring.energy_history(24, later)
            self.assertEqual(rows[-1]["timestamp"], at)
            data = station.monitoring.history("pv1.p", "kW", 1, later)
            self.assertEqual([r["time"] for r in data["samples"] if r["value"] is not None], [at])
        with self.station(SOLAR, mode="ingest") as station, patch("gateway.client.GatewayClient.demo_history", side_effect=AssertionError):
            frame = dict(gatewayId=self.instance + "-gateway", customerId=self.instance, mode="ingest", scenario=None,
                         sentAt=at, samples={"pv1.p": [at, 10], "ess1.p": [at, 30]})
            self.request(PUSH_PATH, "POST", frame, **{SIGNATURE: signature(self.key.encode(), encode(frame))})
            self.assertEqual(self.request("/api/energy-history"), dict(source="ingest", samples=[]))
            self.assertEqual(set(station.monitoring.latest_frame()["samples"]), {"pv1.p"})
            self.assertEqual([r for r in self.request("/api/history?point=pv1.p")["samples"] if r["value"] is not None],
                             [dict(time=at, value=10)])

    def test_upgraded_display_account_keeps_its_history_and_site_restrictions(self):
        login = {"username": "display", "password": token_hex(12)}
        with self.station(OLD):
            self.request("/api/session/setup", "POST", dict(username="admin", name="管理员", password=token_hex(12)))
            admin = self.auth
            # The old screen preset was the viewer group minus every right except monitor.view.
            denials = sorted(set(BUILTIN_GROUPS["viewer"][1]) - {"monitor.view"})
            account = self.request("/api/accounts", "POST", dict(login, name="值守屏", groupId="viewer",
                                  grants=[], denials=denials), 201)
            self.auth = {}
            self.request("/api/session/login", "POST", login)
            self.request("/api/telemetry", expected=403)
            self.request("/api/session/password", "POST", dict(currentPassword=login["password"],
                                                              newPassword=token_hex(12)))
            self.request("/api/history?point=in1.p", expected=403)

        with self.station():
            self.push(now_ms() - 300)
            self.assertEqual(self.request("/api/session")["user"]["permissions"], ["monitor.view"])
            self.assertEqual(len(self.request("/api/telemetry")["points"]), 148)
            for path in ("/api/history?point=in1.p", "/api/live", "/api/draft", "/api/alarms",
                         "/api/audit", "/api/organization", "/api/workorders"):
                self.request(path, expected=403)
            account.update(denials=[], siteScope=["@current-station"])
            self.request("/api/accounts", "PUT", account, **admin)
            self.request("/api/history?point=in1.p&siteId=%40current-station")
            self.request("/api/live")
            self.request("/api/draft", expected=403)
            self.request("/api/alarms/acknowledge", "POST", dict(id="simulation-1"), 403)
            self.request("/api/accounts", "PUT", dict(account, siteScope=[]), **admin)
            for path in ("/api/telemetry", "/api/history?point=in1.p", "/api/live", "/api/alarms"):
                self.assertEqual(self.request(path, expected=403)["code"], "site_scope_denied")

    def test_upgrade_keeps_account_history_and_operations(self):
        at = now_ms() - 1500
        with self.station(OLD) as old:
            routes = self.request(MANIFEST)["routes"]
            self.assertEqual(routes, dict(device="devices", point="history", display="display"))
            for path in ("/api/workorders", "/api/live", "/api/notifications/preferences"):
                self.request(path, expected=404)
            readings = self.push(at)
            self.assertIn("pv1.p", old.monitoring.latest_frame()["samples"])
            self.request("/api/session/setup", "POST", dict(username="duty", name="配电值班", password=token_hex(12)))

        with self.station() as station:
            self.assertEqual(self.request("/api/session")["user"]["username"], "duty")
            self.assertEqual(self.request("/api/service-inventory")["access"], "restricted")
            self.assertEqual(len(self.request("/api/telemetry")["points"]), 148)
            # A gateway can retry its last full frame across the restart.
            self.push(at)
            self.assertEqual(station.monitoring.stats()["frames"], 1)
            self.push(at + 500, "offline")
            self.push(at + 1000)
            history = self.request("/api/history?point=hv-t1.kva&hours=1&recent=1")
            self.assertIn(dict(time=at, value=readings["hv-t1.kva"]), history["recent"])
            self.assertNotIn("energy", station.monitoring.latest_frame())
            directory = self.request("/api/assets")
            self.assertEqual({d["id"] for d in directory["devices"]}, set(LEGACY_DEVICE_NAMES))
            self.assertEqual({a["id"] for a in directory["areas"]}, {"@local-low", "@local-high"})
            for path in ("/api/organization", "/api/accounts", "/api/permission-groups", "/api/audit",
                         "/api/spare-parts", "/api/inspection-records", "/api/example", "/api/map-config"):
                self.request(path)
            self.request("/api/notifications/preferences", "PUT", dict(levels=[2, 3]))
            alarm = self.request("/api/alarms")["events"][0]
            ack = self.request("/api/alarms/acknowledge", "POST", dict(id=alarm["id"]))
            self.assertEqual(ack["device"], INVENTORY["name"])
            form = dict(title="排查通信", description="核对回路状态")
            self.request("/api/workorders", "POST", dict(form, device=DEVICE_NAMES["pv1"]), 400)
            order = self.request("/api/workorders", "POST", dict(form, alarmId=alarm["id"]), 201)
            self.assertEqual(order["device"], INVENTORY["name"])
            self.request("/api/inspections", "POST", dict(device=DEVICE_NAMES["in1"], name="巡检",
                         checklist="检查进线", intervalDays=2, nextDue=at), 201)
            for path in ("/api/workorders", "/api/inspections"):
                self.assertEqual(set(self.request(path)["devices"]), set(LEGACY_DEVICE_NAMES.values()))
            self.request("/api/publish", "POST", dict(revision=1), 403, **{"X-CSRF-Token": ""})
            self.request("/api/publish", "POST", dict(revision=1))

        with self.station():
            self.assertEqual(self.request("/api/live")["version"], 2)
            self.assertEqual(self.request("/api/notifications/preferences")["levels"], [2, 3])
            self.assertEqual(self.request("/api/workorders")["orders"][0]["id"], order["id"])
            self.assertEqual(len(self.request("/api/inspections")["plans"]), 1)

    def test_distribution_scope_and_deep_links(self):
        with self.station() as station:
            routes = self.request(MANIFEST)["routes"]
            self.assertEqual(routes, dict(device="device", point="points", display="display"))
            for query, target in (("", "accounts"), ("?return=/%23/display", "display"),
                                  ("?return=%23/history", "history"), ("?return=//other.test", "accounts"),
                                  ("?return=/%23/display%0Afoo", "accounts")):
                self.assertEqual(self.request("/accounts.html" + query, expected=302), "/#/" + target)
            at = now_ms() - 200
            self.push(at)
            self.push(at)
            site, = self.request("/api/service-inventory")["sites"]
            self.assertEqual(site["id"], INVENTORY["siteId"])
            self.assertEqual(len(site["devices"]), 9)
            snapshot = self.request("/api/telemetry")
            ids = {p["id"] for p in snapshot["points"]}
            self.assertEqual(len(ids), 148)
            self.assertEqual(ids, set(station.monitoring.latest_frame()["samples"]))
            self.assertNotIn("energy", snapshot)
            self.assertEqual(station.monitoring.energy_history(24, now_ms()), [])
            for point in ("pv1.p", "ess1.soc", *INVENTORY["excludePoints"]):
                self.assertNotIn(point, ids)
                self.request("/api/history?point=" + point, expected=400)
            for path in ("/api/energy-history", "/api/site-solar"):
                self.request(path, expected=404)
            with patch.object(station.site_forecasts, "get", return_value={}) as forecast:
                self.request("/api/site-weather?siteId=%40current-station")
                self.request("/api/site-weather?siteId=other", expected=404)
                forecast.assert_called_once_with(None, None)
            editor = {"X-Role": "editor"}
            full = station.receiver.read_at(now_ms(), dict(sentAt=at, scenario="normal", samples={}, energy={}))
            with patch.object(station.receiver, "snapshot", return_value=full):
                result = self.request("/api/scenario", "POST", dict(scenario="normal"), **editor)
                self.assertNotIn("energy", result)
                self.assertEqual(len(result["points"]), 148)
            draft = self.request("/api/draft", **editor)
            meter = next(item for item in draft["doc"]["items"] if item["kind"] == "meter")
            meter["pointId"] = "pv1.p"
            saved = self.request("/api/draft", "PUT", draft, **editor)
            self.request("/api/publish", "POST", dict(revision=saved["revision"]), 400, **editor)
            self.assertEqual(self.request("/api/live")["version"], 1)


if __name__ == "__main__":
    unittest.main()
