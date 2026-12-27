"""Alarm captures over HTTP, with signed frames and a disposable station database."""

from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from customer_identity import Policy
from gateway.catalog import point_ids
from gateway.model import POINT_IDS
from gateway.protocol import SIGNATURE, encode, now_ms, signature
from gateway_receiver import PUSH_PATH
from monitoring import DAY
from server import Handler, HuinengServer, STATION_RULES
from service_health import LocalServer


URL = "/api/alarm-capture"
INDEX = "/api/alarm-captures"
POINT = "in1.ia"
FIELDS = set("alarmId point unit source gatewayId triggerAt start end generatedAt lastReceivedAt "
             "stale state samples pointTableVersion truncated".split())


class AlarmCaptureApiTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.clock = now_ms()
        for module in ("gateway_receiver", "server", "received_samples", "multi_gateway"):
            self.enterContext(patch(module + ".now_ms", new=lambda: self.clock))
        self.channel = dict(id="meter", port=1, mode="ingest", push=True, secret=token_hex(32))

    def start(self, *, unbound=False, release=None):
        app = self.enterContext(HuinengServer(0, self.root / "station.db", instance_id="park",
                                               gateway_only=unbound, gateway=None if unbound else self.channel))
        if release:
            app.project_release = release
        self.port = app.server_port
        thread = Thread(target=LocalServer.serve_forever, args=(app, .01))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(app.shutdown)
        return app

    def call(self, path, status=200, *, method="GET", body=None, headers=None):
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=5)) as conn:
            conn.request(method, path, body, headers or {})
            with conn.getresponse() as response:
                raw = response.read()
                self.assertEqual(response.status, status, (path, raw[:160]))
                self.assertIn("no-store", response.getheader("Cache-Control"))
                return json.loads(raw)

    def push(self, samples, *, channel=None, **extra):
        channel = channel or self.channel
        mode = channel["mode"]
        raw = encode(dict(customerId="park", gatewayId=channel["id"], sentAt=self.clock,
                          mode=mode, scenario="normal" if mode == "simulation" else None,
                          samples=samples, **extra))
        self.call(PUSH_PATH, method="POST", body=raw, headers={
            "Content-Type": "application/json", SIGNATURE: signature(channel["secret"].encode(), raw)})

    def alarms(self):
        return {event["pointId"]: event["id"] for event in self.call("/api/alarms")["events"]}

    def assert_capture_access(self, url, status):
        for path in (url, INDEX):
            with self.subTest(path=path):
                self.call(path, status)

    def test_signal_uses_online_samples_not_repeated_timestamps(self):
        app = self.start()
        url = "/api/point-signal?point=" + POINT
        for lag, value in [(200,4),(2200,4),(200,4),(100,8)]:
            self.clock += 2000
            self.push({POINT:[self.clock-lag, value]})
        data = self.call(url)
        self.assertEqual((data["samples"],data["repeated"],data["frames"]), (3,1,4))
        self.assertEqual(data["longestFlat"]["ms"],4000)
        self.assertEqual(data["largestStep"]["delta"],4)
        self.assertEqual(data["maxLag"]["ms"],2200)
        self.clock += 2_000
        self.push({"out1.p":[self.clock,4]})
        self.assertTrue(self.call(url)["stale"])
        self.clock += 35_000
        self.push({POINT:[self.clock, 50]})
        self.assertEqual(self.call(url)["largestStep"]["delta"],4)
        self.assertEqual(self.call(url)["gaps"],1)
        self.call(url+"&point=out1.p",400)
        self.call(url,400,body="{}")
        with patch.object(app.store,"point_ids",frozenset(["out1.p"])):
            self.call(url,404)

    def test_feeder_review_requires_bounded_interval_and_signed_readings(self):
        self.start()
        url = "/api/feeder-review"
        self.push({"in1.u": [self.clock, 389], "in1.s": [self.clock, 1]})
        response = self.call(url)
        self.assertEqual(response["days"], 1)
        self.assertFalse(response["template"])
        self.assertTrue(any(d["id"] == "in1" and d["switchState"] == 1 for d in response["devices"]))
        self.assertEqual(self.call(url + "?days=7")["days"], 7)
        diagnostic = "/api/circuit-diagnostics"
        stats = self.call(diagnostic + "?device=in1&days=1")
        self.assertEqual(stats["switching"]["current"], 1)
        self.assertEqual(next(m for m in stats["metrics"] if m["point"] == "in1.u")["current"], 389)
        self.call(diagnostic, 400)
        self.call(diagnostic + "?device=unknown", 404)
        self.call(diagnostic + "?device=in1&device=out1", 400)
        for params in ("days=30", "days=1&days=7", "gatewayId=other", "days="):
            self.call(url + "?" + params, 400)
        self.call(url, 400, body="{}")
        self.call(url, 405, method="POST")

    def test_signed_samples_use_device_times_and_report_loss_of_contact(self):
        app = self.start()
        self.push({POINT: [self.clock - 20, 0]})
        self.clock += 2000
        trigger = self.clock - 700
        self.push({POINT: [trigger, 209.5], "in1.p": [self.clock, 58]})
        alarm = self.alarms()[POINT]
        self.clock += 2000
        self.push({POINT: [trigger, 209.5]})  # repeated heartbeat
        self.clock += 2000
        self.push({POINT: [self.clock, 180]})
        url = URL + "?id=" + alarm
        data = self.call(url)
        item, = [r for r in app.api_catalog()["items"] if r["path"] == URL]
        self.assertEqual(item["method"], "GET")
        self.assertEqual(set(item["fields"]), FIELDS)
        self.assertEqual(set(data), FIELDS)
        self.assertEqual((data["source"], data["gatewayId"], data["point"], data["unit"]),
                         ("ingest", "meter", POINT, "A"))
        self.assertEqual((data["alarmId"], data["triggerAt"]), (alarm, trigger))
        self.assertEqual((data["start"], data["end"]), (trigger - 120000, trigger + 300000))
        # The station started only two seconds before the trip. Keep its first
        # valid reading even though device time precedes that frame's send time.
        self.assertEqual((data["state"], data["stale"], data["truncated"]), ("recording", False, True))
        self.assertIsNone(data["pointTableVersion"])
        self.assertEqual(data["lastReceivedAt"], self.clock)
        self.assertEqual(data["samples"], [
            dict(time=self.clock - 6020, value=0, breakBefore=False),
            dict(time=trigger, value=209.5, breakBefore=False),
            dict(time=self.clock, value=180, breakBefore=False)])
        self.clock += 340000  # include the late device timestamp grace period
        closed = self.call(url)
        self.assertEqual((closed["state"], closed["stale"]), ("closed", True))
        self.assertEqual(closed["generatedAt"], self.clock)
        for key in ("lastReceivedAt", "samples", "gatewayId", "triggerAt"):
            self.assertEqual(closed[key], data[key])

    def test_channel_timeout_is_not_masked_by_delayed_device_times(self):
        self.start()
        start = self.clock
        self.push({POINT: [start, 200]})
        self.clock += 8000  # consecutive device times are close despite the timeout
        self.push({POINT: [start + 1500, 210]})
        self.clock += 9000
        self.push({POINT: [start + 1500, 210]})  # first reconnect heartbeat repeats an old value
        self.clock += 1000
        self.push({POINT: [start + 3500, 211]})
        alarms = self.alarms()
        self.assertIn(None, alarms)
        url = URL + "?id=" + alarms[POINT]
        self.clock += 1000
        self.push({"in1.p": [self.clock, 65]})  # channel online, triggering point missing
        self.assertTrue(self.call(url)["stale"])
        self.clock += 1000
        self.push({POINT: [start + 4500, 212]})
        self.clock += 1000
        self.push({POINT: [start + 5500, 213]})
        samples = self.call(url)["samples"]
        self.assertEqual([s["breakBefore"] for s in samples], [False, True, True, True, False])

    def test_exact_window_includes_late_device_sample_at_last_millisecond(self):
        self.start()
        trigger = self.clock + 121000
        for offset, delay, value in ((-121000, 0, 199), (-120000, 0, 201), (0, 0, 215),
                                     (300000, 12000, 206), (300001, 13000, 207)):
            self.clock = trigger + offset + delay
            self.push({POINT: [trigger + offset, value]})
        data = self.call(URL + "?id=" + self.alarms()[POINT])
        self.assertFalse(data["truncated"])
        self.assertEqual([(s["time"] - trigger, s["value"]) for s in data["samples"]],
                         [(-120000, 201), (0, 215), (300000, 206)])

    def test_rule_alarm_keeps_trigger_version_and_trigger_point(self):
        self.channel["mode"] = "simulation"
        self.start()
        rule = dict(id=None, version=0, name="进线负荷", enabled=True, pointId="in1.p", operator="gt",
                    threshold=90, recovery=85, holdSeconds=2, level=2)
        self.call(STATION_RULES, method="POST", body=encode(dict(action="save", rule=rule)),
                  headers={"Origin": f"http://127.0.0.1:{self.port}", "X-Role": "operator",
                           "Content-Type": "application/json"})
        for value, version in ((84, 3), (91, 3), (93, 3), (82, 4)):
            self.clock += 2000
            samples = {p: [self.clock, value if p == "in1.p" else 0] for p in POINT_IDS}
            self.push(samples, pointTableVersion=version)
        alarm = self.alarms()["in1.p"]
        record = self.call(URL + "?id=" + alarm)
        detail = self.call("/api/alarm?id=" + alarm)
        self.assertEqual(record["triggerAt"], detail["start"])
        self.assertEqual(record["pointTableVersion"], 3)
        self.assertEqual((record["state"], record["truncated"]), ("closed", True))
        self.assertEqual([s["value"] for s in record["samples"]], [84, 91, 93])
        self.assertEqual((record["point"], record["unit"]), ("in1.p", "kW"))
        trigger, = [s for s in record["samples"] if s["time"] == record["triggerAt"]]
        self.assertEqual(trigger["value"], detail["stationRule"]["triggerValue"])

    def test_bad_requests_unknown_alarm_and_station_communication_alarm(self):
        self.start()
        self.push({})
        url = URL + "?id=" + self.alarms()[None]
        self.call(url, 409)
        self.call(URL + "?id=simulation-999999", 404)
        self.call(url + "&siteId=outside", 404)
        for query in ("", "?", "?id", "?id=", "?id=1", "?id=simulation--1", "?id=simulation-1x",
                      "?id=simulation-0", "?id=simulation-01",
                      "?id=simulation-1111111111111111", "?id=simulation-1&id=simulation-1",
                      "?id=simulation-1&point=in1.p", "?id=simulation-1&gatewayId=other"):
            with self.subTest(query=query):
                self.call(URL + query, 400)
        self.call(url, 400, body=b"{}")
        self.call(url, 405, method="POST")
        self.assertEqual(self.call(INDEX)["items"], [])
        for query in ("days=2", "days=0", "days=", "days=1&days=1", "point=x", "point=",
                      "before=1", "before=", "before=simulation-1&before=simulation-1",
                      "point=in1.ia&point=in1.ia", "gatewayId=other", "limit=500"):
            with self.subTest(query=query):
                self.call(INDEX + "?" + query, 400)
        self.call(INDEX + "?siteId=outside", 404)
        self.call(INDEX, 400, body=b"{}")
        self.call(INDEX, 405, method="POST")

    def test_multi_device_scene_freezes_live_data_and_filters_scope(self):
        app = self.start()
        t = self.clock
        self.push({"out1.p": [t, 15], "out1.s": [t, 1], POINT: [t, 50]})
        self.clock += 2000
        self.push({"out1.p": [t+1500, 9], "out1.s": [t+1800, 0], POINT: [t+1750, 210]})
        code = self.alarms()[POINT]
        path = "/api/alarm-scene?id=" + code
        self.clock += 12000
        self.push({POINT: [self.clock, 100]})
        data = self.call(path)
        self.assertEqual(data["triggerFrame"], t+2000)
        self.assertEqual(data["triggerAt"], t+1750)
        self.assertEqual([row["time"] for row in data["frames"]], [t, t+2000, t+14000])
        self.assertTrue(data["frames"][2]["breakBefore"])
        self.assertEqual(data["events"][0]["point"], POINT)
        col = [p["id"] for p in data["points"]].index("out1.p")
        self.assertEqual([r["readings"][col] for r in data["frames"]], [[t,15],[t+1500,9],None])
        with app.store.write() as db:
            db.execute("DELETE FROM received_recent")
        self.assertEqual(self.call(path)["frames"], data["frames"])
        with patch.object(app.store, "point_ids", frozenset([POINT])):
            trimmed = self.call(path)
            self.assertEqual([p["id"] for p in trimmed["points"]], [POINT])
            self.assertEqual(trimmed["frames"][1]["readings"], [[t+1750,210]])
        self.clock += 31 * DAY
        self.assertEqual(self.call(path)["state"], "unavailable")

    def test_overlapping_scenes_share_frames_and_old_alarms_cannot_borrow_them(self):
        app = self.start()
        self.push({POINT: [self.clock, 210], "in1.ib": [self.clock, 215]})
        url = "/api/alarm-scene?id=" + self.alarms()[POINT]
        self.assertEqual(self.call(url)["state"], "recording")
        with app.store.write() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM alarm_scene_event").fetchone()[0], 2)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM alarm_scene_frame").fetchone()[0], 1)
            db.execute("DELETE FROM alarm_scene_event")
        self.assertEqual(self.call(url)["frames"], [])

    def test_unbound_station_has_no_callable_capture(self):
        app = self.start(unbound=True)
        self.assertTrue({URL, INDEX}.isdisjoint(r["path"] for r in app.api_catalog()["items"]))
        self.assert_capture_access(URL + "?id=simulation-1", 409)

    def test_legacy_event_cannot_borrow_a_nearby_capture_or_cross_a_stream(self):
        app = self.start()
        self.push({POINT: [self.clock, 215]})
        # A pre-upgrade event can refer to the very same measurement. A match
        # by time and point alone must never expose another event's samples.
        with app.store.write() as db:
            ids = []
            for stream in (app.monitoring.stream, app.monitoring.stream + 1):
                event = db.execute("""
                    INSERT INTO simulation_alarm(point_id,device,message,level,start,end)
                    VALUES (?, '进线柜', '电流越限', 1, ?, ?)
                """, (POINT, self.clock, self.clock)).lastrowid
                db.execute("INSERT INTO received_alarm VALUES (?, ?)", (event, stream))
                ids.append(event)
        legacy = self.call(URL + "?id=simulation-" + str(ids[0]))
        self.assertEqual((legacy["state"], legacy["samples"]), ("unavailable", []))
        self.assertEqual(set(legacy), FIELDS)
        self.call(URL + "?id=simulation-" + str(ids[1]), 404)
        self.assertEqual([e["id"] for e in self.call(INDEX)["items"]], [self.alarms()[POINT]])

    def test_history_and_alarm_permissions_and_site_scope_are_all_required(self):
        release = dict(profile="distribution", mode="customer", modules=["history", "alarms"],
                       inventory=dict(siteId="room", name="配电房", devices=["in1"], excludePoints=[]))
        app = self.start(release=release)
        self.push({POINT: [self.clock, 210]})
        self.assert_capture_access(URL + "?id=simulation-1", 401)
        user = dict(administrator=False, mustChangePassword=False, siteScope="all",
                    permissions=["alarms.view", "analysis.view"])
        session = (user, token_hex(16))
        with patch.object(app.identity, "resolve", return_value=(None, session)) as resolve:
            url = URL + "?id=" + self.alarms()[POINT]
            self.assertEqual(self.call(url)["samples"][0]["value"], 210)
            self.assertEqual(self.call(INDEX)["items"][0]["pointId"], POINT)
            self.assertEqual([r["id"] for r in self.call("/api/feeder-review")["devices"]], ["in1"])
            self.call("/api/circuit-diagnostics?device=out1", 404)
            for permission in ("alarms.view", "analysis.view", "monitor.view", "devices.view"):
                with self.subTest(permission=permission):
                    resolve.return_value = None, (dict(user, permissions=[permission]), session[1])
                    self.assert_capture_access(url, 403)
                    self.call("/api/feeder-review", 403)
                    self.call("/api/circuit-diagnostics?device=in1", 403)
            resolve.return_value = None, (dict(user, siteScope=[]), session[1])
            self.assertEqual(self.call(url, 403)["code"], "site_scope_denied")
            self.assertEqual(self.call(INDEX, 403)["code"], "site_scope_denied")
            for grant in ("analysis", "alarms"):
                resolve.return_value = Policy("park", "tenant", 1, True, True, None, ["monitor", grant]), session
                self.assert_capture_access(url, 403)
            resolve.return_value = None, session
            app.project_release = dict(release, inventory=dict(release["inventory"], excludePoints=[POINT]))
            self.call(url, 404)
            self.assertEqual(self.call(INDEX)["items"], [])
            self.call(INDEX + "?point=" + POINT, 400)

    def test_both_modules_required_in_standalone_and_enterprise_releases(self):
        app = self.start()
        room = dict(profile="distribution",
                    inventory=dict(siteId="room", name="配电房", devices=["in1"], excludePoints=[]))
        for project in (room, dict(projectId="enterprise-demo")):
            for module in ("history", "alarms"):
                with self.subTest(project=project, module=module):
                    app.project_release = dict(project, modules=[module])
                    self.assertTrue({URL, INDEX}.isdisjoint(r["path"] for r in app.api_catalog()["items"]))
                    self.assert_capture_access(URL + "?id=simulation-1", 404)

    def test_capture_index_uses_an_exclusive_cursor_despite_new_arrivals(self):
        app = self.start()
        for i in range(32):
            self.clock += 1000
            self.push({POINT: [self.clock, 210 + i]})
            self.clock += 1000
            self.push({POINT: [self.clock, 180]})
        page = self.call(INDEX + "?days=1&point=" + POINT)
        item, = [r for r in app.api_catalog()["items"] if r["path"] == INDEX]
        self.assertEqual(set(item["fields"]), set(page))
        self.assertEqual(set(page), {"generatedAt", "days", "items", "nextBefore"})
        self.assertEqual(self.call(INDEX)["days"], 30)
        self.assertEqual((page["generatedAt"], page["days"]), (self.clock, 1))
        self.assertEqual(len(page["items"]), 30)
        self.assertEqual(page["nextBefore"], page["items"][-1]["id"])
        newest = page["items"][0]
        self.assertEqual(set(newest), set("id pointId start level device message gatewayId value unit".split()))
        event = self.call("/api/alarm?id=" + newest["id"])
        for key in ("pointId", "start", "level", "device", "message"):
            self.assertEqual(newest[key], event[key])
        self.assertEqual((newest["gatewayId"], newest["unit"]), ("meter", "A"))
        self.clock += 1000
        self.push({POINT: [self.clock, 251]})
        more = self.call(INDEX + "?days=1&point=" + POINT + "&before=" + page["nextBefore"])
        self.assertIsNone(more["nextBefore"])
        rows = page["items"] + more["items"]
        self.assertEqual([r["value"] for r in rows], list(range(241, 209, -1)))
        ids = [int(r["id"].split("-")[1]) for r in rows]
        self.assertEqual(ids, sorted(set(ids), reverse=True))

    def test_capture_index_outlives_recent_alarms_and_filters_the_interval(self):
        self.start()
        self.clock -= 8 * DAY
        for value, advance in ((207, 0), (212, 6 * DAY), (216, 2 * DAY)):
            self.clock += advance
            self.push({POINT: [self.clock, value]})
            self.clock += 1000
            self.push({POINT: [self.clock, 179]})
        for days, expected in ((1, [216]), (7, [216, 212]), (30, [216, 212, 207])):
            with self.subTest(days=days):
                page = self.call(INDEX + "?days=" + str(days))
                self.assertEqual([r["value"] for r in page["items"]], expected)
                self.assertIsNone(page["nextBefore"])
        self.clock += 31 * DAY
        self.assertEqual(self.call(INDEX + "?days=30")["items"], [])

    def test_two_distribution_channels_do_not_mix_samples_or_freshness(self):
        channels = []
        for index, (device, key) in enumerate((("in1", "incoming"), ("out1", "outgoing")), 1):
            binding = dict(deviceId=device, model="distribution-meter", gatewayId=key, address="1", name=key)
            channels.append(dict(id=key, port=index, secret=token_hex(32), mode="simulation",
                                 push=True, devices=[device], bindings=[binding]))
        self.channel = dict(channels[0], channels=channels)
        inventory = dict(siteId="room", name="配电房", devices=["in1", "out1"], excludePoints=[],
                         bindings=[c["bindings"][0] for c in channels])
        self.start(release=dict(profile="distribution", modules=["history", "alarms"], inventory=inventory))
        for channel, value in zip(channels, (215, 145)):
            self.push({p: [self.clock, value if p.endswith(".ia") else 0] for p in point_ids(channel["devices"])},
                      channel=channel)
        alarms = self.alarms()
        self.clock += 12000
        self.push({p: [self.clock, 150 if p == "out1.ia" else 0] for p in point_ids(["out1"])},
                  channel=channels[1])
        first = self.call(URL + "?id=" + alarms["in1.ia"])
        second = self.call(URL + "?id=" + alarms["out1.ia"])
        self.assertEqual((first["gatewayId"], first["stale"], first["lastReceivedAt"]),
                         ("incoming", True, self.clock - 12000))
        self.assertEqual((second["gatewayId"], second["stale"], second["lastReceivedAt"]),
                         ("outgoing", False, self.clock))
        self.assertEqual([s["value"] for s in first["samples"]], [215])
        self.assertEqual([s["value"] for s in second["samples"]], [145, 150])
        self.assertTrue(second["samples"][-1]["breakBefore"])
        rows = self.call(INDEX)["items"]
        self.assertEqual([(r["gatewayId"], r["pointId"], r["value"]) for r in rows],
                         [("outgoing", "out1.ia", 145), ("incoming", "in1.ia", 215)])
        self.assertEqual([r["device"] for r in rows], ["outgoing", "incoming"])
        self.assertEqual(self.call(INDEX + "?point=out1.ia")["items"], rows[:1])
