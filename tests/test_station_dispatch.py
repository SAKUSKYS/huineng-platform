"""Exercise the station rule outbox without servers, external providers or real accounts."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from customer_accounts import CURRENT_SITE_ID, CustomerAccounts
from notification_preferences import CHANNELS, NotificationPreferences
from received_samples import ReceivedSamples
from server import DocumentStore, ROOT
from station_dispatch import BATCH_SIZE, StationDispatch
from station_rules import change_rule, read_rules


T = 1_800_000_000_000
POINT = "in1.ia"
EMAIL = "fixture@example.invalid"
PHONE = "13900000000"


class StationDispatchTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.docs = DocumentStore(self.root / "station.db", ROOT / "seed.json")
        CustomerAccounts(self.docs)
        self.prefs = NotificationPreferences(self.docs)
        self.samples = ReceivedSamples(self.docs, "meter", "ingest")
        self.worker = StationDispatch(self.docs, self.samples)

    def policy(self, channels=CHANNELS, *, levels=(1, 2, 3), recovery=True):
        settings = dict(channels={name: name in channels for name in CHANNELS},
                        levels=list(levels), includeRecovery=recovery)
        revision = self.prefs.station("site", "本站", account={"id": "admin", "username": "admin"})["revision"]
        self.prefs.station("site", "本站", account={"id": "admin", "username": "admin"},
                           change=dict(settings=settings, revision=revision))

    def subscribe(self, owner, *channels, recovery=True, levels=(1, 2, 3), **flags):
        if not owner.startswith("demo:"):
            with self.docs.write() as db:
                db.execute("""
                    INSERT INTO customer_account(id,username,name,salt,password_hash,group_id,
                         enabled,must_change,site_scope,denials)
                    VALUES (?,?,?,X'00',X'00','viewer',?,?,?,?)
                """, (owner, owner, owner, flags.get("enabled", 1), flags.get("must_change", 0),
                      json.dumps(flags.get("scope", "all")), json.dumps(flags.get("deny", []))))
        options = {name: dict(enabled=True) for name in channels}
        if "email" in options:
            options["email"]["address"] = EMAIL
        if "sms" in options:
            options["sms"]["address"] = PHONE
        self.prefs.save(owner, dict(channels=options, levels=list(levels), includeRecovery=recovery))

    def event(self, kind="trigger", level=2, samples=None):
        source = samples or self.samples
        with source.documents.write() as db:
            key = db.execute("""
                INSERT INTO station_rule_event(stream,rule_id,rule_name,version,point_id,level,kind,
                         time,actor,operator,threshold,recovery,hold_seconds)
                VALUES (?,'test','test',1,?,?,?,?,'system','gt',205,204,0)
            """, (source.stream, POINT, level, kind, T)).lastrowid
        return dict(id=f"event-{key}", kind=kind)

    def process(self, event):
        self.assertEqual(self.worker.process(), 1)
        return self.worker.attach([event])[0]["dispatch"]

    def test_real_ingest_recovery_and_replay(self):
        self.policy()
        self.subscribe("private-account", "email", "wecom", scope=[CURRENT_SITE_ID])
        self.subscribe("second", "sms", "dingtalk", recovery=False)
        self.subscribe("excluded", "email", levels=(1,))
        rule = dict(id=None, version=0, name="电流", enabled=True, pointId=POINT,
                    operator="gt", threshold=205, recovery=204, holdSeconds=0, level=2)
        with self.docs.write() as db:
            change_rule(db, self.samples.stream, {POINT}, dict(action="save", rule=rule), T, "operator")
        for second, current in [(1, 204), (2, 206), (2, 206), (4, 204)]:
            at = T + second * 1000
            self.assertTrue(self.samples.accept(dict(gatewayId="meter", customerId="park", mode="ingest",
                                                     scenario=None, sentAt=at, samples={POINT: [at, current]})))
        with closing(sqlite3.connect(self.docs.path)) as db:
            events = read_rules(db, self.samples.stream, {POINT}, T + 5000)["events"]
        self.assertEqual([e["kind"] for e in events], ["recovery", "trigger", "created"])
        self.worker.attach(events)
        self.assertEqual(events[0]["dispatch"]["status"], "pending")
        self.assertNotIn("dispatch", events[-1])
        self.assertEqual(self.worker.process(), 2)
        recovery, trigger, _ = self.worker.attach(events)
        raised = trigger["dispatch"]
        self.assertIn("电流", raised["preview"]["email"])
        self.assertIn("严重告警", raised["preview"]["sms"])
        self.assertIn("恢复", recovery["dispatch"]["preview"]["subject"])
        self.assertEqual(raised["preview"]["revision"], 0)
        self.assertEqual(raised["status"], "unconnected")
        self.assertEqual(raised["reason"], "providerUnavailable")
        self.assertEqual(raised["channels"], dict.fromkeys(CHANNELS, 1))
        self.assertEqual((raised["assigned"], raised["accounts"], raised["revision"]), (4, 2, 1))
        self.assertEqual(recovery["dispatch"]["channels"], dict(email=1, sms=0, wecom=1, dingtalk=0))
        with closing(sqlite3.connect(self.docs.path)) as db:
            data = str(db.execute("SELECT * FROM station_dispatch").fetchall()) + json.dumps(events)
            for private in ("private-account", EMAIL, PHONE):
                self.assertNotIn(private, data)
        self.policy([])
        restarted = StationDispatch(self.docs, ReceivedSamples(self.docs, "meter", "ingest"))
        self.assertEqual(restarted.process(), 0)
        self.assertEqual(restarted.attach([trigger])[0]["dispatch"], raised)

    def test_station_and_personal_filters_and_anonymous_preferences(self):
        self.assertEqual(self.process(self.event())["reason"], "stationDisabled")
        self.policy(["email"], levels=(2,), recovery=False)
        self.subscribe("demo:browser", "email")
        self.assertEqual(self.process(self.event())["reason"], "noSubscription")
        self.assertEqual(self.process(self.event(level=1))["reason"], "stationLevel")
        self.assertEqual(self.process(self.event("recovery"))["reason"], "stationRecovery")
        self.subscribe("sms-only", "sms")
        self.subscribe("level", "email", levels=(1,))
        self.subscribe("blank", "email")
        self.prefs.save("blank", dict(channels=dict(email=dict(address=""))))
        missed = self.process(self.event())
        self.assertEqual((missed["reason"], missed["status"], missed["assigned"]),
                         ("noMatchingSubscription", "skipped", 0))
        self.policy(["sms"])
        self.assertEqual(self.process(self.event())["channels"]["sms"], 1)

    def test_account_state_permissions_and_scope_are_checked_at_processing(self):
        self.policy()
        self.subscribe("disabled", "wecom", enabled=0)
        self.subscribe("reset", "wecom", must_change=1)
        self.subscribe("no-scope", "wecom", scope=[])
        self.subscribe("other", "wecom", scope=["another"])
        self.subscribe("no-alarms", "wecom", deny=["alarms.view"])
        self.subscribe("no-preferences", "wecom", deny=["notifications.manage"])
        self.assertEqual(self.process(self.event())["reason"], "noEligibleAccount")
        self.subscribe("valid", "wecom")
        self.assertEqual(self.process(self.event())["accounts"], 1)
        event = self.event()
        with self.docs.write() as db:
            db.execute("UPDATE customer_account SET enabled=0 WHERE id='valid'")
        self.assertEqual(self.process(event)["reason"], "noEligibleAccount")

    def test_busy_transaction_retries_without_advancing_and_idle_is_read_only(self):
        disabled = self.event("disabled")
        with patch("station_dispatch.sqlite3.connect", wraps=sqlite3.connect) as connect:
            self.assertEqual(self.worker.process(), 0)
            self.assertEqual(connect.call_count, 1)
            self.assertIn("mode=ro", connect.call_args.args[0])
        self.assertNotIn("dispatch", self.worker.attach([disabled])[0])
        first, second = self.event(), self.event("recovery")
        with self.docs.write() as db:
            self.assertEqual(self.worker.process(), 0)
            db.execute("""CREATE TRIGGER stop_batch BEFORE INSERT ON station_dispatch
                          WHEN (SELECT count(*) FROM station_dispatch)>0
                          BEGIN SELECT RAISE(ABORT,'retry'); END""")
        self.assertEqual(self.worker.process(), 0)
        self.assertTrue(all(e["dispatch"]["status"] == "pending" for e in self.worker.attach([first, second])))
        with self.docs.write() as db:
            db.execute("DROP TRIGGER stop_batch")
        self.assertEqual(self.worker.process(), 2)
        self.assertEqual(self.worker.process(), 0)

    def test_stream_isolation_bounded_concurrent_batches_and_separate_databases(self):
        self.policy()
        self.subscribe("valid", "wecom")
        other = ReceivedSamples(self.docs, "other-meter", "ingest")
        unrelated = self.event(samples=other)
        for _ in range(BATCH_SIZE + 1):
            self.event()
        self.assertEqual(self.worker.process(), BATCH_SIZE)
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sum(pool.map(lambda _: self.worker.process(), range(2))), 1)
        self.assertEqual(self.worker.attach([unrelated])[0]["dispatch"]["status"], "pending")
        self.assertEqual(StationDispatch(self.docs, other).process(), 1)
        isolated = DocumentStore(self.root / "events.db", ROOT / "seed.json")
        samples = ReceivedSamples(isolated, "remote", "ingest")
        worker = StationDispatch(self.docs, samples)
        event = self.event(samples=samples)
        self.assertEqual(worker.process(), 1)
        self.assertEqual(worker.attach([event])[0]["dispatch"]["channels"]["wecom"], 1)
        with closing(sqlite3.connect(isolated.path)) as db:
            self.assertNotIn("customer_account", "\n".join(db.iterdump()))


if __name__ == "__main__":
    unittest.main()
