"""Exercise the signed print channel with temporary stations and no device traffic."""

from contextlib import closing
from http.client import HTTPConnection
import os
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from customer_accounts import CustomerAccounts
from gateway.protocol import FRESH_MS, MAX_BATCH_BYTES, SIGNATURE, decode, encode, now_ms, signature
from server import HOST, Handler, HuinengServer
from station_control import RECEIPTS_PATH, _audit


class OperationFeedTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(Handler, "log_request"))
        self.enterContext(patch("server.GatewayReceiver.start"))
        self.enterContext(patch("server.ProjectRuntime.start"))
        self.enterContext(patch("server.HuinengServer.report_available", return_value=False))
        self.key = token_hex(32).encode()
        self.gateway_key = token_hex(32)

    def start(self, *, scope="park/meter", key=None, mode="simulation"):
        root = Path(self.enterContext(TemporaryDirectory()))
        config = dict(id="meter", secret=self.gateway_key, push=True, mode=mode, port=1)
        with patch.dict(os.environ, HUINENG_OPERATION_PRINT_KEY=self.key.decode() if key is None else key,
                        HUINENG_OPERATION_PRINT_SCOPE=scope):
            app = self.enterContext(HuinengServer(0, root/"site.db", instance_id="park", gateway=config))
        self.app = app
        app.project_release = dict(mode="demo", modules=["devices"], name="北区配电站")
        self.control = self.enterContext(patch.object(app.receiver.gateway, "control"))
        thread = Thread(target=app.serve_forever, args=(.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(app.shutdown)

    @staticmethod
    def request(**changes):
        return dict(customerId="park", gatewayId="meter", nonce=token_hex(16), sentAt=now_ms(),
                    after=None, purpose="operation-receipts") | changes

    def post(self, data=None, status=200, *, key=None, path=RECEIPTS_PATH, method="POST", **extra):
        data = self.request() if data is None else data
        raw = data if isinstance(data, bytes) else encode(data)
        headers = {"Content-Type": "application/json", SIGNATURE: signature(key or self.key, raw), **extra}
        with closing(HTTPConnection(HOST, self.app.server_port, timeout=3)) as conn:
            conn.request(method, path, body=raw, headers=headers)
            with conn.getresponse() as response:
                body = response.read()
                self.assertEqual(response.status, status, body)
                self.assertEqual(response.getheader("Cache-Control"), "no-store")
                self.assertLessEqual(len(body), MAX_BATCH_BYTES)
                if status != 200:
                    self.assertIsNone(response.getheader(SIGNATURE))
                    return
                self.assertEqual(response.getheader(SIGNATURE), signature(self.key, raw, body))
                reply = decode(body)
                self.assertEqual(set(reply), {"nonce", "sentAt", "customerId", "gatewayId", "next", "records"})
                for field in ("nonce", "sentAt", "customerId", "gatewayId"):
                    self.assertEqual(reply[field], data[field])
                return reply

    def seed(self, count=1, *, state="verified", point="out1.s", stream=None, blocked=False,
             reason="值班演练", detail="新上报已确认目标位置。"):
        stream = self.app.monitoring.stream if stream is None else stream
        ids = []
        with self.app.store.write() as db:
            db.row_factory = sqlite3.Row
            for _ in range(count):
                request = token_hex(16)
                db.execute("""
                    INSERT INTO station_control(request_id, stream, point, expected, target, sample, owner,
                        actor, reason, requested, deadline, status, detail, precondition)
                    VALUES (?, ?, ?, 1, 0, 1, 'id', 'duty', ?, 2, 3, ?, ?, ?)
                """, (request, stream, point, reason, state, detail, blocked))
                row = db.execute("SELECT * FROM station_control WHERE request_id=?", (request,)).fetchone()
                _audit(db, row)
                ids.append(db.execute("SELECT last_insert_rowid()").fetchone()[0])
        return ids

    def test_scope_and_dedicated_key_are_required_and_catalog_follows_capabilities(self):
        for options in (dict(key=""), dict(key="short"), dict(key=self.gateway_key), dict(scope=""),
                        dict(scope="other/meter"), dict(scope="park/other"), dict(mode="ingest")):
            with self.subTest(options=list(options)):
                self.start(**options)
                self.post(status=404)
                self.assertNotIn(RECEIPTS_PATH, {i["path"] for i in self.app.api_catalog()["items"]})
        self.start()
        self.post()
        catalog = self.app.api_catalog()
        item, = [i for i in catalog["items"] if i["path"] == RECEIPTS_PATH]
        self.assertEqual((item["method"], item["access"], item["callable"]), ("POST", "打印专用签名", False))
        self.assertEqual(item["usage"]["requests"], 1)
        self.assertNotIn(self.key, encode(catalog))
        for attribute in ("summary_key", "notification_key"):
            with patch.object(self.app, attribute, self.key):
                self.post(status=404)
        self.app.project_release = dict(mode="demo", modules=["history"])
        self.post(status=404)
        self.app.project_release = dict(mode="customer", modules=["devices"])
        self.post(status=404)
        self.control.assert_not_called()

    def test_reject_unsigned_browser_foreign_stale_duplicate_and_malformed_requests(self):
        self.start()
        self.post(status=405, method="GET")
        self.post(status=404, path=RECEIPTS_PATH + "?after=0")
        self.post(status=401, key=self.gateway_key.encode())
        self.post(status=401, **{SIGNATURE: ""})
        self.post(status=413, data=b" " * 1025)
        for header in ("Origin", "Cookie", "Sec-Fetch-Site", "Forwarded", "X-Forwarded-For"):
            self.post(status=403, **{header: "present"})
        for fields in (dict(customerId="elsewhere"), dict(gatewayId="other"), dict(purpose="switch"),
                       dict(sentAt=now_ms() - FRESH_MS - 1), dict(sentAt=now_ms() + FRESH_MS + 5000),
                       dict(sentAt=True), dict(nonce="bad"), dict(nonce="A"*32), dict(after=-1),
                       dict(after=True), dict(after=0.0), dict(after=2**63), dict(target=1)):
            self.post(self.request(**fields), 400)
        self.post(b'{"after":0,' + encode(self.request())[1:], 400)
        missing = self.request()
        del missing["after"]
        self.post(missing, 400)
        once = self.request()
        self.post(once)
        self.post(once, 409)
        self.post(dict(once, after=0), 409)
        self.control.assert_not_called()

    def test_a_real_audit_is_delivered_only_after_new_model_readback(self):
        self.start()
        at = now_ms()
        monitor = self.app.monitoring
        control = self.app.station_control

        def frame(sent, state):
            self.assertTrue(monitor.accept(dict(customerId="park", gatewayId="meter", mode="simulation",
                                                scenario="normal", sentAt=sent, samples={"out1.s": [sent, state]})))

        frame(at - 3000, 1)
        operation = dict(requestId=token_hex(16), pointId="out1.s", expected=1, target=0,
                         sampleTime=at - 3000, reason="检修演练")
        self.control.return_value = dict(accepted=True, acceptedAt=at - 2000)
        self.assertEqual(control.submit(operation, None, can_control=True)["record"]["status"], "awaiting")
        first = self.post()
        self.assertEqual((first["next"], first["records"]), (0, []))
        frame(at - 1000, 0)
        self.assertEqual(self.post(self.request(after=0))["records"], [])
        self.assertEqual(control.process(), 1)
        page = self.post(self.request(after=0))
        row, = page["records"]
        self.assertEqual(set(row), {"seq", "site", "gatewayId", "requestId", "pointId", "device", "operator",
                                    "reason", "expected", "target", "status", "time", "detail"})
        self.assertEqual(row["requestId"], operation["requestId"])
        self.assertEqual((row["site"], row["gatewayId"], row["pointId"], row["operator"], row["reason"]),
                         ("北区配电站", "meter", "out1.s", "本站运维", "检修演练"))
        self.assertEqual((row["expected"], row["target"], row["status"]), ("合闸", "分闸", "回读已确认"))
        self.assertIn("网关模型", row["detail"])
        self.assertTrue(row["time"].endswith("+08:00"))
        self.assertEqual((page["next"], row["seq"]), (3, 3))
        self.assertEqual(self.post(self.request(after=0))["records"], [row])
        self.assertEqual(self.post(self.request(after=3))["records"], [])
        self.control.assert_called_once()

    def test_cursor_and_records_exclude_unrelated_audits_unissued_and_invisible_operations(self):
        self.start()
        old, = self.seed()
        self.seed(state="rejected", blocked=True)
        self.seed(state="sending")
        self.seed(state="awaiting", point="out2.s")
        self.seed(stream=self.app.monitoring.stream + 1)
        self.seed(point="out3.s")
        self.app.monitoring.review_scope = {"out1.s", "out2.s"}
        with self.app.store.write() as db:
            key = db.execute("SELECT target_id FROM customer_audit_event WHERE id=?", (old,)).fetchone()[0]
            for kind, action in (("login", "switch.verified"), ("operation", "security.password"),
                                 ("operation", "switch.sending"), ("operation", "switch.timeout")):
                CustomerAccounts.audit(db, kind, action, target_id=key, detail="验证码 123456")
        start = self.post()
        self.assertEqual((start["next"], start["records"]), (old, []))
        empty = self.post(self.request(after=old))
        self.assertEqual((empty["next"], empty["records"]), (old, []))
        ids = [self.seed(state=s)[0] for s in ("mismatch", "timeout", "rejected", "verified")]
        page = self.post(self.request(after=old))
        self.assertEqual([r["seq"] for r in page["records"]], ids)
        self.assertEqual([r["status"] for r in page["records"]], ["回读不符", "确认超时", "网关拒绝", "回读已确认"])
        self.assertEqual(page["next"], ids[-1])
        self.post(self.request(after=page["next"] + 1), 409)
        self.control.assert_not_called()

    def test_pagination_never_skips_long_receipts_or_exports_authentication_material(self):
        self.start()
        ids = self.seed(22)
        page = self.post(self.request(after=0))
        self.assertEqual([r["seq"] for r in page["records"]], ids[:20])
        self.assertEqual(page["next"], ids[19])
        ids.extend(self.seed(20, reason="检" * 120, detail="验" * 120))
        ids.extend(self.seed(reason="验证码 123456", detail="password=private"))
        ids.extend(self.seed(reason="654321", detail="网关\n\x1b原因"))
        seen = []
        while page["records"]:
            seen.extend(page["records"])
            self.assertEqual(page["next"], seen[-1]["seq"])
            page = self.post(self.request(after=page["next"]))
        self.assertEqual([r["seq"] for r in seen], ids)
        for row in seen:
            for field, value in row.items():
                if field != "seq":
                    self.assertTrue(isinstance(value, str) and value.isprintable() and 1 <= len(value) <= 128)
        self.assertEqual([r["reason"] for r in seen[-2:]], ["敏感内容已隐藏"] * 2)
        self.assertNotIn("private", seen[-2]["detail"])
        self.control.assert_not_called()


if __name__ == "__main__":
    unittest.main()
