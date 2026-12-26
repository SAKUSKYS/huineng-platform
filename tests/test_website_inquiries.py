"""Regression checks for website messages, run entirely in an isolated local inbox."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import threading
import unittest

from website.inbox import read_rows
from website.server import WebsiteServer


class WebsiteInquiries(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "测试留言" / "inquiries.sqlite3"
        self.server = WebsiteServer(0, "website-inquiry-test", inquiries_db=self.db)
        self.addCleanup(self.server.server_close)
        worker = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": .05}, daemon=True)
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)
        self.form = dict(name="测试用户", phone="wx_demo_00", type="光伏电站监控")

    def request(self, data=None, path="/api/inquiries", method="POST"):
        with closing(HTTPConnection("127.0.0.1", self.server.server_port, timeout=6)) as conn:
            conn.request(method, path, None if data is None else json.dumps(data).encode(),
                         {"Content-Type": "application/json"})
            response = conn.getresponse()
            return response.status, json.loads(response.read())

    def test_duplicate_retry_and_followup(self):
        self.assertEqual(read_rows(self.db), [])
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(self.request, [self.form] * 4))
        self.assertEqual(sorted(code for code, row in results), [200, 200, 200, 201])
        self.assertEqual(len({row["id"] for code, row in results}), 1)
        self.assertEqual(len(read_rows(self.db, "WX_DEMO", pending=True)), 1)
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("UPDATE inquiries SET handled=1")
        self.assertEqual(read_rows(self.db, pending=True), [])
        self.assertEqual(len(read_rows(self.db)), 1)

    def test_validation_and_public_access(self):
        for name, field in [("name"," "),("phone","@-?"),("type","未知"),("email","someone@"),
                            ("msg","字"*2001),("company",13)]:
            with self.subTest(name=name):
                status, body = self.request({**self.form, name:field})
                self.assertEqual((status, body["field"]), (400, name))
                self.assertTrue(body["error"])
        self.assertFalse(self.db.exists())
        code, receipt = self.request(self.form)
        self.assertEqual(code, 201)
        self.assertEqual(set(receipt), {"ok","id"})
        for path in ["/api/inquiries", "/api/inquiries/" + receipt["id"], "/inbox.py", "/data/website/inquiries.sqlite3"]:
            status, response = self.request(path=path, method="GET")
            self.assertEqual(status, 404)
            self.assertEqual(set(response), {"error"})

    def test_rate_limit_preserves_previous_receipts(self):
        for i in range(5):
            status, receipt = self.request(dict(self.form, msg=str(i)))
            self.assertEqual(status, 201)
        self.assertEqual(self.request(dict(self.form, msg="4")), (200, receipt))
        status, response = self.request(dict(self.form, msg="6"))
        self.assertEqual(status, 429)
        self.assertIn("提交频繁", response["error"])
        self.assertEqual(len(read_rows(self.db)), 5)

    def edge(self, scenario):
        # The browser gets a temporary server's port only. It never opens the deployed website.
        result = subprocess.run(["node", "tests/website-inquiries-browser.mjs", str(self.server.server_port), scenario],
                                cwd=Path(__file__).resolve().parents[1], check=True, timeout=45,
                                stdout=subprocess.PIPE, encoding="utf8")
        return json.loads(result.stdout)

    def test_edge_storage_unavailable(self):
        self.db.mkdir(parents=True)
        self.assertEqual(self.edge("unavailable"), [])
        self.assertEqual(read_rows(self.db), [])

    def test_edge_form(self):
        receipts = self.edge("success")
        rows = read_rows(self.db, pending=True)
        self.assertEqual(len(rows), 2)
        self.assertEqual([row["id"] for row in rows], receipts[::-1])
        self.assertEqual(rows[0]["category"], "software-demo")
        self.assertEqual([row["id"] for row in read_rows(self.db, "申请软件演示")], [receipts[1]])
        self.assertEqual(rows[1]["category"], "光伏电站监控")
        self.assertEqual(rows[1]["message"], "申请查看阵列数据\n含小时发电量")
        self.assertEqual(rows[1]["company"], "临时测试公司")
        self.assertEqual(rows[1]["email"], "test@example.com")
        self.assertEqual(rows[0]["company"], "")


if __name__ == "__main__":
    unittest.main()
