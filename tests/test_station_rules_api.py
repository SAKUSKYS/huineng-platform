"""Exercise the actual station API and the unattended acquisition worker, in a disposable project."""

from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch

from gateway.protocol import SIGNATURE, encode, now_ms, signature
from gateway_receiver import PUSH_PATH
from server import HOST, Handler, HuinengServer, STATION_RULES

ROLE = {"X-Role": "operator"}
RULE = dict(id=None, version=0, name="进线需量", enabled=True, pointId="in1.p", operator="gt",
            threshold=90, recovery=85, holdSeconds=4, level=2)
SAVE = dict(action="save", rule=RULE)


class StationRulesAPI(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.db = self.root / "station.db"
        self.secret = token_hex(32)
        self.now = now_ms()
        self.enterContext(patch.object(Handler, "log_request"))
        for module in ("server", "gateway_receiver", "received_samples"):
            self.enterContext(patch(module + ".now_ms", new=lambda: self.now))
        self.server = None
        self.addCleanup(self.close)

    def start(self, mode="ingest", project=None):
        self.close()
        self.server = HuinengServer(0, self.db, instance_id="park", gateway=dict(
            id="meter", port=1, mode=mode, secret=self.secret, push=True, intervalMs=2000))
        if project:
            self.server.project_release = project
        self.origin = f"http://{HOST}:{self.server.server_port}"
        self.thread = Thread(target=self.server.serve_forever, args=(.01,))
        self.thread.start()

    def close(self):
        if self.server:
            self.server.shutdown()
            self.thread.join()
            self.server.server_close()
            self.server = None

    def call(self, path=STATION_RULES, body=None, *, headers=None, expect=200, capture=None):
        fields = dict(headers or {})
        if body is not None and path != PUSH_PATH:
            fields.setdefault("Origin", self.origin)
        if body is not None:
            fields.setdefault("Content-Type", "application/json")
            body = body if isinstance(body, bytes) else encode(body)
        with closing(HTTPConnection(HOST, self.server.server_port, timeout=5)) as connection:
            connection.request("GET" if body is None else "POST", path, body=body, headers=fields)
            with connection.getresponse() as response:
                raw = response.read()
                data = json.loads(raw)
                self.assertEqual(response.status, expect, (path, data))
                if path == PUSH_PATH:
                    self.assertEqual(response.getheader(SIGNATURE), signature(self.secret.encode(), body, raw))
                if capture is not None:
                    capture.update(Cookie=response.getheader("Set-Cookie").split(";")[0],
                                   **{"X-CSRF-Token": data["csrfToken"]})
                return data

    def push(self, value, advance=2000):
        self.now += advance
        body = encode(dict(customerId="park", gatewayId="meter", mode="ingest", scenario=None,
                           sentAt=self.now, samples={"in1.p": [self.now, value]}))
        self.call(PUSH_PATH, body, headers={SIGNATURE: signature(self.secret.encode(), body)})

    def test_derived_history_respects_current_access_and_original_input_scope(self):
        self.start()
        admin = {}
        self.call("/api/session/setup", dict(username="chief", name="值长", password=token_hex(16)),
                  capture=admin)
        endpoint = "/api/calculated-points"
        command = dict(action="save", id=None, version=0, name="备用支路功率", formula="[out1.p]*2")
        key = self.call(endpoint, command, headers=admin)["items"][0]["id"]
        ref = key + "@1"
        condition = dict(pointId=ref, operator="gt", threshold=10, recovery=8)
        rule = dict(RULE, logic="any", conditions=[condition], holdSeconds=0)
        saved = self.call(body=dict(action="save", rule=rule), headers=admin)["rules"][0]
        self.now += 2000
        raw = encode(dict(customerId="park", gatewayId="meter", mode="ingest", scenario=None, sentAt=self.now,
                          samples={"in1.p":[self.now, 60], "out1.p":[self.now, 7]}))
        self.call(PUSH_PATH, raw, headers={SIGNATURE: signature(self.secret.encode(), raw)})
        code = self.call(headers=admin)["rules"][0]["alarmId"]
        detail = "/api/alarm?id=" + code
        first = self.call(detail, headers=admin)["stationRule"]
        self.assertEqual(first["derived"], [dict(pointId=ref, name=command["name"], unit="kW")])
        self.assertEqual(first["triggerReadings"][ref], [self.now, 14])
        user = dict(administrator=False, username="reader", permissions=["alarms.view", "alarms.manage"],
                    mustChangePassword=False, siteScope="all")
        login = dict(username="alarm-reader", password=token_hex(16))
        self.call("/api/accounts", dict(login, name="值班员", groupId="operator",
                  grants=[], denials=["devices.view"]), headers=admin, expect=201)
        headers = {}
        self.call("/api/session/login", login, capture=headers)
        self.call("/api/session/password", dict(currentPassword=login["password"], newPassword=token_hex(16)),
                  headers=headers, capture=headers)
        self.assertEqual(self.call(headers=headers)["rules"], [])
        self.assertEqual(self.call(headers=headers)["events"], [])
        for result in (self.call(detail, headers=headers),
                       self.call("/api/alarms/acknowledge", {"id":code}, headers=headers),
                       self.call("/api/alarms/notes", {"id":code, "message":"已复核"}, headers=headers)):
            self.assertEqual(result["id"], code)
            self.assertNotIn("stationRule", result)
            self.assertNotIn(key, json.dumps(result))
        self.call(body=dict(action="disable", id=saved["id"], version=1, reason="结束值守"), headers=admin)
        with patch.object(self.server.identity, "resolve", return_value=(None, (user, "token"))):
            ended = self.call(detail)
            self.assertTrue(ended["closedManually"])
            self.assertNotIn("stationRule", ended)
        self.call(body=dict(action="delete", id=saved["id"], version=2), headers=admin)
        self.close()
        # Pre-upgrade rows carry the versioned condition, but no input snapshot.
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("ALTER TABLE station_rule_event DROP COLUMN derived_snapshot")
        self.start()
        self.call(endpoint, dict(command, id=key, version=1, name="新版本", formula="[in1.p]"), headers=admin)
        self.call(endpoint, dict(action="delete", id=key, version=2), headers=admin)
        self.start()
        history = self.call(headers=admin)
        self.assertNotIn("derived", history)
        self.assertEqual([e["kind"] for e in history["events"]], ["deleted","disabled","trigger","created"])
        self.assertTrue(all(e["derived"] == first["derived"] for e in history["events"]))
        self.assertEqual(self.call(detail, headers=admin)["stationRule"]["derived"], first["derived"])
        self.call(body=dict(action="save", rule=rule), headers=admin, expect=400)
        with patch.object(self.server, "calculations_available", return_value=False):
            self.assertEqual(self.call(headers=admin)["events"], [])
            self.assertNotIn("stationRule", self.call(detail, headers=admin))
        with patch.object(self.server.store, "point_ids", frozenset({"in1.p"})):
            self.assertEqual(self.call(headers=admin)["events"], [])
            self.assertNotIn("stationRule", self.call(detail, headers=admin))
        self.server.monitoring.review_scope = frozenset({"in1.p"})
        self.assertEqual(self.call(headers=admin)["events"], [])
        self.assertNotIn("stationRule", self.call(detail, headers=admin))
        # Never substitute a newer formula, or guess source scope after its deletion.
        self.close()
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("ALTER TABLE station_rule_event DROP COLUMN derived_snapshot")
        self.start()
        self.assertEqual(self.call(headers=admin)["events"], [])
        self.assertNotIn("stationRule", self.call(detail, headers=admin))

    def test_group_any_freezes_trigger_and_recovery_readings_for_primary_archive(self):
        self.start()
        account = {}
        self.call("/api/session/setup", dict(username="chief", name="值长", password=token_hex(16)),
                  capture=account)
        extra = dict(pointId="out1.i", operator="gt", threshold=50, recovery=45)
        rule = dict(RULE, logic="any", conditions=[extra], holdSeconds=0)
        self.call(body=dict(action="save", rule=rule), headers=account)
        for power, current in ((60, 70), (50, 43)):
            self.now += 2000
            body = encode(dict(customerId="park", gatewayId="meter", mode="ingest", scenario=None,
                               sentAt=self.now, samples={"in1.p": [self.now, power], "out1.i": [self.now, current]}))
            self.call(PUSH_PATH, body, headers={SIGNATURE: signature(self.secret.encode(), body)})
        snapshot = self.call(headers=account)
        self.assertEqual(snapshot["rules"][0]["state"], "normal")
        identifier = snapshot["events"][1]["alarmId"]
        detail = self.call("/api/alarm?id=" + identifier, headers=account)["stationRule"]
        self.assertEqual(detail["logic"], "any")
        self.assertEqual(detail["conditions"], [extra])
        self.assertEqual(detail["triggerReadings"]["out1.i"], [self.now - 2000, 70])
        self.assertEqual(detail["endReadings"]["out1.i"], [self.now, 43])
        capture = self.call("/api/alarm-capture?id=" + identifier, headers=account)
        self.assertEqual(capture["point"], "in1.p")
        self.assertEqual(capture["samples"][0], dict(time=self.now - 2000, value=60, breakBefore=False))

    def test_unattended_with_restart_alarms_dispatch_and_work_order(self):
        self.start()
        self.call(headers=ROLE, expect=403)
        self.call(body=SAVE, headers=ROLE, expect=403)
        account = {}
        user = self.call("/api/session/setup", dict(username="chief", name="值长", password=token_hex(16)),
                         capture=account)["user"]
        self.call(body=SAVE, headers=ROLE, expect=401)
        self.call(body=SAVE, headers={"Cookie": account["Cookie"]}, expect=403)
        self.call(body=SAVE, headers={**account, "Origin": "https://other.invalid"}, expect=403)
        created = self.call(body=SAVE, headers=account)
        self.assertTrue(created["canManage"])
        self.assertEqual(created["events"][0]["actor"], user["username"])
        self.assertEqual(created["rules"][0]["state"], "waiting")
        prefs = self.server.notification_preferences
        settings = dict(channels=dict(email=True, sms=False, wecom=False, dingtalk=False),
                        levels=[2], includeRecovery=False)
        rev = prefs.station("park", "园区", account=user)["revision"]
        prefs.station("park", "园区", account=user, change=dict(settings=settings, revision=rev))
        prefs.save(user["id"], dict(channels=dict(email=dict(enabled=True, address="shift@example.com")),
                                    levels=[2], includeRecovery=True))
        # No UI, GET, or operator action between configuration and delivery decisions.
        self.push(92)
        self.push(93)
        self.start()
        self.push(94)
        raised = self.now
        self.push(94, advance=0)
        self.push(89)
        self.push(85)
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            with closing(sqlite3.connect(self.db.as_uri() + "?mode=ro", uri=True)) as db:
                if db.execute("SELECT count(*) FROM station_dispatch").fetchone()[0] == 2:
                    break
            time.sleep(.08)
        else:
            self.fail("watchdog did not process both transitions without browser traffic")
        data = self.call(headers=account)
        self.assertNotIn("shift@example.com", json.dumps(data))
        self.assertEqual(data["rules"][0]["state"], "normal")
        self.assertEqual([e["kind"] for e in data["events"]], ["recovery", "trigger", "created"])
        recovery, trigger = data["events"][:2]
        self.assertEqual((trigger["time"], trigger["value"]), (raised, 94))
        self.assertEqual(trigger["dispatch"]["assigned"], 1)
        self.assertEqual(trigger["dispatch"]["status"], "unconnected")
        self.assertEqual(recovery["dispatch"]["reason"], "stationRecovery")
        self.assertEqual(recovery["alarmId"], trigger["alarmId"])
        code = trigger["alarmId"]
        alarms = self.call("/api/alarms", headers=account)["events"]
        self.assertIn(code, [e["id"] for e in alarms])
        detail = self.call("/api/alarms/acknowledge", {"id":code}, headers=account)
        self.assertEqual((detail["start"], detail["end"]), (raised, self.now))
        self.assertEqual(detail["stationRule"]["version"], 1)
        self.assertEqual(detail["stationRule"]["triggerValue"], 94)
        self.assertEqual(detail["stationRule"]["endValue"], 85)
        self.assertFalse(detail.get("closedManually"))
        self.assertIsNotNone(detail["acknowledgedAt"])
        order = self.call("/api/workorders", dict(alarmId=code, title="负荷检查", description="检查进线负载"),
                          headers=account, expect=201)
        linked = self.call("/api/alarm?id=" + code, headers=account)
        self.assertEqual(linked["workOrderId"], order["id"])

    def test_scope_and_versions(self):
        solar = json.loads((Path(__file__).with_name("fixtures") / "solar-single.json").read_text("utf8"))
        self.start("simulation", solar)
        self.call(expect=403)
        self.call(STATION_RULES + "?siteId=outside", headers=ROLE, expect=404)
        self.call(body=SAVE, headers=ROLE, expect=400)
        save = {**SAVE, "rule":dict(RULE, pointId="pv1.p")}
        self.call(body=save, headers={**ROLE, "Content-Type":"text/plain"}, expect=400)
        saved = self.call(body=save, headers=ROLE)["rules"][0]
        update = dict(action="save", rule=dict(save["rule"], id=saved["id"], version=1, enabled=False))
        second = self.call(body=update, headers=ROLE)["rules"][0]
        self.assertEqual(second["version"], 2)
        self.call(body=update, headers=ROLE, expect=409)
        self.call(body=dict(action="delete",id=saved["id"],version=1), headers=ROLE, expect=409)
        self.assertEqual(len(self.call(headers=ROLE)["events"]), 2)
        self.start("simulation", dict(solar, modules=[m for m in solar["modules"] if m != "automation"]))
        self.call(headers=ROLE, expect=404)
        self.assertFalse(self.server.monitoring.station_rules_enabled)
        self.assertNotIn(STATION_RULES, [r["path"] for r in self.server.api_catalog()["items"]])

    def test_configure_is_a_separate_grant_from_alarm_acknowledgment(self):
        self.start("simulation")
        admin = {}
        self.call("/api/session/setup", dict(username="owner", name="站长", password=token_hex(16)),
                  capture=admin)
        for i, grants in enumerate(([], ["alarms.configure"])):
            login = dict(username=f"station-user-{i}", password=token_hex(16))
            user = self.call("/api/accounts", dict(login, name="运维人员", groupId="operator",
                             grants=grants, denials=[]), headers=admin, expect=201)
            self.assertIn("alarms.manage", user["permissions"])
            self.assertEqual("alarms.configure" in user["permissions"], bool(grants))
            credentials = {}
            self.call("/api/session/login", login, capture=credentials)
            self.call("/api/session/password", dict(currentPassword=login["password"], newPassword=token_hex(16)),
                      headers=credentials, capture=credentials)
            self.assertEqual(self.call(headers=credentials)["canManage"], bool(grants))
            result = self.call(body=SAVE, headers={**credentials, **ROLE}, expect=200 if grants else 403)
            if grants:
                self.assertEqual(result["events"][0]["actor"], login["username"])

    def test_read_only_account_and_site_scope(self):
        self.start("simulation")
        user = dict(administrator=False, username="reader", permissions=["alarms.view", "alarms.manage"],
                    mustChangePassword=False, siteScope="all")
        with patch.object(self.server.identity, "resolve", return_value=(None, (user, "token"))):
            self.assertFalse(self.call()["canManage"])
            self.call(body=SAVE, headers={"X-CSRF-Token":"token"}, expect=403)
            user["siteScope"] = []
            self.call(expect=403)
            user.update(siteScope="all", permissions=["monitor.view"])
            self.call(expect=403)
