"""Real ReceivedSamples stores and offline per-revision query comparisons."""
from contextlib import redirect_stdout
from datetime import datetime, timezone
from io import StringIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from monitoring import BEIJING, DAY, HOUR, MINUTE
from received_samples import ReceivedSamples
from scripts import backup_project, history_compare as check, history_incremental as inc
from server import DocumentStore, ROOT


T = int(datetime(2026, 8, 1, tzinfo=BEIJING).timestamp()) * 1000
POINTS = ("in1.p", "in1.P")
DATE = "2026-08-01"


def fixture(root):
    db = DocumentStore(root / "station.sqlite3", ROOT / "seed.json")
    a = ReceivedSamples(db, "north", "ingest", point_ids=POINTS)
    b = ReceivedSamples(db, "west", "simulation", point_ids=POINTS)
    site = SimpleNamespace(id="station", tenant_id="org")
    channels = [SimpleNamespace(id="north", mode="ingest"), SimpleNamespace(id="west", mode="simulation")]
    release = SimpleNamespace(manifest=dict(projectId="lab", release="1", digest="f"*64, schemaVersion="1"))
    plan = SimpleNamespace(databases={site.id: db.path}, gateway_groups={site.id: channels},
                           release_for=lambda *_: release, validate_database=lambda _: None,
                           channel_bindings=lambda _: {}, binding_digest=inc.digest)

    def freeze(now):
        folder = backup_project.create(plan, site).parent
        receipt = folder / "snapshot.json"
        meta = json.loads(receipt.read_text("utf-8"))
        meta["createdAt"] = datetime.fromtimestamp(now / 1000, timezone.utc).isoformat(timespec="milliseconds")
        receipt.write_text(json.dumps(meta), "utf-8")
        return folder

    def frame(at, reading):
        return dict(sentAt=at, samples={"in1.p": [at, reading], "in1.P": [at, 2.125]}, scenario="normal")

    # Two equal maxima, a real zero, one reading before Beijing midnight and
    # several empty minutes. The two streams use the same point identifiers.
    for offset, value in ((-1, 123), (0, 0), (500, 30), (850, 30), (3*MINUTE, 1), (2*HOUR, 4.125)):
        if not a.accept(frame(T + offset, value)) or not b.accept(frame(T + offset, 200)):
            raise AssertionError("fixture ingestion failed")
    first = freeze(T + 2*HOUR + 3000)
    replay = [frame(T + 250, -10), frame(T + MINUTE, 9.25)]
    for _ in range(2):
        if not a.accept_backfill(replay, T + 2*HOUR + 3500):
            raise AssertionError("fixture backfill failed")
    second = freeze(T + 2*HOUR + 4000)
    if not a.accept(frame(T + DAY, 77)):
        raise AssertionError("fixture next-day sample failed")
    return first, second, freeze(T + DAY + 1)


def exercise(case, folders, target):
    a, b, c = folders
    inc.sync(folders, target, batch_size=3)
    before = check.compare(a, target)
    case.assertEqual((before["streams"], before["points"], before["queries"]), (2, 4, 24))
    case.assertEqual((before["selected"], before["active"], before["backfillQueries"]), (1, 1, 0))
    case.assertEqual({r["stepMs"] for r in before["checks"]}, {MINUTE, HOUR, DAY})
    with case.assertRaisesRegex(ValueError, "版本与当前备份不匹配"):
        check.compare(b, target)
    staged = check.compare(b, target, revision=2)
    case.assertEqual((staged["active"], staged["selected"]), (1, 2))
    inc.activate(b, target)
    active = check.compare(b, target)
    case.assertEqual(active["checks"], staged["checks"])
    case.assertEqual(active["backfillQueries"], 10)
    for stream, point, count, backfill in ((1, "in1.p", 7, 2), (2, "in1.p", 5, 0), (1, "in1.P", 7, 2)):
        row, = check.compare(b, target, stream=stream, point=point, days=1)["checks"]
        case.assertEqual((row["samples"], row["backfillCount"]), (count, backfill))
    single, = check.compare(b, target, stream=1, point="in1.p", hour=0, until=DATE)["checks"]
    case.assertEqual((single["start"], single["end"], single["slots"], single["emptySlots"],
                      single["samples"], single["backfillCount"]), (T, T + HOUR, 60, 57, 6, 2))
    missing = check.compare(b, target, stream=1, point="in1.p", hour=1, until=DATE)
    case.assertEqual((missing["status"], missing["emptySlots"]), ("empty", 60))
    # Time ties, sign, weighted mean and latest receipt are independently known.
    projection = check._projection(target, 2, 1, "in1.p", 1, DATE, T + 2*HOUR + 4000, 0)
    summary = projection["summary"]
    case.assertEqual((summary["avg"], summary["min"], summary["minAt"], summary["max"],
                      summary["maxAt"], summary["lastAt"]), (60.25 / 6, -10, T + 250, 30, T + 500, T + 3*MINUTE))
    case.assertIsNone(projection["buckets"][2]["avg"])
    inc.activate(c, target)
    with patch.object(target, "read", wraps=target.read) as calls:
        year, = check.compare(c, target, stream=1, point="in1.p", days=365, until=DATE)["checks"]
        case.assertEqual((year["slots"], year["samples"], year["backfillCount"]), (365, 8, 2))
        case.assertEqual(sum("hn_inc_bucket" in call.args[0] for call in calls.call_args_list), 1)
    yesterday, = check.compare(c, target, stream=1, point="in1.p", days=1, until=DATE)["checks"]
    case.assertEqual((yesterday["slots"], yesterday["samples"], yesterday["end"]), (1440, 7, T + DAY))
    inc.activate(a, target, rollback=True)
    case.assertEqual(check.compare(a, target)["checks"], before["checks"])
    case.assertEqual(check.compare(b, target, revision=2)["checks"], staged["checks"])
    return active["checks"]


class ComparisonTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.folders = fixture(self.root)
        self.a, self.b, self.c = self.folders
        self.path = self.root / "trial.rehearsal.sqlite3"

    def test_queries_follow_active_revision_and_rollback(self):
        with inc.destination(self.path) as target:
            exercise(self, self.folders, target)

    def test_wrong_owner_and_corrupt_receipt_fail_closed(self):
        with inc.destination(self.path) as target:
            inc.sync(self.folders, target)
            path = self.a / "snapshot.json"
            info = json.loads(path.read_text("utf-8"))
            info["station"]["tenantId"] = "other"
            path.write_text(json.dumps(info), "utf-8")
            with self.assertRaisesRegex(ValueError, "站点"):
                check.compare(self.a, target)
            info["sha256"] = "0" * 64
            path.write_text(json.dumps(info), "utf-8")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                check.compare(self.a, target)

    def test_invalid_selection_and_hour_bounds(self):
        with inc.destination(self.path) as target:
            inc.sync(self.folders, target)
            for args in (dict(point="in1.p"), dict(stream=3), dict(stream=1, point="In1.p"), dict(hour=24),
                         dict(hour=3), dict(days=7, hour=1), dict(days=2), dict(until="2026-06-01"),
                         dict(revision=4), dict(points_per_stream=0)):
                with self.subTest(args=args), self.assertRaises(ValueError):
                    check.compare(self.a, target, **args)

    def test_check_does_not_trust_the_seal_or_a_matching_summary(self):
        with inc.destination(self.path) as target:
            inc.sync(self.folders, target)
            target.run("""UPDATE hn_inc_bucket SET value_total=value_total+
                          CASE WHEN bucket_at=? THEN 1 ELSE -1 END
                          WHERE stream_id=1 AND point_id='in1.p' AND step_ms=? AND from_rev=1
                          AND bucket_at IN (?,?)""", (T, MINUTE, T, T + 3*MINUTE))
            target.db.commit()
            # Two compensating corruptions keep the overall average unchanged.
            with self.assertRaisesRegex(ValueError, "时间槽不一致"):
                check.compare(self.a, target, stream=1, point="in1.p", days=1)
            check.compare(self.a, target, stream=2, point="in1.p", days=1)
            check.compare(self.a, target, stream=1, point="in1.P", days=1)

    def test_cli_no_writes_and_no_raw_readings(self):
        with inc.destination(self.path) as target:
            inc.sync(self.folders, target)
        files = [self.path, self.b / "business.sqlite3", self.b / "snapshot.json"]
        originals = [p.read_bytes() for p in files]
        args = ["--snapshot", str(self.b), "--sqlite", str(self.path), "--revision", "2",
                "--stream", "1", "--point", "in1.p", "--date", DATE]
        with redirect_stdout(StringIO()) as output:
            self.assertEqual(check.main(args), 0)
            report = json.loads(output.getvalue())
            self.assertEqual(report["queries"], 1)
            self.assertFalse({"min", "max", "avg", "value", "buckets"} & report["checks"][0].keys())
        with redirect_stdout(StringIO()):
            self.assertEqual(check.main([*args, "--hour", "1"]), 3)
        self.assertEqual(originals, [p.read_bytes() for p in files])


@unittest.skipUnless(os.environ.get("HN_COMPARE_MYSQL_TEST") == "1", "Requires an empty local MySQL 8 schema")
class MySQLTest(unittest.TestCase):
    def test_physical_reads_on_both_engines(self):
        cfg = dict(schema=os.environ["HN_REHEARSAL_SCHEMA"], port=int(os.environ["HN_REHEARSAL_PORT"]),
                   user=os.environ["HN_REHEARSAL_USER"])
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        folders = fixture(root)
        with inc.destination(root / "test.rehearsal.sqlite3") as target:
            expected = exercise(self, folders, target)
        with inc.destination(**cfg) as target:
            target.run("SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED")
            self.assertEqual(exercise(self, folders, target), expected)
        with inc.destination(**cfg, verify=True) as target:
            self.assertEqual(check.compare(folders[0], target)["active"], 1)
