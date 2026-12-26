"""Switch audit and live readback using an isolated station and an in-process gateway."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from customer_accounts import CURRENT_SITE_ID, CustomerAccounts
from gateway.client import GatewayUnavailable
from gateway.local_controls import validate_control
from gateway.model import POINT_IDS
from gateway_receiver import GatewayReceiver
from station_control import ACK_MS, READBACK_MS, ControlError, StationControl, control_available


T = 1_800_000_000_000
POINT = "out1.s"
BODY = dict(requestId="a" * 32, pointId=POINT, sampleTime=T, expected=1, target=0, reason="值守演练")
USER = dict(id="local", username="duty", permissions=["devices.view", "devices.control"],
            siteScope=[CURRENT_SITE_ID], enabled=True, mustChangePassword=False)


class TestStore:
    point_ids = frozenset(POINT_IDS)

    def __init__(self, path):
        self.path = path

    @contextmanager
    def write(self):
        with closing(sqlite3.connect(self.path, timeout=.5)) as db, db:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE")
            yield db


class StationControlTests(unittest.TestCase):
    def setUp(self):
        self.clock = T
        for module in ("station_control", "received_samples"):
            self.enterContext(patch(module + ".now_ms", new=lambda: self.clock))
        root = Path(self.enterContext(TemporaryDirectory()))
        self.docs = TestStore(root / "site.db")
        CustomerAccounts(self.docs)
        self.gateway = SimpleNamespace(customer_id="park", gateway_id="meter", mode="simulation",
                                       control=Mock(side_effect=self.accept))
        receiver = GatewayReceiver(self.docs, self.gateway, 2000)
        self.site = SimpleNamespace(store=self.docs, receiver=receiver, monitoring=receiver.monitoring,
                                    instance_id="park", legacy_inventory=False, project_release=dict(mode="demo"))
        self.controls = StationControl(self.site)
        self.frame(0, 1)
        self.clock += 100

    def frame(self, elapsed, value, *, scenario="normal", sample=None, received=None):
        at = T + elapsed
        self.clock = received or at
        samples = {} if value is None else {POINT: [sample or at, value]}
        self.assertTrue(self.site.monitoring.accept(dict(customerId="park", gatewayId="meter", mode="simulation",
                                                         sentAt=at, scenario=scenario, samples=samples)))

    def accept(self, command):
        validate_control(command)
        return dict(requestId=command["requestId"], accepted=True, acceptedAt=self.clock, reason="")

    def submit(self, data=BODY, user=None, allowed=True):
        return self.controls.submit(data, user, can_control=allowed)["record"]

    def read(self):
        return self.controls.snapshot(None, can_control=True)

    def audit(self):
        with self.site.monitoring.read() as db:
            return db.execute("SELECT action,result FROM customer_audit_event ORDER BY id").fetchall()

    def test_ack_is_not_readback_and_restart_deduplicates_exact_command(self):
        record = self.submit()
        self.assertEqual((record["status"], record["acceptedAt"], record["readAt"], record["readValue"]),
                         ("awaiting", self.clock, None, None))
        self.assertNotIn("reason", self.gateway.control.call_args.args[0])
        self.assertEqual(self.read()["points"][0]["value"], 1)
        self.assertTrue(self.read()["points"][0]["blocked"])
        self.controls = StationControl(self.site)
        self.assertEqual(self.submit(), record)
        self.frame(100, 0)  # Not later than the signed acceptance.
        self.assertEqual(self.controls.process(), 0)
        self.frame(2000, 0)
        self.assertEqual(self.controls.process(), 1)
        verified = self.submit()
        self.assertEqual((verified["status"], verified["readAt"], verified["readValue"]), ("verified", T + 2000, 0))
        self.assertIsNone(self.read()["points"][0]["blocked"])
        self.assertEqual(self.controls.process(), 0)
        self.assertEqual(self.gateway.control.call_count, 1)
        self.assertEqual(self.audit(), [("switch.sending", "success"), ("switch.awaiting", "success"),
                                        ("switch.verified", "success")])
        self.clock += 100
        close = dict(BODY, requestId="b"*32, expected=0, target=1, sampleTime=T+2000)
        self.assertEqual(self.submit(close)["status"], "awaiting")
        self.frame(4000, 0)
        self.assertEqual(self.read()["records"][0]["status"], "mismatch")
        self.assertEqual(self.audit()[-1], ("switch.mismatch", "failure"))

    def test_gateway_transaction_is_unlocked_and_concurrent_retries_never_resend(self):
        entered, release = Event(), Event()

        def wait_for_gateway(command):
            accepted = self.accept(command)
            entered.set()
            self.assertTrue(release.wait(3))
            return accepted

        self.gateway.control.side_effect = wait_for_gateway
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.submit)
            try:
                self.assertTrue(entered.wait(2))
                self.assertEqual(self.submit()["status"], "sending")
                with self.assertRaisesRegex(ControlError, "编号"):
                    self.submit(dict(BODY, reason="另一次"))
                with self.assertRaisesRegex(ControlError, "编号"):
                    self.submit(BODY, USER)
                with self.assertRaisesRegex(ControlError, "等待"):
                    self.submit(dict(BODY, requestId="b"*32))
                self.frame(2000, 0)
            finally:
                release.set()
            self.assertEqual(future.result()["status"], "awaiting")
        self.assertEqual(self.submit()["status"], "verified")
        self.assertEqual(self.gateway.control.call_count, 1)

    def test_explicit_rejection_lost_response_and_missing_feedback(self):
        self.gateway.control.side_effect = lambda cmd: dict(requestId=cmd["requestId"], accepted=False,
                                                             acceptedAt=None, reason="网关拒绝")
        self.assertEqual(self.submit()["status"], "rejected")
        self.gateway.control.side_effect = GatewayUnavailable
        command = dict(BODY, requestId="b"*32)
        lost = self.submit(command)
        self.assertEqual(lost["status"], "timeout")
        self.assertIsNone(lost["acceptedAt"])
        self.frame(2000, 0)
        self.assertTrue(self.read()["points"][0]["blocked"])
        self.assertEqual(self.submit(command), lost)
        self.frame(ACK_MS + 200, 0)
        self.assertIsNone(self.read()["points"][0]["blocked"])
        self.gateway.control.side_effect = self.accept
        at = self.clock
        self.clock += 10
        request = dict(BODY, requestId="c"*32, sampleTime=at, expected=0, target=1)
        accepted = self.submit(request)
        self.assertEqual(accepted["deadline"], self.clock + READBACK_MS)
        self.frame(ACK_MS + 1200, None, scenario="offline")
        self.assertEqual(self.controls.process(), 0)
        self.frame(ACK_MS + READBACK_MS + 500, 1)
        result = self.submit(request)
        self.assertEqual(result["status"], "timeout")
        self.assertIsNotNone(result["acceptedAt"])
        self.assertIsNone(result["readValue"])
        self.assertEqual(self.gateway.control.call_count, 3)

    def test_power_loss_after_commit_does_not_dispatch_again(self):
        self.gateway.control.side_effect = RuntimeError("interrupted")
        with self.assertRaises(RuntimeError):
            self.submit()
        self.controls = StationControl(self.site)
        self.clock += ACK_MS
        self.assertEqual(self.submit()["status"], "timeout")
        self.assertEqual(self.gateway.control.call_count, 1)

    def test_scope_permissions_and_demo_binding(self):
        self.assertTrue(control_available(self.site))
        for obj, key, value in [(self.gateway, "customer_id", "other"), (self.gateway, "mode", "ingest"),
                                (self.site, "project_release", dict(mode="customer")),
                                (self.site, "legacy_inventory", True), (self.site, "receiver", None),
                                (self.site.monitoring, "review_scope", {"in1.s"})]:
            with patch.object(obj, key, value), self.assertRaises(ControlError) as caught:
                self.submit()
            self.assertEqual(caught.exception.status, 404)
        for user in (dict(USER, sso=True), dict(USER, siteScope=[]), dict(USER, enabled=False),
                     dict(USER, mustChangePassword=True), dict(USER, permissions=["devices.view"])):
            with self.assertRaises(ControlError) as caught:
                self.submit(user=user)
            self.assertEqual(caught.exception.status, 403)
        self.assertFalse(self.controls.snapshot(USER, can_control=False)["canControl"])
        with self.assertRaises(ControlError):
            self.submit(allowed=False)
        self.site.monitoring.review_scope = {POINT}
        self.assertEqual([item["pointId"] for item in self.read()["points"]], [POINT])
        self.assertEqual(self.submit(user=USER)["actor"], USER["username"])
        self.site.monitoring.review_scope = {"out2.s"}
        self.assertEqual(self.read()["records"], [])
        self.assertEqual(self.gateway.control.call_count, 1)

    def test_invalid_commands_stale_values_and_changed_positions_never_reach_gateway(self):
        for changes in (dict(requestId="outside"), dict(expected=True), dict(target=0.0), dict(target=1),
                        dict(sampleTime=False), dict(pointId="in1.s"), dict(pointId="out1.p"), dict(secret="x"),
                        dict(reason=" "), dict(reason="长"*121), dict(reason="坏\n值")):
            with self.assertRaises(ControlError):
                self.submit(dict(BODY, **changes))
        self.frame(1000, 0)
        with self.assertRaisesRegex(ControlError, "变化"):
            self.submit()
        self.frame(2000, 1)
        with self.assertRaisesRegex(ControlError, "变化"):
            self.submit()
        self.frame(3000, 1, scenario="overload")
        with self.assertRaisesRegex(ControlError, "场景"):
            self.submit(dict(BODY, requestId="b"*32))
        self.frame(12000, 1)
        with self.assertRaisesRegex(ControlError, "过期"):
            self.submit(dict(BODY, requestId="c"*32))
        self.clock += 8000
        self.assertIsNone(self.read()["points"][0]["value"])
        self.assertIsNone(self.read()["points"][0]["sampleTime"])
        self.gateway.control.assert_not_called()


if __name__ == "__main__":
    unittest.main()
