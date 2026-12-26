"""Control-plane transactions on disposable databases, without a running deployment."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import patch

from control.store import Error, Store, TICKET_SECONDS
from supervision.config import Target


SITE = Target("customer", "park", "综合站", 19001, "A", "甲企业")
ROOM = Target("customer", "room", "配电房", 19002, "A", "甲企业")
OTHER = Target("customer", "solar", "光伏站", 19003, "B", "乙企业")
TARGETS = (SITE, ROOM, OTHER)
PASSWORD = "Fixture-only-123"


class ControlStoreTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "control.sqlite"
        self.clock = self.enterContext(patch("control.store.time", return_value=1_800_000_000))
        self.store = Store(self.path, TARGETS)
        self.assertEqual(self.store.command("state", {}, "", "")[0], dict(initialized=False, user=None))
        self.admin = self.login("admin", bootstrap=True)
        self.command("user", dict(username="operator", displayName="值班员", password=PASSWORD,
                                  tenantIds=["A"], enabled=True))
        self.member = self.login("operator")

    def login(self, username, password=PASSWORD, *, bootstrap=False):
        action = "bootstrap" if bootstrap else "login"
        state, token = self.store.command(action, dict(username=username, displayName="管理员", password=password), "", "")
        return token, state["csrfToken"]

    def command(self, action, data, auth=None):
        return self.store.command(action, data, *(auth or self.admin))[0]

    def state(self, auth=None):
        return self.command("state", {}, auth)

    def row(self, table, key):
        field = {"tenants": "id", "users": "username", "instances": "instanceId"}[table]
        return next(row for row in self.state()[table] if row[field] == key)

    def rejected(self, status, call, *args):
        with self.assertRaises(Error) as raised:
            call(*args)
        self.assertEqual(raised.exception.status, status)

    def ticket(self, target=SITE):
        return self.command("ticket", dict(instanceId=target.id), self.member)["code"]

    def exchange(self, code, target=SITE):
        return self.store.internal("exchange", dict(code=code), target)["sessionToken"]

    def policy(self, token, target=SITE):
        return self.store.internal("policy", dict(sessionToken=token), target)

    def test_legacy_store_upgrades_existing_rows_once_and_survives_restart(self):
        # Preserve the populated tables, including memberships, sessions and grants.
        token = self.exchange(self.ticket())
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("ALTER TABLE control_tenants DROP COLUMN revision")
            db.execute("ALTER TABLE control_users DROP COLUMN revision")
        self.store = Store(self.path, TARGETS)
        tenant = self.row("tenants", "A")
        user = self.row("users", "operator")
        self.assertEqual((tenant["revision"], user["revision"], self.row("users", "admin")["revision"]), (0, 0, 0))
        self.assertEqual(self.policy(token)["user"]["id"], user["id"])
        self.command("tenant", tenant | dict(name="甲企业新名称"))
        self.command("user", user | dict(displayName="新值班员"))
        self.store = Store(self.path, TARGETS)
        self.assertEqual(self.row("tenants", "A"), tenant | dict(name="甲企业新名称", revision=1))
        self.assertEqual(self.row("users", "operator"), user | dict(displayName="新值班员", revision=1))
        self.assertEqual(self.state(self.login("operator"))["tenants"], [self.row("tenants", "A")])
        self.rejected(401, self.policy, token)

    def test_administrator_and_member_boundaries(self):
        self.assertTrue(self.state()["user"]["administrator"])
        member = self.state(self.member)
        self.assertFalse(member["user"]["administrator"])
        self.assertTrue({"users", "audit"}.isdisjoint(member))
        self.assertEqual([t["id"] for t in member["tenants"]], ["A"])
        self.assertEqual({s["instanceId"] for s in member["instances"]}, {SITE.id, ROOM.id})
        for item in member["instances"]:
            self.assertTrue({"port", "acknowledgedAt", "publishedAt"}.isdisjoint(item))
        for action in ("tenant", "user", "publish", "restore"):
            self.rejected(403, self.command, action, {}, self.member)
        self.rejected(403, self.command, "ticket", dict(instanceId=SITE.id))
        self.rejected(403, self.command, "tenant", self.row("tenants", "A"), (self.admin[0], ""))
        self.rejected(404, self.command, "user", self.row("users", "admin") | dict(enabled=False))
        self.rejected(409, self.store.command, "bootstrap", dict(username="second", password=PASSWORD), "", "")

    def test_concurrent_edits_require_exact_integer_revision_and_one_winner(self):
        for action, base, field in (("tenant", self.row("tenants", "A"), "name"),
                                    ("user", self.row("users", "operator"), "displayName")):
            with self.subTest(action=action):
                self.rejected(409, self.command, action, {k: v for k, v in base.items() if k != "revision"})
                for invalid in (None, False, "0", 0.0):
                    self.rejected(409, self.command, action, base | dict(revision=invalid))
                ready = Barrier(2)

                def save(name):
                    ready.wait(timeout=5)
                    try:
                        self.command(action, base | {field: name})
                    except Error as error:
                        return error.status
                    return name

                with ThreadPoolExecutor(max_workers=2) as pool:
                    results = list(pool.map(save, ["第一版", "第二版"]))
                self.assertEqual(results.count(409), 1)
                winner = next(value for value in results if value != 409)
                current = self.row("tenants", "A") if action == "tenant" else self.row("users", "operator")
                self.assertEqual(current, base | {field: winner, "revision": 1})
                self.rejected(409, self.command, action, base | dict(enabled=False))
        # A rejected stale edit must not invalidate a fresh login.
        self.member = self.login("operator")
        self.rejected(409, self.command, "user", self.row("users", "operator") | dict(revision=0, tenantIds=["B"]))
        self.assertEqual(self.policy(self.exchange(self.ticket()))["tenantId"], "A")

    def test_tenant_suspension_invalidates_grants_and_requires_new_acknowledgements(self):
        grant = dict(instanceId=SITE.id, version=0, enabled=True, modules=["monitor", "alarms"])
        self.command("publish", grant)
        self.rejected(409, self.command, "publish", grant)
        self.rejected(409, self.store.internal, "ack", dict(version=0), SITE)
        self.assertIsNone(self.row("instances", SITE.id)["acknowledgedAt"])
        self.store.internal("ack", dict(version=1), SITE)
        ack = self.clock.return_value
        self.clock.return_value += 5
        self.store.internal("ack", dict(version=1), SITE)
        self.assertEqual(self.row("instances", SITE.id)["acknowledgedAt"], ack)
        self.assertEqual(sum(e["action"] == "实例回执" for e in self.state()["audit"]), 1)
        token, code = self.exchange(self.ticket()), self.ticket(ROOM)
        other = self.row("instances", OTHER.id)
        self.command("tenant", self.row("tenants", "A") | dict(enabled=False))
        self.assertEqual(self.state(self.member)["instances"], [])
        for target, version in ((SITE, 2), (ROOM, 1)):
            row = self.row("instances", target.id)
            self.assertEqual(row["version"], version)
            self.assertTrue(row["managed"])
            self.assertFalse(row["available"])
            self.assertIsNone(row["acknowledgedAt"])
            self.rejected(403, self.ticket, target)
        self.rejected(409, self.command, "publish", grant | dict(version=2))
        self.rejected(409, self.store.internal, "ack", dict(version=1), SITE)
        self.command("tenant", self.row("tenants", "A") | dict(enabled=True))
        self.assertEqual(self.row("instances", OTHER.id), other)
        self.assertEqual(self.row("instances", SITE.id)["version"], 3)
        self.assertFalse(self.row("instances", ROOM.id)["managed"])
        self.rejected(401, self.policy, token)
        self.rejected(401, self.exchange, code, ROOM)
        self.assertEqual(self.policy(self.exchange(self.ticket()))["modules"], grant["modules"])

    def test_tickets_are_instance_scoped_single_use_and_expire_at_deadline(self):
        self.rejected(403, self.ticket, OTHER)
        code = self.ticket()
        for target in (ROOM, OTHER):
            self.rejected(401, self.exchange, code, target)
        token = self.exchange(code)
        self.rejected(401, self.exchange, code)
        self.rejected(401, self.policy, token, OTHER)
        self.assertEqual(self.policy(token)["user"]["username"], "operator")
        expiring = self.ticket()
        self.clock.return_value += TICKET_SECONDS
        self.rejected(401, self.exchange, expiring)
        self.store.internal("logout", dict(sessionToken=token), ROOM)
        self.assertEqual(self.policy(token)["instanceId"], SITE.id)
        self.store.internal("logout", dict(sessionToken=token), SITE)
        self.rejected(401, self.policy, token)
        token, code = self.exchange(self.ticket()), self.ticket()
        self.command("logout", {}, self.member)
        self.rejected(401, self.policy, token)
        self.rejected(401, self.exchange, code)

    def test_restore_and_expired_policy_do_not_revive_old_grants(self):
        grant = dict(instanceId=SITE.id, enabled=True, modules=["monitor"])
        self.command("publish", grant | dict(version=0, expiresAt=self.clock.return_value + 30))
        token = self.exchange(self.ticket())
        self.clock.return_value += 30
        self.rejected(401, self.policy, token)
        self.rejected(403, self.ticket)
        self.command("publish", grant | dict(version=1))
        self.rejected(401, self.policy, token)
        token, code = self.exchange(self.ticket()), self.ticket()
        self.command("restore", dict(instanceId=SITE.id, version=2))
        self.assertFalse(self.row("instances", SITE.id)["managed"])
        self.rejected(401, self.policy, token)
        self.rejected(401, self.exchange, code)

    def test_password_change_revokes_every_session_and_prevents_stale_admin_overwrite(self):
        second = self.login("operator")
        original = self.row("users", "operator")
        token = self.exchange(self.ticket())
        code = self.command("ticket", dict(instanceId=SITE.id), second)["code"]
        change = dict(password=PASSWORD, newPassword="Fixture-updated-456")
        self.rejected(403, self.command, "password", change | dict(password="Incorrect-fixture"), self.member)
        self.assertEqual(self.row("users", "operator"), original)
        self.command("password", change, self.member)
        self.assertEqual(self.row("users", "operator"), original | dict(revision=1))
        for auth in (self.member, second):
            self.assertIsNone(self.state(auth)["user"])
        self.rejected(401, self.policy, token)
        self.rejected(401, self.exchange, code)
        self.rejected(409, self.command, "user", original | dict(password="Stale-reset-789"))
        self.rejected(401, self.login, "operator")
        self.member = self.login("operator", change["newPassword"])
        self.assertEqual(self.policy(self.exchange(self.ticket()))["user"]["id"], original["id"])

    def test_admin_reset_reassigns_membership_and_account_disable_revokes_access(self):
        token, code = self.exchange(self.ticket()), self.ticket()
        reset = "Fixture-reset-456"
        self.command("user", self.row("users", "operator") | dict(password=reset, tenantIds=["B"]))
        self.assertIsNone(self.state(self.member)["user"])
        self.rejected(401, self.policy, token)
        self.rejected(401, self.exchange, code)
        self.rejected(401, self.login, "operator")
        self.member = self.login("operator", reset)
        self.rejected(403, self.ticket, SITE)
        token = self.exchange(self.ticket(OTHER), OTHER)
        self.assertEqual(self.policy(token, OTHER)["tenantId"], "B")
        self.command("user", self.row("users", "operator") | dict(enabled=False))
        self.assertEqual(self.row("users", "operator")["revision"], 2)
        self.assertIsNone(self.state(self.member)["user"])
        self.rejected(401, self.policy, token, OTHER)
        self.rejected(401, self.login, "operator", reset)


if __name__ == "__main__":
    unittest.main()
