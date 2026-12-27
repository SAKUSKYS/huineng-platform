"""Deterministic live frames and isolated station databases, no device or listener."""
from email.message import Message
from io import BytesIO
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from gateway.model import DEVICE_NAMES, POINT_IDS
from gateway.protocol import FRESH_MS, SIGNATURE, decode, encode, signature
from gateway_receiver import GatewayReceiver
from inspections import InspectionStore
from operations import OperationsStore
from received_samples import ReceivedSamples
from server import DocumentStore, ROOT
from station_rules import change_rule, read_rules, RuleError, RULE_LIMIT

T = 1_800_000_000_000
POINT = "out1.i"
SCOPE = frozenset({POINT, "in1.p"})


def rule(**updates):
    return dict(dict(id=None, version=0, name="分支电流偏高", enabled=True, pointId=POINT,
                     operator="gt", threshold=100, recovery=95, holdSeconds=0, level=2), **updates)


def frame(ms, value, at=None, *, point=POINT, mode="ingest"):
    samples = {} if value is None else {point: [T + (ms if at is None else at), value]}
    return dict(gatewayId="meter", customerId="park", mode=mode, sentAt=T + ms, samples=samples,
                scenario=None if mode == "ingest" else "normal")


class StationRulesTests(unittest.TestCase):
    def test_derived_condition_scoped_live_only_and_version_locked(self):
        import calculated_points as cp
        def save_formula(db, **opts):
            command = dict(action="save", name="折算功率", id=None, version=0, formula="[in1.p]*2")
            command.update(opts)
            return cp.request(db,[self.store],SCOPE,T,manage=True,history=True,actor="运维",body=command)
        with self.docs.write() as db:
            item = save_formula(db)["items"][0]
            key = item["id"]+"@1"
            self.assertFalse(cp.rule_inputs(db,self.store,{POINT}))
            self.assertIn(key,cp.rule_inputs(db,self.store,SCOPE))
        scope = SCOPE | {key}
        with self.assertRaises(RuleError):
            self.change(dict(action="save",rule=rule(pointId=key)),allowed=scope)
        cond = dict(pointId=key,operator="gt",threshold=20,recovery=18)
        body = dict(action="save",rule=rule(logic="all",conditions=[cond]))
        with self.assertRaises(RuleError):
            self.change(body)
        self.change(body,allowed=scope)
        with self.docs.write() as db:
            with self.assertRaises(cp.CalculationError) as conflict:
                save_formula(db,id=item["id"],version=1)
            self.assertEqual(conflict.exception.status,409)
        def feed(ms, value):
            f = frame(ms,110)
            if value is not None:
                f["samples"]["in1.p"] = [T+ms,value]
            self.store.accept(f)
            return self.read(ms,scope)["rules"][0]
        self.assertIsNone(feed(1000,None)["alarmId"])
        self.assertIsNone(feed(2000,8)["alarmId"])
        opened = feed(3000,12)
        self.assertIsNotNone(opened["alarmId"])
        self.assertEqual(opened["readings"][key][1],24)
        self.assertFalse(self.read(3000)["rules"])
        self.assertEqual(feed(4000,None)["alarmId"],opened["alarmId"])
        self.assertIsNone(feed(5000,8)["alarmId"])

    def setUp(self):
        directory = Path(self.enterContext(TemporaryDirectory()))
        self.docs = DocumentStore(directory / "station.db", ROOT / "seed.json", point_ids=POINT_IDS)
        self.store = ReceivedSamples(self.docs, "meter", "ingest")

    def change(self, body, ms=0, allowed=SCOPE):
        with self.docs.write() as db:
            return change_rule(db, self.store.stream, allowed, body, T + ms, "值班员")

    def save(self, ms=0, **updates):
        return self.change(dict(action="save", rule=rule(**updates)), ms)["rules"][0]

    def read(self, ms, allowed=SCOPE):
        with self.store.read() as db:
            return read_rules(db, self.store.stream, allowed, T + ms)

    def sample(self, ms, value, at=None, **kwargs):
        self.assertTrue(self.store.accept(frame(ms, value, at, **kwargs)))
        return self.read(ms)["rules"][0]

    def pair(self, ms, current, power, *, current_at=None, power_at=None):
        item = frame(ms, current, current_at)
        if power is not None:
            item["samples"]["in1.p"] = [T + (ms if power_at is None else power_at), power]
        self.assertTrue(self.store.accept(item))
        return self.read(ms)["rules"][0]

    def test_group_all_hold_waits_for_both_clocks_and_survives_missing_and_restart(self):
        extra = dict(pointId="in1.p", operator="lt", threshold=80, recovery=85)
        self.save(logic="all", conditions=[extra], holdSeconds=4)
        self.assertEqual(self.pair(0, 110, 90)["state"], "normal")
        self.assertEqual(self.pair(1000, 110, 74)["state"], "pending")
        self.assertEqual(self.pair(2000, 110, None)["state"], "waiting")
        self.assertEqual(self.pair(3000, 110, 74)["since"], T + 3000)
        self.assertEqual(self.pair(7000, 112, 74, power_at=3000)["state"], "pending")
        self.assertEqual(self.pair(8000, 114, 77, power_at=6500)["state"], "pending")
        self.store = ReceivedSamples(self.docs, "meter", "ingest")
        active = self.pair(9000, 111, 73, power_at=8200)
        self.assertEqual((active["state"], active["sampleTime"]), ("active", T + 9000))
        self.assertEqual(active["readings"], {POINT: [T + 9000, 111], "in1.p": [T + 8200, 73]})
        original = self.read(9000)
        self.assertTrue(self.store.accept_backfill([frame(8500, 90)], T + 9500))
        self.assertEqual(self.read(9500), original)
        self.assertEqual(self.pair(10000, 90, None)["alarmId"], active["alarmId"])
        self.store.check_timeout(T + 18000)
        self.assertIsNone(self.read(18000)["rules"][0]["readings"])
        self.assertEqual(self.pair(19000, 98, 82)["state"], "active")
        self.assertEqual(self.pair(20000, 98, 85)["state"], "normal")
        events = self.read(20000)["events"]
        self.assertEqual([e["kind"] for e in events], ["recovery", "trigger", "created"])
        self.assertEqual(events[0]["readings"]["in1.p"], [T + 20000, 85])
        self.assertEqual(events[1]["readings"], active["readings"])
        self.assertEqual(self.read(20000, {POINT}), dict(events=[], rules=[]))
        self.change(dict(action="delete", id=active["id"], version=1), 21000)
        number = int(active["alarmId"].split("-")[1])
        with self.store.read() as db:
            detail = self.store.alarm_evidence(db, number)["stationRule"]
            self.assertEqual(detail["conditions"], [extra])
            self.assertEqual(detail["triggerReadings"], active["readings"])
            self.assertEqual(detail["endReadings"], events[0]["readings"])
            self.store.review_scope = {POINT}
            self.assertNotIn("stationRule", self.store.alarm_evidence(db, number))

    def test_group_any_recovery_requires_all_and_primary_sample_stays_truthful(self):
        self.save(logic="any", conditions=[dict(pointId="in1.p", operator="lt", threshold=80, recovery=85)])
        self.assertEqual(self.pair(0, 55, 91)["state"], "normal")
        active = self.pair(1000, 57, 75)
        self.assertEqual(active["state"], "active")
        event, = self.store.alarms(T + 1000)["events"]
        self.assertEqual((event["pointId"], event["start"]), (POINT, T + 1000))
        self.assertNotIn("高于", event["message"])
        self.assertEqual(self.pair(2000, 99, 90)["state"], "active")
        self.assertEqual(self.pair(3000, 95, 90)["state"], "normal")
        self.assertEqual(self.pair(4000, 99, 75, current_at=3500)["state"], "normal")
        # Secondary at 4000 is only usable once a new primary can anchor it.
        self.assertEqual(self.pair(5000, 99, 73, current_at=4500)["state"], "active")
        event = self.read(5000)["events"][0]
        self.assertEqual(event["readings"], {POINT: [T + 4500, 99], "in1.p": [T + 4000, 75]})
        self.assertEqual(event["time"], T + 4500)

    def test_group_rejects_bad_conditions_and_legacy_overwrite(self):
        extra = dict(pointId="in1.p", operator="lt", threshold=80, recovery=85)
        for item in (dict(logic="all"), dict(logic="either", conditions=[extra]),
                     dict(logic="any", conditions=None), dict(logic="all", conditions=[extra] * 4),
                     *(dict(logic="all", conditions=[c]) for c in [
                         1, {}, dict(extra, operator="ge"), dict(extra, x=1), dict(extra, pointId=POINT),
                         dict(extra, pointId="pv1.p"), dict(extra, recovery=79), dict(extra, threshold=True)])):
            with self.subTest(item=item), self.assertRaises(RuleError):
                self.save(**item)
        group = self.save(logic="all", conditions=[extra])
        key = dict(id=group["id"], version=1)
        with self.assertRaises(RuleError):
            self.save(**key)
        with self.assertRaises(RuleError):
            self.change(dict(action="delete", **key), allowed={POINT})
        single = self.save(**key, logic="all", conditions=[])
        self.assertNotIn("conditions", single)
        self.assertEqual(self.pair(1000, 101, None)["state"], "active")

    def test_hold_requires_new_measurements_and_survives_restart(self):
        self.assertEqual(self.read(0), dict(rules=[], events=[]))
        self.save(holdSeconds=5)
        self.assertEqual(self.sample(0, 100)["state"], "normal")
        self.assertEqual(self.sample(1000, 101)["state"], "pending")
        self.assertEqual(self.sample(2000, 100)["state"], "normal")
        self.assertEqual(self.sample(4000, 101, 3000)["since"], T + 3000)
        self.store = ReceivedSamples(self.docs, "meter", "ingest")
        # Both a new heartbeat and an exact retry carry the same old source time.
        for _ in range(2):
            state = self.sample(8500, 101, 3000)
            self.assertEqual((state["state"], state["since"], state["sampleTime"]),
                             ("pending", T + 3000, T + 3000))
        self.assertEqual(self.sample(9000, 102, 7999)["state"], "pending")
        active = self.sample(9500, 102, 8000)
        self.assertEqual((active["state"], active["since"]), ("active", T + 8000))
        self.assertEqual(self.sample(9500, 102, 8000), active)
        self.assertFalse(self.store.accept(frame(9500, 80)))
        self.store = ReceivedSamples(self.docs, "meter", "ingest")
        self.assertEqual(self.sample(10_000, 96)["alarmId"], active["alarmId"])
        self.assertEqual(self.sample(11_000, 95)["state"], "normal")
        events = self.read(11_000)["events"]
        self.assertEqual([(e["kind"], e["time"], e["value"]) for e in events],
                         [("recovery", T + 11_000, 95), ("trigger", T + 8000, 102), ("created", T, None)])
        self.assertEqual([e["alarmId"] for e in events[:2]], [active["alarmId"]] * 2)

    def test_low_zero_hysteresis_missing_communications_and_unknown(self):
        self.save(operator="lt", threshold=1, recovery=3)
        self.assertEqual(self.sample(0, 1)["state"], "normal")
        active = self.sample(1000, 0)
        self.assertEqual((active["state"], active["value"]), ("active", 0))
        missing = self.sample(2000, 88, point="in1.p")
        self.assertEqual((missing["state"], missing["sampleTime"], missing["value"]),
                         ("active", None, None))
        self.assertEqual(self.sample(3000, None)["alarmId"], active["alarmId"])
        self.assertEqual(self.sample(4000, 2)["state"], "active")
        self.store.check_timeout(T + 12_000)
        stale = self.read(12_000)["rules"][0]
        self.assertEqual((stale["alarmId"], stale["value"]), (active["alarmId"], None))
        self.assertEqual(self.sample(13_000, 3)["state"], "normal")
        self.assertEqual([e["kind"] for e in self.read(13_000)["events"]], ["recovery", "trigger", "created"])

    def test_hold_resets_for_missing_deadline_and_device_expiry(self):
        self.save(holdSeconds=5)
        self.sample(0, 110)
        self.assertEqual(self.sample(2000, 12, point="in1.p")["state"], "waiting")
        self.assertEqual(self.sample(6000, 110)["since"], T + 6000)
        self.assertEqual(self.read(14_000)["rules"][0]["state"], "waiting")
        # No background watchdog tick is needed for a gap at the exact deadline.
        self.assertEqual(self.sample(14_000, 110)["since"], T + 14_000)
        for ms in range(16_000, 14_000 + FRESH_MS, 2000):
            self.assertEqual(self.sample(ms, 110, 14_000)["state"], "pending")
        self.assertEqual(self.read(14_000 + FRESH_MS)["rules"][0]["state"], "waiting")
        new = self.sample(14_000 + FRESH_MS, 110)
        self.assertEqual((new["state"], new["since"]), ("pending", T + 14_000 + FRESH_MS))
        self.assertEqual(self.sample(19_000 + FRESH_MS, 110)["state"], "active")

    def test_rule_updates_wait_for_new_reading_and_backfill_has_no_effect(self):
        self.assertTrue(self.store.accept(frame(0, 105)))
        saved = self.save()
        self.assertEqual(self.sample(1000, 105, 0)["state"], "waiting")
        self.save(2000, id=saved["id"], version=1)
        self.assertEqual(self.sample(3000, 105, 1500)["state"], "waiting")
        self.assertEqual(self.sample(4000, 95)["state"], "normal")
        before = self.read(4000)
        self.assertTrue(self.store.accept_backfill([frame(3500, 110)], T + 4500))
        self.assertEqual(self.read(4500), before)
        self.assertEqual(self.sample(5000, 110)["state"], "active")
        before = self.read(5000)
        self.assertTrue(self.store.accept_backfill([frame(4500, 90)], T + 5500))
        self.assertEqual(self.read(5500), before)
        self.assertEqual(self.sample(6000, 90)["state"], "normal")

    def test_in_transit_expiry_neither_raises_nor_clears_alarm(self):
        self.save()
        client = SimpleNamespace(customer_id="park", gateway_id="meter", mode="ingest", key=b"test-only")
        receiver = GatewayReceiver(self.docs, client, 2000)

        def push(ms, value, at, received):
            raw = encode(frame(ms, value, at))
            headers = Message()
            headers["Host"] = "localhost:8801"
            headers["Content-Length"] = str(len(raw))
            headers["Content-Type"] = "application/json"
            headers[SIGNATURE] = signature(client.key, raw)
            handler = SimpleNamespace(headers=headers, server=SimpleNamespace(server_port=8801),
                                      connection=Mock(), client_address=("127.0.0.1", 1), rfile=BytesIO(raw))
            with patch("gateway_receiver.now_ms", return_value=T + received):
                reply, signed = receiver.receive(handler)
            self.assertEqual(signed, signature(client.key, raw, reply))
            self.assertEqual(decode(reply), dict(ok=True, sentAt=T + ms))
            return [e for e in self.store.alarms(T + received)["events"] if e["pointId"] == POINT]

        # All four samples are fresh at send. At arrival the first and third
        # are exactly 30 seconds old, and the second is 29.999 seconds old.
        self.assertEqual(push(29_000, 160, 0, 30_000), [])
        alarms = push(31_000, 160, 2000, 31_999)
        self.assertEqual([e["start"] for e in alarms], [T + 2000] * 2)
        self.assertEqual(push(38_000, 80, 9000, 39_000), alarms)
        state = self.read(39_000)["rules"][0]
        self.assertEqual((state["state"], state["value"]), ("active", None))
        self.assertEqual([e["end"] for e in push(40_000, 80, 40_000, 41_000)], [T + 40_000] * 2)

    def test_frame_arriving_at_previous_deadline_restarts_hold(self):
        self.save(holdSeconds=5)
        self.assertTrue(self.store.accept(frame(0, 110), received=T))
        self.assertTrue(self.store.accept(frame(7999, 110, 6000), received=T + 8000))
        state = self.read(8000)["rules"][0]
        self.assertEqual((state["state"], state["since"]), ("pending", T + 6000))

    def test_independent_custom_and_builtin_alarms_acknowledgement_and_order(self):
        self.save(name="一级", threshold=145, recovery=135, level=1)
        self.save(name="二级", threshold=150, recovery=125, level=3)
        self.sample(0, 160)
        custom = {r["name"]: r["alarmId"] for r in self.read(0)["rules"]}
        records = {e["id"]: e for e in self.store.alarms(T)["events"]}
        self.assertEqual(len(records), 3)
        builtin, = records.keys() - set(custom.values())
        alarm = custom["一级"]
        self.assertEqual(records[alarm]["level"], 1)
        with self.store.read() as db:
            self.assertEqual({e["id"] for e in self.store.active_alarms(db, "站")}, records.keys())
        InspectionStore(self.docs, DEVICE_NAMES.values())
        ops = OperationsStore(self.docs, DEVICE_NAMES.values(), alarm_source=self.store)
        acknowledged = ops.record_alarm("acknowledge", {"id": alarm}, T)
        self.assertIsNone(acknowledged["stationRule"]["endValue"])
        self.assertNotIn("closedManually", acknowledged)
        self.assertNotIn("stationRule", ops.alarm(builtin))
        order, _ = ops.create_order({"alarmId": alarm, "title": "告警", "description": "排查"}, T)
        self.sample(1000, 138)
        self.sample(2000, 134)
        self.sample(3000, 125)
        rows = {e["id"]: e for e in ops.summaries(self.store.alarms(T + 3000))["events"]}
        self.assertEqual({key: e["end"] for key, e in rows.items()},
                         {builtin: T + 1000, alarm: T + 2000, custom["二级"]: T + 3000})
        self.assertEqual((rows[alarm]["acknowledgedAt"], rows[alarm]["workOrderId"]), (T, order["id"]))
        self.assertEqual([e["kind"] for e in self.read(3000)["events"]].count("recovery"), 2)
        self.assertTrue(all("closedManually" not in row and "stationRule" not in row for row in rows.values()))
        restored = ops.alarm(alarm)
        self.assertNotIn("closedManually", restored)
        self.assertEqual(restored["stationRule"], dict(acknowledged["stationRule"], endValue=134))
        self.assertEqual(ops.alarm(custom["二级"])["stationRule"]["endValue"], 125)

    def test_manual_stop_while_active_is_audited_and_is_not_recovery(self):
        saved = self.save()
        key = dict(id=saved["id"], version=1)
        stop = dict(key, action="disable", reason="仪表退役")
        with self.assertRaises(RuleError) as caught:
            self.change(stop)
        self.assertEqual(caught.exception.status, 409)
        alarm = self.sample(1000, 110)["alarmId"]
        for body in (dict(action="delete", **key), dict(action="save", rule=rule(**key, enabled=False))):
            with self.assertRaises(RuleError) as caught:
                self.change(body, 2000)
            self.assertEqual(caught.exception.status, 409)
        for reason in ("   ", "x" * 121, "a\nb", None):
            with self.assertRaises(RuleError):
                self.change(dict(stop, reason=reason), 2000)
        response = self.change(stop, 2000)
        event, current = response["events"][0], response["rules"][0]
        self.assertEqual((event["kind"], event["actor"], event["reason"], event["alarmId"]),
                         ("disabled", "值班员", "仪表退役", alarm))
        self.assertEqual((current["enabled"], current["version"], current["state"], current["alarmId"]),
                         (False, 2, "disabled", None))
        record, = self.store.alarms(T + 2000)["events"]
        self.assertIn("规则已人工停用", record["message"])
        self.assertIs(record["closedManually"], True)
        self.assertEqual(record["end"], T + 2000)
        self.assertEqual(self.sample(3000, 90)["state"], "disabled")
        with self.assertRaises(RuleError) as caught:
            self.change(dict(key, action="delete"), 4000)
        self.assertEqual(caught.exception.status, 409)
        deleted = self.change(dict(key, action="delete", version=2), 4000)
        self.assertEqual(deleted["rules"], [])
        self.assertEqual([e["kind"] for e in deleted["events"]], ["deleted", "disabled", "trigger", "created"])
        InspectionStore(self.docs, DEVICE_NAMES.values())
        ops = OperationsStore(self.docs, DEVICE_NAMES.values(), alarm_source=self.store)
        for detail in [ops.alarm(alarm), ops.record_alarm("note", dict(id=alarm, message="已复核"), T + 5000)]:
            self.assertIs(detail["closedManually"], True)
            self.assertEqual(detail["stationRule"], dict(
                id=saved["id"], name=saved["name"], version=1, operator="gt", threshold=100, recovery=95,
                holdSeconds=0, triggerValue=110, endValue=None, closedBy="值班员", reason="仪表退役"))

    def test_legacy_non_push_alarm_has_no_custom_fields(self):
        with self.docs.write() as db:
            number = db.execute("""INSERT INTO simulation_alarm(point_id, device, message, level, start)
                                   VALUES (?, '计量', '旧告警', 1, ?)""", (POINT, T)).lastrowid
        InspectionStore(self.docs, DEVICE_NAMES.values())
        legacy = OperationsStore(self.docs, DEVICE_NAMES.values())
        detail = legacy.alarm(f"simulation-{number}")
        self.assertNotIn("closedManually", detail)
        self.assertNotIn("stationRule", detail)

    def test_rule_scope_stream_and_module_boundary(self):
        key = self.save()["id"]
        self.store.station_rules_enabled = False
        self.assertEqual(self.sample(0, 110)["state"], "waiting")
        self.store.station_rules_enabled = True
        self.store.review_scope = frozenset({"in1.p"})
        self.assertEqual(self.sample(1000, 110)["state"], "waiting")
        self.store.review_scope = SCOPE
        self.store.point_scope = frozenset({"in1.p"})
        self.assertEqual(self.sample(2000, 110)["state"], "waiting")
        self.store.point_scope = SCOPE
        alarm = self.sample(3000, 110)["alarmId"]
        self.assertTrue(self.store.owns_alarm(alarm))
        self.store.station_rules_enabled = False
        self.assertEqual(self.sample(4000, 90)["alarmId"], alarm)
        self.store.review_scope = frozenset({"in1.p"})
        self.assertFalse(self.store.owns_alarm(alarm))
        self.assertNotIn(alarm, [e["id"] for e in self.store.alarms(T + 4000)["events"]])
        self.assertEqual(self.read(4000, self.store.review_scope), dict(rules=[], events=[]))
        with self.assertRaises(RuleError) as caught:
            self.change(dict(action="disable", id=key, version=1, reason="维护"), 4000, self.store.review_scope)
        self.assertEqual(caught.exception.status, 404)
        other = ReceivedSamples(self.docs, "another", "ingest")
        with self.store.read() as db:
            self.assertEqual(self.store.active_alarms(db, "站"), [])
            self.assertEqual(read_rules(db, other.stream, SCOPE, T + 4000), dict(rules=[], events=[]))

    def test_validation_versions_and_bounded_audit_view(self):
        for invalid in (dict(name="  "), dict(name="a" * 61), dict(operator="ge"), dict(threshold=True),
                        dict(threshold=float("inf")), dict(recovery=float("nan")), dict(threshold=1e10),
                        dict(holdSeconds=-1), dict(holdSeconds=True), dict(holdSeconds=3601),
                        dict(level=4), dict(level=True), dict(version=True), dict(enabled=1),
                        dict(pointId="in1.ia"), dict(pointId="nonsense"), dict(threshold=90),
                        dict(operator="lt"), dict(unknown=True)):
            with self.subTest(invalid=invalid), self.assertRaises(RuleError):
                self.save(**invalid)
        first = self.save(holdSeconds=3600, threshold=95)
        self.save(id=first["id"], version=1, enabled=False)
        for i in range(RULE_LIMIT - 1):
            self.save(ms=i + 1, name=str(i))
        with self.assertRaises(RuleError) as caught:
            self.save()
        self.assertEqual(caught.exception.status, 409)
        response = self.read(2000)
        self.assertEqual(len(response["rules"]), RULE_LIMIT)
        events = response["events"]
        self.assertEqual((len(events), events[-1]["kind"]), (100, "disabled"))
        self.assertEqual(events[0]["id"], "event-101")

    def test_rollback_and_retry(self):
        self.save()
        with self.docs.write() as db:
            db.execute("""CREATE TRIGGER fail AFTER INSERT ON received_frame
                          BEGIN SELECT RAISE(ABORT, 'interrupt'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.accept(frame(1000, 110))
        self.assertEqual(self.store.alarms(T + 1000)["events"], [])
        self.assertEqual([e["kind"] for e in self.read(1000)["events"]], ["created"])
        self.assertIsNone(self.store.latest_frame())
        with self.docs.write() as db:
            db.execute("DROP TRIGGER fail")
        self.assertEqual(self.sample(1000, 110)["state"], "active")
        self.assertEqual(len(self.store.alarms(T + 1000)["events"]), 1)

    def test_simulation_bucket_preserves_custom_alarm_boundaries(self):
        self.store = ReceivedSamples(self.docs, "meter", "simulation")
        self.store.point_scope = frozenset({"in1.p"})
        self.save(pointId="in1.p")
        for ms, value in ((0, 12), (2000, 120), (4000, 90), (6000, 70)):
            self.sample(ms, value, point="in1.p", mode="simulation")
        samples = self.store.history("in1.p", "kW", 1, T + 7000)["samples"]
        values = {s["time"]: s["value"] for s in samples}
        self.assertEqual((values[T + 2000], values[T + 4000]), (120, 90))
        self.assertEqual([e["kind"] for e in self.read(7000)["events"]], ["recovery", "trigger", "created"])


if __name__ == "__main__":
    unittest.main()
