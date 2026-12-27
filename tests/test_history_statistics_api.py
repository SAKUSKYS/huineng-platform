"""Exercise the statistics contract on disposable signed push channels."""

from contextlib import closing
from datetime import timedelta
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
from gateway.protocol import SIGNATURE, encode, now_ms, signature
from gateway_receiver import BACKFILL_PATH, PUSH_PATH
from monitoring import HOUR, beijing_day, day_start
from server import Handler, HuinengServer
from service_health import LocalServer


URL = "/api/history-statistics"
QUALITY = "/api/history-quality"


class HistoryStatisticsApiTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.today = beijing_day(now_ms())
        self.clock = day_start(self.today) + 12 * HOUR
        for module in ("gateway_receiver", "server", "received_samples"):
            self.enterContext(patch(module + ".now_ms", return_value=self.clock))
        self.channel = dict(id="meter", port=1, secret=token_hex(32), mode="ingest", push=True)

    def start(self, channel=None, release=None):
        app = self.enterContext(HuinengServer(0, self.root / "station.db", instance_id="park",
                                               gateway=channel or self.channel))
        if release:
            app.project_release = release
        self.port = app.server_port
        thread = Thread(target=LocalServer.serve_forever, args=(app, .01))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(app.shutdown)
        return app

    def request(self, path, status=200, *, data=None, channel=None):
        raw = encode(data) if data is not None else None
        headers = {"Content-Type": "application/json", SIGNATURE: signature(
            (channel or self.channel)["secret"].encode(), raw)} if raw else {}
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=4)) as client:
            client.request("POST" if raw else "GET", path, raw, headers)
            with client.getresponse() as response:
                body = response.read()
                self.assertEqual(response.status, status, (path, body[:160]))
                self.assertIn("no-store", response.getheader("Cache-Control"))
                return json.loads(body)

    def test_real_samples_only_with_original_times_and_retry(self):
        app = self.start()
        url = URL + "?point=in1.p"
        empty = self.request(url)
        item = next(row for row in app.api_catalog()["items"] if row["path"] == URL)
        self.assertEqual(set(item["fields"]), set(empty))
        self.assertEqual(empty["days"], 30)
        self.assertEqual(empty["storage"], dict(mode="local", state="local", servedBy="sqlite"))
        self.request(url + "&mode=prefer", 400)
        self.request(url + "&storage=mysql", 400)
        self.assertEqual(empty["summary"]["count"], 0)
        self.assertIsNone(empty["summary"]["avg"])
        self.assertTrue(all(b["count"] == 0 and b["max"] is None for b in empty["buckets"]))
        base = dict(customerId="park", gatewayId="meter", mode="ingest", sentAt=self.clock)
        live = dict(base, scenario=None, samples={"in1.p": [self.clock - 1, 0]})
        self.request(PUSH_PATH, data=live)
        at = self.clock - HOUR
        replay = dict(base, frames=[dict(base, scenario=None, sentAt=at, samples={"in1.p": [at - 1, 40]})])
        self.request(BACKFILL_PATH, data=replay)
        self.request(BACKFILL_PATH, data=replay)
        result = self.request(url + "&days=1&date=" + self.today.isoformat())
        self.assertEqual((result["source"], result["gatewayId"], result["unit"]), ("ingest", "meter", "kW"))
        self.assertEqual(result["stepMs"], 60_000)
        s = result["summary"]
        self.assertEqual((s["count"], s["backfillCount"], s["min"], s["avg"], s["max"]), (2, 1, 0, 20, 40))
        self.assertEqual((s["minAt"], s["maxAt"]), (self.clock - 1, at - 1))
        self.assertEqual([(b["time"], b["avg"]) for b in result["buckets"] if b["count"]],
                         [(at - 60_000, 40), (self.clock - 60_000, 0)])

        hour = self.request(url + "&days=1&hour=10&date=" + self.today.isoformat())
        self.assertEqual((hour["start"], hour["end"]), (at-HOUR, at))
        self.assertEqual((hour["summary"]["avg"], hour["summary"]["backfillCount"]), (40, 1))
        self.assertEqual(len(hour["buckets"]), 60)
        self.assertEqual(self.request(url + "&days=1&hour=11")["summary"]["avg"], 0)
        self.assertEqual(self.request(url + "&days=1&hour=12")["end"], self.clock + 1)
        for invalid in ("days=1&hour=13", "hour=0", "days=7&hour=0", "days=1&hour=00", "days=1&hour=-1",
                        "days=1&hour=24", "days=1&hour=", "days=1&hour=2&hour=1"):
            self.request(url + "&" + invalid, 400)

    def test_failed_peer_does_not_hold_read_lock_or_change_an_accepted_result(self):
        app = self.start()
        base = dict(customerId="park", gatewayId="meter", mode="ingest", sentAt=self.clock)
        live = dict(base, scenario=None, samples={"in1.p": [self.clock - 1, 42]})
        self.request(PUSH_PATH, data=live)

        def offline(*args):
            # A writer can take an exclusive lock while this request is waiting on the peer.
            import sqlite3
            with closing(sqlite3.connect(app.store.path, timeout=.1)) as db:
                db.execute("BEGIN EXCLUSIVE")
                acquired.append(True)
            raise ValueError("driver details")

        acquired = []
        with patch.object(app.history_reader, "route", return_value={"mode": "prefer"}), \
                patch.object(app.history_reader, "snapshot", return_value={}), \
                patch("history_reader.fetch", side_effect=offline):
            report = self.request(URL + "?point=in1.p&days=7")
        self.assertTrue(acquired)
        self.assertEqual(report["storage"], dict(mode="prefer", state="fallback", servedBy="sqlite",
                                                reason="unavailable"))
        self.assertEqual(report["summary"]["avg"], 42)
        self.assertEqual((report["gatewayId"], report["source"]), ("meter", "ingest"))
        self.assertNotIn("driver details", str(report))

    def test_quality_query_and_retry_from_signed_frames(self):
        app = self.start()
        empty = self.request(QUALITY)
        item = next(row for row in app.api_catalog()["items"] if row["path"] == QUALITY)
        self.assertEqual(set(item["fields"]), set(empty))
        self.assertEqual(empty["end"], self.clock)
        self.assertIsNone(empty["channels"][0]["observedFrom"])
        base = dict(customerId="park", gatewayId="meter", mode="ingest", sentAt=self.clock)
        self.request(PUSH_PATH, data=dict(base, scenario=None, samples={"in1.p": [self.clock-1, 0]}))
        earlier = self.clock - 150000
        replay = dict(base, frames=[dict(base, scenario=None, sentAt=earlier, samples={"in1.p": [earlier, 42]})])
        for attempt in range(2):
            self.request(BACKFILL_PATH, data=replay)
        result = self.request(QUALITY + "?date=" + self.today.isoformat())
        channel, = result["channels"]
        self.assertEqual(channel["source"], "ingest")
        self.assertEqual(channel["lastReceivedAt"], self.clock)
        self.assertEqual(channel["observedFrom"], self.clock-180000)
        point = next(p for p in channel["points"] if p["point"] == "in1.p")
        self.assertEqual(point, dict(point="in1.p", minutes="201", count=2, backfillCount=1, stale=False))
        self.assertEqual(channel["intervals"]["byPoint"]["in1.p"]["latest"], [[earlier, self.clock-1]])
        for bad in ("point=in1.p", "date=", "date=a&date=b", "date=2026-02-29", "date=invalid",
                    "date=" + (self.today-timedelta(days=31)).isoformat(),
                    "date=" + (self.today+timedelta(days=1)).isoformat()):
            self.request(QUALITY + "?" + bad, 400)
        self.request(QUALITY, 405, data={"date": self.today.isoformat()})

    def test_invalid_or_ambiguous_request(self):
        self.start()
        for query in ("", "point=", "point=unknown", "point=in1.p&point=in1.p", "point=in1.p&days=",
                      "point=in1.p&hours=1", "point=in1.p&days=2", "point=in1.p&days=1&days=1",
                      "point=in1.p&date=", "point=in1.p&date=2026-02-30", "point=in1.p&date=x&date=x",
                      "point=in1.p&date=" + (self.today + timedelta(days=1)).isoformat(),
                      "point=in1.p&days=1&date=" + (self.today - timedelta(days=31)).isoformat(),
                      "point=in1.p&days=365&date=" + (self.today - timedelta(days=36)).isoformat()):
            self.request(URL + "?" + query, 400)
        self.request(URL + "?point=in1.p&siteId=foreign", 404)
        self.request(URL, 405, data={"point": "in1.p"})

    def test_project_module_session_permission_and_site_scope(self):
        spec = dict(profile="distribution", mode="customer", modules=["history"],
                    inventory=dict(name="配电房", siteId="room", devices=["in1"], excludePoints=["in1.i"]))
        app = self.start(release=spec)
        url = URL + "?point=in1.p"
        self.request(url, 401)
        self.request(QUALITY, 401)
        account = dict(administrator=False, siteScope="all", mustChangePassword=False, permissions=["monitor.view"])
        with patch.object(app.identity, "resolve", return_value=(None, (account, "csrf"))) as resolve:
            self.request(url, 403)
            self.request(QUALITY, 403)
            account.update(permissions=["analysis.view"], siteScope=[])
            self.request(url, 403)
            self.request(QUALITY, 403)
            account["siteScope"] = "all"
            self.request(url)
            points = self.request(QUALITY)["channels"][0]["points"]
            self.assertEqual({p["point"] for p in points}, {p for p in app.point_ids if app.includes_point(p)})
            for point in ("in1.i", "out1.p"):
                self.request(URL + "?point=" + point, 400)
            policy = Policy("park", "tenant", 1, True, True, None, ["monitor"])
            resolve.return_value = policy, (account, "csrf")
            self.assertEqual(self.request(url, 403)["code"], "module_denied")
            self.assertEqual(self.request(QUALITY, 403)["code"], "module_denied")
            spec["modules"] = ["points"]
            self.request(QUALITY, 404)
            self.request(url, 404)
            self.assertNotIn(URL, [row["path"] for row in app.api_catalog()["items"]])

    def test_multi_gateway_uses_the_selected_channel(self):
        channels = []
        for i, name in enumerate(("east", "west"), 1):
            device = "pv" + str(i)
            binding = dict(deviceId=device, model="solar-inverter", gatewayId=name, address="1",
                           name=name, ratedKw=100, dcKwp=120)
            channels.append(dict(id=name, port=i, secret=token_hex(32), mode="simulation",
                                 push=True, devices=[device], bindings=[binding]))
        self.start(dict(channels[0], channels=channels), dict(
            profile="solar", modules=["history"],
            inventory=dict(name="光伏站", siteId="solar", devices=["pv1", "pv2"], excludePoints=["pv2.temp"],
                           bindings=[c["bindings"][0] for c in channels])))
        for i, channel in enumerate(channels):
            values = {p: [self.clock, 20 + i if p.endswith(".p") else 0] for p in point_ids(channel["devices"])}
            frame = dict(customerId="park", gatewayId=channel["id"], mode="simulation",
                         scenario="normal", sentAt=self.clock, samples=values)
            self.request(PUSH_PATH, data=frame, channel=channel)
        self.request(URL + "?point=pv2.temp", 400)
        for i, channel in enumerate(channels):
            point = channel["devices"][0] + ".p"
            result = self.request(URL + "?days=365&point=" + point)
            self.assertEqual(result["gatewayId"], channel["id"])
            self.assertEqual(result["summary"]["avg"], 20 + i)
            self.assertEqual(result["stepMs"], 24 * HOUR)
        for i, channel in enumerate(channels):
            at = self.clock - 60000 * (i+1)
            values = {p: [at, 0] for p in point_ids(channel["devices"])}
            base = dict(customerId="park", gatewayId=channel["id"], mode="simulation")
            batch = dict(base, sentAt=self.clock, frames=[dict(base, scenario="normal", sentAt=at, samples=values)])
            self.request(BACKFILL_PATH, data=batch, channel=channel)
        west_report = self.request(URL + "?days=1&point=pv2.p&hour=11")
        self.assertEqual(west_report["gatewayId"], "west")
        self.assertEqual(west_report["summary"]["backfillCount"], 1)
        east, west = self.request(QUALITY)["channels"]
        self.assertEqual((east["gatewayId"], west["gatewayId"]), ("east", "west"))
        self.assertEqual({p["minutes"] for p in east["points"]}, {"2"})
        self.assertEqual({p["minutes"] for p in west["points"]}, {"20"})
        self.assertTrue(all(p["point"].startswith("pv1.") for p in east["points"]))
        self.assertTrue(all(p["point"].startswith("pv2.") and p["point"] != "pv2.temp" for p in west["points"]))
        at = self.clock - 30000
        channel = channels[1]
        values = {p: [at, 0] for p in point_ids(channel["devices"])}
        batch = dict(base, sentAt=self.clock, frames=[dict(base, scenario="normal", sentAt=at, samples=values)])
        self.request(BACKFILL_PATH, data=batch, channel=channel)
        east, west = self.request(QUALITY)["channels"]
        self.assertEqual(east["intervals"]["byPoint"], {})
        self.assertEqual(set(west["intervals"]["byPoint"]), {r["point"] for r in west["points"]})
        self.assertEqual(west["intervals"]["byPoint"]["pv2.p"]["latest"], [[self.clock-120000, at]])
        self.assertNotIn("pv2.temp", str(west))
