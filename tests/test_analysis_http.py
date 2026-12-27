"""Analysis API coverage through real account sessions and temporary customer databases."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from pathlib import Path
import unittest
from urllib.parse import urlencode

from analysis_records import (PLAN, RESPONSES, ROUTES, TEMPLATES, TARIFFS, SOLAR, STORAGE,
                              DASHBOARDS, BENCHMARK, EFFICIENCY, ELECTRICITY_BILL, ELECTRICITY_YEAR)
from customer_accounts import CURRENT_SITE_ID
from tests import test_customer_accounts as auth
from tests.test_analysis_records import SCOPE, bill, plan, response, template


class AnalysisHTTPTests(unittest.TestCase):
    def setUp(self):
        self.site = auth.CustomerAccountTests()
        self.site.setUp()
        self.addCleanup(self.site.doCleanups)
        self.admin = self.site.setup_admin()

    def member(self, name, **fields):
        self.site.create_account(self.admin, username=name, **fields)
        return self.site.change_password(self.site.log_in(name, auth.INITIAL_PASSWORD))

    def test_round_trip_scope_and_sessions(self):
        reader = self.member("planner", groupId="operator")
        now = datetime.now(timezone.utc)
        for path, scope, value, empty in (
            (PLAN, dict(point="in1.p", date=now.date().isoformat()), plan(), None),
            (RESPONSES, dict(point="out1.p"), response(capturedAt=int(now.timestamp() * 1000)), []),
            (TEMPLATES, {}, [template()], []),
            (ELECTRICITY_BILL, SCOPE[ELECTRICITY_BILL], bill(), None),
        ):
            with self.subTest(path=path):
                url = path + "?" + urlencode(dict(scope, siteId=CURRENT_SITE_ID))
                body = dict(scope, siteId=CURRENT_SITE_ID, revision=0, value=value)
                self.assertEqual(self.site.request("GET", url)[0], 401)
                self.assertEqual(self.site.request("POST", path, body, cookie=self.admin[0])[0], 403)
                self.assertEqual(self.site.signed(self.admin, "GET", url + "&siteId=other")[0], 404)
                self.assertEqual(self.site.signed(self.admin, "POST", path, dict(body, siteId="other"))[0], 404)
                self.assertEqual(self.site.signed(self.admin, "POST", url, body)[0], 400)
                self.assertEqual(self.site.signed(self.admin, "GET", url, headers={"X-Analysis-Account": reader[2]["id"]})[0], 403)
                status, result, _ = self.site.signed(self.admin, "POST", path, body)
                self.assertEqual(status, 200, result)
                self.assertEqual(result["revision"], 1)
                self.assertEqual(self.site.signed(self.admin, "GET", url)[1], result)
                self.assertEqual(self.site.signed(reader, "GET", url)[1],
                                 dict(siteId=CURRENT_SITE_ID, revision=0, value=empty))
                self.assertEqual(self.site.signed(self.admin, "POST", path, body)[0], 409)

    def test_permissions_point_validation_and_concurrent_save(self):
        signed = self.site.signed
        body = dict(siteId=CURRENT_SITE_ID, revision=0, value=[template()])
        for name, fields in (("no-station", dict(siteScope=[])), ("no-analysis", dict(denials=["analysis.view"]))):
            member = self.member(name, **fields)
            for path in ROUTES:
                if path == DASHBOARDS and name == "no-analysis":
                    self.assertEqual(signed(member, "GET", path)[0], 200)
                    continue
                self.assertEqual(signed(member, "GET", path)[0], 403)
                if "POST" in ROUTES[path]:
                    self.assertEqual(signed(member, "POST", path, body)[0], 403)
        self.assertEqual(signed(self.admin, "GET", RESPONSES + "?point=in1.p&point=in1.p")[0], 400)
        self.assertEqual(signed(self.admin, "GET", RESPONSES + "?point=in1.i")[0], 404)
        self.assertEqual(signed(self.admin, "GET", RESPONSES + "?point=out9999.p")[0], 404)
        with ThreadPoolExecutor(2) as pool:
            results = pool.map(lambda _: signed(self.admin, "POST", TEMPLATES, body)[0], range(2))
            self.assertEqual(sorted(results), [200, 409])
        self.site.stop_server()
        self.site.start_server()
        self.assertEqual(signed(self.admin, "GET", TEMPLATES)[1]["revision"], 1)
        events = signed(self.admin, "GET", "/api/audit?action=analysis.templates.save")[1]["events"]
        self.assertEqual(len(events), 1)

    def test_concurrent_monthly_bills_do_not_overwrite_or_expose_amounts_in_audit(self):
        scope = SCOPE[ELECTRICITY_BILL]
        body = dict(scope, siteId=CURRENT_SITE_ID, revision=0, value=bill())
        with ThreadPoolExecutor(2) as pool:
            statuses = pool.map(lambda _: self.site.signed(self.admin, "POST", ELECTRICITY_BILL, body)[0], range(2))
            self.assertEqual(sorted(statuses), [200, 409])
        self.site.stop_server()
        self.site.start_server()
        url = ELECTRICITY_BILL + "?" + urlencode(scope)
        self.assertEqual(self.site.signed(self.admin, "GET", url)[1]["value"], bill())
        events = self.site.signed(self.admin, "GET", "/api/audit?action=analysis.electricity-bill.save")[1]["events"]
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["targetId"], scope["point"])
        self.assertIn(scope["date"], events[0]["detail"])
        self.assertNotIn(bill()["invoice"], str(events))

    def test_electricity_year_is_read_only_and_private(self):
        url = ELECTRICITY_YEAR + "?point=in1.p&year=2026"
        reader = self.member("annual", groupId="operator")
        signed = self.site.signed
        self.assertEqual(self.site.request("GET", url)[0], 401)
        self.assertEqual(signed(self.admin, "POST", ELECTRICITY_YEAR, {})[0], 405)
        self.assertEqual(signed(self.admin, "GET", url + "&year=2027")[0], 400)
        self.assertEqual(signed(self.admin, "GET", url + "&siteId=other")[0], 404)
        self.assertEqual(signed(self.admin, "GET", url.replace("in1.p", "in1.i"))[0], 404)
        self.assertEqual(signed(self.admin, "GET", url, headers={"X-Analysis-Account": reader[2]["id"]})[0], 403)
        for month, point, rev in (("2026-12", "in1.p", 0), ("2027-01", "in1.p", 0), ("2026-06", "out1.p", 0),
                                  ("2026-03", "in1.p", 0), ("2026-03", "in1.p", 1), ("2025-12", "in1.p", 0)):
            data = dict(siteId=CURRENT_SITE_ID, point=point, date=month, revision=rev, value=bill(invoice=str(rev)))
            self.assertEqual(signed(self.admin, "POST", ELECTRICITY_BILL, data)[0], 200)
        self.assertEqual(signed(self.admin, "GET", url)[1], dict(siteId=CURRENT_SITE_ID, revision=0, value=[
            dict(date="2026-03", revision=2, value=bill(invoice="1")),
            dict(date="2026-12", revision=1, value=bill(invoice="0")),
        ]))
        self.assertEqual(signed(reader, "GET", url)[1], dict(siteId=CURRENT_SITE_ID, revision=0, value=[]))

    def test_module_discovery_and_dispatch(self):
        root = Path(__file__).resolve().parents[1]
        release = json.loads((root / "projects/power-room/project.json").read_text("utf-8"))
        self.site.stop_server()
        self.site.start_server(release=dict(release, mode="customer"))
        items = lambda: [r for r in self.site.server.api_catalog()["items"] if r["path"] in ROUTES]
        self.assertEqual(len(items()), 17)
        year, = [row for row in items() if row["path"] == ELECTRICITY_YEAR]
        self.assertEqual(year["method"], "GET")
        self.assertFalse(year["callable"])
        for path in (BENCHMARK, EFFICIENCY, ELECTRICITY_BILL):
            self.assertEqual({r["method"] for r in items() if r["path"] == path}, {"GET", "POST"})
        self.assertFalse(any(r["path"] in (SOLAR, STORAGE) for r in items()))
        self.assertFalse(any(r["callable"] for r in items() if r["method"] == "POST"))
        for module, paths in (("load-analysis", [PLAN, RESPONSES]), ("reports", [TEMPLATES]),
                              ("tariffs", [TARIFFS, ELECTRICITY_BILL, ELECTRICITY_YEAR]), ("my-dashboard", [DASHBOARDS]),
                              ("energy", [BENCHMARK, EFFICIENCY])):
            release["modules"].remove(module)
            self.site.server.project_release = release
            for path in paths:
                for method in ROUTES[path]:
                    self.assertEqual(self.site.signed(self.admin, method, path)[0], 404)
                self.assertFalse(any(r["path"] == path for r in items()))
