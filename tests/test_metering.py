"""Project-local metering with real sessions, an ephemeral DB and no live hardware."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
import unittest
from unittest.mock import patch

from customer_accounts import CURRENT_SITE_ID, CustomerAccounts
from metering import BILL, BOOK, READING, REGISTER, ROUTES
from tests import test_customer_accounts as auth


def stamp(day):
    return int(datetime.fromisoformat(day).replace(tzinfo=timezone(timedelta(hours=8))).timestamp()) * 1000


def meter(**changes):
    return dict(dict(medium="electricity", name="配电总表", serial="MAIN-1", multiplier=10000, dailyLimit=5000),
                **changes)


def reading(day, bottom, **changes):
    return dict(dict(meterId="E-1", at=stamp(day), bottom=bottom, confirmed=False, note=""), **changes)


def bill(**changes):
    return dict(dict(meterId="E-1", period="2024-02", rate=7500), **changes)


class MeteringTests(unittest.TestCase):
    def setUp(self):
        self.site = auth.CustomerAccountTests()
        self.site.setUp()
        self.addCleanup(self.site.doCleanups)
        self.admin = self.site.setup_admin()
        self.revision = 0

    def read(self, actor=None):
        status, body, _ = self.site.signed(actor or self.admin, "GET", BOOK)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["siteId"], CURRENT_SITE_ID)
        self.assertEqual(body["revision"], self.revision)
        return body

    def post(self, path, fields, expected=201, actor=None):
        body = dict(siteId=CURRENT_SITE_ID, revision=self.revision) | fields
        status, data, _ = self.site.signed(actor or self.admin, "POST", path, body)
        self.assertEqual(status, expected, data)
        if status == 201:
            self.revision += 1
            self.assertEqual(data["revision"], self.revision)
        return data

    def member(self, name, **fields):
        self.site.create_account(self.admin, username=name, **fields)
        return self.site.change_password(self.site.log_in(name, auth.INITIAL_PASSWORD))

    def test_first_setup_site_scope_roles_and_revocation(self):
        self.assertEqual(self.read()["meters"], [])
        self.assertEqual(self.site.request("GET", BOOK)[0], 401)
        self.assertEqual(self.site.request("POST", REGISTER, {}, cookie=self.admin[0])[0], 403)
        self.assertEqual(self.site.signed(self.admin, "GET", BOOK + "?siteId=other")[0], 404)
        self.assertEqual(self.site.signed(self.admin, "GET", BOOK + "?site=other")[0], 400)
        self.post(REGISTER, meter(siteId="other"), 404)
        self.post(REGISTER, meter())
        operator = self.member("operator-1", groupId="operator")
        self.assertEqual(self.read(operator)["readings"], [])
        for path in (READING, REGISTER, BILL):
            self.post(path, {}, 403, operator)
        for name, props in (("no-site", dict(siteScope=[])), ("no-analysis", dict(denials=["analysis.view"]))):
            member = self.member(name, grants=["analysis.readings", "analysis.billing"], **props)
            self.assertEqual(self.site.signed(member, "GET", BOOK)[0], 403)
            self.post(READING, reading("2024-02-01", 0), 403, member)
        status, group, _ = self.site.signed(self.admin, "POST", "/api/permission-groups",
                                           {"name": "抄表组", "permissions": ["analysis.view", "analysis.readings"]})
        self.assertEqual(status, 201)
        reader = self.member("reader", groupId=group["id"], siteScope=[CURRENT_SITE_ID])
        self.post(READING, reading("2024-02-01", 0), actor=reader)
        self.post(READING, reading("2024-03-01", 300), actor=reader)
        self.post(BILL, bill(), 403, reader)
        self.post(REGISTER, meter(serial="A2"), 403, reader)
        status, _, _ = self.site.signed(self.admin, "PUT", "/api/permission-groups",
                                         {**group, "permissions": ["analysis.view"]})
        self.assertEqual(status, 200)
        self.post(READING, reading("2024-03-02", 310), 403, reader)
        clerk = self.member("clerk", grants=["analysis.billing"])
        self.post(READING, reading("2024-03-02", 310), 403, clerk)
        self.post(BILL, bill(), actor=clerk)
        self.assertEqual(self.read(reader)["bills"][0]["actorName"], clerk[2]["name"])
        events = self.site.signed(self.admin, "GET", "/api/audit?action=meter.archive")[1]["events"]
        self.assertEqual(len(events), 1)
        self.assertIn("clerk", str(events[0]))

    def test_frozen_project_scopes_and_catalog(self):
        root = Path(__file__).resolve().parents[1]
        release = json.loads((root / "projects/power-room/project.json").read_text("utf-8"))
        self.site.stop_server()
        self.site.start_server(release=dict(release, mode="customer"))
        for medium in ("water", "gas", "steam", "cooling", "compressedAir"):
            self.post(REGISTER, meter(medium=medium), 400)
        self.post(REGISTER, meter())
        paths = {item["path"] for item in self.site.server.api_catalog()["items"]}
        self.assertTrue(paths.issuperset(ROUTES))
        release["modules"].remove("metering")
        self.site.server.project_release = release
        self.assertEqual(self.site.signed(self.admin, "GET", BOOK)[0], 404)
        self.post(READING, reading("2024-01-03", 0), 404)
        self.assertFalse(any(item["path"] in ROUTES for item in self.site.server.api_catalog()["items"]))

    def test_steam_cooling_and_compressed_air_are_independent_and_durable(self):
        for medium, prefix in (("steam", "S"), ("cooling", "C"), ("compressedAir", "A")):
            with self.subTest(medium=medium):
                self.post(REGISTER, meter(serial=prefix + "0001", medium=medium))
                self.post(REGISTER, meter(serial=prefix + "0002", medium=medium))
                for i in (1, 2):
                    key = f"{prefix}-{i}"
                    self.post(READING, reading("2024-02-01", 1000, meterId=key))
                    self.post(READING, reading("2024-03-01", 3500 - 500*i, meterId=key))
                self.post(BILL, bill(meterId=prefix + "-2"), 400)
                self.post(BILL, bill(meterId=prefix + "-1"))
        book = self.read()
        self.assertEqual([r["id"] for r in book["meters"]], ["S-1", "S-2", "C-1", "C-2", "A-1", "A-2"])
        self.assertEqual([r["medium"] for r in book["bills"]], ["steam", "cooling", "compressedAir"])
        self.assertTrue(all(r["usage"] == "20000000" and r["amount"] == "1500" for r in book["bills"]))
        self.site.stop_server()
        self.site.start_server()
        self.assertEqual(book, self.read())

    def test_archive_recomputes_from_boundary_readings_and_persists(self):
        self.post(REGISTER, meter())
        self.post(REGISTER, meter(serial="Branch", name="动力"))
        self.post(REGISTER, meter(serial="water", medium="water"))
        self.assertEqual([m["role"] for m in self.read()["meters"]], ["supply", "branch", "supply"])
        self.post(READING, reading("2024-01-16", 0))
        self.post(READING, reading("2024-02-01", 1000))
        self.post(BILL, bill(), 400)
        change = {"closing": 1125, "multiplier": 2500, "serial": "new.one"}
        self.post(READING, reading("2024-02-15", 500, replacement=change, note="检修"))
        self.post(READING, reading("2024-03-01", 800))
        self.post(BILL, bill(meterId="E-2"), 400)
        for fields in (bill(amount="42"), bill(usage="10"), bill(period="9999-12"), bill(rate=-1), bill(rate=True)):
            self.post(BILL, fields, 400)
        self.post(BILL, bill())
        self.post(BILL, bill(rate=0), 409)
        self.post(READING, reading("2024-02-02", 1100), 400)
        self.post(READING, reading("2024-01-31", 500, replacement=dict(change, serial="new.next"), note="检修"), 400)
        self.post(REGISTER, meter(serial="NEW.ONE"), 400)
        before = self.read()
        self.assertEqual(len(before["bills"]), 1)
        invoice = before["bills"][0]
        self.assertEqual(invoice["usage"], "2000000")
        self.assertEqual(invoice["amount"], "150")
        self.assertEqual(before["readings"][2]["replacement"], change)
        self.site.stop_server()
        self.site.start_server()
        self.assertEqual(before, self.read())

    def test_value_checks_and_anomaly_confirmation(self):
        self.post(REGISTER, meter(dailyLimit=1, multiplier=1000))
        self.post(READING, reading("2024-02-01", 0))
        self.post(READING, reading("2024-02-01", 20), 400)
        for value in (True, 1.5, -1, 10**13):
            self.post(READING, reading("2024-02-02", value), 400)
        self.post(READING, reading("2024-02-02", 2000), 422)
        self.post(READING, reading("2024-02-02", 2000, confirmed=True), 422)
        self.post(READING, reading("2024-02-02", 2000, confirmed=True, note="复核"))
        self.post(READING, reading("2024-02-01T12:00", 2001), 400)
        self.post(READING, reading("2024-02-01T12:00", 1), 422)
        self.post(READING, reading("2024-02-03", 1000), 400)
        self.post(READING, reading("2024-02-03", 500, replacement=dict(closing=2000,
                  serial="ｍａｉｎ-1", multiplier=2000), note="换表"), 400)
        self.post(READING, reading("2024-02-03", 500, flagged=False), 400)
        self.assertEqual([r["flagged"] for r in self.read()["readings"]], [False, True])

    def test_archive_precision_across_multiplier_changes(self):
        self.post(REGISTER, meter(multiplier=1000))
        self.post(READING, reading("2024-01-01", 10))
        self.post(READING, reading("2024-02-01", 100, replacement=dict(closing=15, multiplier=5000,
                  serial="FEB"), note="一月末更换"))
        self.post(READING, reading("2024-03-01", 0, replacement=dict(closing=101, multiplier=2000,
                  serial="MAR"), note="二月末更换"))
        self.post(BILL, bill(rate=10000))
        invoice = self.read()["bills"][0]
        self.assertEqual((invoice["usage"], invoice["amount"]), ("5000", "1"))

    def test_stale_save_race_and_audit_rollback(self):
        self.post(REGISTER, meter())
        def submit(value):
            body = dict(siteId=CURRENT_SITE_ID, revision=1, **reading("2024-02-01", value))
            return self.site.signed(self.admin, "POST", READING, body)[0]
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(submit, [30, 40])), [201, 409])
        self.revision += 1
        self.assertEqual(len(self.read()["readings"]), 1)
        with patch.object(CustomerAccounts, "audit", side_effect=sqlite3.OperationalError("test")):
            self.post(READING, reading("2024-02-02", 50), 500)
        self.assertEqual(len(self.read()["readings"]), 1)
        self.post(READING, reading("2024-02-02", 50))
        self.assertEqual(len(self.read()["readings"]), 2)
