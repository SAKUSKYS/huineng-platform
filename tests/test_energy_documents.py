"""Private energy budgets, project comparisons and production records."""
from copy import deepcopy
import unittest

from analysis_records import BENCHMARK, EFFICIENCY
from customer_accounts import AccountError, CURRENT_SITE_ID
from tests import test_customer_accounts as auth

POINTS = {"in1.p", "out1.p"}


def line(code="a", point="in1.p"):
    return dict(version=1, processes=[dict(id=code, name="冲压 " + code, point=point)],
                products=[dict(id=code, name="成品 " + code, unit="件", processId=code,
                               unitTarget=1850, valueTarget=243000)],
                production=[dict(productId=code, day="2024-02-29", quantity=2500,
                                 cents=15080, source="manual")])


def budget():
    return dict(daily=250, weekly=None, projects=[dict(id="line-1", name="　空压机　",
                before="2024-02-29", after="2024-03-05", price=0.42)])


def body(value, revision=0, **scope):
    return dict(siteId=CURRENT_SITE_ID, value=value, revision=revision, **scope)


class EnergyDocuments(unittest.TestCase):
    def setUp(self):
        self.site = auth.CustomerAccountTests()
        self.site.setUp()
        self.addCleanup(self.site.doCleanups)
        self.login = self.site.setup_admin()
        self.store = self.site.server.analysis_records
        self.user = self.login[2]

    def test_station_session_restart_revisions_and_audit(self):
        signed = self.site.signed
        for path, data, action in ((BENCHMARK, body(line()), "analysis.benchmark.save"),
                                   (EFFICIENCY, body(budget(), point="in1.p"), "analysis.efficiency.save")):
            url = path + ("?point=in1.p" if path == EFFICIENCY else "")
            self.assertEqual(self.site.request("GET", url)[0], 401)
            self.assertEqual(self.site.request("POST", path, data, cookie=self.login[0])[0], 403)
            self.assertEqual(signed(self.login, "GET", url, headers={"X-Analysis-Account": "other"})[0], 403)
            self.assertEqual(signed(self.login, "GET", url)[1]["value"], None)
            code, result, _ = signed(self.login, "POST", path, data)
            self.assertEqual(code, 200, result)
            self.assertEqual(result["revision"], 1)
            self.assertEqual(signed(self.login, "POST", path, data)[0], 409)
            self.site.stop_server()
            self.site.start_server()
            self.assertEqual(signed(self.login, "GET", url)[1], result)
            self.assertEqual(len(signed(self.login, "GET", "/api/audit?action=" + action)[1]["events"]), 1)
            if path == EFFICIENCY:
                self.assertEqual(result["value"]["projects"][0]["name"], "空压机")
                self.assertIsNone(signed(self.login, "GET", path + "?point=out1.p")[1]["value"])
                self.assertEqual(signed(self.login, "GET", path + "?point=in1.i")[0], 404)

    def test_private_documents_and_ssoreadonly(self):
        for path, value, scope in ((BENCHMARK, line(), {}), (EFFICIENCY, budget(), {"point": "in1.p"})):
            with self.subTest(path=path):
                for user in (dict(self.user, sso=True), dict(self.user, permissions=[]),
                             dict(self.user, siteScope=["elsewhere"])):
                    with self.assertRaises(AccountError) as caught:
                        self.store.write(path, body(value, **scope), user, POINTS)
                    self.assertEqual(caught.exception.status, 403)
                self.store.write(path, body(value, **scope), self.user, POINTS)
                self.assertIsNone(self.store.read(path, scope, dict(self.user, id="second"), POINTS)["value"])

    def test_narrowed_then_expanded_point_inventory(self):
        book = line()
        second = line("b", "out1.p")
        for key in ("processes", "products", "production"):
            book[key] += second[key]
        self.store.write(BENCHMARK, body(book), self.user, POINTS)
        reduced = {"in1.p"}
        subset = self.store.read(BENCHMARK, {}, self.user, reduced)["value"]
        self.assertEqual(subset, line())
        subset["production"][0]["quantity"] = 3000
        result = self.store.write(BENCHMARK, body(subset, 1), self.user, reduced)
        self.assertEqual(result["value"], subset)
        book["production"][0]["quantity"] = 3000
        self.assertEqual(self.store.read(BENCHMARK, {}, self.user, POINTS)["value"], book)
        with self.assertRaises(AccountError) as caught:
            self.store.write(BENCHMARK, body(subset, 2), self.user, POINTS)
        self.assertEqual(caught.exception.status, 409)

    def test_recorded_measurement_binding_values_and_dates(self):
        self.store.write(BENCHMARK, body(line()), self.user, POINTS)
        for field, changes in (
            ("processes", dict(point="out1.p")), ("processes", dict(point="out3.p")),
            ("products", dict(unit="t")), ("products", dict(valueTarget=-1)),
            ("production", dict(source="sample")), ("production", dict(day="2999-12-31")),
            ("production", dict(quantity=True)), ("production", dict(cents=0.2)),
            ("production", dict(cents=2**53)), ("production", dict(day="2023-02-29")),
        ):
            record = line()
            record[field][0].update(changes)
            with self.subTest(field=field, changes=changes), self.assertRaises(AccountError):
                self.store.write(BENCHMARK, body(record, 1), self.user, POINTS)
        record = line()
        record["production"].clear()
        with self.assertRaises(AccountError):
            self.store.write(BENCHMARK, body(record, 1), self.user, POINTS)
        self.assertEqual(self.store.read(BENCHMARK, {}, self.user, POINTS)["value"], line())

    def test_budget_and_comparison_input_validation(self):
        changes = [dict(daily=0), dict(weekly=-1), dict(daily=True), dict(daily=float("nan")),
                   dict(projects=budget()["projects"] * 2), dict(unknown=2)]
        for fields in (dict(after="2024-01-01"), dict(after="2999-01-01"), dict(price=10001),
                       dict(before="2023-02-29"), dict(id=[]), dict(price=False)):
            updated = deepcopy(budget()["projects"])
            updated[0].update(fields)
            changes.append(dict(projects=updated))
        for change in changes:
            with self.subTest(change=change), self.assertRaises(AccountError):
                self.store.write(EFFICIENCY, body(budget() | change, point="in1.p"), self.user, POINTS)
        self.assertEqual(self.store.read(EFFICIENCY, {"point": "in1.p"}, self.user, POINTS)["revision"], 0)
