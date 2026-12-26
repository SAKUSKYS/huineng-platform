"""Exercise the four customer servers on disposable ports, credentials and databases."""
from contextlib import closing
from dataclasses import replace
from http.client import HTTPConnection
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from gateway.client import GatewayUnavailable, signed_post
from gateway.energy import power_balance
from gateway.model import bound_values, sampled_values
from gateway.server import GatewayServer
from monitoring import HOUR
from platform_stack import Deployment, enterprise_operations
from received_samples import ENERGY_BUCKET, power_summary
from server import (ENTERPRISE_NOTIFICATIONS, ENTERPRISE_OPERATIONS, HOST, Handler, HuinengServer,
                    ROOT, STATION_NOTIFICATIONS, STATION_POLICY, STATION_SUMMARY)


DAY = 24 * HOUR
MIDNIGHT = 21000 * DAY - 8 * HOUR
NOW = MIDNIGHT + 12 * HOUR + 60_000
SETTINGS = dict(channels=dict(email=True, sms=True, wecom=True, dingtalk=False),
                levels=[2, 3], includeRecovery=False)
OPERATOR = {"X-Role": "operator", "Content-Type": "application/json"}


class PowerSummaryTests(unittest.TestCase):
    def test_meter_interpolation_half_open_day_boundaries_and_gaps(self):
        at = MIDNIGHT + HOUR
        rows = [(MIDNIGHT - DAY, 20), (at - DAY + HOUR, 60), (at - DAY + 2 * HOUR, None),
                (MIDNIGHT - HOUR, 0), (at, 80)]
        result = power_summary(rows, at, 2 * HOUR)
        self.assertEqual(result["today"]["energyKwh"], 60)
        self.assertEqual(result["yesterday"]["energyKwh"], 30)
        self.assertEqual(result["today"]["coverage"], 1)
        self.assertEqual(result["trend"][-5:], [45, 55, 65, 75, None])
        self.assertIsNone(result["trend"][-18])

    def test_signed_storage_setpoints_and_missing_intervals(self):
        q = ENERGY_BUCKET
        samples = [(MIDNIGHT + offset * q, power) for offset, power in
                   [(0, -80), (1, 40), (2, 20), (3, None), (4, -30), (6, -10)]]
        result = power_summary(samples, MIDNIGHT + 2 * HOUR, q, storage=True)
        self.assertEqual(result["today"], dict(energyKwh=None, chargeKwh=20, dischargeKwh=10, coverage=0.25))
        self.assertEqual(result["yesterday"], dict(energyKwh=None, chargeKwh=None, dischargeKwh=None, coverage=0))


