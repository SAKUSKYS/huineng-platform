from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from amap_service import PREFIX as AMAP_PREFIX
from customer_identity import Policy, sso_user
from gateway.client import signed_post
from gateway.protocol import now_ms
from server import HOST, Handler, HuinengServer


ADMIN = {"username": "customer", "name": "客户管理员", "password": "admin-fixture-password"}
INITIAL_PASSWORD = "temporary-fixture-123"
USER_PASSWORD = "updated-fixture-123"
RESET_PASSWORD = "reset-fixture-123"
PREFERENCES = "/api/notifications/preferences"
SITE = "@current-station"


class CustomerAccountTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.database = Path(temporary.name) / "customer.sqlite3"
        quiet = patch.object(Handler, "log_request")
        quiet.start()
        self.addCleanup(quiet.stop)
        self.start_server()
        self.addCleanup(self.stop_server)

    def start_server(self, *, gateway=None, release=None):
        self.server = HuinengServer(0, self.database, gateway=gateway)
        if release:
            self.server.project_release = release
        self.origin = f"http://{HOST}:{self.server.server_port}"
        self.thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        self.thread.start()

    def stop_server(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def request(self, method, path, body=None, *, cookie=None, csrf=None, headers=None):
        request_headers = dict(headers or {})
        if method != "GET":
            request_headers.setdefault("Origin", self.origin)
        if cookie:
            request_headers["Cookie"] = cookie
        if csrf:
            request_headers["X-CSRF-Token"] = csrf
        if body is not None:
            request_headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode("utf-8")
        connection = HTTPConnection(HOST, self.server.server_port, timeout=5)
        try:
            connection.request(method, path, body=body, headers=request_headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read()), response.getheader("Set-Cookie")
        finally:
            connection.close()

    def signed(self, session, method, path, body=None, **kwargs):
        return self.request(method, path, body, cookie=session[0], csrf=session[1], **kwargs)

    def accept_session(self, response):
        status, payload, cookie = response
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["mode"], "authenticated")
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)
        return cookie.split(";", 1)[0], payload["csrfToken"], payload["user"]

    def setup_admin(self):
        return self.accept_session(self.request("POST", "/api/session/setup", ADMIN))

    def create_account(self, admin, **changes):
        data = {
            "username": "viewer-team", "name": "值班人员", "password": INITIAL_PASSWORD,
            "groupId": "viewer", "grants": [], "denials": [],
            **changes,
        }
        status, user, _ = self.signed(admin, "POST", "/api/accounts", data)
        self.assertEqual(status, 201, user)
        self.assertTrue(user["mustChangePassword"])
        return user

    def log_in(self, username, password):
        return self.accept_session(self.request("POST", "/api/session/login", {"username": username, "password": password}))

    def change_password(self, session, old=INITIAL_PASSWORD, new=USER_PASSWORD):
        return self.accept_session(self.signed(session, "POST", "/api/session/password", {"currentPassword": old, "newPassword": new}))

    def test_session_devices_isolation_and_revoke(self):
        path = "/api/session/devices"
        self.assertEqual(self.request("GET", path)[0], 401)
        admin = self.accept_session(self.request("POST", "/api/session/setup", ADMIN,
                                                  headers={"User-Agent": "Mozilla/5.0 irrelevant browser data"}))
        other = self.accept_session(self.request("POST", "/api/session/login", ADMIN, headers={
            "X-Huineng-App": "android/0.12.0", "User-Agent": "Huineng-Android"}))
        old = self.log_in(ADMIN["username"], ADMIN["password"])
        status, result, _ = self.signed(admin, "GET", path)
        self.assertEqual(status, 200)
        self.assertEqual(set(result), {"sessions", "serverTime"})
        self.assertEqual(len(result["sessions"]), 3)
        active, *rest = result["sessions"]
        self.assertEqual((active["current"], active["client"], active["version"]), (True, "web", None))
        for row in result["sessions"]:
            self.assertEqual(set(row), {"id", "client", "version", "createdAt", "lastSeenAt", "expiresAt", "current"})
            self.assertRegex(row["id"], r"^[0-9a-f]{32}$")
            self.assertLessEqual(row["createdAt"], row["lastSeenAt"])
            self.assertLessEqual(row["lastSeenAt"], result["serverTime"])
            self.assertLess(result["serverTime"], row["expiresAt"])
        self.assertFalse(any(row["current"] for row in rest))
        self.assertNotIn("irrelevant", json.dumps(result))
        mobile = next(row for row in rest if row["client"] == "android")
        self.assertEqual(mobile["version"], "0.12.0")
        self.assertEqual(mobile["id"], self.signed(other, "GET", path)[1]["sessions"][0]["id"])
        self.assertEqual(self.request("POST", path, {"others": True}, cookie=admin[0])[0], 403)
        for method in ("GET", "POST"):
            self.assertEqual(self.signed(admin, method, path, headers={"Origin": "https://example.com"})[0], 403)
            self.assertEqual(self.signed(admin, method, path + "?id=invalid", {})[0], 400)
        for body in ({"id": active["id"]}, {"id": "invalid"}, {"id": None}, {"others": False},
                     {"others": 1}, {"id": mobile["id"], "others": True}, {}):
            self.assertEqual(self.signed(admin, "POST", path, body)[0], 400)
        user = self.create_account(admin)
        initial = self.log_in(user["username"], INITIAL_PASSWORD)
        self.assertEqual(self.signed(initial, "GET", path)[0], 403)
        member = self.change_password(initial)
        self.assertEqual(len(self.signed(member, "GET", path)[1]["sessions"]), 1)
        self.assertEqual(self.signed(member, "POST", path, {"id": mobile["id"]})[0], 404)
        self.assertEqual(self.signed(other, "GET", "/api/telemetry")[0], 200)
        result = self.signed(admin, "POST", path, {"id": mobile["id"]})[1]
        self.assertEqual((result["revoked"], len(result["sessions"])), (1, 2))
        self.assertEqual(self.signed(other, "GET", "/api/telemetry")[0], 401)
        self.assertEqual(self.signed(other, "POST", path, {"others": True})[0], 401)
        self.assertEqual(self.signed(admin, "POST", path, {"id": mobile["id"]})[0], 404)
        result = self.signed(admin, "POST", path, {"others": True})[1]
        self.assertEqual((result["revoked"], len(result["sessions"])), (1, 1))
        self.assertEqual(result["sessions"][0]["id"], active["id"])
        self.assertEqual(self.signed(admin, "POST", path, {"others": True})[1]["revoked"], 0)
        self.assertEqual(self.signed(old, "GET", path)[0], 401)
        self.assertEqual(self.signed(member, "GET", path)[0], 200)
        with closing(sqlite3.connect(self.database)) as db:
            events = db.execute("SELECT action,detail FROM customer_audit_event WHERE action LIKE 'session.%' ORDER BY id").fetchall()
        self.assertEqual([row[0] for row in events], ["session.revoke", "session.revoke-others"])
        self.assertNotIn(mobile["id"], str(events))

    def test_session_devices_legacy_migration_and_activity(self):
        admin = self.setup_admin()
        self.stop_server()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("ALTER TABLE customer_session RENAME TO previous_session")
            db.execute("""CREATE TABLE customer_session(token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL,
                                                         csrf_token TEXT NOT NULL, expires INTEGER NOT NULL)""")
            db.execute("INSERT INTO customer_session SELECT token_hash,account_id,csrf_token,expires FROM previous_session")
            db.execute("DROP TABLE previous_session")
        self.start_server()
        def current():
            return self.signed(admin, "GET", "/api/session/devices")[1]["sessions"][0]
        record = current()
        self.assertIsNone(record["createdAt"])
        self.assertEqual(record["client"], "unknown")
        moment = record["lastSeenAt"] // 1000
        with patch("customer_accounts.time", return_value=moment+59):
            self.assertEqual(current(), record)
        with patch("customer_accounts.time", return_value=moment+61):
            self.assertEqual(current(), dict(record, lastSeenAt=(moment+61)*1000))
        with patch("customer_accounts.time", return_value=record["expiresAt"] // 1000):
            self.assertEqual(self.signed(admin, "GET", "/api/session/devices")[0], 401)

    def test_session_devices_revoked_during_long_poll(self):
        admin = self.setup_admin()
        phone = self.log_in(ADMIN["username"], ADMIN["password"])
        from time import monotonic, sleep

        poll = "/api/field-events?cursor="
        cursor = self.signed(phone, "GET", poll)[1]["cursor"]
        changes = self.server.field_changes
        with ThreadPoolExecutor(1) as pool:
            reply = pool.submit(self.signed, phone, "GET", poll + cursor)
            deadline = monotonic() + 3
            while monotonic() < deadline:
                with changes.lock:
                    if admin[2]["id"] in changes.listeners:
                        break
                sleep(.01)
            else:
                self.fail("No active subscription")
            changes.wake_account("different")
            self.assertFalse(reply.done())
            self.assertEqual(self.signed(admin, "POST", "/api/session/devices", {"others": True})[1]["revoked"], 1)
            self.assertEqual(reply.result(timeout=2)[0], 401)
            self.assertFalse(changes.listeners)

    def test_mobile_access_admin_qr_revision_scope_and_observation(self):
        path = "/api/mobile-access"
        native = {"X-Huineng-App":"android/0.11.2"}
        form = dict(name="华东 1 号站", origin="HTTPS://Power.Example.com:443/", revision=0)
        def get(session):
            status, data, _ = self.signed(session, "GET", path)
            self.assertEqual(status, 200)
            return data

        self.assertEqual(self.request("POST", path, form)[0], 403)
        role = {"X-Role":"operator"}
        self.assertEqual(self.request("GET", path, headers=role)[1]["canManage"], True)
        self.assertEqual(self.request("POST", path, form, headers={**role,"X-Forwarded-For":"127.0.0.1"})[0], 403)
        admin = self.setup_admin()
        self.assertEqual(self.request("GET", path, headers=role)[0], 401)
        self.assertEqual(self.request("GET", "/api/telemetry", headers=native)[0], 401)
        self.assertEqual(self.request("POST", path, form, cookie=admin[0])[0], 403)
        self.assertEqual(self.signed(admin, "GET", path+"?id=other")[0], 400)
        self.assertEqual(self.signed(admin, "POST", path, form, headers={"Origin":"https://other.example.com"})[0], 403)
        initial = get(admin)
        self.assertIsNone(initial["qr"])
        self.assertFalse(initial["configured"])
        self.assertIsNone(initial["mobile"]["lastSeenAt"])
        self.assertEqual(self.signed(admin, "POST", path, form)[0], 200)
        current = get(admin)
        self.assertEqual(current["revision"], 1)
        self.assertTrue(current["configured"])
        self.assertEqual(json.loads(current["qr"]), dict(type="huineng-station", version=1,
                         name=form["name"], origin="https://power.example.com"))
        self.assertEqual(self.signed(admin, "POST", path, form)[0], 409)
        self.create_account(admin)
        viewer = self.change_password(self.log_in("viewer-team", INITIAL_PASSWORD))
        self.assertEqual(self.signed(viewer, "POST", path, dict(form,revision=1), headers=role)[0], 403)
        self.assertFalse(get(viewer)["canManage"])
        self.assertEqual(get(viewer)["qr"], current["qr"])
        for value in ("android/1", "android/1.2.3 extra", "ios/1.2.3", "android/0.11.2/secret"):
            self.assertEqual(self.signed(viewer,"GET","/api/telemetry",headers={"X-Huineng-App":value})[0],200)
        self.assertIsNone(get(admin)["mobile"]["lastSeenAt"])
        self.assertEqual(self.signed(viewer,"GET","/api/telemetry",headers=native)[0],200)
        summary = get(admin)["mobile"]
        self.assertGreater(summary["lastSeenAt"],0)
        self.assertEqual(summary["version"],"0.11.2")
        self.assertEqual(self.request("GET", "/api/service-health")[1]["mobile"],summary)
        self.assertEqual(set(summary), {"lastSeenAt","version","apiVersion","configured"})
        self.assertIsNone(get(viewer)["mobile"]["version"])
        self.stop_server()
        self.start_server()
        stored = get(admin)
        self.assertEqual(stored["qr"], current["qr"])
        self.assertIsNone(stored["mobile"]["lastSeenAt"])
        self.assertEqual(self.signed(admin, "POST", path, dict(form,revision=1,origin=""))[0],200)
        self.assertIsNone(get(admin)["qr"])
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM customer_audit_event WHERE action='mobile-access.update'").fetchone()[0], 2)

    def test_mobile_site_qr_rejects_ambiguous_origins_and_credentials(self):
        path = "/api/mobile-access"
        post = lambda data: self.request("POST", path, data, headers={"X-Role":"operator"})[0]
        valid = dict(name="东区", revision=0, origin="https://site.example.com:8443")
        for url in ("http://site.example.com","https://user@host","https://a/b","https://a?x=2","https://a#/",
                    "https://127.1","https://2130706433","https://0x7f000001","https://[::1]",
                    "https://localhost","https://appassets.androidplatform.net","https://0.0.0.0",
                    "https://[::ffff:127.0.0.1]", "https://[::2]junk", "https://a:0","https://a:65536",
                    "https://192.168.01.1","https://a%2eb",None,False):
            self.assertEqual(post(dict(valid,origin=url)),400,url)
        for invalid in (dict(name="A\u202e"),dict(name="x"*81),dict(revision=False),dict(token="invalid")):
            self.assertEqual(post(dict(valid,**invalid)),400)
        self.assertEqual(post(valid),200)

    def test_alarm_and_workorder_records_use_the_session_actor(self):
        # A note written before enrollment must retain its original attribution.
        alarm = self.request("GET", "/api/alarms")[1]["events"][0]["id"]
        status, _, _ = self.request("POST", "/api/alarms/notes", dict(id=alarm, message="交接", actor="冒名"),
                                    headers={"X-Role": "operator"})
        self.assertEqual(status, 200)
        admin = self.setup_admin()
        user = self.create_account(admin, username="shift-b", groupId="operator")
        member = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        first, second = ADMIN["username"], user["username"]

        def post(session, path, body, expected=200):
            status, data, _ = self.signed(session, "POST", path, dict(body, actor="冒名"))
            self.assertEqual(status, expected, data)
            return data

        post(member, "/api/alarms/acknowledge", dict(id=alarm))
        post(admin, "/api/alarms/acknowledge", dict(id=alarm))
        post(admin, "/api/alarms/notes", dict(id=alarm, message="安排排查"))
        form = dict(alarmId=alarm, title="检查回路", description="检查运行数据", assignee="甲班")
        order = post(admin, "/api/workorders", form, 201)
        self.assertEqual(post(member, "/api/workorders", form), order)
        for session, action, fields in (
            (member, "assignment", dict(assignee="乙班", priority="high")),
            (admin, "status", dict(status="in_progress")),
            (member, "notes", dict(message="完成检查")),
            (admin, "status", dict(status="completed", completion="复核通过")),
        ):
            order = post(session, "/api/workorders/" + action, dict(fields, id=order["id"], revision=order["revision"]))

        def actors(path):
            status, data, _ = self.signed(member, "GET", path)
            self.assertEqual(status, 200, data)
            return [(r["kind"], r["actor"]) for r in reversed(data["records"])]

        self.assertEqual(actors("/api/alarm?id=" + alarm), [
            ("note", "本机运维"), ("acknowledge", second), ("note", first)])
        self.assertEqual(actors("/api/workorders?id=" + order["id"]), [
            ("create", first), ("assignment", first), ("assignment", second),
            ("status", first), ("note", second), ("status", first)])

    def test_inspection_actor_and_abnormal_order_permissions(self):
        def post(session, path, body, expected=201):
            payload = dict(body, actor="冒名")
            if session is None:
                response = self.request("POST", path, payload, headers={"X-Role": "operator"})
            else:
                response = self.signed(session, "POST", path, payload)
            self.assertEqual(response[0], expected, response[1])
            return response[1]

        plan = post(None, "/api/inspections", dict(device="照明回路", name="机柜巡检", checklist="检查通风",
                                                   intervalDays=7, nextDue=now_ms()))
        execute = "/api/inspections/execute"
        initial = post(None, execute, dict(id=plan["id"], revision=plan["revision"], result="normal"))
        admin = self.setup_admin()
        user = self.create_account(admin, username="inspector", grants=["inspections.manage"])
        inspector = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        payload = dict(id=plan["id"], revision=initial["plan"]["revision"], result="abnormal", note="风扇异响")
        result = post(inspector, execute, payload)
        record = result["record"]
        self.assertEqual(record["actor"], user["username"])
        post(admin, execute, payload, 409)

        form = dict(inspectionRecordId=record["id"], title="检查风扇", description=record["note"])
        post(inspector, "/api/workorders", form, 403)
        order = post(admin, "/api/workorders", form)
        self.assertEqual(order["records"][0]["actor"], ADMIN["username"])
        self.assertEqual(post(admin, "/api/workorders", form, 200), order)
        status, history, _ = self.signed(admin, "GET", "/api/inspection-records")
        self.assertEqual(status, 200)
        self.assertEqual(history["records"], [dict(record, workOrderId=order["id"]), initial["record"]])
        self.assertEqual(initial["record"]["actor"], "本机运维")

    def test_inspection_signature_is_optional_bounded_and_detail_only(self):
        admin = self.setup_admin()
        path, execute, records = "/api/inspections", "/api/inspections/execute", "/api/inspection-records"
        self.assertIs(self.signed(admin, "GET", path)[1]["supportsSignature"], True)
        _, plan, _ = self.signed(admin, "POST", path, dict(device="照明回路", name="机柜巡检", checklist="检查通风",
                                                          intervalDays=7, nextDue=now_ms()))
        base = dict(id=plan["id"], revision=plan["revision"], result="normal")
        for malformed in (None, "name", [], [1], [[1, 2]], [[1, 2, 3]], [[0, 0, 0, 0]], [[True, 0, 1, 2]],
                          [[-1, 2, 3, 4]], [[768, 0, 1, 2]], [[1, 256, 2, 3]], [[1, 2, 3, 4]] * 49,
                          [[0, 0, 1, 2] * 513]):
            response = self.signed(admin, "POST", execute, dict(base, signature=malformed))
            self.assertEqual(response[0], 400, malformed)
        ink = [[1, 2, 20, 40, 120, 160], [200, 250, 767, 255]]
        payload = dict(base, signature=ink, actor="other")
        code, saved, _ = self.signed(admin, "POST", execute, payload)
        self.assertEqual(code, 201)
        row = saved["record"]
        self.assertEqual(row["signature"], ink)
        self.assertEqual(row["actor"], ADMIN["username"])
        self.assertEqual(self.signed(admin, "POST", execute, payload)[0], 409)
        listing = self.signed(admin, "GET", records)[1]["records"]
        self.assertEqual(len(listing), 1)
        self.assertTrue(listing[0]["signed"])
        self.assertNotIn("signature", listing[0])
        detail = records + "?id=" + row["id"]
        self.assertEqual(self.signed(admin, "GET", detail)[1], row)
        user = self.create_account(admin, username="outside", denials=["inspections.view", "inspections.manage"])
        outside = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        self.assertEqual(self.signed(outside, "GET", detail)[0], 403)
        self.assertEqual(self.signed(outside, "POST", execute, payload)[0], 403)

    def test_field_handover_photos_and_event_scope(self):
        import base64
        admin = self.setup_admin()
        user = self.create_account(admin, username="shift-b", groupId="operator")
        member = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        changes = "/api/field-events?cursor="
        cursor = self.signed(admin, "GET", changes)[1]["cursor"]
        self.assertEqual(self.signed(admin, "GET", changes+"invalid")[0], 400)
        with ThreadPoolExecutor(1) as pool:
            reply = pool.submit(self.signed, admin, "GET", changes+cursor)
            payload = dict(device="1号进线", title="检查柜门", description="巡查", priority="normal", assignee="shift-b")
            status, order, _ = self.signed(admin, "POST", "/api/workorders", payload)
            self.assertEqual(status, 201, order)
            self.assertNotEqual(reply.result(timeout=4)[1]["cursor"], cursor)

        handover = "/api/handovers"
        fields = dict(requestId="shift-00000001", shift="早班", recipient="shift-b", note="复查", items=[order["id"]])
        status, shift, _ = self.signed(admin, "POST", handover, fields)
        self.assertEqual(status, 201, shift)
        self.assertEqual(shift["items"][0]["device"], order["device"])
        self.assertEqual(self.signed(admin, "POST", handover, fields)[1]["id"], shift["id"])
        self.assertEqual(self.signed(admin, "POST", handover, dict(fields, actor="other"))[0], 400)
        receipt = dict(id=shift["id"], receipt="核对完毕")
        self.assertEqual(self.signed(admin, "POST", handover, receipt)[0], 403)
        self.assertTrue(self.signed(member, "GET", handover)[1]["handovers"][0]["canAccept"])
        self.assertEqual(self.signed(member, "POST", handover, receipt)[0], 200)
        self.assertEqual(self.signed(member, "POST", handover, receipt)[0], 409)
        path = "/api/workorders/photos"
        # JPEG frame and scan headers, no EXIF.
        raw = bytes.fromhex("ffd8ffc0000b080001000101011100ffda0008010100003f0000ffd9")
        body = dict(id=order["id"], stage="维修前", image=base64.b64encode(raw).decode())
        self.assertEqual(self.signed(admin, "POST", path, dict(body, image="invalid"))[0], 400)
        self.assertEqual(self.signed(admin, "POST", path, dict(body, id="WO-999"))[0], 404)
        status, data, _ = self.signed(admin, "POST", path, body)
        self.assertEqual(status, 201, data)
        self.assertEqual(self.signed(admin, "POST", path, body)[0], 200)
        route = path+"?id="+order["id"]
        photos = self.signed(member, "GET", route)[1]["photos"]
        self.assertEqual(len(photos), 1)
        self.assertEqual(photos[0]["author"], ADMIN["username"])
        self.assertEqual(self.signed(member, "GET", route+"&photo="+photos[0]["id"])[1]["image"], body["image"])
        self.assertEqual(self.request("GET", route)[0], 401)
        self.assertEqual(self.signed(member, "GET", route+"&siteId=other")[0], 404)
        self.assertEqual(self.signed(member, "GET", "/api/inspection-records/photos?id=IR-001&photo="+photos[0]["id"])[0], 404)

    def test_inspection_workorder_requires_record_access_and_current_site(self):
        admin = self.setup_admin()
        user = self.create_account(admin, groupId="operator", denials=["inspections.view"])
        worker = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        fields = dict(device="1号进线", name="配电巡检", checklist="检查设备", intervalDays=7, nextDue=now_ms())
        status, plan, _ = self.signed(admin, "POST", "/api/inspections", fields)
        self.assertEqual(status, 201)
        payload = dict(id=plan["id"], revision=plan["revision"], result="abnormal", note="设备异响")
        status, execution, _ = self.signed(admin, "POST", "/api/inspections/execute", payload)
        self.assertEqual(status, 201)
        record = execution["record"]
        self.assertEqual(record["actor"], ADMIN["username"])

        def create(**source):
            body = dict(title="检查设备", description="复查", **source)
            return self.signed(worker, "POST", "/api/workorders", body)

        def grant_inspections(scope):
            status, _, _ = self.signed(admin, "PUT", "/api/accounts", dict(user, denials=[], siteScope=scope))
            self.assertEqual(status, 200)

        linked = dict(inspectionRecordId=record["id"])
        self.assertEqual(create(device=plan["device"])[0], 201)
        self.assertEqual(create(**linked)[0], 403)
        grant_inspections([])
        status, data, _ = create(**linked)
        self.assertEqual((status, data.get("code")), (403, "site_scope_denied"))
        grant_inspections([SITE])
        status, order, _ = create(**linked)
        self.assertEqual(status, 201)
        self.assertEqual(order["inspectionRecordId"], record["id"])

    def test_asset_records_station_positions_revisions_and_audit(self):
        endpoint = "/api/assets"
        positions = "/api/asset-site-positions"
        fixture = {"code": "PQ-100", "name": "进线监测仪", "category": "测控装置", "siteId": SITE,
                   "areaId": "@local-low", "deviceId": "in1", "owner": "值班组", "status": "active",
                   "commissionedOn": "2026-12-16", "warrantyUntil": "2027-12-16", "notes": "维护窗口待确认"}
        self.assertEqual(self.request("GET", endpoint)[0], 403)
        self.assertEqual(self.request("POST", endpoint, fixture)[0], 403)
        admin = self.setup_admin()
        directory = self.signed(admin, "GET", endpoint)[1]
        self.assertEqual(directory["assets"], [])
        self.assertEqual(directory["positions"], [])
        self.assertIn({"id": "in1", "name": "1号进线", "areaId": "@local-low"}, directory["devices"])
        self.assertEqual(self.signed(admin, "POST", endpoint, {**fixture, "areaId": "@local-high"})[0], 400)
        self.assertEqual(self.signed(admin, "POST", endpoint, {**fixture, "siteId": "LOCAL-PARK-01"})[0], 404)
        status, asset, _ = self.signed(admin, "POST", endpoint, fixture)
        self.assertEqual(status, 201, asset)
        self.assertEqual(asset["revision"], 1)
        self.assertEqual(self.signed(admin, "POST", endpoint, {**fixture, "code": "ｐｑ-100"})[0], 409)
        self.assertEqual(self.signed(admin, "PUT", endpoint, asset)[1], asset)
        status, retired, _ = self.signed(admin, "PUT", endpoint, {**asset, "status": "retired"})
        self.assertEqual(status, 200)
        self.assertEqual(retired["revision"], 2)
        self.assertEqual(self.signed(admin, "PUT", endpoint, asset)[0], 409)
        self.assertEqual(self.signed(admin, "DELETE", endpoint + "?id=" + asset["id"])[0], 405)

        location = {"siteId": SITE, "latitude": 31.10425, "longitude": 121.20625, "coordinateSystem": "GCJ02", "revision": 0}
        self.assertEqual(self.signed(admin, "PUT", positions, {**location, "latitude": None})[0], 400)
        self.assertEqual(self.signed(admin, "PUT", positions, {**location, "longitude": 181})[0], 400)
        self.assertEqual(self.signed(admin, "PUT", positions, {**location, "latitude": True})[0], 400)
        self.assertEqual(self.signed(admin, "PUT", positions, {**location, "coordinateSystem": "WGS84"})[0], 400)
        self.assertEqual(self.signed(admin, "PUT", positions, {**location, "siteId": "LOCAL-PARK-02"})[0], 404)
        status, saved, _ = self.signed(admin, "PUT", positions, location)
        self.assertEqual(status, 200)
        self.assertEqual(saved["revision"], 1)
        self.assertEqual(saved["coordinateSystem"], "GCJ02")
        self.assertEqual(self.signed(admin, "PUT", positions, location)[0], 409)
        self.assertEqual(self.signed(admin, "GET", endpoint)[1]["positions"], [saved])
        self.stop_server()
        self.start_server()
        self.assertEqual(self.signed(admin, "GET", endpoint)[1]["assets"], [retired])
        self.assertEqual(self.signed(admin, "GET", endpoint)[1]["positions"], [saved])
        status, cleared, _ = self.signed(admin, "PUT", positions, {**saved, "latitude": None, "longitude": None})
        self.assertEqual(status, 200)
        self.assertIsNone(cleared["latitude"])
        self.assertEqual(cleared["revision"], 2)
        audit = self.signed(admin, "GET", "/api/audit?type=operation")[1]["events"]
        self.assertEqual([event["action"] for event in audit if event["action"].startswith("asset.")],
                         ["asset.site-position.update", "asset.site-position.update", "asset.update", "asset.create"])
        for private_value in (fixture["owner"], fixture["notes"], str(location["latitude"]), str(location["longitude"])):
            self.assertNotIn(private_value, json.dumps(audit, ensure_ascii=False))

    def test_asset_access_requires_device_permission_and_station_scope(self):
        admin = self.setup_admin()
        read_only = self.create_account(admin, username="asset-reader", siteScope=[SITE])
        reader = self.change_password(self.log_in(read_only["username"], INITIAL_PASSWORD))
        self.assertEqual(self.signed(reader, "GET", "/api/assets")[0], 200)
        self.assertEqual(self.signed(reader, "GET", "/api/assets?siteId=foreign")[0], 404)
        self.assertEqual(self.signed(reader, "POST", "/api/assets", {})[0], 403)
        self.assertEqual(self.signed(reader, "PUT", "/api/asset-site-positions", {})[0], 403)
        limited = self.create_account(admin, username="asset-unscoped", siteScope=[])
        unscoped = self.change_password(self.log_in(limited["username"], INITIAL_PASSWORD))
        status, error, _ = self.signed(unscoped, "GET", "/api/assets")
        self.assertEqual(status, 403)
        self.assertEqual(error["code"], "site_scope_denied")
        no_devices = self.create_account(admin, username="asset-no-devices", denials=["devices.view"])
        denied = self.change_password(self.log_in(no_devices["username"], INITIAL_PASSWORD))
        self.assertEqual(self.signed(denied, "GET", "/api/assets")[0], 403)
        for endpoint in ("/api/map-config", f"{AMAP_PREFIX}/v3/assistant/coordinate/convert",
                         "/api/site-weather?siteId=" + SITE, "/api/site-solar?siteId=" + SITE):
            with self.subTest(endpoint=endpoint):
                self.assertEqual(self.request("GET", endpoint)[0], 401)
                self.assertEqual(self.signed(unscoped, "GET", endpoint)[1]["code"], "site_scope_denied")
                self.assertEqual(self.signed(denied, "GET", endpoint)[0], 403)
                expected = 503 if endpoint.startswith(AMAP_PREFIX) else 200
                with patch.dict('amap_service.environ', clear=True):
                    self.assertEqual(self.signed(reader, "GET", endpoint)[0], expected)
        self.assertEqual(self.signed(reader, "GET", "/api/site-weather?siteId=foreign")[0], 404)
        self.assertEqual(self.signed(reader, "GET", "/api/site-solar?siteId=" + SITE + "&latitude=31")[0], 400)

    def start_cost_order(self, admin):
        device = self.signed(admin, "GET", "/api/workorders")[1]["devices"][0]
        status, order, _ = self.signed(admin, "POST", "/api/workorders", {
            "device": device, "title": "维护", "description": "更换熔芯", "assignee": "电气班"})
        self.assertEqual(status, 201, order)
        status, result, _ = self.signed(admin, "POST", "/api/workorders/status", {
            "id": order["id"], "revision": order["revision"], "status": "in_progress"})
        self.assertEqual(status, 200, result)
        return {"id": result["id"], "revision": result["revision"]}

    def test_work_costs_material_returns_reversal_and_idempotency(self):
        api = "/api/workorders/costs"
        admin = self.setup_admin()
        order = self.start_cost_order(admin)
        part = self.signed(admin, "POST", "/api/spare-parts", {
            "siteId": SITE, "code": "A-1", "name": "熔芯", "unit": "只", "minimum": 2})[1]
        movement = {"id": token_hex(16), "siteId": SITE, "partId": part["id"], "quantity": 5, "direction": "in"}
        self.assertEqual(self.signed(admin, "POST", "/api/spare-movements", movement)[0], 201)
        issue = dict(order, entryId=token_hex(16), kind="issue", partId=part["id"], partRevision=1,
                     quantity=4, unitPriceFen=1234)
        send = lambda body: self.signed(admin, "POST", api, body)[:2]
        self.assertEqual(send(dict(issue, entryId=movement["id"]))[0], 409)
        self.assertEqual(send(dict(issue, partRevision=2))[0], 409)
        self.assertEqual(send(dict(issue, quantity=6))[0], 409)
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(send, [issue, issue]))
        self.assertEqual(responses[0], responses[1])
        status, detail = responses[0]
        self.assertEqual(status, 200, detail)
        self.assertEqual((detail["totals"]["totalFen"], detail["entries"][0]["balance"]), (4936, 1))
        self.assertEqual(send(dict(issue, quantity=3))[0], 409)
        self.assertEqual(send(dict(issue, entryId=token_hex(16)))[0], 409)
        give_back = dict(order, revision=detail["revision"], entryId=token_hex(16), kind="return",
                         originalId=issue["entryId"], quantity=2)
        self.assertEqual(send(dict(give_back, quantity=5))[0], 409)
        self.assertEqual(send(dict(give_back, **self.start_cost_order(admin)))[0], 404)
        status, detail = send(give_back)
        self.assertEqual(status, 200, detail)
        self.assertEqual((detail["totals"]["materialsFen"], detail["entries"][1]["remaining"]), (2468, 2))
        self.assertEqual(send(dict(give_back, revision=detail["revision"], quantity=3, entryId=token_hex(16)))[0], 409)
        with patch.object(self.server, "project_readable", side_effect=lambda route, method: route != "/api/spare-parts"), \
                patch.object(type(self.server), "project_inventory", {"siteId": SITE}):
            limited = self.signed(admin, "GET", api + "?id=" + order["id"])[1]
            self.assertFalse(limited["canMove"])
            self.assertEqual((limited["parts"], limited["entries"]), ([], []))
            self.assertEqual(send(dict(give_back, revision=detail["revision"], entryId=token_hex(16)))[0], 403)
        reverse = dict(order, revision=detail["revision"], entryId=token_hex(16), kind="reverse",
                       note="误领", originalId=issue["entryId"])
        self.assertEqual(send(reverse)[0], 409)
        status, detail = send(dict(reverse, originalId=give_back["entryId"]))
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["entries"][2]["remaining"], 4)
        status, detail = send(dict(reverse, revision=detail["revision"], entryId=token_hex(16)))
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["totals"]["totalFen"], 0)
        self.assertEqual(send(dict(reverse, revision=detail["revision"], entryId=token_hex(16)))[0], 409)
        inventory = self.signed(admin, "GET", "/api/spare-parts")[1]
        self.assertEqual(inventory["parts"][0]["balance"], 5)
        self.assertEqual([r["balance"] for r in inventory["movements"]], [5, 1, 3, 1, 5])
        self.assertTrue(all(order["id"] in row["reason"] for row in inventory["movements"][:4]))
        self.stop_server()
        self.start_server()
        self.assertEqual(self.signed(admin, "GET", api + "?id=" + order["id"])[1], detail)
        viewer = self.create_account(admin, username="work-no-stock", grants=["workorders.view"],
                                     denials=["devices.view"], siteScope=[SITE])
        account = self.change_password(self.log_in(viewer["username"], INITIAL_PASSWORD))
        ledger = self.signed(account, "GET", api + "?id=" + order["id"])[1]
        self.assertFalse(ledger["canMove"])
        self.assertEqual(ledger["entries"], [])
        self.assertIsNone(ledger["totals"]["totalFen"])
        self.assertEqual(self.signed(account, "POST", api, issue)[0], 403)

    def test_work_costs_local_limits(self):
        api = "/api/workorders/costs"
        headers = {"X-Role": "operator"}
        device = self.request("GET", "/api/workorders")[1]["devices"][0]
        order = self.request("POST", "/api/workorders", {
            "device": device, "title": "维护", "description": "更换熔芯", "assignee": "电气班"}, headers=headers)[1]
        order = self.request("POST", "/api/workorders/status", {
            "id": order["id"], "revision": order["revision"], "status": "in_progress"}, headers=headers)[1]
        url = api + "?id=" + order["id"]
        self.assertEqual(self.request("GET", url, headers={"Host": "other.invalid"})[0], 403)
        status, ledger, _ = self.request("GET", url)
        self.assertEqual(status, 200, ledger)
        self.assertFalse(ledger["canMove"])
        self.assertEqual(ledger["parts"], [])
        body = dict(id=order["id"], revision=order["revision"], entryId=token_hex(16), kind="issue")
        self.assertEqual(self.request("POST", api, body, headers=headers)[0], 403)
        labor = dict(body, kind="labor", minutes=1, hourlyFen=6000)
        self.assertEqual(self.request("POST", api, labor)[0], 403)
        self.assertEqual(self.request("POST", api, labor, headers=headers)[1]["totals"]["laborFen"], 100)
        self.setup_admin()
        self.assertEqual(self.request("GET", url)[0], 401)

    def test_work_costs_labor_fees_conflicts_scope_and_close(self):
        api = "/api/workorders/costs"
        admin = self.setup_admin()
        order = self.start_cost_order(admin)
        labor = dict(order, entryId=token_hex(16), kind="labor", minutes=30, hourlyFen=5001)
        send = lambda body: self.signed(admin, "POST", api, body)[:2]
        self.assertEqual(self.signed(admin, "GET", api)[0], 400)
        self.assertEqual(self.request("POST", api, labor, cookie=admin[0])[0], 403)
        for bad in [dict(minutes=0), dict(hourlyFen=1.5), dict(hourlyFen=-1), dict(minutes=True),
                    dict(siteId="other"), dict(amountFen=1), dict(entryId="x")]:
            self.assertEqual(send(dict(labor, **bad))[0], 400)
        actor = self.create_account(admin, username="work-costs", grants=["workorders.view", "workorders.manage"],
                                    siteScope=[SITE])
        editor = self.change_password(self.log_in(actor["username"], INITIAL_PASSWORD))
        self.assertEqual(self.signed(editor, "POST", api, dict(order, entryId=token_hex(16), kind="issue"))[0], 403)
        status, detail, _ = self.signed(editor, "POST", api, labor)
        self.assertEqual(status, 200, detail)
        self.assertEqual((detail["totals"]["laborFen"], detail["totals"]["minutes"]), (2501, 30))
        self.assertEqual(send(labor)[0], 409)
        other = dict(order, entryId=token_hex(16), kind="other", amountFen=231, revision=detail["revision"])
        self.assertEqual(send(other)[0], 400)
        other["note"] = "运费"
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(send, [other, dict(other, entryId=token_hex(16))]))
        self.assertEqual(sorted(row[0] for row in results), [200, 409])
        ledger = next(result for code, result in results if code == 200)
        self.assertEqual(ledger["totals"]["totalFen"], 2732)
        reversal = dict(order, revision=ledger["revision"], entryId=token_hex(16), kind="reverse",
                        originalId=labor["entryId"], note="误记工时")
        status, detail = send(reversal)
        self.assertEqual((status, detail["totals"]["minutes"], detail["totals"]["totalFen"]), (200, 0, 231))
        closed = self.signed(admin, "POST", "/api/workorders/status",
                             dict(order, status="completed", revision=detail["revision"], completion="检修结束"))[1]
        self.assertEqual(send(dict(other, revision=closed["revision"], entryId=token_hex(16)))[0], 409)
        self.assertFalse(send(reversal)[1]["canPost"])
        outside = self.create_account(admin, username="outside-costs", grants=["workorders.view"], siteScope=[])
        blocked = self.change_password(self.log_in(outside["username"], INITIAL_PASSWORD))
        self.assertEqual(self.signed(blocked, "GET", api + "?id=" + order["id"])[0], 403)

    def test_spare_parts_station_scope_and_atomic_stock_ledger(self):
        parts = '/api/spare-parts'
        ledger = '/api/spare-movements'
        fields = {'siteId': SITE, 'code': 'SP-002', 'name': '辅助触点', 'model': 'A2', 'unit': '只', 'location': 'A柜', 'minimum': 2}
        self.assertEqual(self.request('GET', parts)[0], 403)
        admin = self.setup_admin()
        status, part, _ = self.signed(admin, 'POST', parts, fields)
        self.assertEqual(status, 201, part)
        self.assertEqual((part['balance'], part['minimum']), (0, 2))
        self.assertEqual(self.signed(admin, 'POST', parts, {**fields, 'code': 'ｓｐ-002'})[0], 409)
        self.assertEqual(self.signed(admin, 'POST', parts, {**fields, 'siteId': 'LOCAL-PARK-01'})[0], 404)
        movement = {'id': '0' * 32, 'siteId': SITE, 'partId': part['id'], 'direction': 'in', 'quantity': 5, 'reason': '来料验收'}
        for quantity in (-1, 0, True, 1.3):
            self.assertEqual(self.signed(admin, 'POST', ledger, {**movement, 'quantity': quantity})[0], 400)
        status, received, _ = self.signed(admin, 'POST', ledger, movement)
        self.assertEqual((status, received['balance']), (201, 5))
        self.assertEqual(self.signed(admin, 'POST', ledger, movement)[1], received)
        self.assertEqual(self.signed(admin, 'POST', ledger, {**movement, 'quantity': 6})[0], 409)

        def withdraw(key):
            return self.signed(admin, 'POST', ledger, {**movement, 'id': key * 32, 'direction': 'out', 'quantity': 4})[0]

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(withdraw, ('1', '2'))), [201, 409])
        self.assertEqual(self.signed(admin, 'PUT', parts, {**part, 'unit': '套'})[0], 409)
        status, updated, _ = self.signed(admin, 'PUT', parts, {**part, 'minimum': 3})
        self.assertEqual((status, updated['balance'], updated['revision']), (200, 1, 2))
        self.assertEqual(self.signed(admin, 'PUT', parts, part)[0], 409)

        viewer = self.create_account(admin, username='spare-viewer', siteScope=[SITE])
        viewer_session = self.change_password(self.log_in(viewer['username'], INITIAL_PASSWORD))
        inventory = self.signed(viewer_session, 'GET', parts)[1]
        self.assertEqual(inventory['parts'], [updated])
        self.assertEqual([item['direction'] for item in inventory['movements']], ['out', 'in'])
        self.assertEqual(self.signed(viewer_session, 'POST', ledger, movement)[0], 403)
        outside = self.create_account(admin, username='spare-outside', siteScope=[])
        outside_session = self.change_password(self.log_in(outside['username'], INITIAL_PASSWORD))
        self.assertEqual(self.signed(outside_session, 'GET', parts)[1]['code'], 'site_scope_denied')
        events = self.signed(admin, 'GET', '/api/audit?type=operation')[1]['events']
        self.assertEqual([event['action'] for event in events if event['action'].startswith('spare.')],
                         ['spare.update', 'spare.move', 'spare.move', 'spare.create'])
        self.stop_server()
        self.start_server()
        self.assertEqual(self.signed(viewer_session, 'GET', parts)[1], inventory)

    def test_map_proxy_hot_private_config_and_fixed_upstreams(self):
        path = self.database.parent / 'amap.local.json'
        key = 'fixture_web_key_271'
        code = 'fixture_security_code_271'
        endpoint = AMAP_PREFIX + '/v3/assistant/coordinate/convert'
        query = '?locations=121.510,31.227&coordsys=gps&key=' + key
        with patch.dict('amap_service.environ', clear=True), patch('amap_service.HTTPSConnection') as connection:
            self.assertEqual(self.request('GET', '/api/map-config')[:2], (200, {"key": "", "serviceHost": ""}))
            self.assertEqual(self.request('GET', endpoint + query)[0], 503)
            connection.assert_not_called()
            path.write_text(json.dumps({"key": key, "securityJsCode": code}), encoding='utf-8')
            self.assertEqual(self.request('GET', '/data/amap.local.json')[0], 404)
            self.assertEqual(self.request('GET', '/../amap.local.json')[0], 404)
            config = self.request('GET', '/api/map-config')[1]
            self.assertEqual(config, {"key": key, "serviceHost": self.origin + AMAP_PREFIX})
            self.assertNotIn(code, json.dumps(config))
            self.assertEqual(self.request('GET', '/_AMapService/unknown')[0], 404)
            self.assertEqual(self.request('GET', '/api/map-config', headers={"Sec-Fetch-Site": "cross-site"})[0], 403)
            self.assertEqual(self.request('GET', AMAP_PREFIX + '/unknown')[0], 404)
            self.assertEqual(self.request('POST', endpoint, {})[0], 405)
            self.assertEqual(self.request('GET', endpoint + query + '&jscode=ignored')[0], 400)
            self.assertEqual(self.request('GET', endpoint + query + '&key=duplicate')[0], 400)
            connection.assert_not_called()

            upstream = connection.return_value.getresponse.return_value
            upstream.status = 200
            upstream.getheader.side_effect = {'Content-Type': 'application/json', 'Content-Encoding': 'identity'}.get
            upstream.read.return_value = b'{"status":"1"}'
            self.assertEqual(self.request('GET', endpoint + query)[:2], (200, {"status": "1"}))
            connection.assert_called_once_with('restapi.amap.com', timeout=5)
            request = connection.return_value.request.call_args
            self.assertEqual(request.args[0], 'GET')
            self.assertTrue(request.args[1].startswith('/v3/assistant/coordinate/convert?'))
            self.assertIn('jscode=' + code, request.args[1])
            self.assertEqual(request.kwargs['headers']['Referer'], self.origin + '/')

            upstream.read.return_value = ('{"debug":"' + code + '"}').encode()
            status, error, _ = self.request('GET', endpoint + query)
            self.assertEqual(status, 502)
            self.assertNotIn(code, json.dumps(error))
            upstream.status = 302
            self.assertEqual(self.request('GET', endpoint + query)[0], 502)

    def test_legacy_asset_station_coordinates_are_preserved_and_tagged(self):
        admin = self.setup_admin()
        self.stop_server()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute('DROP TABLE asset_site_position')
            db.execute('CREATE TABLE asset_site_position (siteId TEXT PRIMARY KEY, latitude REAL, longitude REAL, revision INTEGER, updatedAt TEXT)')
            db.execute('INSERT INTO asset_site_position VALUES (?, 31.227, 121.511, 3, ?)', (SITE, '2026-12-15T10:00:00.000Z'))
        self.start_server()
        old, = self.signed(admin, 'GET', '/api/assets')[1]['positions']
        self.assertEqual(old, {'siteId': SITE, 'latitude': 31.227, 'longitude': 121.511, 'coordinateSystem': 'WGS84',
                               'revision': 3, 'updatedAt': '2026-12-15T10:00:00.000Z'})
        self.assertEqual(self.signed(admin, 'PUT', '/api/asset-site-positions', old)[1], old)
        converted = {**old, 'latitude': 31.225, 'longitude': 121.514, 'coordinateSystem': 'GCJ02'}
        status, saved, _ = self.signed(admin, 'PUT', '/api/asset-site-positions', converted)
        self.assertEqual(status, 200)
        self.assertEqual(saved['coordinateSystem'], 'GCJ02')
        self.assertEqual(saved['revision'], 4)

    def test_qweather_current_solar_privacy_cache_and_parameters(self):
        config = self.database.parent / 'qweather.local.json'
        root = '?siteId=LOCAL-PARK-01&latitude=31.2299&longitude=121.5149&coordinateSystem=GCJ02'
        weather = '/api/site-weather' + root
        solar = '/api/site-solar' + root + '&hours=72&tilt=30&azimuth=180'
        key = 'fixture_qweather_key_271'
        with patch('qweather.HTTPSConnection') as connection:
            self.assertEqual(self.request('GET', weather)[1], {'status': 'unconfigured'})
            self.assertEqual(self.request('GET', '/api/site-solar' + root + '&tilt=30')[0], 400)
            config.write_text(json.dumps({'apiHost': 'qweatherapi.com.invalid', 'apiKey': key}), encoding='utf-8')
            self.assertEqual(self.request('GET', weather)[1], {'status': 'unconfigured'})
            connection.assert_not_called()
            config.write_text(json.dumps({'apiHost': 'fixture.xy.qweatherapi.com', 'apiKey': key}), encoding='utf-8')
            self.assertEqual(self.request('GET', '/data/qweather.local.json')[0], 404)
            self.assertEqual(self.request('GET', '/api/site-weather?siteId=LOCAL-PARK-01')[1], {'status': 'unlocated'})
            upstream = connection.return_value.getresponse.return_value
            upstream.getheader.return_value = 'identity'
            upstream.status = 200
            upstream.read.return_value = json.dumps({'validTime': '2026-12-16T03:00Z', 'condition': {'text': '晴'},
                'temperature': {'value': 10}, 'humidity': 0.51, 'wind': {'direction': {'degree': 15}, 'speed': {'value': 2}, 'scale': 1}}).encode()
            payload = self.request('GET', weather)[1]
            self.assertEqual(payload['weather']['wind']['scale'], 1)
            self.assertEqual(payload['weather']['humidity'], 0.51)
            self.assertEqual(self.request('GET', weather)[1], payload)
            connection.assert_called_once_with('fixture.xy.qweatherapi.com', timeout=4)
            outbound = connection.return_value.request.call_args
            self.assertEqual(outbound.args[1], '/weather/v1/current/31.23/121.51?lang=zh')
            self.assertEqual(outbound.kwargs['headers']['X-QW-Api-Key'], key)
            self.assertNotIn(key, json.dumps(payload))
            upstream.read.return_value = b'{"forecasts":[{"forecastTime":"2026-12-16T03:00Z","ghi":{"value":0},"poa":{"global":{"value":15}}}]}'
            forecast = self.request('GET', solar)[1]['forecast']['forecasts'][0]
            self.assertEqual((forecast['ghi'], forecast['poa']), (0, 15))
            self.assertEqual(connection.return_value.request.call_args.args[1],
                             '/solarradiation/v1/forecast/31.23/121.51?hours=72&interval=15&extra=poa&tilt=30&azimuth=180')
            upstream.read.return_value = b'{"forecasts":[]}'
            empty = self.request('GET', '/api/site-solar' + root + '&hours=72')[1]
            self.assertEqual(empty['status'], 'ok')
            self.assertEqual(empty['forecast']['forecasts'], [])
            upstream.read.return_value = b'{"forecasts":[{"forecastTime":"2026-12-16T03:00Z"}]}'
            missing = self.request('GET', '/api/site-solar' + root + '&hours=24&tilt=30&azimuth=180')[1]
            self.assertEqual(missing['status'], 'ok')
            self.assertEqual(missing['forecast']['forecasts'][0],
                             {'forecastTime': '2026-12-16T03:00Z', 'ghi': None, 'dni': None, 'dhi': None, 'poa': None})
            upstream.status = 302
            self.assertEqual(self.request('GET', '/api/site-solar' + root + '&hours=24')[1], {'status': 'unavailable'})

    def test_customer_release_never_exposes_demo_data_during_enrollment(self):
        self.server.project_release = dict(projectId="field-site", mode="customer")
        expected = dict(mode="login", canSetup=True, user=None, serviceTicketsDemo=False)
        self.assertEqual(self.request("GET", "/api/session")[1], expected)
        self.assertEqual(self.request("GET", "/api/health")[:2], (200, {"ok": True}))
        for headers in ({"Forwarded": "for=192.0.2.4"}, {"X-Forwarded-For": "127.0.0.1"},
                        {"X-Forwarded-Host": "example.invalid"}, {"Host": "example.invalid"}):
            with self.subTest(headers=headers):
                self.assertEqual(self.request("GET", "/api/session", headers=headers)[1], dict(expected, canSetup=False))
                self.assertEqual(self.request("POST", "/api/session/setup", ADMIN, headers=headers)[0], 403)
        for path in ("/api/telemetry", "/api/history?point=in1.p", "/api/assets", "/api/alarms",
                     "/api/accounts", "/api/draft", "/api/map-config", PREFERENCES):
            with self.subTest(path=path):
                role = "editor" if path == "/api/draft" else "operator"
                self.assertEqual(self.request("GET", path, headers={"X-Role": role})[0], 401)
        self.assertEqual(self.request("POST", "/api/scenario", {"scenario": "offline"},
                                      headers={"X-Role": "operator"})[0], 401)
        self.assertEqual(self.request("POST", "/api/session/logout", {})[1]["mode"], "login")

        def check_management(cookie=None):
            code, inventory, _ = self.request("GET", "/api/service-inventory", cookie=cookie)
            self.assertEqual((code, inventory["access"], inventory["sites"]), (200, "restricted", []))
            code, health, _ = self.request("GET", "/api/service-health", cookie=cookie)
            self.assertEqual((code, health["summary"]), (200, None))
            self.assertTrue(health["components"])

        check_management()
        admin = self.setup_admin()
        check_management(admin[0])
        self.assertEqual(self.request("GET", "/api/session")[1], dict(expected, canSetup=False))
        self.assertEqual(self.request("POST", "/api/session/setup", ADMIN)[0], 409)
        auth = self.signed(admin, "GET", "/api/session")[1]
        self.assertEqual((auth["mode"], auth["canSetup"], auth["serviceTicketsDemo"]),
                         ("authenticated", False, False))
        self.assertEqual(self.signed(admin, "GET", "/api/telemetry")[0], 200)
        self.assertEqual(self.signed(admin, "POST", "/api/session/logout", {})[1], dict(expected, canSetup=False))
        self.assertEqual(self.signed(admin, "GET", "/api/telemetry")[0], 401)
        restored = self.log_in(ADMIN["username"], ADMIN["password"])
        self.assertEqual(self.signed(restored, "GET", "/api/telemetry")[0], 200)

    def test_customer_release_accepts_signed_ingest_before_claim(self):
        self.stop_server()
        self.database = self.database.with_name("field.sqlite3")
        secret = token_hex(32)
        self.start_server(
            gateway=dict(id="meter", port=1, mode="ingest", push=True, secret=secret),
            release=dict(projectId="field", mode="customer", profile="distribution",
                         modules=["devices", "history", "accounts", "points"],
                         inventory=dict(siteId="SITE", name="现场站", devices=["in1"], excludePoints=[])))
        at = now_ms()
        frame = dict(gatewayId="meter", customerId="customer", sentAt=at, scenario=None,
                     mode="ingest", samples={"in1.p": [at, 24]})
        receipt = signed_post(self.server.server_port, "/internal/telemetry", secret.encode(), frame)
        self.assertTrue(receipt["ok"])
        self.assertEqual(self.request("GET", "/api/telemetry")[0], 401)
        status, data, _ = self.signed(self.setup_admin(), "GET", "/api/telemetry")
        self.assertEqual(status, 200, data)
        self.assertEqual(next(p["value"] for p in data["points"] if p["id"] == "in1.p"), 24)

    def test_managed_customer_release_remains_read_only_for_unified_login(self):
        self.server.project_release = dict(projectId="managed-site", mode="customer")
        policy = Policy("customer", "tenant", 1, True, True, None, ["monitor"])
        self.server.identity.cached = policy
        session = self.request("GET", "/api/session")[1]
        self.assertEqual((session["mode"], session["canSetup"]), ("login", False))
        self.assertEqual(self.request("POST", "/api/session/setup", ADMIN)[0], 403)
        self.assertEqual(self.request("GET", "/api/telemetry")[0], 401)
        account = sso_user(dict(user=dict(id="42", username="viewer", displayName="统一账号")))
        with patch.object(self.server.identity, "resolve", return_value=(policy, (account, "csrf"))):
            session = self.request("GET", "/api/session")[1]
            self.assertEqual((session["mode"], session["canSetup"], session["user"]["sso"]),
                             ("authenticated", False, True))
            self.assertEqual(self.request("GET", "/api/telemetry")[0], 200)
            self.assertEqual(self.request("POST", "/api/session/setup", ADMIN)[0], 403)
            self.assertEqual(self.request("POST", "/api/scenario", {"scenario": "offline"})[0], 403)
            self.assertEqual(self.request("GET", "/api/session/devices")[0], 403)
            self.assertEqual(self.request("POST", "/api/session/devices", {"others": True})[0], 403)

    def test_loopback_enrollment_demo_boundary_and_admin_protection(self):
        self.assertEqual(self.request("GET", "/api/session")[1],
                         {"mode": "demo", "canSetup": True, "user": None, "serviceTicketsDemo": True})
        self.assertEqual(self.request("GET", "/api/session", headers={"Forwarded": "for=192.0.2.1"})[1]["canSetup"], False)
        self.assertEqual(self.request("GET", "/api/telemetry")[0], 200)
        self.assertEqual(self.request("GET", "/api/draft", headers={"X-Role": "editor"})[0], 200)
        for headers in (
            {"X-Forwarded-For": "192.0.2.1"},
            {"Host": "station.example.invalid", "Origin": "http://station.example.invalid"},
            {"Origin": "http://cross-origin.example.invalid"},
            {"Origin": ""},
        ):
            with self.subTest(headers=headers):
                self.assertEqual(self.request("POST", "/api/session/setup", ADMIN, headers=headers)[0], 403)
        self.assertEqual(self.request("POST", "/api/session/setup", {**ADMIN, "password": "too-short"})[0], 400)
        admin = self.setup_admin()
        self.assertTrue(admin[2]["administrator"])
        self.assertEqual(self.request("POST", "/api/session/setup", ADMIN)[0], 409)
        self.assertEqual(self.request("GET", "/api/health")[0], 200)
        self.assertEqual(self.request("GET", "/api/draft", headers={"X-Role": "editor"})[0], 401)
        self.assertEqual(self.signed(admin, "GET", "/api/draft")[0], 200)
        self.assertEqual(self.request("POST", "/api/scenario", {"scenario": "offline"}, cookie=admin[0])[0], 403)
        self.assertEqual(self.signed(admin, "POST", "/api/scenario", {"scenario": "offline"},
                                     headers={"Origin": "http://cross-origin.example.invalid"})[0], 403)
        self.assertEqual(self.signed(admin, "POST", "/api/scenario", {"scenario": "offline"})[0], 200)
        self.assertEqual(self.signed(admin, "POST", "/api/accounts/reset-password",
                                     {"id": admin[2]["id"], "password": RESET_PASSWORD})[0], 409)
        self.assertEqual(self.signed(admin, "PUT", "/api/accounts", {
            "id": admin[2]["id"], "username": ADMIN["username"], "name": ADMIN["name"],
            "groupId": "viewer", "enabled": False,
        })[0], 409)
        self.assertEqual(self.signed(admin, "GET", "/api/accounts")[1]["accounts"][0]["enabled"], True)
        new_admin = self.change_password(admin, ADMIN["password"], USER_PASSWORD)
        self.assertEqual(self.signed(admin, "GET", "/api/accounts")[0], 401)
        self.assertEqual(self.signed(new_admin, "GET", "/api/accounts")[0], 200)
        self.assertEqual(self.signed(new_admin, "POST", "/api/session/logout", {})[0], 200)
        self.assertEqual(self.signed(new_admin, "GET", "/api/accounts")[0], 401)

    def test_migrates_legacy_cookies_to_api_scope_without_losing_state(self):
        headers = {"X-Role": "operator"}
        _, _, cookie = self.request("GET", PREFERENCES, headers=headers)
        self.assertIn("Path=/api", cookie)
        scoped_preferences = cookie.split(";", 1)[0]
        legacy_preferences = scoped_preferences.replace("huineng_demo_preferences_api=", "huineng_demo_preferences=", 1)
        saved = self.request("PUT", PREFERENCES, {"channels": {"email": {"address": "legacy@example.com"}}},
                             cookie=legacy_preferences, headers=headers)[1]
        status, demo, cookies = self.request("GET", "/api/session", cookie=legacy_preferences)
        self.assertEqual(status, 200)
        self.assertEqual(demo["mode"], "demo")
        self.assertIn(f"{scoped_preferences}; Path=/api", cookies)
        self.assertIn("huineng_demo_preferences=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0", cookies)
        self.assertEqual(self.request("GET", PREFERENCES, cookie=scoped_preferences, headers=headers)[1], saved)

        admin = self.setup_admin()
        legacy = admin[0].replace("huineng_session_api=", "huineng_session=", 1)
        status, current, cookies = self.request("GET", "/api/session", cookie=f"{legacy}; {legacy_preferences}")
        self.assertEqual(status, 200)
        self.assertEqual(current["user"], admin[2])
        self.assertEqual(current["csrfToken"], admin[1])
        self.assertIn(f"{admin[0]}; Path=/api", cookies)
        self.assertIn("huineng_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0", cookies)
        self.assertIn("huineng_demo_preferences=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0", cookies)
        self.assertEqual(self.request("POST", "/api/session/logout", {}, cookie=legacy)[0], 403)
        status, logged_out, cookies = self.signed(admin, "POST", "/api/session/logout", {})
        self.assertEqual(status, 200)
        self.assertEqual(logged_out["mode"], "login")
        self.assertIn("huineng_session_api=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0", cookies)
        self.assertIn("huineng_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0", cookies)
        self.assertEqual(self.request("GET", "/api/accounts", cookie=legacy)[0], 401)

    def test_custom_permissions_are_live_and_limited_accounts_cannot_impersonate_roles(self):
        admin = self.setup_admin()
        group_status, group, _ = self.signed(admin, "POST", "/api/permission-groups", {
            "name": "仅设备", "permissions": ["devices.view", "alarms.manage"],
        })
        self.assertEqual(group_status, 201)
        user = self.create_account(admin, groupId=group["id"], grants=["alarms.view"], denials=["devices.view"])
        self.assertEqual(user["permissions"], ["alarms.manage", "alarms.view"])
        first = self.log_in(user["username"], INITIAL_PASSWORD)
        self.assertEqual(self.signed(first, "GET", "/api/alarms")[0], 403)
        member = self.change_password(first)
        self.assertEqual(self.signed(first, "GET", "/api/alarms")[0], 401)
        self.assertEqual(self.signed(member, "GET", "/api/alarms")[0], 200)
        self.assertEqual(self.signed(member, "GET", "/api/telemetry")[0], 200)
        self.assertEqual(self.signed(member, "GET", "/api/history?point=in1.p")[0], 403)
        self.assertEqual(self.signed(member, "GET", "/api/draft", headers={"X-Role": "editor"})[0], 403)
        self.assertEqual(self.signed(member, "GET", "/api/accounts", headers={"X-Role": "operator"})[0], 403)
        self.assertEqual(self.signed(member, "GET", "/api/permission-groups")[0], 403)
        self.assertEqual(self.signed(member, "POST", "/api/alarms/notes", {})[0], 400)
        self.assertEqual(self.signed(admin, "DELETE", f"/api/permission-groups?id={group['id']}")[0], 409)
        self.assertEqual(self.signed(admin, "DELETE", "/api/permission-groups?id=viewer")[0], 409)
        groups = self.signed(admin, "GET", "/api/permission-groups")[1]["groups"]
        self.assertEqual(next(item for item in groups if item["id"] == group["id"])["memberCount"], 1)
        self.assertEqual(self.signed(admin, "PUT", "/api/permission-groups", {**group, "permissions": []})[0], 200)
        self.assertEqual(self.signed(member, "GET", "/api/session")[1]["user"]["permissions"], ["alarms.view"])
        self.assertEqual(self.signed(member, "POST", "/api/alarms/notes", {})[0], 403)
        self.assertEqual(self.signed(admin, "PUT", "/api/accounts", {**user, "groupId": "viewer", "enabled": False})[0], 200)
        self.assertEqual(self.signed(member, "GET", "/api/alarms")[0], 401)
        self.assertEqual(self.signed(admin, "DELETE", f"/api/permission-groups?id={group['id']}"),
                         (200, {"ok": True}, None))
        self.assertEqual(self.request("POST", "/api/session/login", {
            "username": user["username"], "password": USER_PASSWORD,
        })[0], 401)

    def test_notification_intent_and_contact_data_are_isolated(self):
        headers = {"X-Role": "operator"}
        defaults = self.request("GET", PREFERENCES, headers=headers)
        demo_cookie = defaults[2].split(";", 1)[0]
        self.assertTrue(defaults[1]["includeRecovery"])
        changes = {
            "channels": {"email": {"address": "ops@example.invalid", "enabled": True, "available": True},
                         "sms": {"address": "+86 138 0000 0000", "enabled": True},
                         "wecom": {"enabled": True}},
            "levels": [2, 3], "includeRecovery": False,
        }
        stored = self.request("PUT", PREFERENCES, changes, cookie=demo_cookie, headers=headers)[1]
        self.assertEqual(stored["channels"]["email"], {"address": "ops@example.invalid", "enabled": True, "available": False})
        self.assertEqual(stored["channels"]["sms"]["address"], "+8613800000000")
        self.assertEqual(self.request("GET", PREFERENCES, cookie=demo_cookie, headers=headers)[1], stored)
        self.assertEqual(self.request("GET", PREFERENCES, headers=headers)[1]["channels"]["email"]["address"], "")
        admin = self.setup_admin()
        self.assertEqual(self.signed(admin, "GET", PREFERENCES)[1]["channels"]["email"]["address"], "")
        self.assertEqual(self.signed(admin, "PUT", PREFERENCES, changes)[0], 200)
        user = self.create_account(admin)
        member = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        self.assertEqual(self.signed(member, "GET", PREFERENCES)[1]["channels"]["email"]["address"], "")
        self.assertEqual(self.signed(member, "PUT", PREFERENCES, {
            "channels": {"sms": {"address": "not a mobile number"}},
        })[0], 400)
        self.assertEqual(self.signed(member, "PUT", PREFERENCES, {
            "channels": {"email": {"address": "someone@example.invalid\r\nBcc: another@example.invalid"}},
        })[0], 400)
        self.assertEqual(self.signed(member, "PUT", PREFERENCES, {"levels": [True]})[0], 400)
        self.assertEqual(self.signed(member, "PUT", PREFERENCES, {"channels": {"dingtalk": {"enabled": True}}})[0], 200)
        self.stop_server()
        self.start_server()
        self.assertEqual(self.signed(admin, "GET", PREFERENCES)[1], stored)
        self.assertEqual(self.signed(member, "GET", PREFERENCES)[1]["channels"]["dingtalk"]["enabled"], True)
        self.assertNotIn("ops@example.invalid", json.dumps(self.signed(member, "GET", PREFERENCES)[1]))

    def test_password_reset_and_login_rate_limits(self):
        admin = self.setup_admin()
        user = self.create_account(admin)
        member = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        self.assertEqual(self.signed(admin, "POST", "/api/accounts/reset-password", {
            "id": user["id"], "password": RESET_PASSWORD,
        })[1]["mustChangePassword"], True)
        self.assertEqual(self.signed(member, "GET", "/api/telemetry")[0], 401)
        reset = self.log_in(user["username"], RESET_PASSWORD)
        self.assertEqual(self.signed(reset, "GET", "/api/telemetry")[0], 403)
        with closing(sqlite3.connect(self.database)) as db:
            salt, hashed = db.execute("SELECT salt, password_hash FROM customer_account WHERE id = ?", (user["id"],)).fetchone()
            self.assertEqual(len(salt), 16)
            self.assertEqual(len(hashed), 32)
            self.assertNotEqual(hashed, RESET_PASSWORD.encode())
            token_hash, = db.execute("SELECT token_hash FROM customer_session WHERE account_id = ?", (user["id"],)).fetchone()
            self.assertNotEqual(token_hash, reset[0].split("=", 1)[1])
        for _ in range(8):
            self.assertEqual(self.request("POST", "/api/session/login", {
                "username": user["username"], "password": "incorrect-fixture",
            })[0], 401)
        self.assertEqual(self.request("POST", "/api/session/login", {
            "username": user["username"], "password": RESET_PASSWORD,
        })[0], 429)

    def test_organization_hierarchy_and_account_assignment(self):
        self.assertEqual(self.request("GET", "/api/organization")[0], 403)
        admin = self.setup_admin()
        self.assertEqual(admin[2]["siteScope"], "all")
        status, payload, _ = self.signed(admin, "GET", "/api/organization")
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"departments": [], "positions": [], "sites": [{"id": SITE, "name": "当前采集站"}]})
        self.assertEqual(self.request("GET", "/api/organization")[0], 401)

        status, division, _ = self.signed(admin, "POST", "/api/departments", {"name": "设备运维部", "parentId": None})
        self.assertEqual(status, 201)
        status, team, _ = self.signed(admin, "POST", "/api/departments", {"name": "配电班", "parentId": division["id"]})
        self.assertEqual(status, 201)
        status, other, _ = self.signed(admin, "POST", "/api/departments", {"name": "运营部", "parentId": None})
        self.assertEqual(status, 201)
        self.assertEqual(self.signed(admin, "POST", "/api/departments", {"name": team["name"], "parentId": division["id"]})[0], 409)
        self.assertEqual(self.signed(admin, "POST", "/api/departments", {"name": team["name"], "parentId": other["id"]})[0], 201)
        self.assertEqual(self.signed(admin, "PUT", "/api/departments", {**division, "parentId": team["id"]})[0], 409)
        self.assertEqual(self.signed(admin, "PUT", "/api/departments", {**division, "parentId": division["id"]})[0], 409)
        self.assertEqual(self.signed(admin, "DELETE", f"/api/departments?id={division['id']}")[0], 409)

        status, position, _ = self.signed(admin, "POST", "/api/positions", {"name": "值班负责人", "departmentId": team["id"]})
        self.assertEqual(status, 201)
        self.assertEqual(self.signed(admin, "POST", "/api/positions", {"name": position["name"], "departmentId": team["id"]})[0], 409)
        user = self.create_account(admin, departmentId=team["id"], positionId=position["id"], siteScope=[SITE])
        self.assertEqual((user["departmentId"], user["positionId"], user["siteScope"]), (team["id"], position["id"], [SITE]))
        self.assertEqual(self.signed(admin, "PUT", "/api/accounts", {**user, "departmentId": other["id"]})[0], 400)
        self.assertEqual(self.signed(admin, "PUT", "/api/positions", {**position, "departmentId": other["id"]})[0], 409)
        self.assertEqual(self.signed(admin, "DELETE", f"/api/positions?id={position['id']}")[0], 409)

        update = {key: user[key] for key in ("id", "username", "name", "groupId", "grants", "denials", "enabled")}
        status, saved, _ = self.signed(admin, "PUT", "/api/accounts", {**update, "name": "新版值班人员"})
        self.assertEqual(status, 200)
        self.assertEqual((saved["departmentId"], saved["positionId"], saved["siteScope"]), (team["id"], position["id"], [SITE]))
        status, saved, _ = self.signed(admin, "PUT", "/api/accounts", {**update, "positionId": None, "departmentId": None})
        self.assertEqual(status, 200)
        self.assertIsNone(saved["positionId"])
        self.assertEqual(self.signed(admin, "DELETE", f"/api/positions?id={position['id']}")[0], 200)
        self.assertEqual(self.signed(admin, "DELETE", f"/api/departments?id={team['id']}")[0], 200)
        self.assertEqual(self.signed(admin, "DELETE", f"/api/departments?id={division['id']}")[0], 200)

    def test_site_scope_enforces_the_current_session_for_reads_and_writes(self):
        admin = self.setup_admin()
        user = self.create_account(admin, groupId="operator", grants=["drawings.edit", "drawings.publish"], siteScope=[SITE])
        member = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        self.assertEqual(member[2]["siteScope"], [SITE])
        self.assertEqual(self.signed(member, "GET", "/api/telemetry")[0], 200)
        self.assertEqual(self.signed(member, "GET", f"/api/telemetry?{urlencode({'siteId': SITE})}")[0], 200)
        self.assertEqual(self.signed(member, "GET", "/api/telemetry?siteId=LOCAL-PARK-02")[0], 404)
        self.assertEqual(self.signed(admin, "GET", "/api/telemetry?siteId=LOCAL-PARK-01")[0], 404)
        for scope in (["LOCAL-PARK-01"], [SITE, SITE], ["all"], None, 1):
            self.assertEqual(self.signed(admin, "PUT", "/api/accounts", {**user, "siteScope": scope})[0], 400)

        self.assertEqual(self.signed(admin, "PUT", "/api/accounts", {**user, "siteScope": []})[0], 200)
        denied = (403, {"error": "当前账号没有访问本站点数据的权限。", "code": "site_scope_denied"}, None)
        for method, path in (
            ("GET", "/api/telemetry"), ("GET", "/api/telemetry?siteId=LOCAL-PARK-01"),
            ("GET", "/api/history?point=in1.p"), ("GET", "/api/live"), ("GET", "/api/example"),
            ("GET", "/api/alarms"), ("GET", "/api/alarm?id=example"),
            ("GET", "/api/workorders"), ("GET", "/api/inspections"), ("GET", "/api/inspection-records"),
            ("GET", "/api/draft"), ("PUT", "/api/draft"), ("POST", "/api/publish"), ("POST", "/api/scenario"),
            ("POST", "/api/alarms/acknowledge"), ("POST", "/api/alarms/notes"),
            ("POST", "/api/workorders"), ("POST", "/api/workorders/assignment"), ("POST", "/api/workorders/status"),
            ("POST", "/api/workorders/notes"), ("POST", "/api/inspections"), ("POST", "/api/inspections/status"),
            ("POST", "/api/inspections/execute"),
        ):
            with self.subTest(method=method, path=path):
                self.assertEqual(self.signed(member, method, path, {} if method != "GET" else None), denied)
        session = self.signed(member, "GET", "/api/session")
        self.assertEqual(session[1]["user"]["siteScope"], [])
        self.assertEqual(self.signed(member, "GET", PREFERENCES)[0], 200)
        self.assertEqual(self.signed(member, "GET", "/api/organization")[0], 403)
        self.assertEqual(self.signed(member, "GET", "/api/audit")[0], 403)
        self.assertEqual(self.signed(member, "POST", "/api/departments", {"name": "越权机构"})[0], 403)
        self.assertEqual(self.signed(admin, "PUT", "/api/accounts", {**user, "siteScope": "all"})[0], 200)
        self.assertEqual(self.signed(member, "GET", "/api/telemetry")[0], 200)

    def test_audit_persists_filters_paginates_and_omits_credentials(self):
        admin = self.setup_admin()
        user = self.create_account(admin)
        unknown_input = "Unknown-Sensitive-Input-123"
        for login in (user["username"], unknown_input):
            self.assertEqual(self.request("POST", "/api/session/login", {"username": login, "password": "wrong-fixture-password"})[0], 401)
        member = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        self.assertEqual(self.signed(member, "POST", "/api/session/logout", {})[0], 200)
        self.assertEqual(self.signed(member, "POST", "/api/session/logout", {})[0], 200)
        self.assertEqual(self.signed(admin, "PUT", "/api/accounts", {**user, "siteScope": []})[0], 200)
        status, group, _ = self.signed(admin, "POST", "/api/permission-groups", {"name": "审核测试", "permissions": ["monitor.view"]})
        self.assertEqual(status, 201)
        self.assertEqual(self.signed(admin, "DELETE", "/api/permission-groups?id=" + group["id"])[0], 200)
        self.stop_server()
        self.start_server()

        first = self.signed(admin, "GET", "/api/audit?limit=2")[1]
        self.assertEqual(len(first["events"]), 2)
        self.assertEqual(first["nextCursor"], first["events"][-1]["id"])
        second = self.signed(admin, "GET", f"/api/audit?limit=2&before={first['nextCursor']}")[1]
        self.assertTrue(all(event["id"] < first["nextCursor"] for event in second["events"]))
        login = self.signed(admin, "GET", "/api/audit?type=login")[1]["events"]
        self.assertEqual([(event["action"], event["result"]) for event in login],
                         [("logout", "success"), ("login", "success"), ("login", "failure"), ("login", "failure")])
        self.assertIsNone(login[2]["actorUsername"])
        self.assertEqual(login[3]["actorUsername"], user["username"])
        today_utc = datetime.now(timezone.utc).date().isoformat()
        params = urlencode({"type": "login", "result": "failure", "q": user["username"], "from": today_utc, "to": today_utc})
        matches = self.signed(admin, "GET", "/api/audit?" + params)[1]["events"]
        self.assertEqual(matches, [login[3]])
        changes = self.signed(admin, "GET", "/api/audit?type=operation&action=account.update")[1]["events"]
        self.assertIn("全部站点 → 无站点权限", changes[0]["detail"])
        self.assertEqual(self.signed(admin, "GET", "/api/audit?limit=101")[0], 400)
        self.assertEqual(self.signed(admin, "GET", "/api/audit?from=2026-02-30")[0], 400)
        with closing(sqlite3.connect(self.database)) as db:
            audit = json.dumps(db.execute("SELECT * FROM customer_audit_event").fetchall())
        for secret in (unknown_input, "wrong-fixture-password", ADMIN["password"], INITIAL_PASSWORD, USER_PASSWORD,
                       admin[1], member[1], admin[0].split("=", 1)[1], member[0].split("=", 1)[1]):
            self.assertNotIn(secret, audit)

    def test_legacy_database_preserves_accounts_and_active_sessions(self):
        admin = self.setup_admin()
        user = self.create_account(admin)
        member = self.change_password(self.log_in(user["username"], INITIAL_PASSWORD))
        self.stop_server()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("DROP INDEX customer_account_department")
            db.execute("DROP INDEX customer_account_position")
            db.execute("ALTER TABLE customer_account DROP COLUMN department_id")
            db.execute("ALTER TABLE customer_account DROP COLUMN position_id")
            db.execute("ALTER TABLE customer_account DROP COLUMN site_scope")
            db.execute("DROP TABLE customer_position")
            db.execute("DROP TABLE customer_department")
            db.execute("DROP TABLE customer_audit_event")
        self.start_server()
        payload = self.signed(member, "GET", "/api/session")[1]["user"]
        self.assertEqual(payload["id"], user["id"])
        self.assertIsNone(payload["departmentId"])
        self.assertIsNone(payload["positionId"])
        self.assertEqual(payload["siteScope"], "all")
        self.assertEqual(self.signed(member, "GET", "/api/telemetry")[0], 200)
        self.assertEqual(self.signed(admin, "GET", "/api/accounts")[0], 200)
        self.assertEqual(self.signed(admin, "GET", "/api/audit")[1], {"events": [], "nextCursor": None})

    def test_audit_date_filters_honor_the_offset_at_both_midnight_boundaries(self):
        admin = self.setup_admin()
        timestamps = [
            "2026-12-15T15:59:59.999Z", "2026-12-15T16:00:00.000Z",
            "2026-12-16T15:59:59.999Z", "2026-12-16T16:00:00.000Z",
        ]
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executemany("""
                INSERT INTO customer_audit_event(type, action, result, occurred_at, detail)
                VALUES ('login', 'login', 'success', ?, '')
            """, [(timestamp,) for timestamp in timestamps])

        def audit_dates(**filters):
            status, payload, _ = self.signed(admin, "GET", "/api/audit?" + urlencode({"type": "login", **filters}))
            self.assertEqual(status, 200, payload)
            return [item["occurredAt"] for item in payload["events"]]

        interval = {"from": "2026-12-16", "to": "2026-12-16"}
        self.assertEqual(audit_dates(**interval), [timestamps[3], timestamps[2]])
        self.assertEqual(audit_dates(**interval, utcOffsetMinutes=0), [timestamps[3], timestamps[2]])
        self.assertEqual(audit_dates(**interval, utcOffsetMinutes=480), [timestamps[2], timestamps[1]])
        self.assertEqual(audit_dates(**{"from": "2026-12-16"}, utcOffsetMinutes=480), timestamps[:0:-1])
        self.assertEqual(audit_dates(to="2026-12-16", utcOffsetMinutes=480), list(reversed(timestamps[:3])))
        self.assertEqual(audit_dates(to="2026-12-15", utcOffsetMinutes=-480), list(reversed(timestamps[:2])))
        for invalid in ("", "480.0", "4.8e2", "841", "-841", " 480", "480 "):
            path = "/api/audit?" + urlencode({"utcOffsetMinutes": invalid})
            with self.subTest(offset=invalid):
                self.assertEqual(self.signed(admin, "GET", path)[0], 400)
        self.assertEqual(self.signed(admin, "GET", "/api/audit?utcOffsetMinutes=480&utcOffsetMinutes=0")[0], 400)


if __name__ == "__main__":
    unittest.main()
