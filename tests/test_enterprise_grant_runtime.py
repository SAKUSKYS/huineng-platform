"""Runtime delegation tests use temporary manifests and loopback only."""
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import time
import unittest
from unittest.mock import Mock, patch

import platform_stack as stack
from gateway.client import signed_post
from notification_preferences import PreferenceError
from project_release import write
from server import HuinengServer, STATION_POLICY, STATION_SUMMARY
from supervision.config import configuration
from tests.test_fleet_deployment import hub_project, isolated_plan, solar_project


SETTINGS = dict(channels=dict(sms=False, email=False, wecom=False, dingtalk=False),
                levels=[1, 2], includeRecovery=True)


class RuntimeGrants(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.path = self.root / "plan.json"
        self.spec = isolated_plan()
        self.item = next(row for row in self.spec["services"] if row["id"] == "test-solar")
        for row in self.spec["services"]:
            if row["role"] == "customer":
                row["db"] = str(self.root / row["id"] / "business.db")
        self.initial = self.item["enterpriseAccess"].copy()
        self.hub = SimpleNamespace(manifest=hub_project())
        self.save()
        self.start()

    def save(self, **changes):
        self.item["enterpriseAccess"] = self.initial | changes
        write(self.path, self.spec)

    def start(self):
        self.plan = stack.Deployment(self.path)
        self.parent = self.plan.selected("test-hub")[0]
        self.child = self.plan.selected("test-solar")[0]

    def child_server(self):
        self.plan._releases[self.child.id] = SimpleNamespace(
            runtime=stack.ROOT, manifest=dict(solar_project(), release="0.0.101"))
        self.plan.frontends[self.child.id] = self.root / "web"
        with patch.object(stack, "release_server", return_value=HuinengServer), \
                patch("project_release.previous_web_assets", return_value=[]):
            return self.enterContext(self.plan.service(replace(self.child, port=0), dedicated=True))

    def callbacks(self, exchange=None):
        def reply(port, path, *args, **kwargs):
            if path == STATION_SUMMARY:
                return dict(status="online", source="simulation", trend=[5] * 672, release="0.0.1",
                            updatedAt=1, powerKw=5, soc=None, totalDevices=2, onlineDevices=2,
                            today={}, yesterday={}, alarms=[])
            return dict(status="online", message="ok", revision=7, updatedBy="station",
                        updatedAt=2, settings=SETTINGS)
        exchange = self.enterContext(patch("gateway.client.signed_post", side_effect=exchange or reply))
        return (stack.enterprise_operations(self.plan, self.parent, self.hub),
                stack.enterprise_notifications(self.plan, self.parent, self.hub), exchange)

    def test_legacy_grant_and_strict_fields(self):
        configuration(config=self.spec)
        for invalid in (dict(enabled=1), dict(enabled="false"), dict(expiresAt=0),
                        dict(expiresAt=True), dict(expiresAt=2_000_000_000_000),
                        dict(expiresAt="2030"), dict(expiresAt=10.1), dict(unknown=True)):
            self.save(**invalid)
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                configuration(config=self.spec)
        self.save(enabled=False, expiresAt=None)
        self.start()
        read, dispatch, calls = self.callbacks()
        self.assertEqual(read()["sites"], [])
        self.assertEqual(dispatch(None, None), [])
        child = self.child_server()
        self.assertIsNone(child.summary_key)
        self.assertIsNone(child.notification_key)
        calls.assert_not_called()

    def test_expiry_exact_boundary_cannot_be_extended_by_restoring_the_file(self):
        read, dispatch, calls = self.callbacks()
        cutoff = 2_000_000_000
        self.save(expiresAt=cutoff)
        with patch("time.time_ns", return_value=cutoff * 10**9 - 1) as clock:
            self.assertEqual(read()["sites"][0]["powerKw"], 5)
            self.assertEqual(dispatch(None, None)[0]["revision"], 7)
            self.save()
            clock.return_value += 1
            self.assertEqual(read()["sites"], [])
            self.assertEqual(dispatch(None, None), [])
            clock.return_value -= 10**9
            self.assertEqual(read()["sites"], [])
            with self.assertRaises(PreferenceError):
                dispatch({self.child.id: 7}, SETTINGS)
            self.assertEqual(calls.call_count, 2)

    def test_independent_revocation_and_no_live_expansion(self):
        read, dispatch, calls = self.callbacks()
        self.save(scopes=["notifications"])
        self.assertEqual(dispatch(None, None)[0]["revision"], 7)
        self.save()
        self.assertEqual(read()["sites"], [])
        self.save(scopes=["summary"])
        with self.assertRaises(PreferenceError):
            dispatch({self.child.id: 7}, SETTINGS)
        self.assertFalse(read()["sites"])
        self.assertEqual(calls.call_count, 1)
        self.start()
        read, dispatch, calls = self.callbacks()
        self.assertEqual(len(read()["sites"]), 1)
        self.save()
        self.assertFalse(dispatch(None, None))
        self.assertEqual(calls.call_count, 1)

    def test_removed_explicit_grant_never_reverts_to_preset_local_pairing(self):
        # Even a preset room can be explicitly delegated to a different hub.
        for item in self.spec["services"]:
            if item["role"] == "customer":
                item["tenantId"] = "HN-ROOM"
            if item.get("customerId") == "test-solar":
                item["customerId"] = "room"
        self.item.update(id="room", projectId="power-room")
        self.spec["services"].append(dict(role="customer", id="customer", name="综合站", port=31013,
                                           projectId="enterprise-demo", tenantId="LOCAL-PARK",
                                           tenantName="园区", db=str(self.root / "enterprise" / "hub.db")))
        self.save()
        plan = stack.Deployment(self.path)
        room = plan.selected("room")[0]
        plan.grants.clear()
        self.assertFalse(stack._local_demo_station(plan, room, dict(projectId="power-room", profile="distribution")))
        self.assertFalse(stack._station_allowed(plan, room, "summary"))
        plan.grants["room"] = self.initial
        self.assertFalse(stack._station_allowed(plan, room, "notifications"))

    def test_disabled_missing_rebound_and_unreadable_are_fail_closed(self):
        for case in ("disabled", "removed", "rebound", "missing", "invalid"):
            with self.subTest(case=case):
                original_port = self.item["port"]
                self.save()
                self.start()
                read, dispatch, calls = self.callbacks()
                if case == "disabled":
                    self.save(enabled=False)
                elif case == "removed":
                    self.item.pop("enterpriseAccess")
                    write(self.path, self.spec)
                elif case == "rebound":
                    self.item["port"] += 1
                    self.save()
                elif case == "missing":
                    self.path.unlink()
                else:
                    self.path.write_text("{", encoding="utf8")
                self.assertEqual(read()["sites"], [])
                self.item["port"] = original_port
                self.save()
                self.assertEqual(read()["sites"], [])
                self.assertEqual(dispatch(None, None), [])
                with self.assertRaises(PreferenceError):
                    dispatch({self.child.id: 0}, SETTINGS)
                calls.assert_not_called()

    def test_inflight_reads_and_write_responses_redact_revoked_data(self):
        def revoke(port, path, *args, **kwargs):
            self.save(enabled=False)
            if path == STATION_SUMMARY:
                return dict(status="online", source="simulation", trend=[4] * 672, release="0.0.2",
                            updatedAt=1, powerKw=8, soc=None, totalDevices=2, onlineDevices=2,
                            today={}, yesterday={}, alarms=[])
            return dict(status="saved" if args[1]["action"] == "save" else "online", message="ok",
                        revision=1, settings=SETTINGS, updatedAt=7, updatedBy="enterprise")

        for case in ("summary", "read", "save"):
            self.save()
            self.start()
            read, dispatch, calls = self.callbacks(revoke)
            if case == "summary":
                self.assertEqual(read()["sites"], [])
            elif case == "read":
                self.assertEqual(dispatch(None, None), [])
            else:
                row, = dispatch({self.child.id: 0}, SETTINGS)
                self.assertEqual(row["status"], "protected")
                self.assertIsNone(row["settings"])
                self.assertIsNone(row["revision"])
            calls.assert_called_once()

    def test_old_release_child_checks_both_sides_of_summary_cache(self):
        def revoke(*args):
            self.save(scopes=["notifications"])
            return {"status": "online", "powerKw": 42}

        original = Mock(side_effect=revoke)
        legacy = SimpleNamespace(station_request=original)
        self.assertTrue(stack._guard_station(legacy, self.plan, self.child))
        self.assertEqual(legacy.station_request(STATION_SUMMARY, {}), {"status": "protected"})
        self.save()
        self.assertEqual(legacy.station_request(STATION_SUMMARY, {}), {"status": "protected"})
        original.assert_called_once()
        self.assertEqual(legacy.station_request(STATION_POLICY, {})["status"], "online")

    def test_signed_calls_with_existing_keys_cannot_read_cached_data_after_revocation(self):
        child = self.child_server()
        thread = Thread(target=child.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(child.shutdown)
        at = time.time_ns() // 1_000_000
        child.summary_cache = (at // 10_000, dict(today={}, yesterday={}, trend=[42] * 672))
        payload = dict(self.hub.manifest["subprojects"][0], gateway=child.receiver.gateway.gateway_id,
                       timestamp=at, action="read")

        def read(path, key):
            return signed_post(child.server_port, path, key, dict(payload, nonce=stack.uuid4().hex), timeout=2)

        self.assertEqual(read(STATION_SUMMARY, child.summary_key)["trend"][0], 42)
        self.save(scopes=["notifications"])
        self.assertEqual(read(STATION_SUMMARY, child.summary_key), {"status": "protected"})
        self.assertEqual(read(STATION_POLICY, child.notification_key)["revision"], 0)
        self.save(enabled=False)
        self.assertEqual(read(STATION_POLICY, child.notification_key), {"status": "protected"})

    def test_revoke_while_waiting_for_writer_leaves_station_policy_untouched(self):
        child = self.child_server()
        self.assertTrue(child.notification_key)
        prefs = child.notification_preferences
        write_db = prefs.documents.write

        @contextmanager
        def delayed_write():
            with write_db() as db:
                self.save(scopes=["summary"])
                yield db

        payload = dict(self.hub.manifest["subprojects"][0], gateway=child.receiver.gateway.gateway_id,
                       timestamp=time.time_ns() // 1_000_000, action="save",
                       change=dict(settings=SETTINGS, revision=0))
        with patch.object(prefs.documents, "write", delayed_write):
            result = child.station_request(STATION_POLICY, payload)
        self.assertEqual(result["status"], "protected")
        self.assertEqual(prefs.station(self.child.id, "站点")["revision"], 0)
        self.assertEqual(child.station_request(STATION_POLICY, payload), {"status": "protected"})
        self.assertEqual(prefs.station(self.child.id, "站点", change=payload["change"])["status"], "saved")
