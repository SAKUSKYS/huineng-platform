"""Upgrade checks against real signed ingest and a disposable two-channel station."""
from contextlib import redirect_stdout
from email.message import Message
from io import BytesIO, StringIO
from pathlib import Path
from secrets import token_urlsafe
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from gateway.catalog import queue_route
from gateway.protocol import SIGNATURE, encode, now_ms, signature
from gateway_receiver import ReceiverError, STALE_MS
from multi_gateway import MultiGatewayReceiver
from scripts import upgrade_project as upgrade
from server import DocumentStore
from tests.test_multi_gateway import configuration


class FieldChecks(TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        code = Path(__file__).resolve().parents[1]
        self.clock = now_ms()
        for module in ("gateway_receiver", "received_samples"):
            self.enterContext(patch(module + ".now_ms", side_effect=lambda: self.clock))
        self.timer = self.enterContext(patch.object(upgrade, "time"))
        self.timer.time_ns.side_effect = lambda: self.clock * 1_000_000
        self.timer.monotonic.return_value = 0
        self.enterContext(patch.object(upgrade.manager, "probe", side_effect=AssertionError("no remote probe")))
        self.enterContext(patch.object(upgrade.manager, "records", side_effect=AssertionError("no worker lookup")))
        self.enterContext(patch("gateway.client.GatewayClient.edge_link", side_effect=AssertionError("no callback")))
        self.site = SimpleNamespace(id="park", tenant_id="org")
        plan = self.plan = object.__new__(upgrade.manager.Deployment)
        plan.runtime = root
        plan.gateway_groups = {}
        plan.databases = {"park": root / "station.db"}
        plan.field_channels = {"park": [dict(id=name, port=18885) for name in ("east", "west")]}
        rows = [row["bindings"][0] for row in configuration()["channels"]]
        self.inv = dict(siteId="park", name="园区", devices=["pv1", "pv2"], bindings=rows, excludePoints=[])
        plan.release_for = lambda site: SimpleNamespace(runtime=code, manifest=dict(
            profile="solar", mode="customer", inventory=self.inv))
        (root / "channels").mkdir()
        for name in ("east", "west"):
            plan.key_path("field." + name, self.site).write_text(token_urlsafe(32), encoding="ascii")
        config = plan.field_options(self.site, plan.channel_bindings(self.site), existing_only=True)
        self.options = {item["id"]: item for item in config["channels"]}
        self.store = DocumentStore(plan.databases["park"], code / "seed.json")
        self.receiver = MultiGatewayReceiver(self.store, "park", config)
        self.addCleanup(self.receiver.close)

    def send(self, name, *, empty=False, replay=False, invalid=False, sent=None):
        opts = self.options[name]
        at = self.clock if sent is None else sent
        meta = dict(gatewayId=name, customerId="park", mode="ingest")
        point = opts["devices"][0] + ".p"
        frame = dict(meta, sentAt=at, scenario=None, bindingDigest=queue_route(opts["bindings"]),
                     samples={} if empty else {point: [at, 0]})
        payload = encode(dict(meta, sentAt=self.clock, frames=[frame]) if replay else frame)
        headers = Message()
        headers["Host"] = "127.0.0.1:18731"
        headers["Content-Type"] = "application/json"
        headers["Content-Length"] = str(len(payload))
        headers[SIGNATURE] = signature((token_urlsafe(32) if invalid else opts["secret"]).encode(), payload)
        handler = SimpleNamespace(headers=headers, rfile=BytesIO(payload), connection=Mock(),
                                  client_address=("127.0.0.1", 0), server=SimpleNamespace(server_port=18731))
        return (self.receiver.receive_backfill if replay else self.receiver.receive)(handler)

    def verify(self, *, fresh=False, before=None, wait=0):
        return upgrade.confirm_gateways(self.plan, self.site, fresh=fresh, before=before, wait=wait)

    def both(self):
        self.send("east")
        self.send("west")

    def test_wait_for_new_signed_live_frames_per_channel_and_no_queue_claims(self):
        self.both()
        before = self.verify()
        self.assertEqual(before, self.verify(before=before))
        with self.assertRaisesRegex(ValueError, "east .*west .*新实时帧"):
            self.verify(before=before, fresh=True)
        pending = iter(["east", "west"])

        def upload(_):
            self.clock += 1000
            self.send(next(pending))

        self.timer.sleep.side_effect = upload
        with patch.object(upgrade, "confirm_running"), redirect_stdout(StringIO()) as output:
            upgrade.confirm_delivery(self.plan, self.site, before=before)
        self.assertEqual(self.timer.sleep.call_count, 2)
        self.assertEqual(output.getvalue().count("现场新实时帧"), 2)
        self.assertEqual(output.getvalue().count("现场队列需单独核验"), 2)
        self.assertNotIn("待补传 0", output.getvalue())
        self.assertNotIn("无本机托管网关", output.getvalue())

    def test_missing_invalid_signature_backfill_empty_and_expired_do_not_pass(self):
        self.send("east")
        with self.assertRaises(ReceiverError):
            self.send("west", invalid=True)
        with self.assertRaisesRegex(ValueError, "west 尚未收到"):
            self.verify()
        self.send("west", empty=True)
        self.send("west", sent=self.clock - 60_000, replay=True)
        with self.assertRaisesRegex(ValueError, "west "):
            self.verify()
        self.clock += 1
        self.send("west")
        self.assertEqual(set(self.verify()), {"east", "west"})
        self.clock += STALE_MS
        self.send("east")
        with self.assertRaisesRegex(ValueError, "west .*有效期"):
            self.verify()

    def test_old_route_station_or_frame_cannot_confirm_a_new_binding(self):
        self.both()
        before = self.verify()
        self.inv["bindings"][1]["address"] = "2"
        with self.assertRaisesRegex(ValueError, "绑定发生变化"):
            self.verify(before=before)
        with self.assertRaisesRegex(ValueError, "west .*库内设备绑定"):
            self.verify()
        with self.store.write() as db:
            db.execute("UPDATE received_channel SET route=? WHERE stream IN "
                       "(SELECT id FROM received_stream WHERE gateway='west')",
                       (queue_route(self.inv["bindings"][1:]),))
        with self.assertRaisesRegex(ValueError, "west 实时帧与当前"):
            self.verify()
        with self.store.write() as db:
            db.execute("UPDATE received_channel SET customer='elsewhere'")
        with self.assertRaisesRegex(ValueError, "east .*库内设备绑定"):
            self.verify()

    def test_forged_clock_digest_or_out_of_scope_measurements(self):
        self.both()
        with self.store.write() as db:
            db.execute("UPDATE received_stream SET received_at=? WHERE gateway='west'", (self.clock+1,))
        with self.assertRaisesRegex(ValueError, "west .*有效期"):
            self.verify()
        self.clock += 5
        self.send("west")
        self.inv["excludePoints"] = ["pv2.p"]
        with self.assertRaisesRegex(ValueError, "west .*实时测点"):
            self.verify()
        self.inv["excludePoints"] = []
        with self.store.write() as db:
            db.execute("UPDATE received_delivery SET digest=zeroblob(32)")
        with self.assertRaisesRegex(ValueError, "east .*摘要"):
            self.verify()

    def test_missing_pairing_or_db_is_not_recreated(self):
        self.both()
        nonexistent = self.plan.runtime / "unused.db"
        self.plan.databases["park"] = nonexistent
        with self.assertRaisesRegex(ValueError, "本站业务库"):
            self.verify()
        self.assertFalse(nonexistent.exists())
        key = self.plan.key_path("field.west", self.site)
        key.unlink()
        with self.assertRaisesRegex(ValueError, "已配对"):
            self.verify()
        self.assertFalse(key.exists())
