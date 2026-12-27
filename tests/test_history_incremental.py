"""Generate isolated project backups with late data, replay corrections and expiry."""
from contextlib import closing, redirect_stdout
import hashlib
from io import StringIO
import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from history_statistics import accumulate, ensure_schema, prune, reclassify
from scripts import backup_project
from scripts import history_incremental as inc


def snapshots(root):
    source = root / "source.sqlite3"
    site = SimpleNamespace(id="station", tenant_id="tenant")
    gateways = [SimpleNamespace(id="one", mode="ingest"), SimpleNamespace(id="two", mode="simulation")]
    release = SimpleNamespace(manifest=dict(projectId="park", release="1", digest="a"*64, schemaVersion="1"))
    plan = SimpleNamespace(databases={site.id: source}, gateway_groups={site.id: gateways},
                           release_for=lambda *_: release, validate_database=lambda *_: None,
                           channel_bindings=lambda *_: {}, binding_digest=inc.digest)
    at = 1699999200000
    with closing(sqlite3.connect(source)) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
            CREATE TABLE received_stream(id INTEGER PRIMARY KEY, gateway TEXT, mode TEXT);
            CREATE TABLE received_channel(stream INTEGER PRIMARY KEY, customer TEXT);
        """)
        ensure_schema(db)
        for stream, channel in enumerate(gateways, 1):
            db.execute("INSERT INTO received_stream VALUES (?,?,?)", (stream, channel.id, channel.mode))
            db.execute("INSERT INTO received_channel VALUES (?,?)", (stream, site.id))
            accumulate(db, stream, [("pv.p", at + 60000*i, i + stream + .25) for i in range(3)])
            accumulate(db, stream, [("pv.P", at + 1, 1/3)])
        db.commit()
        a = backup_project.create(plan, site).parent
        accumulate(db, 1, [("pv.p", at + 60001, -4.25)], replay=True)
        reclassify(db, 1, [("pv.p", at + 120000)])
        accumulate(db, 2, [("pv.p", at + 180000, 4.5)])
        db.commit()
        b = backup_project.create(plan, site).parent
        late = at + 40 * 86400000
        prune(db, 1, late, 0)
        accumulate(db, 1, [("pv.p", late, 2.)])
        db.commit()
        c = backup_project.create(plan, site).parent
    # Keep all three times within a single second to test the millisecond ordering.
    for i, folder in enumerate((a, b, c)):
        edit_receipt(folder, createdAt=f"2026-02-01T12:34:56.00{i}+00:00")
    return a, b, c


def edit_receipt(folder, *, owner=None, **changes):
    path = folder / "snapshot.json"
    meta = json.loads(path.read_text("utf-8"))
    meta.update(changes)
    meta["station"].update(owner or {})
    path.write_text(json.dumps(meta), "utf-8")


def change_source(folder, *queries):
    path = folder / "business.sqlite3"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("PRAGMA journal_mode=DELETE")
        for query in queries:
            db.execute(query)
    edit_receipt(folder, bytes=path.stat().st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest())


def interrupted():
    original = inc._flush

    def fault(target, table, rev, close, add):
        if rev == 3 and (close or add):
            original(target, table, rev, close, add)
            raise InterruptedError("during a new revision")
        original(target, table, rev, close, add)

    return patch.object(inc, "_flush", fault)


def exercise(case, folders, target):
    a, b, c = folders
    first = inc.sync([a, b], target, batch_size=2)
    case.assertEqual((first["active"], first["latest"]), (1, 2))
    stats = first["versions"][1]["tables"]["hn_history_bucket"]
    case.assertEqual((stats["rows"], stats["inserted"], stats["updated"], stats["deleted"]), (13, 1, 4, 0))
    case.assertEqual(inc.activate(b, target)["active"], 2)
    with interrupted(), case.assertRaises(InterruptedError):
        inc.sync([b, c], target, batch_size=1)
    state = inc.verify(b, target)
    case.assertEqual((state["active"], state["latest"]), (2, 2))
    case.assertEqual(target.read("SELECT COUNT(*) FROM hn_inc_bucket WHERE from_rev=3 OR until_rev=3"), [(0,)])
    result = inc.sync(folders, target, batch_size=2)
    case.assertEqual([r["existing"] for r in result["versions"]], [True, True, False])
    case.assertEqual((result["active"], result["latest"]), (2, 3))
    final = result["versions"][2]["tables"]["hn_history_bucket"]
    case.assertEqual((final["rows"], final["deleted"], final["inserted"], final["unchanged"]), (11, 4, 2, 9))
    case.assertEqual(inc.activate(c, target)["active"], 3)
    case.assertEqual(inc.activate(c, target)["active"], 3)
    case.assertEqual(inc.activate(a, target, rollback=True)["active"], 1)
    case.assertEqual(inc.activate(a, target, rollback=True)["active"], 1)
    # Read both historical and active versions, including the totals and timestamps.
    for i, folder in enumerate(folders, 1):
        with inc.base.snapshot(folder) as (db, *_):
            expected = db.execute(inc.base.BUCKETS.query).fetchall()
            case.assertEqual(list(inc._rows(target, inc.base.BUCKETS, i, 1)), expected)
    again = inc.sync([b, c], target, batch_size=1)
    case.assertEqual((again["active"], again["latest"]), (1, 3))
    case.assertTrue(all(r["existing"] for r in again["versions"]))
    # Twelve original rows, five changed/new B rows and two new C rows.
    case.assertEqual(target.read("SELECT COUNT(*) FROM hn_inc_bucket"), [(19,)])
    return result["versions"]


class IncrementalTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.folders = snapshots(self.root)
        self.a, self.b, self.c = self.folders
        self.path = self.root / "run.rehearsal.sqlite3"

    def test_backfill_expiry_idempotency_and_rollback(self):
        before = [(folder / "business.sqlite3").read_bytes() for folder in self.folders]
        with inc.destination(self.path) as target:
            exercise(self, self.folders, target)
        self.assertEqual(before, [(folder / "business.sqlite3").read_bytes() for folder in self.folders])

    def test_chain_order_ownership_and_binding(self):
        with inc.destination(self.path) as target:
            for wrong in ([self.a], [self.c, self.b], [self.a, self.a]):
                with self.assertRaises(ValueError):
                    inc.sync(wrong, target)
            inc.sync([self.a, self.b], target)
            with self.assertRaises(ValueError):
                inc.sync([self.a, self.c], target)
            with self.assertRaises(ValueError):
                inc.activate(self.b, target, rollback=True)
            with self.assertRaises(ValueError):
                inc.activate(self.c, target)
            for key in ("tenantId", "instanceId", "projectId", "bindingDigest", "schemaVersion"):
                with self.subTest(key=key), self.assertRaises(ValueError):
                    edit_receipt(self.c, owner={key: "other"})
                    inc.sync([self.b, self.c], target)
                receipt = json.loads((self.b / "snapshot.json").read_text("utf-8"))
                edit_receipt(self.c, owner=receipt["station"])
            self.assertEqual(inc.verify(self.a, target)["latest"], 2)

    def test_changed_data_never_activated(self):
        with inc.destination(self.path) as target:
            inc.sync(self.folders, target)
            target.run("UPDATE hn_inc_bucket SET replay_count=0 WHERE from_rev=2")
            target.db.commit()
            with self.assertRaises(ValueError):
                inc.activate(self.b, target)
            self.assertEqual(inc.verify(self.a, target)["active"], 1)
            target.run("UPDATE hn_inc_version SET summary='{}' WHERE rev=3")
            target.db.commit()
            with self.assertRaises(ValueError):
                inc.verify(self.a, target)

    def test_retired_stream_cannot_reappear_with_new_gateway(self):
        change_source(self.b, "DELETE FROM received_channel WHERE stream=1",
                      "DELETE FROM history_bucket WHERE stream=1", "DELETE FROM received_stream WHERE id=1")
        change_source(self.c, "UPDATE received_stream SET gateway='replacement' WHERE id=1")
        with inc.destination(self.path) as target:
            inc.sync([self.a, self.b], target)
            with self.assertRaisesRegex(ValueError, "不同来源"):
                inc.sync([self.b, self.c], target)
            self.assertEqual(inc.verify(self.a, target)["latest"], 2)

    def test_orphaned_rows_do_not_replace_a_verified_version(self):
        change_source(self.c, "DELETE FROM received_stream WHERE id=2")
        with inc.destination(self.path) as target:
            inc.sync([self.a, self.b], target)
            with self.assertRaisesRegex(ValueError, "缺少对应采集流"):
                inc.sync([self.b, self.c], target, batch_size=1)
            self.assertEqual(inc.verify(self.b, target)["latest"], 2)

    def test_overlap_rejected_at_batch_boundary(self):
        with inc.destination(self.path) as target:
            inc.sync([self.a, self.b], target)
            target.run("UPDATE hn_inc_bucket SET until_rev=0 WHERE until_rev=2")
            target.db.commit()
            with self.assertRaisesRegex(ValueError, "重叠版本"):
                inc.activate(self.b, target, batch_size=1)
            self.assertEqual(inc.verify(self.a, target)["active"], 1)

    def test_target_rejection_and_bad_snapshot(self):
        with inc.destination(self.path) as target:
            edit_receipt(self.b, sha256="f"*64)
            with self.assertRaises(ValueError):
                inc.sync(self.folders, target)
            self.assertFalse(target.read("SELECT name FROM sqlite_schema"))
            target.run("CREATE TABLE unrelated(id INT)")
            with self.assertRaises(ValueError):
                inc.sync([self.a, self.c], target)
            self.assertEqual(target.read("SELECT name FROM sqlite_schema"), [("unrelated",)])

    def test_cli_read_only_and_repeated_switch(self):
        def run(action, *folders):
            args = [action, "--sqlite", str(self.path)]
            for folder in folders:
                args.extend(["--snapshot", str(folder)])
            with redirect_stdout(StringIO()) as output:
                self.assertEqual(inc.main(args), 0)
            return json.loads(output.getvalue())

        self.assertEqual(run("sync", *self.folders)["latest"], 3)
        self.assertEqual(run("activate", self.c)["active"], 3)
        before = self.path.read_bytes()
        self.assertEqual(run("verify", self.a)["active"], 3)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(run("rollback", self.b)["active"], 2)


@unittest.skipUnless(os.environ.get("HN_INCREMENTAL_MYSQL_TEST") == "1", "Requires an empty local MySQL 8 schema")
class MySQLTest(unittest.TestCase):
    def test_delta_commit_failure_and_rollback_across_engines(self):
        cfg = dict(schema=os.environ["HN_REHEARSAL_SCHEMA"], port=int(os.environ["HN_REHEARSAL_PORT"]),
                   user=os.environ["HN_REHEARSAL_USER"])
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        folders = snapshots(root)
        with inc.destination(root / "reference.rehearsal.sqlite3") as target:
            expected = exercise(self, folders, target)
        with inc.destination(**cfg) as target:
            self.assertEqual(exercise(self, folders, target), expected)
        with inc.destination(**cfg, verify=True) as target:
            self.assertEqual(inc.verify(folders[1], target)["active"], 1)
