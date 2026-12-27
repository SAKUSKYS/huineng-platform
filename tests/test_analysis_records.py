"""Analysis records are scoped to one project, one account and the allowed power points."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import patch

from analysis_records import AnalysisRecords, PLAN, RESPONSES, TEMPLATES
from customer_accounts import AccountError, CURRENT_SITE_ID, CustomerAccounts
from server import DocumentStore, ROOT

MIDNIGHT = int(datetime.fromisoformat("2026-12-20T00:00:00+08:00").timestamp()) * 1000
POINTS = {"in1.p", "out1.p"}
OWNER = dict(id="operator-a", username="operator", permissions=["analysis.view"], siteScope=[CURRENT_SITE_ID])
OTHER = dict(OWNER, id="operator-b", username="second", siteScope="all")
SCOPE = {PLAN: dict(point="in1.p", date="2026-12-20"), RESPONSES: dict(point="in1.p"), TEMPLATES: {}}


def plan(**overrides):
    values = [12.5, None] * 24
    return dict(dict(createdAt=1, updatedAt=1, threshold=12, values=values, baseline=values.copy()), **overrides)


def response(**overrides):
    row = dict(complete=True, baseline=20, actual=15, coverage=1, samples=4)
    return dict(dict(date="2026-12-18", basis="mean", compare="2026-12-17", target=5, price=1.25,
                     name="运行班次", capturedAt=MIDNIGHT - 10_000, savedAt=1,
                     readings=[row.copy() for _ in range(48)], **{"from": 2, "to": 8}), **overrides)


def template(code="abc-1", name="班组用电", **config):
    settings = dict(circuits=["out1.p"], fields=["peak", "energy"], granularity="shift",
                    **{"from": "2026-12-10T08:00", "to": "2026-12-17T08:00"})
    return dict(id=code, name=name, enabled=True, config=settings | config)


class AnalysisTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.documents = DocumentStore(self.root / "station.db", ROOT / "seed.json")
        CustomerAccounts(self.documents)
        self.records = AnalysisRecords(self.documents)
        self.now = MIDNIGHT - 1
        self.enterContext(patch("analysis_records.time_ns", side_effect=lambda: self.now * 1_000_000))

    def read(self, path, actor=OWNER, allowed=POINTS, **scope):
        return self.records.read(path, SCOPE[path] | scope, actor, allowed)

    def save(self, path, value, version=0, actor=OWNER, allowed=POINTS, **extra):
        body = dict(siteId=CURRENT_SITE_ID, revision=version, value=value) | SCOPE[path] | extra
        return self.records.write(path, body, actor, allowed)

    def denied(self, status, call, *args, **kwargs):
        with self.assertRaises(AccountError) as error:
            call(*args, **kwargs)
        self.assertEqual(error.exception.status, status, str(error.exception))

    def test_private_scope_page_fields_and_effective_authorizations(self):
        for path, value, initial in [(PLAN, plan(), None), (RESPONSES, response(), []), (TEMPLATES, [template()], [])]:
            with self.subTest(path=path):
                self.assertEqual(self.read(path), dict(siteId=CURRENT_SITE_ID, revision=0, value=initial))
                self.denied(401, self.read, path, actor=None)
                for account in [dict(OWNER, enabled=False), dict(OWNER, siteScope=[]),
                                dict(OWNER, siteScope=["other"]), dict(OWNER, mustChangePassword=True),
                                dict(OWNER, permissions=[]), dict(OWNER, administrator=True, permissions=[])]:
                    self.denied(403, self.read, path, actor=account)
                    self.denied(403, self.save, path, value, actor=account)
                self.denied(403, self.save, path, value, actor=dict(OWNER, sso=True))
                self.denied(404, self.save, path, value, siteId="outside")
                self.denied(400, self.save, path, value, owner=OTHER["id"])
                self.denied(400, self.save, path, value, version=False)
                self.denied(400, self.read, path, username="someone")
                self.denied(404, self.save, path, value, allowed=set())
                if path != TEMPLATES:
                    self.denied(404, self.read, path, point="out2.p")
                    self.denied(404, self.save, path, value, point="in1.ia", allowed={"in1.ia"})
                saved = self.save(path, value)
                self.assertEqual(self.read(path, actor=OTHER)["value"], initial)
                sibling = self.save(path, value, actor=OTHER)
                self.assertEqual(sibling["revision"], 1)
                self.denied(409, self.save, path, value)
                self.assertEqual(self.read(path), saved)
        self.assertEqual(self.read(PLAN, point="out1.p")["revision"], 0)
        self.assertEqual(self.read(RESPONSES, point="out1.p")["revision"], 0)
        self.assertEqual(self.read(PLAN, date="2026-12-19")["revision"], 0)
        self.denied(404, self.records.read, "/api/analysis/test", {}, OWNER, POINTS)

    def test_server_dates_frozen_baseline_and_beijing_day_ahead_cutoff(self):
        previous = self.now
        saved = self.save(PLAN, plan(createdAt=MIDNIGHT, updatedAt=MIDNIGHT))["value"]
        self.assertEqual((saved["createdAt"], saved["updatedAt"]), (previous, previous))
        self.denied(409, self.save, PLAN, plan(baseline=[20] * 48), 1)
        self.now -= 100
        self.denied(409, self.save, PLAN, plan(), 1)
        self.now = MIDNIGHT
        self.denied(409, self.save, PLAN, plan(createdAt=self.now, updatedAt=self.now), 1)
        self.assertEqual(self.read(PLAN)["value"], saved)
        trial = self.save(PLAN, plan(createdAt=1), date="2026-12-19")
        self.assertEqual(trial["value"]["createdAt"], self.now)
        self.now += 1000
        revised = self.save(PLAN, plan(values=[-3.5] * 48, threshold=0), 1, date="2026-12-19")
        self.assertEqual(revised["value"]["createdAt"], MIDNIGHT)
        self.assertEqual(revised["value"]["updatedAt"], self.now)
        self.assertEqual(revised["revision"], 2)

    def test_plan_shapes_and_finite_numbers(self):
        for day in ("2026-02-29", "20261219", "2026-W13-1", "2026-12-020", None):
            self.denied(400, self.read, PLAN, date=day)
        for changes in [dict(values=[None] * 48), dict(baseline=[0] * 47), dict(threshold=100.01),
                        dict(baseline=[True] * 48), dict(values=[float("inf")] * 48), dict(threshold=False),
                        dict(updatedAt="today"), dict(energy=999)]:
            self.denied(400, self.save, PLAN, plan(**changes))
        self.assertEqual(self.save(PLAN, plan(values=[0] * 48))["revision"], 1)

    def test_append_only_response_snapshots_with_bounded_history(self):
        original = self.save(RESPONSES, response())["value"][0]
        self.assertEqual(original["savedAt"], self.now)
        self.assertEqual(original["capturedAt"], MIDNIGHT - 10_000)
        self.now += 1
        self.denied(400, self.save, RESPONSES, [response()], 1)
        self.denied(400, self.save, RESPONSES, response(id="replace"), 1)
        with patch("analysis_records.MAX_RESPONSES", 2):
            saved = self.save(RESPONSES, response(name="夜班"), 1)
            self.assertEqual(saved["value"][0]["name"], "夜班")
            self.assertEqual(saved["value"][1], original)
            self.denied(409, self.save, RESPONSES, response(name="不可覆盖"), 2)
        self.records = AnalysisRecords(self.documents)
        self.assertEqual(self.read(RESPONSES), saved)

    def test_response_case_shape_and_range_validation(self):
        for changes in [dict(basis="other"), dict(price=-1), dict(target=0), dict(name=" "),
                        dict(name="x" * 49), dict(capturedAt=MIDNIGHT + 1), dict(readings=[]),
                        {"from": 2, "to": 2}, {"to": 49}, dict(basis="date", compare="2026-12-18")]:
            self.denied(400, self.save, RESPONSES, response(**changes))
        for detail in [dict(samples=6), dict(actual=float("nan")), dict(complete=1), dict(coverage=1.01),
                       dict(samples=True), dict(subsidy=100)]:
            case = response()
            case["readings"][-1].update(detail)
            self.denied(400, self.save, RESPONSES, case)
        self.assertEqual(self.read(RESPONSES)["revision"], 0)

    def test_template_replace_delete_and_narrowed_point_catalog(self):
        first = template()
        second = template("two", "重点回路", circuits=["in1.p"])
        self.save(TEMPLATES, [first, second])
        narrow = {"in1.p"}
        self.assertEqual(self.read(TEMPLATES, allowed=narrow)["value"], [second])
        self.denied(404, self.save, TEMPLATES, [first, second], 1, allowed=narrow)
        edited = dict(second, name="进线", enabled=False)
        self.assertEqual(self.save(TEMPLATES, [edited], 1, allowed=narrow, knownIds=["two"])["value"], [edited])
        self.assertCountEqual(self.read(TEMPLATES)["value"], [first, edited])
        self.save(TEMPLATES, [], 2, allowed=narrow, knownIds=["two"])
        self.assertEqual(self.read(TEMPLATES)["value"], [first])
        self.denied(409, self.save, TEMPLATES, [second], 3, knownIds=[])
        self.denied(409, self.save, TEMPLATES, [], 3)
        self.assertEqual(self.read(TEMPLATES)["value"], [first])
        self.save(TEMPLATES, [], 3, knownIds=[first["id"]])
        self.records = AnalysisRecords(self.documents)
        self.assertEqual(self.read(TEMPLATES), dict(siteId=CURRENT_SITE_ID, revision=4, value=[]))

    def test_template_limits_unique_names_and_time_spans(self):
        first = template(name="A")
        for candidates in [[first, template("next", "Ａ")], [first, template(name="B")],
                           [template("bad/id")], [template(fields=[])], [template(fields=["energy", "energy"])],
                           [template(granularity="week")], [template(circuits=["in1.p", "in1.p"])],
                           [template(circuits=[])], [template(fields=["cost"])], [dict(first, enabled="true")],
                           [template(**{"to": "2026-12-17T08:01"})], [template(**{"to": "2026-12-10T07:59"})],
                           [template(**{"from": "2026-12-10T08:00:00"})], [first] * 31]:
            self.denied(400, self.save, TEMPLATES, candidates)
        self.assertEqual(self.read(TEMPLATES)["revision"], 0)

    def test_simultaneous_appends_and_audit_rollback(self):
        barrier = Barrier(2)

        def save(name):
            barrier.wait(timeout=5)
            try:
                return self.save(RESPONSES, response(name=name))["revision"]
            except AccountError as exc:
                return exc.status

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(list(pool.map(save, ("早班", "晚班"))), [1, 409])
        before = self.read(RESPONSES)
        self.assertEqual(len(before["value"]), 1)
        self.save(PLAN, plan())
        self.save(TEMPLATES, [template()])
        with self.documents.write() as db:
            entries = db.execute("SELECT actor_id, action, detail FROM customer_audit_event").fetchall()
            self.assertCountEqual([entry[1] for entry in entries],
                                  ["analysis.plan.save", "analysis.response.append", "analysis.templates.save"])
            self.assertTrue(all(entry[0] == OWNER["id"] for entry in entries))
            self.assertNotIn("班组用电", str(entries))
            db.execute("""CREATE TRIGGER abort_audit BEFORE INSERT ON customer_audit_event
                          BEGIN SELECT RAISE(ABORT,'test'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.save(RESPONSES, response(), 1)
        self.assertEqual(self.read(RESPONSES), before)