class EnterpriseFixture(unittest.TestCase):
    legacy_solar = False

    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.enterContext(patch("time.time_ns", return_value=NOW * 1_000_000))
        spec = json.loads((ROOT / "deploy/local.json").read_text(encoding="utf-8"))
        if self.legacy_solar:
            spec["services"] = [s for s in spec["services"] if s.get("customerId") != "solar"]
            spec["services"].append(dict(id="solar-gateway", role="gateway", name="单路光伏网关",
                                         customerId="solar", port=18755, mode="simulation"))
        for entry in spec["services"]:
            if entry["role"] == "customer":
                entry["db"] = str(root / entry["id"] / "test.db")
        spec["monitorDb"] = str(root / "monitor.db")
        path = root / "deploy.json"
        path.write_text(json.dumps(spec), encoding="utf-8")
        self.deployment = deployment = Deployment(path)
        self.servers = {}
        self.parent = next(item for item in deployment.customers if item.id == "customer")
        # Use source runtime code without building or activating any release.
        self.enterContext(patch("platform_stack.release_server", return_value=HuinengServer))
        for site in sorted(deployment.customers, key=lambda item: item is self.parent):
            project = deployment.projects[site.id]
            source = ROOT / "projects" / project / "project.json"
            if self.legacy_solar and site.id == "solar":
                source = Path(__file__).with_name("fixtures") / "solar-single.json"
            manifest = json.loads(source.read_text(encoding="utf-8"))
            manifest["release"] = manifest["initialRelease"]
            deployment._releases[site.id] = SimpleNamespace(runtime=ROOT, manifest=manifest)
            deployment.frontends[site.id] = root / "web"
            server = self.enterContext(deployment.service(replace(site, port=0), dedicated=True))
            deployment.customers[deployment.customers.index(site)] = replace(site, port=server.server_port)
            self.servers[site.id] = server
            channels = server.receiver.channels.values() if server.multi_gateway else [server.receiver]
            for channel in channels:
                client = channel.gateway
                gateway = self.enterContext(GatewayServer(0, instance_id=client.gateway_id, customer_id=site.id,
                                                          secret=client.key.decode("ascii")))
                client.port = gateway.server_port
                worker = Thread(target=gateway.serve_forever, args=(0.01,))
                worker.start()
                self.addCleanup(worker.join)
                self.addCleanup(gateway.shutdown)
            thread = Thread(target=server.serve_forever, args=(0.01,))
            thread.start()
            self.addCleanup(thread.join)
            self.addCleanup(server.shutdown)

    def request(self, site="customer", path=ENTERPRISE_OPERATIONS, method="GET", body=None, expected=200, **headers):
        port = self.servers[site].server_port
        with closing(HTTPConnection(HOST, port, timeout=5)) as client:
            client.request(method, path, body=body, headers={"Origin": f"http://{HOST}:{port}"} | headers)
            with client.getresponse() as response:
                raw = response.read()
                self.assertEqual(response.status, expected, (path, raw[:100]))
                self.assertEqual(response.getheader("Cache-Control"), "no-store")
                return json.loads(raw), response.headers

    def sites(self):
        data, _ = self.request()
        self.assertEqual(data["timestamp"], NOW)
        self.assertEqual([s["id"] for s in data["sites"]], ["room", "solar", "storage"])
        return data["sites"]

    def push(self, site, when=NOW - 1000, scenario="normal"):
        server = self.servers[site]
        if server.multi_gateway:
            values = {}
            for binding in server.receiver.bindings:
                gateway = server.receiver.channels[binding["gatewayId"]].gateway
                samples = bound_values(when, [binding])
                frame = dict(gatewayId=gateway.gateway_id, customerId=site, sentAt=when, scenario=scenario,
                             mode="simulation", samples={k: [when, v] for k, v in samples.items()})
                signed_post(server.server_port, "/internal/telemetry", gateway.key, frame)
                values.update(samples)
            return values
        gateway = server.receiver.gateway
        values = sampled_values(when, scenario)
        frame = dict(gatewayId=gateway.gateway_id, customerId=site, sentAt=when, scenario=scenario,
                     mode="simulation", samples={k: [when, v] for k, v in values.items()})
        if values:
            frame["energy"] = power_balance(values["in1.p"], values["pv1.p"], values["ess1.p"], values["ess1.soc"])
        signed_post(server.server_port, "/internal/telemetry", gateway.key, frame)
        return values

    def claim(self, site):
        _, headers = self.request(site, "/api/session/setup", "POST", json.dumps(
            dict(username="owner", name="admin", password="fixture-password-123")))
        return headers["Set-Cookie"].partition(";")[0]


class LegacySolarTests(EnterpriseFixture):
    legacy_solar = True

    def test_distinct_gateways_active_alarms_and_history(self):
        self.push("customer")
        room = self.push("room", scenario="overload")
        solar = self.push("solar", NOW - 1500)
        storage = self.push("storage", NOW - 2000)
        before = [s.store.path.read_bytes() for s in self.servers.values()]
        a, b, c = self.sites()
        self.assertEqual(before, [s.store.path.read_bytes() for s in self.servers.values()])
        self.assertEqual([s["status"] for s in (a, b, c)], ["online"] * 3)
        self.assertEqual([s["updatedAt"] for s in (a, b, c)], [NOW - n for n in (1000, 1500, 2000)])
        self.assertEqual([s["powerKw"] for s in (a, b, c)], [room["in1.p"], solar["pv1.p"], storage["ess1.p"]])
        self.assertEqual([s["totalDevices"] for s in (a, b, c)], [9, 1, 1])
        self.assertEqual([s["onlineDevices"] for s in (a, b, c)], [9, 1, 1])
        self.assertTrue(a["alarms"])
        self.assertEqual(b["alarms"], [])
        self.assertEqual(c["soc"], storage["ess1.soc"])
        self.assertLess(c["powerKw"], 0)
        self.assertGreater(c["today"]["chargeKwh"], 150)
        self.assertEqual(c["today"]["dischargeKwh"], 0)
        self.assertGreater(a["today"]["energyKwh"], 0)
        self.assertGreater(b["today"]["energyKwh"], 0)
        for row in (a, b, c):
            self.assertGreater(row["today"]["coverage"], 0.99)
            self.assertEqual(row["yesterday"]["coverage"], 1)
            self.assertEqual(len(row["trend"]), 672)
            self.assertEqual([r["time"] for r in row["trend"]], [r["time"] for r in a["trend"]])
        self.push("room", NOW - 500)
        self.push("storage", NOW - 400, "offline")
        a, _, c = self.sites()
        self.assertEqual(a["alarms"], [])
        self.assertEqual((c["powerKw"], c["soc"], c["onlineDevices"]), (None, None, 0))
        self.assertEqual(c["alarms"][0]["pointId"], None)


