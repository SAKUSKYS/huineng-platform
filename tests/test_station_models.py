"""Station HTTP boundary with a paired, temporary loopback simulator and no external devices."""

from contextlib import closing, ExitStack
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import Mock, patch

from gateway.model import sampled_values
from gateway.protocol import encode, now_ms
from gateway.server import GatewayServer
from server import HOST, Handler, HuinengServer, POINT_TABLE, STATION_CONTROL
from operation_security import SECURITY, masked_phone


ROLE = {"X-Role": "operator"}
ENTRY = dict(pointId="out1.temp", scale=1.1, offset=-1)


def publish(version=0, **changes):
    return dict(dict(action="publish", requestId=token_hex(16), expectedVersion=version,
                     note="测试温度校准", entries=[ENTRY]), **changes)


def rollback(current, version):
    return dict(action="rollback", requestId=token_hex(16), expectedVersion=current, version=version, note="恢复版本")


class StationDemoHTTP(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.services = self.enterContext(ExitStack())

    def start(self, service):
        self.services.enter_context(service)
        thread = Thread(target=service.serve_forever, args=(.01,))
        thread.start()
        self.services.callback(thread.join)
        self.services.callback(service.shutdown)

    def pair(self, *, mode="simulation", project=None, support=True, version=0):
        self.services.close()
        secret = token_hex(32)
        config = dict(id="meter", port=1, push=True, mode=mode, intervalMs=200, secret=secret) if mode else None
        self.site = HuinengServer(0, self.root / "station.db", instance_id="park", gateway=config, gateway_only=True)
        if project:
            self.site.project_release = project
        self.origin = f"http://{HOST}:{self.site.server_port}"
        self.start(self.site)
        if mode == "simulation":
            self.gateway = GatewayServer(0, instance_id="meter", customer_id="park", secret=secret,
                                         customer_port=self.site.server_port, interval_ms=200,
                                         point_table_path=self.root / "gateway.db" if support else None)
            self.site.receiver.gateway.port = self.gateway.server_port
            self.start(self.gateway)
            self.wait_frame(version)

    def wait_frame(self, version):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            frame = self.site.monitoring.latest_frame()
            delivered = self.gateway.publisher.last_delivered
            if (frame and frame.get("pointTableVersion", 0) == version and delivered
                    and delivered >= frame["sentAt"] and now_ms() > frame["sentAt"]):
                return frame
            time.sleep(.01)
        self.fail(f"No matching live frame for version {version}")

    def call(self, path=POINT_TABLE, body=None, *, headers=ROLE, expect=200, capture=None, origin=True):
        fields = dict(headers)
        if body is not None:
            if origin:
                fields.setdefault("Origin", self.origin)
            fields.setdefault("Content-Type", "application/json")
            body = encode(body)
        with closing(HTTPConnection(HOST, self.site.server_port, timeout=6)) as client:
            client.request("POST" if body is not None else "GET", path, body=body, headers=fields)
            with client.getresponse() as response:
                data = json.loads(response.read())
                self.assertEqual(response.status, expect, (path, data))
                if capture is not None:
                    capture.update(Cookie=response.getheader("Set-Cookie").split(";")[0],
                                   **{"X-CSRF-Token": data["csrfToken"]})
                return data

    def admin(self):
        headers = {}
        self.call("/api/session/setup", dict(username="chief", name="站长", password=token_hex(16)),
                  headers={}, capture=headers)
        return headers

    def operator(self, admin, grants, scope="all"):
        login = dict(username="operator-" + token_hex(4), password=token_hex(16))
        data = dict(login, groupId="operator", grants=grants, siteScope=scope, name="值班员", denials=[])
        self.call("/api/accounts", data, headers=admin, expect=201)
        headers = {}
        self.call("/api/session/login", login, headers={}, capture=headers)
        self.login_password = token_hex(16)
        self.call("/api/session/password", dict(currentPassword=login["password"], newPassword=self.login_password),
                  headers=headers, capture=headers)
        return headers

    def test_sms_verification_is_bound_to_the_session_and_single_command(self):
        self.pair()
        admin = self.admin()
        user = self.operator(admin, ["devices.control"])
        self.assertEqual(masked_phone("+1234567"), "****4567")
        security = self.site.operation_security
        security.relay = Mock(ready=False)
        password = token_hex(16)

        def update(action, status=200, **extra):
            return self.call(SECURITY, dict(action=action, **extra), headers=user, expect=status)

        update("sync", 403)
        update("password", newPassword=password, currentPassword=self.login_password)
        binding = dict(password=password, phone="13900000000")
        update("bindSend", 409, **binding)
        security.relay.send.assert_not_called()
        security.relay.ready = True
        challenge = update("bindSend", **binding)
        code = security.relay.send.call_args.args[2]["code"]
        self.assertNotIn(code, json.dumps(challenge))
        update("bindSend", 429, **binding)
        proof = dict(code=code, challengeId=challenge["challengeId"])
        self.assertEqual(update("bind", **proof)["phone"], "139****0000")
        update("bind", 403, **proof)
        update("method", password=password, method="sms")
        update("method", 400, password=password, method="password")
        data = dict(requestId=token_hex(16), pointId="out1.s", expected=1, target=0, reason="设备检修")
        def request_code():
            security.sent.clear()
            issued = update("controlSend", **data)
            return dict(challengeId=issued["challengeId"], method="sms",
                        code=security.relay.send.call_args.args[2]["code"])

        def submit(verification, status, **overrides):
            points = self.call(STATION_CONTROL, headers=user)["points"]
            point = next(p for p in points if p["pointId"] == data["pointId"])
            command = dict(data, verification=verification, sampleTime=point["sampleTime"], **overrides)
            return self.call(STATION_CONTROL, command, headers=user, expect=status)

        submit(dict(method="password", password=password), 403)
        proof = request_code()
        submit(proof, 403, reason="不同原因")
        submit(proof, 403)
        proof = request_code()
        security.challenges[proof["challengeId"]]["expires"] = 0
        submit(proof, 403)
        proof = request_code()
        wrong = dict(proof, code="000000" if proof["code"] != "000000" else "111111")
        for _ in range(5):
            submit(wrong, 403)
        submit(proof, 403)
        self.assertEqual(self.call(STATION_CONTROL, headers=user)["records"], [])
        proof = request_code()
        security.challenges[proof["challengeId"]]["session"] = "other-session"
        submit(proof, 403)
        proof = request_code()
        record = submit(proof, 200)["record"]
        self.assertNotIn("verification", record)
        self.assertNotIn(proof["challengeId"], json.dumps(record))
        submit(proof, 403)

    def test_point_table_ack_new_live_frame_rollback_and_idempotence(self):
        self.pair()
        initial = self.call()
        self.assertEqual((initial["gatewayId"], initial["version"], initial["history"]), ("meter", 0, []))
        command = publish()
        first = self.call(body=command)
        self.assertEqual(first["models"], initial["models"])
        self.assertEqual(first["entries"], [ENTRY])
        self.assertEqual(first["history"][0]["actor"], "本站运维")
        self.assertEqual(self.call(body=command), first)
        self.call(body=dict(command, note="不同变更"), expect=409)
        self.call(body=publish(), expect=409)
        self.wait_frame(1)
        live = self.call("/api/telemetry")
        self.assertEqual(live["delivery"]["pointTableVersion"], 1)
        point = next(p for p in live["points"] if p["id"] == ENTRY["pointId"])
        raw = sampled_values(point["time"], "normal")[point["id"]]
        self.assertEqual(point["value"], round(raw * 1.1 - 1, 6))
        reset = rollback(1, 0)
        second = self.call(body=reset)
        self.assertEqual((second["version"], second["entries"]), (2, []))
        self.assertEqual(self.call(body=reset), second)
        frame = self.wait_frame(2)
        self.assertEqual(frame["samples"]["out1.temp"][1], sampled_values(frame["sentAt"], "normal")["out1.temp"])
        restored = self.call(body=rollback(2, 1))
        self.assertEqual(restored["entries"], first["entries"])
        self.assertEqual([h["restoredFrom"] for h in restored["history"]], [1, 0, None])
        self.assertEqual(self.call(body=command), restored)
        self.pair(version=3)
        self.assertEqual(self.call(), restored)

    def test_scope_and_bad_table_requests_are_rejected_without_mutation(self):
        project = dict(projectId="trial", profile="distribution", modules=["devices"], mode="demo",
                       inventory=dict(name="东站", siteId="east", devices=["out1"], excludePoints=["out1.s"]))
        self.pair(project=project)
        first = self.call()
        model, = first["models"]
        self.assertEqual(model["deviceId"], "out1")
        points = {p["pointId"]: p for p in model["points"]}
        self.assertNotIn("out1.s", points)
        self.assertTrue(points["out1.temp"]["editable"])
        self.assertFalse(points["out1.i"]["editable"])
        self.call(STATION_CONTROL, expect=404)
        self.call(POINT_TABLE + "?siteId=outside", expect=404)
        outside = dict(ENTRY, pointId="out2.temp")
        for cmd in (publish(entries=[outside]), publish(entries=[dict(ENTRY, pointId="out1.i")]),
                    publish(entries=[ENTRY, ENTRY]), publish(entries=[dict(ENTRY, scale=True)]),
                    publish(expectedVersion=True), publish(actor="spoof"), publish(note=" ")):
            self.call(body=cmd, expect=400)
        self.assertEqual(self.call(), first)
        # Even an older history revision must not disclose another site's point.
        self.site.receiver.gateway.point_table(dict(publish(entries=[outside]), actor="fixture"))
        self.call(expect=409)
        self.site.receiver.gateway.point_table(dict(rollback(1, 0), actor="fixture"))
        for body in (None, rollback(2, 1), publish(2)):
            result = self.call(body=body, expect=409 if body and body["action"] == "rollback" else 200)
            self.assertNotIn("out2.temp", json.dumps(result))
        self.assertEqual([row["version"] for row in self.call()["history"]], [3, 2])

    def test_unavailable_scenarios_never_expose_demo_tools(self):
        for options in [dict(mode=None), dict(mode="ingest"), dict(project=dict(mode="customer")),
                        dict(project=dict(modules=["alarms"]))]:
            with self.subTest(options=options):
                self.pair(**options)
                for path in (POINT_TABLE, STATION_CONTROL):
                    self.call(path, expect=404)
                    self.call(path, {}, expect=404)
        self.pair(support=False)
        self.call(expect=503)
        self.call(body=publish(), expect=503)

    def test_both_tools_require_local_same_origin_and_operator_before_enrollment(self):
        self.pair()
        for path in (POINT_TABLE, STATION_CONTROL):
            self.call(path, headers={}, expect=403)
            self.call(path, headers={"X-Role": "editor"}, expect=403)
            self.call(path, headers=dict(ROLE, Forwarded="for=example.invalid"), expect=403)
            self.call(path, {}, origin=False, expect=403)
            self.call(path, {}, headers=dict(ROLE, Origin="https://example.invalid"), expect=403)
            self.call(path, {}, headers={**ROLE, "Content-Type": "text/plain"}, expect=400)
            self.call(path, {}, headers={**ROLE, "Sec-Fetch-Site": "cross-site"}, expect=403)
        self.assertEqual(self.call()["history"], [])
        self.assertEqual(self.call(STATION_CONTROL)["records"], [])

    def test_admin_only_table_and_separately_granted_station_switch(self):
        self.pair()
        admin = self.admin()
        for path in (POINT_TABLE, STATION_CONTROL):
            self.call(path, expect=401)
            self.call(path, {}, headers={"Cookie": admin["Cookie"]}, expect=403)
        saved = self.call(body=publish(), headers=admin)
        self.assertEqual(saved["history"][0]["actor"], "chief")
        regular = self.operator(admin, [])
        authorized = self.operator(admin, ["devices.control"])
        initial = self.login_password
        hidden = self.operator(admin, ["devices.control"], scope=[])
        for headers in (regular, authorized, hidden):
            self.call(headers={**ROLE, **headers}, expect=403)
            self.call(body=publish(1), headers=headers, expect=403)
        self.call(STATION_CONTROL, headers=hidden, expect=403)
        self.call(STATION_CONTROL, {}, headers=hidden, expect=403)
        self.assertFalse(self.call(STATION_CONTROL, headers=regular)["canControl"])
        self.call(STATION_CONTROL, {}, headers={**ROLE, **regular}, expect=403)
        self.wait_frame(1)
        controls = self.call(STATION_CONTROL, headers=authorized)
        self.assertTrue(controls["canControl"])
        point = next(p for p in controls["points"] if p["pointId"] == "out1.s")
        command = dict(requestId=token_hex(16), pointId="out1.s", expected=1, target=0,
                       reason="测试分闸", sampleTime=point["sampleTime"])
        self.call(STATION_CONTROL, command, headers=authorized, expect=409)
        password = token_hex(16)
        setup = dict(action="password",currentPassword=initial,newPassword=password)
        self.call(SECURITY, setup, headers=regular,expect=403)
        self.call(SECURITY, dict(setup,currentPassword="incorrect"), headers=authorized,expect=403)
        self.call(SECURITY, dict(setup,newPassword=initial), headers=authorized,expect=400)
        self.assertTrue(self.call(SECURITY,setup,headers=authorized)["passwordSet"])
        self.call(STATION_CONTROL, command, headers=authorized, expect=403)
        self.call(STATION_CONTROL,dict(command,verification=dict(method="password",password=initial)),
                  headers=authorized,expect=403)
        self.assertEqual(self.call(STATION_CONTROL,headers=authorized)["records"],[])
        command["verification"] = dict(method="password",password=password)
        receipt = self.call(STATION_CONTROL, command, headers=authorized)["record"]
        self.assertNotIn("verification", receipt)
        self.assertEqual(receipt["status"], "awaiting", receipt)
        self.assertIsNone(receipt["readAt"])
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            result = self.call(STATION_CONTROL, headers=authorized)["records"][0]
            if result["status"] == "verified":
                break
            time.sleep(.02)
        self.assertEqual((result["status"], result["readValue"]), ("verified", 0))
        self.assertGreater(result["readAt"], receipt["acceptedAt"])
        self.assertEqual(self.call(STATION_CONTROL, command, headers=authorized)["record"], result)
        self.assertEqual(self.call(headers=admin), saved)


if __name__ == "__main__":
    unittest.main()
