"""The runtime timeline is per project and honours the normal account boundary."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from project_runtime import BUCKET_MS, DAY_MS, ProjectRuntime, clock_ms
from server import Handler, HuinengServer, PROJECT_RUNTIME


def sample(key, status, latency=2):
    return dict(id=key, name=key, group="connection", status=status, summary=status,
                detail="", metrics=[], lastSeenAt=None, latencyMs=latency)


class RuntimeJournal(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.server = SimpleNamespace(store=SimpleNamespace(path=self.root / "work.sqlite"),
                                      instance_id="station", started=time.monotonic(),
                                      project_release={"projectId": "site"})
        self.monitor = ProjectRuntime(self.server)
        self.t = (clock_ms() // BUCKET_MS - 3) * BUCKET_MS

    def test_worst_interval_transitions_gaps_and_relaunch(self):
        t = self.t
        for step, (status, delay) in enumerate((("ok", 7), ("error", 13), ("error", 3), ("ok", 5))):
            self.monitor.record(t + 10_000 * step, [sample("api", "ok"), sample("database", status, delay)])
        data = self.monitor.snapshot()
        self.assertEqual(data["timeline"][0]["states"]["database"], "error")
        self.assertEqual(data["timeline"][0]["dbMs"], 13)
        self.assertEqual(data["components"][1]["since"], t + 30_000)
        self.assertEqual([e["durationMs"] for e in data["events"]], [20_000, 10_000, None])
        next_run = ProjectRuntime(self.server)
        next_run.record(t + 2 * BUCKET_MS, [sample("api", "ok")])
        data = next_run.snapshot()
        self.assertEqual([b["time"] for b in data["timeline"]], [t, t + 2 * BUCKET_MS])
        self.assertEqual(len(data["events"]), 4)
        self.assertIsNone(data["events"][0]["previous"])
        self.assertFalse(self.server.store.path.exists())
        self.server.project_release = {"projectId": "other"}
        isolated = ProjectRuntime(self.server)
        isolated.record(t, [sample("api", "ok")])
        self.assertEqual(len(isolated.snapshot()["events"]), 1)

    def test_detail_sampling_is_bounded_persistent_and_private(self):
        for index in range(63):
            record = sample("gateway", "ok", index)
            record["inspection"] = {"facts": [{"label": "临时信息", "value": "only-in-memory"}]}
            self.monitor.record(self.t + index * 10_000, [record])
        observations = self.monitor.snapshot()["components"][0]["observations"]
        self.assertEqual([v["latencyMs"] for v in observations], list(range(3, 63)))
        self.assertNotIn("only-in-memory", self.monitor.path.read_bytes().decode("utf-8", errors="ignore"))
        restored = ProjectRuntime(self.server)
        restored.record(self.t + 630_000, [sample("gateway", "error", None)])
        observations = restored.snapshot()["components"][0]["observations"]
        self.assertEqual(len(observations), 60)
        self.assertEqual(observations[-2]["latencyMs"], 62)
        self.assertIsNone(observations[-1]["latencyMs"])
        restored.record(self.t + 1_400_000, [sample("gateway", "ok")])
        self.assertEqual(len(restored.snapshot()["components"][0]["observations"]), 1)

    def test_call_history_records_observed_results_only(self):
        self.assertEqual(self.monitor.link_history("weather"), [])
        for i in range(16):
            self.monitor.note_link("weather", time.perf_counter(), i % 2 == 0, reason=str(i))
        history = self.monitor.link_history("weather")
        self.assertEqual([int(r["reason"]) for r in history], list(range(15, 3, -1)))
        self.assertFalse(history[0]["success"])
        self.assertEqual(set(history[0]), {"at", "latencyMs", "success", "reason"})

    def test_journal_unavailable_recovers_pending_data(self):
        t = self.t
        self.monitor.path.mkdir()
        self.monitor.record(t, [sample("gateway", "error")])
        self.assertFalse(self.monitor.snapshot()["storageOk"])
        self.monitor.path.rmdir()
        self.monitor.record(t + 10_000, [sample("gateway", "ok")])
        self.assertTrue(self.monitor.snapshot()["storageOk"])
        reload = ProjectRuntime(self.server)
        reload.record(t + 20_000, [sample("gateway", "ok")])
        self.assertEqual([e["status"] for e in reload.snapshot()["events"]], ["ok", "error"])
        self.assertEqual(reload.snapshot()["timeline"][0]["states"]["gateway"], "error")

    def test_retention_windows(self):
        for days in (31, 2, 0):
            self.monitor.record(self.t - days * DAY_MS, [sample("api", "ok")])
        data = self.monitor.snapshot()
        self.assertEqual(len(data["events"]), 2)
        self.assertEqual(len(data["timeline"]), 1)


class RuntimeApi(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        self.server = self.enterContext(HuinengServer(0, root / "private.sqlite"))
        worker = Thread(target=self.server.serve_forever, args=(0.02,))
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)
        deadline = time.monotonic() + 5
        while not self.server.project_runtime.checked and time.monotonic() < deadline:
            time.sleep(.01)

    def get(self, path=PROJECT_RUNTIME, method="GET", body=None, **headers):
        with closing(HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)) as c:
            c.request(method, path, body=body, headers=headers)
            with c.getresponse() as r:
                return r.status, json.loads(r.read()), r.headers

    def test_demo_scope_and_read_only(self):
        role = {"X-Role": "operator"}
        self.assertEqual(self.get()[0], 403)
        self.assertEqual(self.get(Origin="http://other", **role)[0], 403)
        self.assertEqual(self.get(**role, **{"X-Forwarded-Host": "example.com"})[0], 403)
        self.assertEqual(self.get(PROJECT_RUNTIME + "?site=2", **role)[0], 400)
        self.assertEqual(self.get(method="POST", **role)[0], 405)
        with patch("project_runtime.collect", side_effect=AssertionError("never rescan on GET")):
            status, result, headers = self.get(**role)
        self.assertEqual(status, 200)
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertEqual(len(result["components"]), 11)
        for component in result["components"]:
            self.assertTrue(component["observations"])
            self.assertGreaterEqual(len(component["inspection"]["route"]), 2)
        self.assertNotIn("private.sqlite", json.dumps(result))
        self.assertEqual(next(row for row in result["components"] if row["id"] == "api")["status"], "ok")
        self.server.project_release = {"mode": "production"}
        self.assertEqual(self.get(**role)[0], 401)

    def test_customer_diagnostics_require_a_local_admin_session(self):
        self.server.project_release = {"mode": "customer"}
        role = {"X-Role": "operator"}
        self.assertEqual(self.get(**role)[0], 401)
        status, session, headers = self.get(
            "/api/session/setup", "POST", json.dumps(dict(username="owner", name="客户管理员", password=token_hex(16))),
            Origin=f"http://127.0.0.1:{self.server.server_port}", **{"Content-Type": "application/json"})
        self.assertEqual(status, 200, session)
        self.assertEqual(session["mode"], "authenticated")
        cookie = headers["Set-Cookie"].split(";", 1)[0]
        self.assertEqual(self.get(**role)[0], 401)
        status, result, headers = self.get(Cookie=cookie)
        self.assertEqual(status, 200, result)
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertEqual(len(result["components"]), 11)
        self.assertNotIn("private.sqlite", json.dumps(result))
        self.assertEqual(self.get(method="POST", Cookie=cookie)[0], 405)

    def test_admin_and_station_scope(self):
        account = dict(administrator=False, siteScope="all", mustChangePassword=False)
        with patch.object(self.server.identity, "resolve", return_value=(None, (account, "token"))):
            self.assertEqual(self.get()[0], 403)
            account.update(administrator=True, siteScope=["other"])
            self.assertEqual(self.get()[0], 403)
            account.update(siteScope="all", mustChangePassword=True)
            self.assertEqual(self.get()[0], 403)
            account.update(mustChangePassword=False)
            self.assertEqual(self.get()[0], 200)

    def test_passive_links(self):
        self.assertIsNone(self.server.project_runtime.get_link("enterprise"))
        self.server.enterprise_operations = lambda: {"sites": [{"status": "protected"}, {"status": "online"}]}
        self.assertEqual(self.get("/api/enterprise-operations")[0], 200)
        entry = self.server.project_runtime.get_link("enterprise")
        self.assertFalse(entry["success"])
        self.assertEqual((entry["total"], entry["online"], entry["protected"]), (2, 1, 1))
