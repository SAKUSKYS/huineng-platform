import base64
import unittest
from concurrent.futures import ThreadPoolExecutor
from tests import test_customer_accounts as auth

URL = "/api/device-care?device=in1"
PDF = base64.b64encode(b"%PDF-1.7\n%fixture\n%%EOF").decode()
PLAN = dict(kind="service", revision=0, title="冷却系统检查", due="2099-01-03",
            current=390, limit=400, basis="hours")


class DeviceCareTests(unittest.TestCase):
    def setUp(self):
        self.site = auth.CustomerAccountTests()
        self.site.setUp()
        self.addCleanup(self.site.doCleanups)
        self.admin = self.site.setup_admin()

    def save(self, body, status=200):
        code, data, _ = self.site.signed(self.admin, "POST", URL, body)
        self.assertEqual(code, status, data)
        return data

    def test_counter_revision_and_evidence(self):
        self.assertFalse(self.save(PLAN)["items"][0]["dueNow"])
        self.save(PLAN, 409)
        step = dict(kind="reading", parent=1, revision=1, current=400, note="复核表底")
        self.save(dict(step, current=320), 400)
        self.assertTrue(self.save(step)["items"][0]["dueNow"])
        finish = dict(kind="complete", parent=1, revision=2, result="pass", note="清洁后复测",
                      before=51, after=42, measure="温升", unit="K", pdf=PDF)
        self.save(dict(finish, after=None), 400)
        data = self.save(finish)
        self.assertNotIn(PDF, str(data))
        self.assertTrue(data["items"][0]["closed"])
        self.assertFalse(data["items"][0]["dueNow"])
        self.save(dict(step, revision=3), 400)
        self.site.stop_server()
        self.site.start_server()
        self.assertEqual(self.site.signed(self.admin, "GET", URL)[1], data)
        self.assertEqual(self.site.signed(self.admin, "GET", URL+"&file=3")[1], {"pdf": PDF})
        self.assertEqual(self.site.signed(self.admin, "GET", URL.replace("in1", "out2")+"&file=3")[0], 404)

    def test_calendar_files_and_permissions(self):
        for url, status in [(URL+"&device=in1", 400), (URL+"x",404), (URL+"&file=-1",400)]:
            self.assertEqual(self.site.signed(self.admin, "GET", url)[0], status)
        self.assertEqual(self.site.request("GET", URL)[0], 401)
        self.site.create_account(self.admin, username="maint", groupId="operator")
        user = self.site.change_password(self.site.log_in("maint", auth.INITIAL_PASSWORD))
        self.assertEqual(self.site.signed(user, "POST", URL, PLAN)[0], 403)
        for payload in ("", "!!!", base64.b64encode(b"html").decode(), "YQ=="*350000):
            self.save(dict(kind="document", title="记录", revision=0, pdf=payload), 400)
        contract = dict(kind="contract", title="维保合同", vendor="服务商", revision=0,
                        start="2020-05-10", due="2020-05-11")
        self.save(dict(contract, due="2020-05-01"), 400)
        self.assertTrue(self.save(contract)["items"][0]["dueNow"])
        self.save(dict(kind="test", revision=1, title="定期试验", due="2025-02-29"), 400)
        self.save(dict(kind="document", revision=1, title="说明书", pdf=PDF))

    def test_concurrent_edits(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            codes=list(pool.map(lambda _: self.site.signed(self.admin, "POST", URL, PLAN)[0], range(2)))
        self.assertEqual(sorted(codes), [200,409])
