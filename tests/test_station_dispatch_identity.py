"""Only a disposable station and local aggregate decisions. No delivery provider is used."""
from contextlib import closing
from secrets import token_hex
import sqlite3
import unittest
from unittest.mock import patch

from customer_identity import CustomerIdentity, MODULES
from server import HuinengServer
import station_dispatch
from tests import test_station_dispatch as fixtures


class StationAuthorizationTests(unittest.TestCase):
    def setUp(self):
        self.fx = fixtures.StationDispatchTests()
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()
        self.fx.policy()
        self.fx.subscribe("primary", "sms")
        self.fx.subscribe("operator", "email")
        self.fx.subscribe("outside", "sms", scope=[])
        self.fx.subscribe("denied", "email", deny=["alarms.view"])
        with self.fx.docs.write() as db:
            db.execute("UPDATE customer_account SET administrator=1,group_id='customer-admin' WHERE id='primary'")
        self.now = 1_800_000_000
        self.enterContext(patch("customer_identity.time", side_effect=lambda: self.now))
        self.control = dict(tenantId="tenant", port=1, secret=token_hex(32))
        self.grant = dict(instanceId="park", tenantId="tenant", version=1, managed=True,
                          enabled=True, expiresAt=self.now + 60, modules=["monitor", "alarms", "notifications"])
        self.offline = False
        self.calls = []
        self.enterContext(patch("customer_identity.local_response", side_effect=AssertionError("unexpected request")))
        self.bind(self.control)

    def bind(self, control):
        identity = self.identity = CustomerIdentity(self.fx.docs, "park", control)
        self.enterContext(patch.object(identity, "post", side_effect=self.post))
        self.fx.worker = station_dispatch.StationDispatch(self.fx.docs, self.fx.samples, identity=identity)

    def post(self, action, **extra):
        self.calls.append(action)
        # Both an authorization refresh and its acknowledgement must occur
        # outside the station's write transaction, without blocking ingest.
        with closing(sqlite3.connect(self.fx.docs.path, timeout=0)) as db:
            db.execute("BEGIN IMMEDIATE")
        if self.offline:
            raise OSError("fixture transport unavailable")
        self.assertIn(action, ("policy", "ack"))
        return dict(self.grant) if action == "policy" else {"ok": True}

    def decide(self, expected, kind="trigger"):
        result = self.fx.process(self.fx.event(kind))
        self.assertEqual(result["reason"], "providerUnavailable" if expected else "noEligibleAccount")
        self.assertEqual((result["accounts"], result["assigned"]), (expected, expected))
        self.assertEqual(result["channels"], dict(email=expected // 2, sms=expected // 2, wecom=0, dingtalk=0))
        return result

    def test_pending_events_use_latest_modules_including_administrator(self):
        self.assertEqual(self.fx.worker.process(), 0)
        self.assertFalse(self.calls)
        self.decide(2)
        self.assertEqual(self.calls, ["policy", "ack"])
        for missing in ("alarms", "notifications"):
            event = self.fx.event()
            self.grant.update(version=self.grant["version"] + 1, modules=sorted(MODULES - {missing}))
            with self.subTest(missing=missing):
                self.assertEqual(self.fx.process(event)["reason"], "noEligibleAccount")
                self.decide(0, "recovery")
        self.grant.update(version=4, modules=sorted(MODULES), enabled=False)
        self.decide(0)
        self.grant.update(version=5, enabled=True)
        self.decide(2)

    def test_bound_cache_survives_restart_and_expires_offline(self):
        self.decide(2)
        self.offline = True
        self.bind(self.control)
        self.decide(2, "recovery")
        self.now = self.grant["expiresAt"]
        self.decide(0)
        self.bind(None)
        self.decide(0)

    def test_offline_never_defaults_to_a_missing_or_unmanaged_grant(self):
        self.offline = True
        self.decide(0)
        self.grant.update(managed=False, expiresAt=None, modules=sorted(MODULES))
        self.offline = False
        self.decide(2)
        self.offline = True
        self.decide(0)

    def test_expiry_and_revocation_while_preparing_leave_cursor_pending(self):
        for reason in ("expiration", "revocation"):
            with self.subTest(reason=reason):
                self.grant.update(version=self.grant["version"] + 1, expiresAt=self.now + 2, enabled=True)
                event = self.fx.event()
                preview = station_dispatch._preview

                def change(*args):
                    if reason == "expiration":
                        self.now += 2
                    else:
                        self.grant.update(version=self.grant["version"] + 1, enabled=False)
                        self.identity.resolve(None)
                    return preview(*args)

                with patch.object(station_dispatch, "_preview", side_effect=change):
                    self.assertEqual(self.fx.worker.process(), 0)
                self.assertEqual(self.fx.worker.attach([event])[0]["dispatch"]["status"], "pending")
                self.assertEqual(self.fx.process(event)["reason"], "noEligibleAccount")

    def test_station_wires_the_resolver_and_local_mode_remains_independent(self):
        self.bind(None)
        self.decide(2)
        self.assertFalse(self.calls)
        self.grant.update(enabled=False)
        gateway = dict(id="meter", port=1, mode="ingest", secret=token_hex(32), push=True, intervalMs=2000)
        with patch.object(CustomerIdentity, "start"), patch.object(CustomerIdentity, "post", side_effect=self.post):
            with HuinengServer(0, self.fx.docs.path, instance_id="park", gateway=gateway, control=self.control) as site:
                self.fx.worker = site.station_dispatch
                self.assertIs(self.fx.worker.identity, site.identity)
                self.decide(0)
