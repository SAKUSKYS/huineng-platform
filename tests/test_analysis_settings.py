"""Per-account tariff books, renewable model assumptions and their HTTP contract."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from secrets import token_hex
import unittest

from analysis_records import TARIFFS, SOLAR, STORAGE
from customer_accounts import AccountError, CURRENT_SITE_ID
from tests import test_customer_accounts as auth


def tariff():
    plan = dict(bands=[dict(kind="谷", start="00:00", end="08:00"),
                       dict(kind="平", start="08:00", end="24:00")], rates={"谷": 0, "平": 0.8, "峰": 1})
    base = dict(name="备选", scope="base", to="", flat=True, bands=deepcopy(plan["bands"]),
                rates={**plan["rates"], "尖峰": 3, "深谷": 0})
    base["from"] = ""
    holiday = dict(deepcopy(base), scope="date", name="节日", **{"from":"2028-02-29"})
    return dict(plan=plan, book=dict(current=[holiday], alternative=[base]))


def solar():
    return dict(installed="", price=0, hours=5.5, pr=82)


def storage():
    return dict(capacity=320, efficiency=91, low=15, high=92, customPrice=False, rates=None)


class SettingsTests(unittest.TestCase):
    def setUp(self):
        self.site = auth.CustomerAccountTests()
        self.site.setUp()
        self.addCleanup(self.site.doCleanups)
        self.admin = self.site.setup_admin()
        self.account = self.admin[2]
        self.store = self.site.server.analysis_records

    def write(self, path, value, version=0, source="ingest", **kwargs):
        body = dict(value=value, revision=version, siteId=CURRENT_SITE_ID)
        if path != TARIFFS:
            body["source"] = source
        return self.store.write(path, body, self.account, set(), source=source, **kwargs)

    def test_calendar_intervals_and_book_shape(self):
        plan = tariff()["plan"]
        other = tariff()["book"]["current"][0]
        for bad in (dict(plan=plan), dict(tariff(), extra=1),
                    dict(tariff(), plan=dict(plan, rates={"峰":1,"谷":False,"平":0})),
                    dict(tariff(), plan=dict(plan, rates={"峰":10001,"谷":2,"平":0})),
                    dict(tariff(), plan=dict(plan, bands=[dict(plan["bands"][0], end="07:59"),plan["bands"][1]])),
                    dict(tariff(), plan=dict(plan, bands=[dict(plan["bands"][0], end="09:00"),plan["bands"][1]])),
                    dict(tariff(), plan=dict(plan, bands=[dict(kind="平", start="00:00", end="24:01")])),
                    dict(tariff(), book=dict(current=[], alternative=[])),
                    dict(tariff(), book=dict(current=[], alternative=[other]))):
            with self.assertRaises(AccountError):
                self.write(TARIFFS, bad)
        for rules in ([other, other], [dict(other, flat=1)], [dict(other, scope=[])],
                      [dict(other, **{"from":"2027-02-29"})], [dict(other, name="")],
                      [dict(other, scope="range", to="2027-12-31")], [dict(other, bands=[])],
                      [other, dict(other, name="另一条")], [other]*101):
            data = tariff()
            data["book"]["current"] = rules
            with self.assertRaises(AccountError):
                self.write(TARIFFS, data)
        self.assertEqual(self.write(TARIFFS, tariff())["revision"], 1)

    def test_ratings_zero_and_resets(self):
        for changes in (dict(hours=25), dict(pr=-1), dict(price=True), dict(installed=0), dict(key="private")):
            with self.assertRaises(AccountError):
                self.write(SOLAR, dict(solar(), **changes))
        rated = dict(solar(), installed=116)
        with self.assertRaises(AccountError):
            self.write(SOLAR, rated, fixed_dc=True)
        with self.assertRaises(AccountError):
            self.write(SOLAR, rated, source="simulation")
        self.write(SOLAR, rated)
        self.assertEqual(self.store.read(SOLAR, {"source":"ingest"}, self.account, set(),
                                         source="ingest", fixed_dc=True)["value"]["installed"], "")
        self.assertEqual(self.write(SOLAR, solar(), source="simulation")["revision"], 1)
        for changes in (dict(low=92), dict(low=-1), dict(capacity=0), dict(efficiency=101),
                        dict(customPrice=True), dict(customPrice=1), dict(rates={"峰":1})):
            with self.assertRaises(AccountError):
                self.write(STORAGE, dict(storage(), **changes))
        self.write(STORAGE, dict(storage(), customPrice=True, rates=tariff()["plan"]["rates"]))
        self.assertIsNone(self.write(STORAGE, None, 1)["value"])
        with self.assertRaises(AccountError) as e:
            self.write(STORAGE, storage())
        self.assertEqual(e.exception.status,409)

    def test_ownership_binding_concurrency_and_audit(self):
        self.site.stop_server()
        self.site.start_server(gateway=dict(id="lab",port=1,mode="ingest",push=True,secret=token_hex(32)))
        signed = self.site.signed
        self.site.create_account(self.admin, username="other", groupId="operator")
        other = self.site.change_password(self.site.log_in("other", auth.INITIAL_PASSWORD))
        for path, value, action in ((TARIFFS,tariff(),"tariffs"),(SOLAR,solar(),"solar"),(STORAGE,storage(),"storage")):
            scope = {} if path == TARIFFS else {"source":"ingest"}
            body = dict(scope, value=value, revision=0, siteId=CURRENT_SITE_ID)
            query = path + ("" if path == TARIFFS else "?source=ingest")
            if scope:
                self.assertEqual(signed(self.admin,"GET",path + "?source=simulation")[0],409)
                self.assertEqual(signed(self.admin,"POST",path,dict(body,source="simulation"))[0],409)
            with self.assertRaises(AccountError):
                self.site.server.analysis_records.write(path,body,dict(self.account,sso=True),set(),source="ingest")
            with ThreadPoolExecutor(2) as pool:
                results = list(pool.map(lambda _: signed(self.admin,"POST",path,body)[0],range(2)))
            self.assertEqual(sorted(results),[200,409])
            self.assertEqual(signed(self.admin,"GET",query)[1]["value"],value)
            self.assertEqual(signed(other,"GET",query)[1]["revision"],0)
            self.assertEqual(signed(self.admin,"GET",query,headers={"X-Analysis-Account":other[2]["id"]})[0],403)
            events = signed(self.admin, "GET", "/api/audit?action=analysis." + action + ".save")[1]["events"]
            self.assertEqual(len(events),1)
