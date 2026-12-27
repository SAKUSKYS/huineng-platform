"""Run end-to-end calculations against an isolated project and signed gateway traffic."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from calculated_points import PATH, CalculationError, Formula
from gateway.catalog import point_ids
from gateway.model import POINT_IDS
from gateway.protocol import SIGNATURE, encode, now_ms, signature
from gateway_receiver import PUSH_PATH
from server import HOST, Handler, HuinengServer
from service_health import LocalServer


class FormulaTests(unittest.TestCase):
    def setUp(self):
        self.scope = dict.fromkeys(POINT_IDS, SimpleNamespace(stream=1))

    def test_operator_order_and_units(self):
        values = {"in1.p": 70, "out1.p": 25, "out2.p": 10}
        for expr, expected, unit in [
            ("[in1.p] - [out1.p] - [out2.p]", 35, "kW"),
            ("([out2.p]+[out1.p])/[in1.p]", .5, ""),
            ("-([out1.p] - 2 * [out2.p])/ .5", -10, "kW"),
            ("[in1.p]/2/5 + -[out1.p]", -18, "kW"),
            ("([in1.p]-[in1.p])*0", 0, "kW")]:
            parsed = Formula(expr, self.scope)
            self.assertEqual((parsed.calculate(values), parsed.unit), ((expected, ""), unit))
        self.assertEqual(Formula("[in1.p]/0", self.scope).calculate(values), (None, "除数为零"))

    def test_unsafe_expressions_scopes_units_and_limits(self):
        for expr in ["[x.p]", "[in1.s]", "2", "[in1.p]+1", "[in1.p]/[out1.i]", "[in1.p]*[in1.u]",
                     "[in1.p] [out1.p]", "1/[in1.p]", "([in1.p]", "[in1.p] *", "NaN", "'x'", ".[in1.p]",
                     "[in1.p]**3", "", "[in1.p];", "a()", "[in1.p].__class__", "[in1.p]*1e999",
                     "[in1.p]" + "+1"*150, None, ["[in1.p]"], "("*48+"[in1.p]"+")"*48,
                     "+".join(f"[{p}]" for p in POINT_IDS[:17])]:
            with self.subTest(expr=expr), self.assertRaises(CalculationError):
                Formula(expr, self.scope)


class CalculationApiTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.clock = now_ms()
        for module in ("server", "gateway_receiver", "received_samples", "multi_gateway"):
            self.enterContext(patch(module + ".now_ms", new=lambda: self.clock))
        self.gateway = dict(id="meter", port=1, mode="ingest", secret=token_hex(32), push=True)
        self.headers = {}
        self.form = dict(id=None, version=0, action="save", name="剩余功率", formula="[in1.p] - [out1.p]")

    def start(self, release=None):
        self.app = self.enterContext(HuinengServer(0, self.root/"project.db", instance_id="park", gateway=self.gateway))
        if release:
            self.app.project_release = release
        self.port = self.app.server_port
        thread = Thread(target=LocalServer.serve_forever, args=(self.app, .01))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.app.shutdown)

    def call(self, path=PATH, body=None, status=200, **headers):
        payload = encode(body) if body is not None else None
        with closing(HTTPConnection(HOST, self.port, timeout=5)) as conn:
            fields = {"Content-Type": "application/json"}
            if path != PUSH_PATH:
                fields.update({"Origin": f"http://{HOST}:{self.port}", **self.headers})
            conn.request("POST" if payload else "GET", path, payload, {**fields, **headers})
            with conn.getresponse() as response:
                raw = response.read()
                self.assertEqual(response.status, status, (path, raw[:200]))
                data = json.loads(raw)
                if path == "/api/session/setup":
                    self.headers = {"Cookie": response.getheader("Set-Cookie").split(";")[0],
                                    "X-CSRF-Token": data["csrfToken"]}
                return data

    def owner(self):
        self.call("/api/session/setup", dict(username="station-owner", name="值长", password=token_hex(16)))

    def push(self, readings, channel=None, **extra):
        channel = channel or self.gateway
        scenario = None if channel["mode"] == "ingest" else "normal"
        body = dict(customerId="park", gatewayId=channel["id"], sentAt=self.clock,
                    scenario=scenario, mode=channel["mode"], samples=readings, **extra)
        self.call(PUSH_PATH, body, **{SIGNATURE: signature(channel["secret"].encode(), encode(body))})

    def test_preview_and_mutations_are_distinct_and_versioned(self):
        self.start()
        self.assertFalse(self.call()["canManage"])
        self.call(body=self.form, status=403, **{"X-Role": "editor"})
        self.owner()
        self.assertTrue(self.call()["canManage"])
        self.call(body=self.form, status=403, **{"X-CSRF-Token": "bad"})
        self.call(body=self.form, status=403, Origin="http://other.invalid")
        self.call(body=dict(self.form, action="preview", formula="[in1.i] + [out1.p]"), status=400)
        self.push({"in1.p": [self.clock, 60], "out1.p": [self.clock, 21]})
        preview = self.call(body=dict(self.form, action="preview"))
        self.assertEqual(preview["item"]["value"], 39)
        self.assertEqual(self.call()["items"], [])
        point, = self.call(body=self.form)["items"]
        self.assertRegex(point["id"], r"^calc-[a-f0-9]{32}$")
        self.assertEqual((point["updatedBy"], point["version"], point["gatewayId"]), ("station-owner", 1, "meter"))
        self.assertEqual(point["inputs"][1]["pointId"], "out1.p")
        self.call(body=self.form, status=409)
        edit = dict(self.form, id=point["id"], version=1, formula="[in1.p]/[out1.p]")
        changed, = self.call(body=edit)["items"]
        self.assertEqual(changed["version"], 2)
        self.assertAlmostEqual(changed["value"], 60/21)
        self.call(body=edit, status=409)
        remove = dict(id=point["id"], version=1, action="delete")
        self.call(body=remove, status=409)
        self.assertEqual(self.call(body=dict(remove, version=2))["items"], [])
        self.call(PATH+"?id="+point["id"], status=404)

    def test_no_false_zero_or_duplicate_heartbeats_and_gaps(self):
        self.start()
        self.owner()
        point, = self.call(body=dict(self.form, formula="[out1.p]/[in1.p]"))["items"]
        self.assertIsNone(point["value"])
        self.assertTrue(point["stale"])
        url = PATH+"?id="+point["id"]
        sent = self.clock
        readings = {"in1.p": [sent, 10], "out1.p": [sent, 0]}
        self.push(readings)
        self.clock += 2000
        self.push(readings)
        # A backfilled snapshot is in the ring but has no live signed heartbeat.
        with self.app.store.write() as db:
            replay = {k: [sent+1000, 7] for k in readings}
            db.execute("INSERT INTO received_recent VALUES (?,?,?)",
                       (self.app.monitoring.stream, sent+1000, json.dumps(replay)))
        self.assertEqual(len(self.call(url)["samples"]), 1)
        self.clock += 2000
        self.push({"in1.p": [self.clock, 0], "out1.p": [self.clock, 6]})
        self.assertEqual(self.call(url)["item"]["reason"], "除数为零")
        self.clock += 2000
        self.push({"in1.p": [self.clock, 20], "out1.p": [self.clock-100, 10]})
        detail = self.call(url)
        self.assertEqual(detail["samples"], [dict(time=sent, value=0, breakBefore=False),
                                             dict(time=self.clock, value=.5, breakBefore=True)])
        self.assertEqual(detail["item"]["value"], .5)
        self.clock += 12000
        item = self.call(url)["item"]
        self.assertEqual(item["lastReceivedAt"], self.clock-12000)
        self.assertTrue(item["stale"])
        self.assertIsNone(item["value"])
        self.push({"in1.p": [self.clock, 10], "out1.p": [self.clock-11000, 3]})
        self.assertEqual(self.call(url)["item"]["reason"], "来源采样时间差过大")
        self.clock += 2000
        self.push({"in1.p": [self.clock, 2], "out1.p": [self.clock, 1]})
        self.assertTrue(self.call(url)["samples"][-1]["breakBefore"])
        self.clock += 300001
        self.assertEqual(self.call(url)["samples"], [])

    def test_multi_gateway_scope_and_project_modules(self):
        channels = []
        for i, dev in enumerate(("in1", "out1"), 1):
            bind = dict(deviceId=dev, model="distribution-meter", gatewayId=dev, address="1", name=dev)
            channels.append(dict(id=dev, port=i, mode="simulation", secret=token_hex(32),
                                 push=True, devices=[dev], bindings=[bind]))
        self.gateway = dict(channels[0], channels=channels)
        inventory = dict(siteId="room", name="配电房", devices=["in1","out1"], excludePoints=[],
                         bindings=[c["bindings"][0] for c in channels])
        release = dict(profile="distribution", modules=["points","history"], inventory=inventory)
        self.start(release)
        self.headers = {"X-Role": "editor"}
        self.call(body=self.form, status=400)
        for channel in channels:
            self.push({p: [self.clock, 12 if p.endswith(".p") else 0]
                       for p in point_ids(channel["devices"])}, channel)
        one = dict(self.form, formula="[out1.p]*2")
        point, = self.call(body=one)["items"]
        url = PATH + "?id=" + point["id"]
        self.assertEqual(self.call(url)["item"]["gatewayId"], "out1")
        self.assertEqual(self.call(url)["samples"][0]["value"], 24)
        self.app.project_release = dict(release, modules=["points"])
        self.assertFalse(self.call()["canHistory"])
        self.call(url, status=403)
        self.assertEqual(self.call(body=dict(one, action="preview"))["samples"], [])
        self.app.project_release = dict(release, inventory=dict(inventory, excludePoints=["out1.p"]))
        self.assertEqual(self.call()["items"], [])
        self.call(url, status=404)
        self.app.project_release = dict(release, modules=["history"])
        self.call(status=404)

    def test_permissions_query_validation_and_scope(self):
        self.start()
        self.owner()
        item, = self.call(body=self.form)["items"]
        url = PATH + "?id=" + item["id"]
        for path in (url+"&id=calc-x",PATH+"?stream=1",PATH+"?id=",PATH+"?id=anything"):
            self.call(path, status=400)
        self.call(PATH+"?siteId=elsewhere", status=404)
        user = dict(username="observer", administrator=False, mustChangePassword=False,
                    siteScope="all", permissions=["devices.view"])
        with patch.object(self.app.identity, "resolve", return_value=(None, (user, token_hex(16)))):
            self.assertFalse(self.call()["canManage"])
            self.assertFalse(self.call()["canHistory"])
            self.call(url, status=403)
            self.call(body=self.form, status=403)
            user["permissions"].append("analysis.view")
            self.assertTrue(self.call()["canHistory"])
            self.assertEqual(self.call(url)["item"]["id"], item["id"])
            user["siteScope"] = []
            self.call(status=403)
