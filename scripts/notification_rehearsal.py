"""Offline receipt rehearsal. Only synthetic accounts, temporary SQLite files and a virtual clock."""

import argparse
from contextlib import closing, contextmanager
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from customer_accounts import CustomerAccounts
from notification_preferences import CHANNELS, NotificationPreferences
from station_dispatch import StationDispatch, _decide, _subscriptions
from station_rules import ensure_schema


LIMIT = 3
LEASE_MS = 500


class _Fixture:
    stream = 1

    def __init__(self, root):
        self.path = root / "station.db"
        self.documents = self

    def seed(self):
        CustomerAccounts(self)
        prefs = NotificationPreferences(self)
        prefs.station("trial", "测试站", change=dict(revision=0, settings=dict(
            channels=dict.fromkeys(CHANNELS, True), levels=[2], includeRecovery=True)))
        with self.write() as db:
            ensure_schema(db)
            db.executemany("""
                INSERT INTO station_rule_event(stream,rule_id,rule_name,version,point_id,level,kind,
                    time,actor,operator,threshold,recovery,hold_seconds)
                VALUES (1,'trial','测试规则',1,'out1.i',?,?,?,'test','gt',100,95,0)
            """, [(2, "trigger", 1), (2, "recovery", 2), (1, "trigger", 3), (2, "disabled", 4)])
            db.executemany("""
                INSERT INTO customer_account(id,username,name,salt,password_hash,group_id,enabled,must_change)
                VALUES (?,?,?,X'00',X'00','viewer',?,0)
            """, [(key, key, key, int(key != "C")) for key in ("A", "B", "C")])
            db.execute("""
                CREATE TABLE trial_job (
                    id TEXT PRIMARY KEY, state TEXT NOT NULL DEFAULT 'queued',
                    attempt INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0,
                    receipt TEXT
                )
            """)
        for key, names in (("A", ["email", "wecom"]), ("B", ["email", "sms", "dingtalk"]),
                           ("C", ["wecom"]), ("demo:anonymous", ["dingtalk"])):
            channels = {name: dict(enabled=True) for name in names}
            if "email" in channels:
                channels["email"]["address"] = key + "@example.invalid"
            if "sms" in channels:
                channels["sms"]["address"] = "0000000"
            prefs.save(key, dict(channels=channels, includeRecovery=key != "B"))

    @contextmanager
    def write(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN IMMEDIATE")
            yield db

    def enqueue(self):
        # Production routing remains an aggregate with no recipients and no
        # transport. Expand only the three fixed test identities in this fixture.
        routing = StationDispatch(self, self)
        routing.process()
        with self.write() as db:
            policy = NotificationPreferences.policy(db)["settings"]
            rows = db.execute("""
                SELECT a.id,a.enabled,a.must_change,a.administrator,a.site_scope,a.grants,a.denials,
                       g.permissions AS group_permissions,p.preferences
                FROM customer_account a JOIN customer_permission_group g ON g.id=a.group_id
                JOIN notification_preferences p ON p.owner_id=a.id
            """).fetchall()
            events = db.execute("""
                SELECT id,kind,level FROM station_rule_event
                WHERE kind IN ('trigger','recovery') ORDER BY id
            """).fetchall()
        summaries = routing.attach([dict(id=f"event-{e['id']}", kind=e["kind"]) for e in events])
        with self.write() as db:
            for event, entry in zip(events, summaries):
                counts = dict.fromkeys(CHANNELS, 0)
                for row in rows:
                    _, _, assigned = _decide(event["kind"], event["level"], policy, *_subscriptions([row], policy))
                    for name, count in assigned.items():
                        if count:
                            counts[name] += 1
                            key = f"{entry['id']}/{row['id']}/{name}"
                            db.execute("INSERT OR IGNORE INTO trial_job(id) VALUES (?)", (key,))
                if counts != entry["dispatch"]["channels"]:
                    raise RuntimeError("演练分配数与站端决策不一致。")
        return [entry["dispatch"] for entry in summaries]


class _LocalSink:
    """Persist a test receipt independently of the caller's acknowledgment."""

    def __init__(self, root):
        self.path = root / "sink.db"
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS receipt (
                id INTEGER PRIMARY KEY, job TEXT NOT NULL, attempt INTEGER NOT NULL,
                time INTEGER NOT NULL, outcome TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 1,
                UNIQUE(job,attempt))""")

    def record(self, job, attempt, now):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            # A repeated attempt reuses its receipt. A terminal result also
            # suppresses accidental new attempts with the same logical key.
            old = db.execute("""SELECT id,outcome FROM receipt WHERE job=?
                                AND (attempt=? OR outcome!='temporary')""", (job, attempt)).fetchone()
            if old:
                db.execute("UPDATE receipt SET calls=calls+1 WHERE id=?", (old[0],))
                return old
            if job == "event-1/B/email":
                outcome = "permanent"
            elif job == "event-1/B/dingtalk" or (job == "event-1/A/wecom" and attempt == 1):
                outcome = "temporary"
            else:
                outcome = "testAccepted"
            receipt = db.execute("INSERT INTO receipt(job,attempt,time,outcome) VALUES(?,?,?,?)",
                                 (job, attempt, now, outcome)).lastrowid
            return receipt, outcome


def _tick(store, sink, now, *, lose_reply=False):
    with store.write() as db:
        row = db.execute("""SELECT * FROM trial_job WHERE state IN ('queued','retry','inflight')
                            AND due<=? ORDER BY due,id LIMIT 1""", (now,)).fetchone()
        if not row:
            return False
        job = row["id"]
        attempt = row["attempt"] if row["state"] == "inflight" else row["attempt"] + 1
        db.execute("UPDATE trial_job SET state='inflight',attempt=?,due=? WHERE id=?",
                   (attempt, now + LEASE_MS, job))
    receipt, outcome = sink.record(job, attempt, now)
    if lose_reply:
        return True
    state, due = outcome, 0
    if outcome == "temporary":
        state = "retry" if attempt < LIMIT else "exhausted"
        if state == "retry":
            due = now + 1000 * (2 ** (attempt - 1))
    with store.write() as db:
        db.execute("""UPDATE trial_job SET state=?,due=?,receipt=?
                      WHERE id=? AND state='inflight' AND attempt=?""",
                   (state, due, f"local-{receipt}", job, attempt))
    return True


def rehearse():
    with TemporaryDirectory(prefix="huineng-notice-trial-") as directory:
        root = Path(directory)
        store = _Fixture(root)
        store.seed()
        store.enqueue()
        _tick(store, _LocalSink(root), 0, lose_reply=True)
        # Recreate the dispatcher and sink with no live connections or mutable
        # in-memory state. A duplicate enqueue must not reset the first job.
        store = _Fixture(root)
        summaries = store.enqueue()
        sink = _LocalSink(root)
        for now in (0, LEASE_MS, 1000, 3000, 60_000):
            while _tick(store, sink, now):
                pass
        with store.write() as db:
            jobs = [dict(row) for row in db.execute("SELECT id,state,attempt,receipt FROM trial_job ORDER BY id")]
        with closing(sqlite3.connect(sink.path)) as db:
            db.row_factory = sqlite3.Row
            receipts = [dict(row) for row in db.execute("SELECT * FROM receipt ORDER BY id")]
        counts = {state: sum(job["state"] == state for job in jobs)
                  for state in ("testAccepted", "permanent", "exhausted")}
        replayed = sum(r["calls"] - 1 for r in receipts)
        if (list(counts.values()) != [5, 1, 1] or len(jobs) != 7 or len(receipts) != 10 or replayed != 1
                or [d["status"] for d in summaries] != ["unconnected", "unconnected", "skipped"]):
            raise RuntimeError("演练结果异常，请检查分配、回执和重试次数。")
        return dict(mode="offline-rehearsal", externalMessages=0, stationStatuses=[d["status"] for d in summaries],
                    assigned=len(jobs), retries=sum(job["attempt"] - 1 for job in jobs), replayed=replayed,
                    **counts, jobs=jobs, receipts=receipts)


def main():
    parser = argparse.ArgumentParser(description="临时数据库通知演练，仅使用离线测试接收器。")
    parser.add_argument("--json", action="store_true", help="输出合成任务和本地测试回执")
    args = parser.parse_args()
    result = rehearse()
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"离线演练通过。分配 {result['assigned']} 项，本地测试受理 {result['testAccepted']} 项，"
              f"永久拒绝 {result['permanent']} 项，重试耗尽 {result['exhausted']} 项。")
        print(f"临时失败重试 {result['retries']} 次，重启后复用回执 {result['replayed']} 次。"
              "实际外发 0 条，生产渠道未接通。")


if __name__ == "__main__":
    main()
