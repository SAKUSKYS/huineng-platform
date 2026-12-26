"""Daily station reports, using only disposable databases and loopback servers."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep
import unittest
from unittest.mock import patch

from customer_identity import Policy
from monitoring import DAY, HOUR, MINUTE, day_start, report_metrics
from server import HOST, REPORT_ARCHIVE, Handler, HuinengServer


START = day_start(date(2026, 6, 30))
BODY = dict(pointId="in1.p", date="2026-06-30")
PLAN = dict(enabled=True, pointId="in1.p", time="00:10", revision=0)
DEMO = {"X-Role": "operator"}


class ReportMetricsTests(unittest.TestCase):
    def test_hour_boundary_outages_and_end_point(self):
        samples = [dict(time=START + minute * MINUTE, value=kw) for minute, kw in (
            (58, 0), (62, 8), (63, None), (64, 10), (70, 5), (1435, 0), (1440, 100))]
        result = report_metrics(samples, START)
        self.assertEqual(len(result["hours"]), 24)
        self.assertEqual(result["sampleCount"], 5)
        self.assertEqual(result["peakKw"], 10)
        self.assertEqual(result["peakAt"], START + 64 * MINUTE)
        self.assertEqual(result["coveredMs"], 9 * MINUTE)
        self.assertEqual(result["hours"][0]["averageKw"], 2)
        self.assertEqual(result["hours"][1]["averageKw"], 6)
        self.assertEqual(result["hours"][23]["averageKw"], 50)
        self.assertAlmostEqual(result["energyKwh"], (2 * 2 + 6 * 2 + 50 * 5) / 60)
        for key in ("energyKwh", "averageKw", "peakKw", "peakAt"):
            self.assertIsNone(result["hours"][5][key])

    def test_storage_charge_discharge_and_net(self):
        samples = [dict(time=START + i * 5 * MINUTE, value=p) for i, p in enumerate((-24, 12, 0))]
        result = report_metrics(samples, START, storage=True)
        for row in [result, result["hours"][0]]:
            self.assertEqual((row["chargeKwh"], row["dischargeKwh"], row["energyKwh"]), (2, 1, -1))
        self.assertIsNone(result["hours"][1]["chargeKwh"])
        self.assertIsNone(result["hours"][1]["dischargeKwh"])


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "station.db"
        self.clock = self.enterContext(patch("monitoring.now_ms", return_value=START + DAY + 5 * MINUTE))
        self.enterContext(patch.object(Handler, "log_request"))

    def start(self, *, release=None, gateway=None):
        self.site = self.enterContext(HuinengServer(0, self.path, gateway=gateway))
        self.site.project_release = release
        self.origin = f"http://{HOST}:{self.site.server_port}"
        thread = Thread(target=self.site.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.site.shutdown)

    def request(self, method="GET", body=None, query="", headers=DEMO, path=REPORT_ARCHIVE, status=200):
        headers = dict(headers)
        if body is not None:
            headers.setdefault("Origin", self.origin)
            headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode()
        with closing(HTTPConnection(HOST, self.site.server_port, timeout=5)) as connection:
            connection.request(method, path + query, body, headers)
            with connection.getresponse() as response:
                result = json.loads(response.read())
                self.assertEqual(response.status, status, result)
                if path == "/api/session/setup":
                    return {"Cookie": response.getheader("Set-Cookie").split(";")[0],
                            "X-CSRF-Token": result["csrfToken"]}
                return result

    def setup_admin(self):
        return self.request("POST", dict(username="manager", name="管理员", password="fixture-admin-password"),
                            path="/api/session/setup")

    def test_preview_concurrent_immutable_archive_and_query_limits(self):
        self.start()
        initial = self.request()
        self.assertFalse(initial["schedule"]["enabled"])
        self.assertIsNone(initial["schedule"]["firstRunAt"])
        self.assertEqual(initial["source"], "simulation")
        self.assertEqual((initial["minDate"], initial["maxDate"]), ("2026-06-25", "2026-06-30"))
        self.assertTrue(all(p["id"].endswith(".p") for p in initial["points"]))
        report = self.request(query="?preview=2026-06-30&pointId=in1.p")["report"]
        self.assertEqual((report["id"], report["trigger"], report["coveredMs"]), (0, "preview", DAY))
        self.assertEqual(self.request()["items"], [])
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(lambda _: self.request("POST", BODY), range(4)))
        self.assertEqual(sum(r["created"] for r in results), 1)
        saved = results[0]["report"]
        self.assertTrue(all(r["report"] == saved for r in results))
        self.assertEqual(saved["source"], "simulation")
        self.assertEqual(saved["status"], "ready")
        self.assertEqual(len(saved["hours"]), 24)
        with patch.object(self.site.monitoring, "history", side_effect=AssertionError):
            self.assertEqual(self.request("POST", BODY)["report"], saved)
            self.assertEqual(self.request(query="?id=1")["report"], saved)
        self.assertNotIn("hours", self.request()["items"][0])
        self.assertEqual(self.request(query="?pointId=out1.p")["items"], [])
        self.assertEqual(self.request(query="?from=2026-06-28&to=2026-06-29")["items"], [])
        for query in ("?id=-1", "?id=1&id=1", "?from=2026-02-30", "?from=2026-01-01", "?pointId=in1.i",
                      "?preview=2026-06-24&pointId=in1.p", "?preview=2026-07-01&pointId=in1.p"):
            self.request(query=query, status=400)
        for change in (dict(pointId="in1.i"), dict(date="2026-07-01"), dict(date="2026-06-24"), dict(unknown=True)):
            self.request("POST", BODY | change, status=400)
        self.clock.return_value += 40 * DAY
        self.assertEqual(self.request()["items"], [])
        self.assertEqual(self.request(query="?id=1")["report"], saved)
        self.assertEqual(len(self.request(query="?from=2026-06-30&to=2026-06-30")["items"]), 1)

    def test_demo_authorization_scope_revisions_and_claim(self):
        release = dict(projectId="room", profile="distribution", modules=["reports", "history", "accounts"],
                       inventory=dict(siteId="a", name="一站", devices=["in1", "out1"], excludePoints=["out1.p"]))
        self.start(release=release)
        self.request(headers={}, status=403)
        self.request(headers=DEMO | {"Sec-Fetch-Site": "cross-site"}, status=403)
        self.request("POST", BODY, headers=DEMO | {"Origin": "http://example.invalid"}, status=403)
        self.request(query="?siteId=other", status=404)
        self.assertEqual([p["id"] for p in self.request()["points"]], ["in1.p"])
        self.request("POST", BODY | dict(pointId="out1.p"), status=400)
        self.request("PUT", PLAN | dict(time="24:00"), status=400)
        self.request("PUT", PLAN | dict(enabled=1), status=400)
        self.assertEqual(self.request("PUT", PLAN)["schedule"]["nextRunAt"], START + DAY + 10 * MINUTE)
        self.request("PUT", PLAN, status=409)
        self.assertEqual(self.request("POST", BODY)["report"]["stationName"], "一站")
        release["modules"].remove("reports")
        self.request(status=404)
        release["modules"].append("reports")
        release["inventory"]["excludePoints"].append("in1.p")
        self.request(query="?id=1", status=404)
        self.assertEqual(self.request()["items"], [])
        release["inventory"]["excludePoints"].remove("in1.p")
        admin = self.setup_admin()
        self.request(status=401)
        self.assertFalse(self.request(headers=admin)["schedule"]["enabled"])
        self.request("PUT", PLAN | dict(revision=1), headers={"Cookie": admin["Cookie"]}, status=403)
        self.request("PUT", PLAN | dict(revision=1), headers=admin)
        viewer = dict(administrator=False, permissions=["analysis.view"], mustChangePassword=False, siteScope="all")
        with patch.object(self.site.accounts, "read_session", return_value=(viewer, admin["X-CSRF-Token"])):
            self.assertFalse(self.request(headers=admin)["canManage"])
            self.request("POST", BODY, headers=admin, status=403)
            self.request("PUT", PLAN, headers=admin, status=403)
            viewer["siteScope"] = []
            self.request(headers=admin, status=403)
            viewer.update(siteScope="all", permissions=["monitor.view"])
            self.request(headers=admin, status=403)
        self.site.identity.cached = Policy("customer", "tenant", 1, True, True, None, ["monitor"])
        self.request(headers=admin, status=403)
        self.assertFalse(self.site.report_authorized(False))

    def test_real_ingest_fail_empty_retry_and_success_audit(self):
        self.start(gateway=dict(id="meter", port=1, mode="ingest", secret=token_hex(32), push=True))
        self.request(status=403)
        admin = self.setup_admin()
        catalogue = self.request(headers=admin)
        self.assertEqual((catalogue["source"], catalogue["stationName"]), ("ingest", "当前采集站"))
        with patch.object(self.site.monitoring, "history", side_effect=sqlite3.Error("private")), self.assertLogs():
            failed = self.request("POST", BODY, headers=admin)["report"]
        self.assertEqual(failed["status"], "failed")
        self.assertNotIn("private", failed["message"])
        empty = self.request("POST", BODY, headers=admin)["report"]
        self.assertEqual((empty["status"], empty["energyKwh"]), ("empty", None))
        with self.site.store.write() as db:
            db.executemany("INSERT INTO received_sample(stream,point,time,value,edge) VALUES(?,?,?,?,1)",
                           [(self.site.monitoring.stream, "in1.p", START + i * MINUTE, value)
                            for i, value in enumerate((30, 30, None, 50, 50))])
        ready = self.request("POST", BODY, headers=admin)["report"]
        self.assertEqual((ready["id"], ready["source"], ready["status"]), (failed["id"], "ingest", "ready"))
        self.assertEqual(ready["sampleCount"], 4)
        self.assertEqual(ready["coveredMs"], MINUTE * 2)
        self.assertEqual(ready["averageKw"], 40)
        self.assertAlmostEqual(ready["energyKwh"], 80 / 60)
        events = self.request(path="/api/audit", query="?action=report.manual", headers=admin)["events"]
        self.assertEqual([e["result"] for e in events], ["success", "failure", "failure"])

    def test_startup_recovers_due_job_without_browser_or_rewriting_success(self):
        with HuinengServer(0, self.path) as original:
            original.reports.configure(PLAN, None)
            self.assertEqual(original.reports.run_once(self.clock.return_value), 300)
        self.clock.return_value += 6 * MINUTE
        self.start()
        deadline = monotonic() + 4
        while monotonic() < deadline:
            with self.site.reports.read() as db:
                if db.execute("SELECT 1 FROM daily_report").fetchone():
                    break
            sleep(0.02)
        item, = self.request()["items"]
        self.assertEqual((item["date"], item["trigger"]), ("2026-06-30", "scheduled"))
        self.site.reports.run_once(self.clock.return_value)
        self.assertEqual(self.request()["items"], [item])
        with self.site.reports.read() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM customer_audit_event WHERE action='report.scheduled'").fetchone()[0], 1)

    def test_bounded_backfill_and_disable(self):
        with HuinengServer(0, self.path) as site:
            reports = site.reports
            reports.configure(PLAN, None)
            self.clock.return_value += 12 * DAY + 6 * MINUTE
            for _ in range(8):
                reports.run_once(self.clock.return_value)
            self.assertEqual([i["date"] for i in reports.query({}, True)["items"]],
                             [f"2026-07-{day:02d}" for day in range(12, 6, -1)])
            reports.configure(PLAN | dict(enabled=False, revision=1), None)
            self.assertIsNone(reports.run_once(self.clock.return_value + DAY))


if __name__ == "__main__":
    unittest.main()
