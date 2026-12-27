"""Account-owned dashboard layouts. No telemetry or command data is stored."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
import unittest
from unittest.mock import patch

from analysis_records import DASHBOARDS
from customer_accounts import CURRENT_SITE_ID
from customer_identity import Policy, sso_user
from tests import test_customer_accounts as auth


def widget(code="common-in1.p", **fields):
    return dict(id=code, title="", kind="value", width="compact", points=["in1.p"],
                min=0, max=100, hours=24) | fields


def layout():
    widgets = [widget(), widget("g", points=["in1.i"], kind="gauge", min=-50, hours=1),
               widget("h", kind="history", points=["in1.u"], width="full", hours=168),
               widget("r", kind="ranking", points=["out1.p", "out2.p"], width="wide", hours=6)]
    return dict(selected="default", boards=[dict(id="default", name="进线监测", widgets=widgets),
                                            dict(id="new", name="新看板", widgets=[])])


def body(value, revision=0):
    return dict(siteId=CURRENT_SITE_ID, value=value, revision=revision)


class DashboardTests(unittest.TestCase):
    def setUp(self):
        self.site = auth.CustomerAccountTests()
        self.site.setUp()
        self.addCleanup(self.site.doCleanups)
        self.admin = self.site.setup_admin()

    def member(self, name, denied):
        self.site.create_account(self.admin, username=name, denials=[denied])
        return self.site.change_password(self.site.log_in(name, auth.INITIAL_PASSWORD))

    def save(self, value, revision=0):
        return self.site.signed(self.admin, "POST", DASHBOARDS, body(value, revision))

    def test_session_scope_revision_audit_and_restart(self):
        signed = self.site.signed
        self.assertEqual(self.site.request("GET", DASHBOARDS)[0], 401)
        self.assertEqual(signed(self.admin, "GET", DASHBOARDS)[1], body(None))
        self.assertEqual(self.site.request("POST", DASHBOARDS, body(layout()), cookie=self.admin[0])[0], 403)
        self.assertEqual(signed(self.admin, "GET", DASHBOARDS + "?siteId=elsewhere")[0], 404)
        for extra, code in ((dict(siteId="other"), 404), (dict(owner="other"), 400), (dict(revision=False), 400)):
            self.assertEqual(signed(self.admin, "POST", DASHBOARDS, body(layout()) | extra)[0], code)
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(lambda _: self.save(layout())[0], range(2))), [200, 409])
        self.site.stop_server()
        self.site.start_server()
        self.assertEqual(signed(self.admin, "GET", DASHBOARDS)[1], body(layout(), 1))
        events = signed(self.admin, "GET", "/api/audit?action=analysis.dashboards.save")[1]["events"]
        self.assertEqual(len(events), 1)
        self.assertNotIn("in1.p", json.dumps(events))
        self.assertEqual(self.save(None, 1)[1], body(None, 2))
        self.assertEqual(self.save(layout(), 1)[0], 409)

    def test_monitor_only_account_and_sso(self):
        signed = self.site.signed
        monitor = self.member("watcher", "analysis.view")
        blocked = self.member("blocked", "monitor.view")
        self.assertEqual(signed(blocked, "GET", DASHBOARDS)[0], 403)
        self.assertEqual(signed(blocked, "POST", DASHBOARDS, body(layout()))[0], 403)
        self.assertEqual(signed(monitor, "GET", DASHBOARDS, headers={"X-Analysis-Account": self.admin[2]["id"]})[0], 403)
        policy = Policy("customer", "tenant", 1, True, True, None, ["monitor"])
        self.site.server.identity.cached = policy
        self.assertEqual(signed(monitor, "POST", DASHBOARDS, body(layout()))[1], body(layout(), 1))
        self.assertEqual(signed(monitor, "GET", "/api/history?point=in1.p")[0], 403)
        self.assertEqual(signed(self.admin, "GET", DASHBOARDS)[1], body(None))
        sso = sso_user(dict(user=dict(id="42", username="observer", displayName="统一账号")))
        with patch.object(self.site.server.identity, "resolve", return_value=(policy, (sso, "csrf"))):
            self.assertEqual(self.site.request("GET", DASHBOARDS)[1], body(None))
            self.assertEqual(self.site.request("POST", DASHBOARDS, body(layout()), csrf="csrf")[0], 403)

    def test_removed_point_is_preserved_only_in_original_widget(self):
        value = layout()
        self.assertEqual(self.save(value)[0], 200)
        with patch.object(self.site.server, "includes_point", side_effect=lambda p: p != "in1.i"):
            self.assertEqual(self.site.signed(self.admin, "GET", DASHBOARDS)[1], body(value, 1))
            value["boards"][0]["name"] = "配电值班"
            self.assertEqual(self.save(value, 1)[1], body(value, 2))
            altered = deepcopy(value)
            altered["boards"][0]["widgets"][1]["id"] = "forged"
            self.assertEqual(self.save(altered, 2)[0], 404)
            value["boards"][0]["widgets"].pop(1)
            self.assertEqual(self.save(value, 2)[1], body(value, 3))
            self.assertEqual(self.save(layout(), 3)[0], 404)

    def test_structure_and_point_inventory(self):
        for changes in (dict(width="xx"), dict(kind="control"), dict(hours=True), dict(hours=2),
                        dict(points=[]), dict(points=["in1.i", "in1.p"]), dict(points=[{}]),
                        dict(kind="ranking", points=["in1.i", "in1.p"]),
                        dict(kind="ranking", points=["in1.p", "in1.p"]),
                        dict(kind="ranking", points=["in1.p"]), dict(title="A"*81), dict(id="a"*129),
                        dict(min=100), dict(max=False), dict(value=123), dict(command="trip")):
            value = layout()
            value["boards"][0]["widgets"][0].update(changes)
            with self.subTest(changes=changes):
                self.assertEqual(self.save(value)[0], 400)
        for bad in (dict(selected="none"), dict(boards=[]), dict(boards=[layout()["boards"][0]] * 2),
                    dict(boards=[dict(id="default", name="x"*41, widgets=[])]), dict(boards=[None])):
            self.assertEqual(self.save(layout() | bad)[0], 400)
        value = layout()
        value["boards"][0]["widgets"].append(widget("x", points=["other.p"]))
        self.assertEqual(self.save(value)[0], 404)

    def test_size_limits(self):
        value = dict(selected="0", boards=[dict(id=str(i), name=str(i), widgets=[]) for i in range(20)])
        for board in value["boards"][:4]:
            board["widgets"] = [widget(str(j)) for j in range(60)]
        self.assertEqual(self.save(value)[0], 200)
        value["boards"][4]["widgets"] = [widget()]
        self.assertEqual(self.save(value, 1)[0], 400)
        value["boards"][4]["widgets"] = []
        value["boards"][0]["widgets"].append(widget())
        self.assertEqual(self.save(value, 1)[0], 400)
        value["boards"].append(dict(id="extra", name="额外", widgets=[]))
        self.assertEqual(self.save(value, 1)[0], 400)