class EnterpriseTests(EnterpriseFixture):
    def test_snapshot_exposes_only_local_public_identity(self):
        for instance, server in self.servers.items():
            with self.subTest(instance=instance):
                data, _ = self.request(instance, "/api/telemetry")
                release = server.project_release
                site = release.get("inventory") or {}
                self.assertEqual(data["site"], {
                    **({"bindings": site["bindings"]} if "bindings" in site else {}),
                    "id": site.get("siteId"), "name": site.get("name"), "instanceId": instance,
                    "projectId": release["projectId"], "release": release["release"],
                })
                self.assertTrue(all(server.includes_point(row["id"]) for row in data["points"]))

    def test_default_solar_station_aggregates_both_gateways(self):
        solar = next(s for s in self.deployment.targets if s.id == "solar")
        self.assertEqual((solar.tenant_id, solar.port, self.deployment.projects["solar"]),
                         ("HN-PV", 18751, "solar-station"))
        self.assertEqual([(g.id, g.port) for g in self.deployment.gateway_groups["solar"]],
                         [("pv-east", 18755), ("pv-west", 18756)])
        server = self.servers["solar"]
        self.assertNotIn("automation", server.project_release["modules"])
        catalog = {row["path"]: row for row in server.api_catalog()["items"] if row["method"] == "GET"}
        self.assertNotIn("/api/station-rules", catalog)
        self.assertNotIn("/api/point-table", catalog)
        self.assertNotIn("/api/energy-history", catalog)
        self.push("solar", NOW - 3000)
        values = self.push("solar")
        telemetry, _ = self.request("solar", "/api/telemetry")
        self.assertEqual(len(telemetry["points"]), 36)
        self.assertEqual(set(catalog["/api/history"]["params"][0]["options"]), set(values))
        self.assertEqual({p["id"]: p["value"] for p in telemetry["points"]}, values)
        inventory, _ = self.request("solar", "/api/service-inventory")
        site, = inventory["sites"]
        self.assertEqual(site["id"], "PV-01")
        self.assertEqual([(d["id"], d["gatewayId"], len(d["points"])) for d in site["devices"]],
                         [("pv1", "pv-east", 18), ("pv2", "pv-west", 18)])
        summary = self.sites()[1]
        self.assertEqual((summary["totalDevices"], summary["onlineDevices"]), (2, 2))
        self.assertEqual(summary["powerKw"], values["pv1.p"] + values["pv2.p"])
        self.assertGreater(summary["today"]["energyKwh"], 0)

    def test_local_read_only_authentication_and_no_cached_leaks(self):
        self.push("solar")
        self.assertIsNotNone(self.sites()[1]["powerKw"])
        self.claim("solar")
        with patch.object(self.servers["solar"].monitoring, "latest_frame", side_effect=AssertionError):
            protected = self.sites()[1]
        self.assertEqual(protected["status"], "protected")
        self.assertIsNone(protected["updatedAt"])
        self.assertIsNone(protected["powerKw"])
        self.assertIsNone(protected["alarms"])
        self.assertEqual(protected["trend"], [])
        self.assertIsNone(protected["today"]["energyKwh"])
        self.request(path=ENTERPRISE_OPERATIONS + "?site=evil", expected=400)
        self.request(body=b"{}", expected=400)
        self.request(method="POST", expected=405)
        self.request(Origin="http://localhost:9999", expected=403)
        self.request(expected=403, **{"X-Forwarded-For": HOST})
        self.request("room", expected=404)
        cookie = self.claim("customer")
        self.request(expected=403)
        self.request(Cookie=cookie)

    def test_failures_do_not_fall_back_to_another_project(self):
        self.push("solar")
        self.push("room")
        server = self.servers["room"]
        with self.assertRaises(GatewayUnavailable):
            signed_post(server.server_port, STATION_SUMMARY, server.receiver.gateway.key, {})
        with patch.object(server, "summary_key", b"wrong"):
            a, b, c = self.sites()
        self.assertEqual(a["status"], "offline")
        self.assertIsNone(a["powerKw"])
        self.assertEqual(a["trend"], [])
        self.assertEqual(b["status"], "online")
        self.assertIsNone(c["powerKw"])
        self.assertIsNone(c["today"]["chargeKwh"])
        release = self.deployment._releases[self.parent.id]
        foreign = replace(self.parent, tenant_id="foreign")
        self.assertEqual(enterprise_operations(self.deployment, foreign, release)()["sites"], [])
        with patch.dict(self.deployment.projects, room="another-project"):
            result = enterprise_operations(self.deployment, self.parent, release)()
            self.assertEqual([s["id"] for s in result["sites"]], ["solar", "storage"])

    def test_incomer_only_before_the_original_demo_stream(self):
        for name in ("customer", "room"):
            store = self.servers[name].monitoring
            self.assertFalse(any(s["value"] is not None for s in store.history("in1.p", "kW", 1, NOW)["samples"]))
            self.push(name)
            rows = store.history("in1.p", "kW", 1, NOW)["samples"]
            self.assertGreater(len([r for r in rows if r["value"] is not None]), 10)
            readings = [r["time"] for r in store.history("in1.p", "kW", 24, NOW)["samples"]
                        if r["value"] is not None]
            self.assertLessEqual(max(b - a for a, b in zip(readings, readings[1:])), 4 * 60_000)
            later = store.history("in1.p", "kW", 1, NOW + 2 * HOUR)["samples"]
            self.assertTrue(all(r["value"] is None for r in later))
            with patch.object(store, "mode", "ingest"):
                rows = store.history("in1.p", "kW", 1, NOW)["samples"]
                self.assertEqual(len([r for r in rows if r["value"] is not None]), 1)

    def policies(self, site="customer", change=None, expected=200, **headers):
        path = ENTERPRISE_NOTIFICATIONS if site == "customer" else STATION_NOTIFICATIONS
        result, _ = self.request(site, path, "GET" if change is None else "PUT",
                                 None if change is None else json.dumps(change), expected=expected,
                                 **(OPERATOR | headers))
        return result.get("sites")

    def test_batch_settings_readback_and_private_subscriptions(self):
        rows = self.policies()
        self.assertEqual([(r["id"], r["revision"]) for r in rows], [("room", 0), ("solar", 0), ("storage", 0)])
        self.assertTrue(all(r["settings"]["channels"]["email"] is False for r in rows))
        path = "/api/notifications/preferences"
        personal = dict(channels=dict(email=dict(enabled=True, address="private@example.org"),
                                      sms=dict(enabled=True), dingtalk=dict(enabled=True)),
                        levels=[1, 3], includeRecovery=True)
        original, headers = self.request("room", path, "PUT", json.dumps(personal), **OPERATOR)
        self.assertFalse(original["channels"]["email"]["available"])
        cookie = headers["Set-Cookie"].partition(";")[0]
        targets = [dict(id=r["id"], revision=0) for r in rows[:2]]
        result = self.policies(change=dict(targets=targets, settings=SETTINGS))
        self.assertEqual([r["status"] for r in result], ["saved", "saved"])
        self.assertEqual([(r["revision"], r["updatedBy"]) for r in result], [(1, "enterprise")] * 2)
        self.assertTrue(all(r["settings"] == SETTINGS for r in result))
        self.assertEqual(self.policies("room")[0]["settings"], SETTINGS)
        self.assertEqual(self.policies("solar")[0]["settings"], SETTINGS)
        self.assertEqual(self.policies("storage")[0]["revision"], 0)
        effective, _ = self.request("room", path, Cookie=cookie, **OPERATOR)
        self.assertEqual(effective["channels"]["email"]["address"], "private@example.org")
        self.assertTrue(effective["channels"]["email"]["available"])
        self.assertEqual(effective["levels"], [1, 3])
        self.assertTrue(effective["includeRecovery"])
        self.assertEqual(effective["effective"], dict(channels=dict(email=True, sms=False, wecom=False, dingtalk=False),
                                                     levels=[3], includeRecovery=False))
        changed = dict(SETTINGS, includeRecovery=True, levels=[1])
        local, = self.policies("room", dict(revision=1, settings=changed))
        self.assertEqual((local["status"], local["updatedBy"], local["revision"]), ("saved", "station", 2))
        self.assertEqual(self.policies()[0]["settings"], changed)
        result = self.policies(change=dict(targets=[dict(id="room", revision=1), dict(id="solar", revision=1)],
                                           settings=changed))
        self.assertEqual([r["status"] for r in result], ["conflict", "saved"])
        self.assertEqual(result[0]["revision"], 2)
        self.assertEqual(self.policies("room", dict(revision=1, settings=SETTINGS))[0]["status"], "conflict")
        self.assertEqual(self.policies("room")[0]["updatedBy"], "station")
        for name in ("room", "customer"):
            events = self.servers[name].accounts.audit_events({})["events"]
            self.assertIn("failure", {event["result"] for event in events})
            self.assertIn("success", {event["result"] for event in events})
            self.assertNotIn("private@example.org", json.dumps([events, self.policies(), self.policies("room")]))

    def test_policy_scope_and_strict_input(self):
        target = dict(id="room", revision=0)
        change = dict(targets=[target], settings=SETTINGS)
        for invalid in (dict(change, url="http://127.0.0.1"), dict(change, targets=[target, target]),
                        dict(change, targets=[target, dict(id="customer", revision=0)]),
                        dict(change, targets=[dict(target, revision=False)]),
                        dict(change, targets=[dict(target, port=1)]),
                        dict(change, settings=dict(SETTINGS, levels=[True])),
                        dict(change, settings=dict(SETTINGS, includeRecovery=1)),
                        dict(change, settings=dict(SETTINGS, channels=dict(SETTINGS["channels"], email="secret"))),
                        dict(change, settings=dict(SETTINGS, address="x@example.org"))):
            with self.subTest(invalid=invalid):
                self.policies(change=invalid, expected=400)
        self.request(path=ENTERPRISE_NOTIFICATIONS, expected=403)
        self.request(path=ENTERPRISE_NOTIFICATIONS + "?port=1", expected=400, **OPERATOR)
        self.request("room", ENTERPRISE_NOTIFICATIONS, expected=404, **OPERATOR)
        self.request("customer", STATION_NOTIFICATIONS, expected=404, **OPERATOR)
        self.policies(change=change, Origin="http://other.local", expected=403)
        self.policies(change=change, expected=403, **{"X-Forwarded-For": HOST})
        room = self.servers["room"]
        with self.assertRaises(GatewayUnavailable):
            signed_post(room.server_port, STATION_POLICY, room.summary_key, change)
        self.assertEqual(self.policies("room")[0]["revision"], 0)

    def test_mixed_protected_unreachable_and_success(self):
        self.claim("solar")
        self.policies("solar", expected=403)
        self.assertEqual(self.policies()[1]["status"], "protected")
        targets = [dict(id=k, revision=0) for k in ("room", "solar", "storage")]
        with patch.object(self.servers["storage"], "notification_key", b"wrong"):
            rows = self.policies(change=dict(targets=targets, settings=SETTINGS))
        self.assertEqual([r["status"] for r in rows], ["saved", "protected", "offline"])
        for row in rows[1:]:
            self.assertIsNone(row["revision"])
            self.assertIsNone(row["settings"])
        for k in ("solar", "storage"):
            with self.servers[k].monitoring.read() as db:
                self.assertEqual(db.execute("SELECT count(*) FROM station_notification_policy").fetchone()[0], 0)
        with patch.object(self.servers["room"].identity, "restricted", return_value=True):
            self.assertEqual(self.policies()[0]["status"], "protected")

    def test_admin_requires_csrf_and_local_edits_remain_private(self):
        for site in ("customer", "room"):
            data, headers = self.request(site, "/api/session/setup", "POST", json.dumps(
                dict(username="owner", name="admin", password="fixture-password-123")))
            cookie = headers["Set-Cookie"].partition(";")[0]
            change = dict(revision=0, settings=SETTINGS) if site == "room" else dict(
                targets=[dict(id="room", revision=0)], settings=SETTINGS)
            self.policies(site, expected=403)
            self.policies(site, change, Cookie=cookie, expected=403)
            if site == "room":
                change["revision"] = 1
            saved, = self.policies(site, change, Cookie=cookie, **{"X-CSRF-Token": data["csrfToken"]})
            self.assertEqual(saved["status"], "saved")
            if site == "customer":
                parent_cookie = cookie
        self.assertEqual(self.policies(Cookie=parent_cookie)[0]["status"], "protected")
