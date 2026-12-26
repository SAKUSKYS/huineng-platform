from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
from http.client import HTTPConnection, RemoteDisconnected
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier, Thread
import time
import unittest
from unittest.mock import patch

from inspections import DAY_MS
from monitoring import HOUR, MINUTE
from server import DocumentStore, HOST, POINT_IDS, ROOT, Handler, HuinengServer, existing_service, main


def legacy_example():
    items = []
    for item_id, kind, x, y, w, h, label, point in (
        ("incoming", "text", 544, 64, 164, 30, "10 kV 进线", ""),
        ("transformer", "transformer", 544, 155, 64, 80, "T1 主变压器\n10 / 0.4 kV", ""),
        ("main-breaker", "breaker", 544, 269, 44, 56, "QF0 进线断路器", "in1.s"),
        ("main-voltage", "meter", 782, 128, 180, 62, "线电压", "in1.u"),
        ("main-current", "meter", 782, 205, 180, 62, "进线电流", "in1.i"),
        ("main-power", "meter", 782, 282, 180, 62, "有功功率", "in1.p"),
        ("main-bus", "bus", 544, 354, 792, 18, "0.4 kV 低压母线", ""),
        ("power-switch", "switch", 284, 453, 44, 52, "QF1", "out1.s"),
        ("power-current", "meter", 389, 543, 142, 62, "回路电流", "out1.i"),
        ("power-load", "load", 284, 615, 46, 48, "动力回路", ""),
        ("light-switch", "switch", 544, 453, 44, 52, "QF2", "out2.s"),
        ("light-current", "meter", 649, 543, 142, 62, "回路电流", "out2.i"),
        ("light-load", "load", 544, 615, 46, 48, "照明回路", ""),
        ("ac-switch", "switch", 804, 453, 44, 52, "QF3", "out3.s"),
        ("ac-current", "meter", 909, 543, 142, 62, "回路电流", "out3.i"),
        ("ac-load", "load", 804, 615, 46, 48, "空调回路", ""),
    ):
        item = dict(id=item_id, kind=kind, x=x, y=y, w=w, h=h, label=label)
        if point:
            item["pointId"] = point
        items.append(item)
    wires = [
        {"id": wire_id, "from": {"id": source, "port": "bottom"}, "to": {"id": target, "port": "top"}}
        for wire_id, source, target in (
            ("w-incoming-t1", "incoming", "transformer"), ("w-t1-qf0", "transformer", "main-breaker"),
            ("w-qf0-bus", "main-breaker", "main-bus"), ("w-bus-qf1", "main-bus", "power-switch"),
            ("w-qf1-load", "power-switch", "power-load"), ("w-bus-qf2", "main-bus", "light-switch"),
            ("w-qf2-load", "light-switch", "light-load"), ("w-bus-qf3", "main-bus", "ac-switch"),
            ("w-qf3-load", "ac-switch", "ac-load"),
        )
    ]
    return {"name": "低压配电一次图", "items": items, "wires": wires}


class ServiceTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.database = self.root / "test.sqlite3"
        self.dist = self.root / "dist"
        self.dist.mkdir()
        (self.dist / "index.html").write_text("<title>汇能智能</title>", encoding="utf-8")
        self.start_server()
        self.addCleanup(self.stop_server)

    def start_server(self, port=0):
        self.server = HuinengServer(port, self.database, dist=self.dist)
        self.thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02})
        self.thread.start()

    def stop_server(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def request(self, method, path, body=None, *, role=None):
        headers = {}
        if role is not None:
            headers["X-Role"] = role
        content = None
        if body is not None:
            content = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        connection = HTTPConnection(HOST, self.server.server_port, timeout=5)
        try:
            connection.request(method, path, body=content, headers=headers)
            response = connection.getresponse()
            result = response.read()
            if response.getheader("Content-Type", "").startswith("application/json"):
                result = json.loads(result)
            return response.status, result
        finally:
            connection.close()

    def editor(self, method, path, body=None):
        return self.request(method, path, body, role="editor")

    def operator(self, path, body):
        return self.request("POST", path, body, role="operator")

    def draft(self):
        status, draft = self.editor("GET", "/api/draft")
        self.assertEqual(status, 200)
        return draft

    def test_role_boundaries(self):
        for role in (None, "viewer"):
            for method, path in (
                ("GET", "/api/draft"),
                ("PUT", "/api/draft"),
                ("POST", "/api/publish"),
                ("POST", "/api/scenario"),
            ):
                with self.subTest(role=role, method=method, path=path):
                    status, body = self.request(method, path, {}, role=role)
                    self.assertEqual(status, 403)
                    self.assertIn("编辑", body["error"])
        self.assertEqual(self.request("GET", "/api/health"), (200, {"ok": True}))
        self.assertEqual(self.request("POST", "/api/live")[0], 405)
        self.assertEqual(self.request("GET", "/api/live")[0], 200)
        self.assertEqual(self.request("GET", "/api/telemetry")[0], 200)

    def test_example_is_read_only_and_independent_of_publication(self):
        draft = self.draft()
        self.assertEqual(self.request("GET", "/api/example"), (200, draft["doc"]))
        self.assertEqual(self.request("PUT", "/api/example", {}, role="editor")[0], 405)
        edited = {**draft["doc"], "name": "自定义画面"}
        self.assertEqual(self.editor("PUT", "/api/draft", {"revision": 1, "doc": edited})[0], 200)
        self.assertEqual(self.editor("POST", "/api/publish", {"revision": 2})[0], 200)
        self.assertEqual(self.request("GET", "/api/live"), (200, {"version": 2, "doc": edited}))
        self.assertEqual(self.request("GET", "/api/example"), (200, draft["doc"]))

    def test_legacy_seed_upgrade_and_idempotence(self):
        old = legacy_example()
        legacy_path = self.root / "legacy.json"
        legacy_path.write_text(json.dumps(old, ensure_ascii=False), encoding="utf-8")
        example = self.request("GET", "/api/example")[1]
        database = self.root / "legacy.sqlite3"
        self.assertEqual(DocumentStore(database, legacy_path).live(), {"version": 1, "doc": old})

        store = DocumentStore(database, ROOT / "seed.json")
        expected_draft = {"revision": 1, "version": 1, "publishedRevision": 1, "doc": example}
        self.assertEqual(store.draft(), expected_draft)
        self.assertEqual(store.live(), {"version": 1, "doc": example})
        self.assertEqual(DocumentStore(database, ROOT / "seed.json").draft(), expected_draft)

    def test_legacy_upgrade_preserves_edited_documents_and_history(self):
        old = legacy_example()
        legacy_path = self.root / "legacy.json"
        legacy_path.write_text(json.dumps(old, ensure_ascii=False), encoding="utf-8")
        modified = {**old, "name": "保留现有画面"}
        for case in ("saved", "published", "changed_draft", "changed_live"):
            with self.subTest(case=case):
                database = self.root / f"{case}.sqlite3"
                store = DocumentStore(database, legacy_path)
                if case == "saved":
                    store.save(1, old)
                elif case == "published":
                    store.publish(1)
                else:
                    table = "draft" if case == "changed_draft" else "published"
                    with store.write() as db:
                        db.execute(f"UPDATE {table} SET doc = ?", (json.dumps(modified),))
                before = store.draft(), store.live()
                with closing(sqlite3.connect(database)) as db:
                    history = db.execute("SELECT * FROM published ORDER BY version").fetchall()
                reopened = DocumentStore(database, ROOT / "seed.json")
                self.assertEqual((reopened.draft(), reopened.live()), before)
                with closing(sqlite3.connect(database)) as db:
                    self.assertEqual(db.execute("SELECT * FROM published ORDER BY version").fetchall(), history)

    def test_concurrent_saves_and_outdated_publish(self):
        draft = self.draft()
        gate = Barrier(2, timeout=5)

        def save(name):
            edited = deepcopy(draft["doc"])
            edited["name"] = name
            gate.wait()
            return self.editor("PUT", "/api/draft", {"revision": 1, "doc": edited})

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(save, ("版本甲", "版本乙")))
        self.assertEqual(sorted(status for status, _ in results), [200, 409])
        winner = next(body for status, body in results if status == 200)
        self.assertEqual(winner["revision"], 2)
        self.assertEqual(self.draft(), winner)
        self.assertEqual(self.editor("POST", "/api/publish", {"revision": 1})[0], 409)
        self.assertEqual(self.request("GET", "/api/live"), (200, {"version": 1, "doc": draft["doc"]}))

    def test_draft_live_isolation_and_restart(self):
        initial = self.draft()
        self.assertEqual(
            (initial["revision"], initial["version"], initial["publishedRevision"]), (1, 1, 1)
        )
        edited = deepcopy(initial["doc"])
        edited["items"][0]["label"] = "发布后可见"
        edited["items"][0]["x"] += 30
        status, saved = self.editor("PUT", "/api/draft", {"revision": 1, "doc": edited})
        self.assertEqual(status, 200)
        self.assertEqual((saved["revision"], saved["version"], saved["publishedRevision"]), (2, 1, 1))
        self.assertEqual(self.request("GET", "/api/live"), (200, {"version": 1, "doc": initial["doc"]}))
        status, published = self.editor("POST", "/api/publish", {"revision": 2})
        self.assertEqual(status, 200)
        self.assertEqual(
            (published["revision"], published["version"], published["publishedRevision"]), (2, 2, 2)
        )
        self.assertEqual(self.request("GET", "/api/live"), (200, {"version": 2, "doc": edited}))

        next_draft = deepcopy(edited)
        next_draft["name"] = "重启后的未发布修订"
        status, saved = self.editor("PUT", "/api/draft", {"revision": 2, "doc": next_draft})
        self.assertEqual(status, 200)
        port = self.server.server_port
        self.stop_server()
        self.start_server(port)
        self.assertEqual(self.draft(), saved)
        self.assertEqual(self.request("GET", "/api/live"), (200, {"version": 2, "doc": edited}))
        with closing(sqlite3.connect(self.database)) as db:
            rows = db.execute("SELECT version, revision, doc FROM published ORDER BY version").fetchall()
        self.assertEqual([(version, revision, json.loads(doc)) for version, revision, doc in rows], [
            (1, 1, initial["doc"]),
            (2, 2, edited),
        ])

    def test_missing_unknown_and_mismatched_bindings(self):
        draft = self.draft()
        edited = draft["doc"]
        meter = next(item for item in edited["items"] if item["kind"] == "meter")
        correct_point = meter.pop("pointId")
        revision = 1
        for invalid_point, phrase in ((None, "需要绑定"), ("removed.u", "已失效"), ("in1.s", "类型不匹配")):
            with self.subTest(point=invalid_point):
                if invalid_point is not None:
                    meter["pointId"] = invalid_point
                status, saved = self.editor("PUT", "/api/draft", {"revision": revision, "doc": edited})
                self.assertEqual(status, 200)
                revision = saved["revision"]
                status, error = self.editor("POST", "/api/publish", {"revision": revision})
                self.assertEqual(status, 400)
                self.assertIn(phrase, error["error"])
                self.assertEqual(self.request("GET", "/api/live")[1]["version"], 1)
        meter["pointId"] = correct_point
        status, saved = self.editor("PUT", "/api/draft", {"revision": revision, "doc": edited})
        self.assertEqual(status, 200)
        self.assertEqual(self.editor("POST", "/api/publish", {"revision": saved["revision"]})[0], 200)

    def test_simulation_changes_and_preserves_offline_time(self):
        with patch("server.time.time_ns") as now:
            now.return_value = 1_800_000_000_100_000_000
            status, normal = self.request("GET", "/api/telemetry")
            self.assertEqual(status, 200)
            self.assertEqual(normal["scenario"], "normal")
            self.assertEqual(tuple(point["id"] for point in normal["points"]), POINT_IDS)
            self.assertTrue(all(point["quality"] == "good" for point in normal["points"]))
            normal_values = {point["id"]: point["value"] for point in normal["points"]}
            states = {key: value for key, value in normal_values.items() if key.endswith(".s")}
            self.assertEqual({key for key, value in states.items() if value == 0}, {"hv-spare.s", "out4.s"})
            self.assertEqual(set(states.values()), {0, 1})
            self.assertEqual(normal_values["in1.p"], round(sum(normal_values[f"out{i}.p"] for i in (1, 2, 3)), 1))
            self.assertEqual(len({normal_values[f"out1.i{phase}"] for phase in "abc"}), 3)

            now.return_value += 2_000_000_000
            latest = self.request("GET", "/api/telemetry")[1]
            self.assertNotEqual(latest["points"][1]["value"], normal["points"][1]["value"])
            self.assertGreater(latest["timestamp"], normal["timestamp"])
            status, overload = self.editor("POST", "/api/scenario", {"scenario": "overload"})
            self.assertEqual(status, 200)
            self.assertEqual(overload["scenario"], "overload")
            affected = {point["id"]: point["value"] for point in overload["points"] if point["quality"] == "alarm"}
            self.assertEqual(set(affected), {f"{device}.{reading}" for device in ("in1", "out1") for reading in ("i", "ia", "ib", "ic")})
            self.assertGreater(affected["in1.i"], latest["points"][1]["value"])

            status, offline = self.editor("POST", "/api/scenario", {"scenario": "offline"})
            self.assertEqual(status, 200)
            self.assertEqual(offline["scenario"], "offline")
            now.return_value += 5_000_000_000
            later = self.request("GET", "/api/telemetry")[1]
            self.assertTrue(all(point["quality"] == "stale" and point["value"] is None for point in later["points"]))
            self.assertEqual({point["time"] for point in later["points"]}, {overload["points"][0]["time"]})
            self.assertGreater(later["timestamp"], offline["timestamp"])

            recovered = self.editor("POST", "/api/scenario", {"scenario": "normal"})[1]
            self.assertTrue(all(point["quality"] == "good" for point in recovered["points"]))
            self.assertGreater(recovered["points"][0]["time"], later["points"][0]["time"])
        self.assertEqual(self.editor("POST", "/api/scenario", {"scenario": "unknown"})[0], 400)

    def test_history_preserves_units_real_zeros_and_offline_gaps(self):
        for query in ("hours=24", "point=missing&hours=24", "point=in1.p&hours=2", "point=in1.p&hours=1&hours=24",
                      "point=in1.p&resolution=15m", "point=in1.p&resolution=5m&resolution=5m"):
            self.assertEqual(self.request("GET", f"/api/history?{query}")[0], 400)

        now = time.time_ns()
        with patch("server.time.time_ns", return_value=now) as clock:
            status, history = self.request("GET", "/api/history?point=in1.p")
            self.assertEqual(status, 200)
            self.assertEqual((history["point"], history["unit"], history["source"]), ("in1.p", "kW", "simulation"))
            samples = history["samples"]
            timestamps = [sample["time"] for sample in samples]
            self.assertEqual(timestamps, sorted(set(timestamps)))
            self.assertEqual(timestamps[-1] - timestamps[0], 24 * HOUR)
            self.assertTrue(any(sample["value"] is None for sample in samples))
            values = [sample["value"] for sample in samples if sample["value"] is not None]
            self.assertGreater(max(values) - min(values), 35)
            self.assertNotIn("stepMs", history)

            dense_status, dense = self.request("GET", "/api/history?point=in1.p&hours=168&resolution=5m")
            self.assertEqual(dense_status, 200)
            self.assertEqual(dense["stepMs"], 5 * MINUTE)
            fine_times = [sample["time"] for sample in dense["samples"]]
            self.assertEqual(fine_times[-1] - fine_times[0], 168 * HOUR)
            self.assertTrue(all(0 < right - left <= 5 * MINUTE for left, right in zip(fine_times, fine_times[1:])))
            self.assertTrue(any(sample["value"] is None for sample in dense["samples"]))

            zero_status, spare = self.request("GET", "/api/history?point=out4.p&hours=24")
            self.assertEqual(zero_status, 200)
            self.assertEqual({sample["value"] for sample in spare["samples"]}, {0, None})

            self.assertEqual(self.editor("POST", "/api/scenario", {"scenario": "offline"})[0], 200)
            clock.return_value += 2 * MINUTE * 1_000_000
            self.assertEqual(self.editor("POST", "/api/scenario", {"scenario": "normal"})[0], 200)
            _, recent = self.request("GET", "/api/history?point=out4.p&hours=1")
            samples = {sample["time"]: sample["value"] for sample in recent["samples"]}
            offline = now // 1_000_000
            self.assertEqual(samples[offline - 1], 0)
            self.assertIsNone(samples[offline])
            self.assertIsNone(samples[offline + 2 * MINUTE - 1])
            self.assertEqual(samples[offline + 2 * MINUTE], 0)

    def test_history_end_anchors_replay_and_respects_retention(self):
        now_ns = time.time_ns()
        now = now_ns // 1_000_000
        end = now - 7 * HOUR + 10 * MINUTE
        with patch("server.time.time_ns", return_value=now_ns):
            status, history = self.request("GET", f"/api/history?point=in1.i&hours=1&end={end}")
            self.assertEqual(status, 200)
            self.assertEqual(history["source"], "simulation")
            samples = history["samples"]
            self.assertEqual((samples[0]["time"], samples[-1]["time"]), (end - HOUR, end))
            self.assertTrue(any(sample["value"] is None for sample in samples))
            self.assertTrue(all(right["time"] - left["time"] <= 10_000 for left, right in zip(samples, samples[1:])))
            allowed_edge = now - 167 * HOUR
            status, history = self.request("GET", f"/api/history?point=in1.i&hours=1&end={allowed_edge}&resolution=5m")
            self.assertEqual(status, 200)
            self.assertEqual(history["samples"][0]["time"], now - 168 * HOUR)
            self.assertEqual(history["stepMs"], 5 * MINUTE)
            for value in ("", "one", "1.5", "%2B" + str(end), str(now + 1), str(allowed_edge - 1), f"{end}&end={end}", f"{end}&end="):
                self.assertEqual(self.request("GET", f"/api/history?point=in1.i&hours=1&end={value}")[0], 400, value)

    def test_alarm_lifecycles_are_deduplicated_and_survive_restart(self):
        def alarms():
            status, response = self.request("GET", "/api/alarms")
            self.assertEqual(status, 200)
            self.assertEqual(response["source"], "simulation")
            starts = [event["start"] for event in response["events"]]
            self.assertEqual(starts, sorted(starts, reverse=True))
            return response["events"]

        def active():
            return {event["pointId"]: event for event in alarms() if event["end"] is None}

        seeded = alarms()
        self.assertEqual({event["level"] for event in seeded}, {1, 2, 3})
        self.assertEqual({event["device"] for event in seeded}, {"园区示例站", "1号进线", "动力回路", "照明回路", "空调回路"})
        self.assertTrue(all(event["end"] > event["start"] for event in seeded))

        now = time.time_ns()
        with patch("server.time.time_ns", return_value=now) as clock:
            _, overload = self.editor("POST", "/api/scenario", {"scenario": "overload"})
            opened = active()
            self.assertEqual(set(opened), {point["id"] for point in overload["points"] if point["quality"] == "alarm"})
            self.assertEqual(len(opened), 8)
            clock.return_value += MINUTE * 1_000_000
            self.request("GET", "/api/telemetry")
            self.editor("POST", "/api/scenario", {"scenario": "overload"})
            self.assertEqual(active(), opened)

            self.editor("POST", "/api/scenario", {"scenario": "offline"})
            clock.return_value += MINUTE * 1_000_000
            self.editor("POST", "/api/scenario", {"scenario": "offline"})
            disconnected = active()
            self.assertEqual(len(disconnected), len(opened) + 1)
            self.assertEqual(disconnected[None]["level"], 3)
            self.assertEqual({key: value for key, value in disconnected.items() if key is not None}, opened)
            self.assertEqual(len(alarms()), len(seeded) + len(disconnected))

            self.stop_server()
            self.start_server()
            self.assertEqual(active(), disconnected)
            _, recovered = self.editor("POST", "/api/scenario", {"scenario": "normal"})
            self.assertEqual(active(), {})
            recovered_by_id = {event["id"]: event["end"] for event in alarms()}
            for event in disconnected.values():
                self.assertEqual(recovered_by_id[event["id"]], recovered["timestamp"])

            clock.return_value += MINUTE * 1_000_000
            self.editor("POST", "/api/scenario", {"scenario": "overload"})
            reopened = {event["id"] for event in active().values()}
            self.assertEqual(len(reopened), len(opened))
            self.assertTrue(reopened.isdisjoint(recovered_by_id))

    def test_cancelled_connection_is_not_reported_as_a_service_failure(self):
        with patch.object(Handler, "serve_api", side_effect=ConnectionAbortedError):
            with self.assertRaises(RemoteDisconnected):
                self.request("GET", "/api/history?point=in1.p")
        self.assertEqual(self.request("GET", "/api/health"), (200, {"ok": True}))

    def test_operator_role_and_alarm_acknowledgment_are_independent_of_recovery(self):
        order_routes = (
            "/api/alarms/acknowledge", "/api/alarms/notes", "/api/workorders",
            "/api/workorders/assignment", "/api/workorders/status", "/api/workorders/notes",
        )
        for role in (None, "viewer", "editor"):
            for route in order_routes:
                with self.subTest(role=role, route=route):
                    self.assertEqual(self.request("POST", route, {}, role=role)[0], 403)
        self.assertEqual(self.request("GET", "/api/draft", role="operator")[0], 403)

        self.assertEqual(self.editor("POST", "/api/scenario", {"scenario": "offline"})[0], 200)
        alarm_id = next(event["id"] for event in self.request("GET", "/api/alarms")[1]["events"] if event["end"] is None)
        status, acknowledged = self.operator("/api/alarms/acknowledge", {"id": alarm_id})
        self.assertEqual(status, 200)
        self.assertIsNone(acknowledged["end"])
        self.assertIsInstance(acknowledged["acknowledgedAt"], int)
        self.assertEqual(self.operator("/api/alarms/acknowledge", {"id": alarm_id}), (200, acknowledged))
        self.assertEqual(self.operator("/api/alarms/notes", {"id": alarm_id, "message": "  "})[0], 400)
        self.assertEqual(self.operator("/api/alarms/notes", {"id": alarm_id, "message": "联系值班室核查"})[0], 200)
        self.assertEqual(self.editor("POST", "/api/scenario", {"scenario": "normal"})[0], 200)

        _, detail = self.request("GET", f"/api/alarm?id={alarm_id}")
        self.assertIsInstance(detail["end"], int)
        self.assertEqual(detail["acknowledgedAt"], acknowledged["acknowledgedAt"])
        self.assertEqual([record["kind"] for record in detail["records"]], ["note", "acknowledge"])
        self.assertEqual(detail["records"][0]["message"], "联系值班室核查")
        summary = next(event for event in self.request("GET", "/api/alarms")[1]["events"] if event["id"] == alarm_id)
        self.assertEqual(summary["acknowledgedAt"], detail["acknowledgedAt"])
        self.assertEqual(summary["end"], detail["end"])

    def test_concurrent_alarm_workorders_are_deduplicated(self):
        alarm = self.request("GET", "/api/alarms")[1]["events"][0]
        body = {"alarmId": alarm["id"], "device": "备用", "title": "查验告警", "description": "检查运行记录", "priority": "high"}
        gate = Barrier(2, timeout=5)

        def create():
            gate.wait()
            return self.operator("/api/workorders", body)

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(create) for _ in range(2)]
            results = [future.result() for future in futures]

        self.assertEqual(sorted(status for status, _ in results), [200, 201])
        order = results[0][1]
        self.assertEqual(results[1][1], order)
        self.assertEqual(order["device"], alarm["device"])
        self.assertEqual(len(self.request("GET", "/api/workorders")[1]["orders"]), 1)
        detail = self.request("GET", f"/api/alarm?id={alarm['id']}")[1]
        self.assertEqual(detail["workOrderId"], order["id"])
        self.assertEqual(detail["end"], alarm["end"])
        self.assertIsNone(detail["acknowledgedAt"])

    def test_manual_workorder_validates_transitions_and_persists_history(self):
        before = self.draft()
        body = {"device": "1号进线", "title": "检查进线接头", "description": "检查运行数据"}
        self.assertEqual(self.operator("/api/workorders", {**body, "device": "未知设备"})[0], 400)
        self.assertEqual(self.operator("/api/workorders", {**body, "title": " "})[0], 400)
        self.assertEqual(self.operator("/api/workorders", {**body, "priority": ["urgent"]})[0], 400)
        created_status, order = self.operator("/api/workorders", body)
        self.assertEqual(created_status, 201)
        self.assertIsNone(order["alarmId"])
        self.assertEqual(order["status"], "pending")
        identity = {"id": order["id"], "revision": order["revision"]}
        self.assertEqual(self.operator("/api/workorders/status", {**identity, "status": "in_progress"})[0], 400)
        self.assertEqual(self.operator("/api/workorders/status", {**identity, "status": "completed", "completion": "已处理"})[0], 409)
        _, assigned = self.operator("/api/workorders/assignment", {**identity, "assignee": "值班一组", "priority": "high"})
        self.assertEqual(assigned["assignee"], "值班一组")
        self.assertEqual(self.operator("/api/workorders/notes", {**identity, "message": "过期修订"})[0], 409)

        identity["revision"] = assigned["revision"]
        _, started = self.operator("/api/workorders/status", {**identity, "status": "in_progress"})
        identity["revision"] = started["revision"]
        self.assertEqual(started["status"], "in_progress")
        self.assertEqual(self.operator("/api/workorders/status", {**identity, "status": "completed"})[0], 400)
        _, noted = self.operator("/api/workorders/notes", {**identity, "message": "完成可视检查"})
        identity["revision"] = noted["revision"]
        _, completed = self.operator("/api/workorders/status", {**identity, "status": "completed", "completion": "确认接头无异常"})
        self.assertEqual(completed["status"], "completed")
        self.assertEqual(completed["completion"], "确认接头无异常")
        self.assertEqual([record["kind"] for record in completed["records"]], ["status", "note", "status", "assignment", "create"])
        self.assertTrue(all(record["actor"] == "本机运维" for record in completed["records"]))
        self.assertEqual(self.operator("/api/workorders/assignment", {
            "id": order["id"], "revision": completed["revision"], "assignee": "测试", "priority": "normal",
        })[0], 409)

        self.stop_server()
        self.start_server()
        self.assertEqual(self.request("GET", f"/api/workorders?id={order['id']}"), (200, completed))
        self.assertEqual(self.draft(), before)
        self.assertEqual(self.request("GET", "/api/live"), (200, {"version": before["version"], "doc": before["doc"]}))

    def test_inspection_plan_cycle_pause_and_historical_snapshot(self):
        now = time.time_ns()
        due = now // 1_000_000 - 5 * DAY_MS
        fields = {"device": "1号进线", "name": "进线例行巡检", "checklist": "核对表计与告警", "nextDue": due, "intervalDays": 2}
        for role in ("editor", "viewer", None):
            for route in ("/api/inspections", "/api/inspections/status", "/api/inspections/execute"):
                self.assertEqual(self.request("POST", route, fields, role=role)[0], 403)
        self.assertEqual(self.operator("/api/inspections", {**fields, "device": "无设备"})[0], 400)
        self.assertEqual(self.operator("/api/inspections", {**fields, "intervalDays": 0})[0], 400)
        self.assertEqual(self.operator("/api/inspections", {**fields, "nextDue": "今天"})[0], 400)
        status, plan = self.operator("/api/inspections", fields)
        self.assertEqual(status, 201)

        target = {"id": plan["id"], "revision": plan["revision"]}
        _, paused = self.operator("/api/inspections/status", {**target, "active": False})
        self.assertFalse(paused["active"])
        self.assertEqual(paused["nextDue"], due)
        self.assertEqual(self.operator("/api/inspections", {**target, **fields})[0], 409)
        target["revision"] = paused["revision"]
        self.assertEqual(self.operator("/api/inspections/execute", {**target, "result": "normal"})[0], 409)
        _, resumed = self.operator("/api/inspections/status", {**target, "active": True})
        target["revision"] = resumed["revision"]

        with patch("server.time.time_ns", return_value=now):
            status, execution = self.operator("/api/inspections/execute", {**target, "result": "normal", "note": "全部正常"})
            self.assertEqual(status, 201)
            self.assertEqual(self.operator("/api/inspections/execute", {**target, "result": "normal"})[0], 409)
        record = execution["record"]
        self.assertEqual(record["planId"], plan["id"])
        self.assertEqual(record["dueAt"], due)
        self.assertEqual(record["executedAt"], now // 1_000_000)
        self.assertEqual(execution["plan"]["nextDue"], due + 6 * DAY_MS)
        self.assertEqual(execution["plan"]["lastRun"], record["executedAt"])
        self.assertEqual(self.operator("/api/workorders", {
            "inspectionRecordId": record["id"], "title": "不应创建", "description": "巡检正常",
        })[0], 400)

        target["revision"] = execution["plan"]["revision"]
        status, edited = self.operator("/api/inspections", {**target, **fields, "name": "更新计划", "device": "动力回路", "intervalDays": 3})
        self.assertEqual(status, 200)
        self.assertEqual((edited["name"], edited["device"], edited["intervalDays"]), ("更新计划", "动力回路", 3))
        self.stop_server()
        self.start_server()
        self.assertEqual(self.request("GET", f"/api/inspections?id={plan['id']}"), (200, edited))
        self.assertEqual(self.request("GET", f"/api/inspection-records?id={record['id']}"), (200, record))

    def test_abnormal_inspection_concurrent_workorders_are_idempotent_and_linked(self):
        _, plan = self.operator("/api/inspections", {
            "device": "照明回路", "name": "配电巡检", "checklist": "检查压接", "intervalDays": 7,
            "nextDue": time.time_ns() // 1_000_000,
        })
        payload = {"id": plan["id"], "revision": plan["revision"], "result": "abnormal"}
        self.assertEqual(self.operator("/api/inspections/execute", payload)[0], 400)
        _, execution = self.operator("/api/inspections/execute", {**payload, "note": "压接部位异常"})
        record = execution["record"]
        body = {"inspectionRecordId": record["id"], "device": "1号进线", "title": "异常巡检", "description": record["note"], "priority": "high"}
        self.assertEqual(self.operator("/api/workorders", {**body, "alarmId": "simulation-1"})[0], 400)
        gate = Barrier(2, timeout=5)

        def create():
            gate.wait()
            return self.operator("/api/workorders", body)

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(create) for _ in range(2)]
            first, second = (future.result() for future in futures)
        self.assertEqual(sorted([first[0], second[0]]), [200, 201])
        self.assertEqual(first[1], second[1])
        order = first[1]
        self.assertEqual(order["inspectionRecordId"], record["id"])
        self.assertEqual(order["device"], plan["device"])
        self.assertIsNone(order["alarmId"])
        self.assertEqual(order["records"][0]["message"], "由巡检异常创建工单")
        self.assertEqual(self.request("GET", f"/api/inspection-records?id={record['id']}")[1]["workOrderId"], order["id"])
        self.assertEqual(self.request("GET", f"/api/workorders?id={order['id']}"), (200, order))

    def test_inspection_upgrade_preserves_existing_work_order(self):
        _, original = self.operator("/api/workorders", {
            "device": "动力回路", "title": "原有工单", "description": "核对端子", "assignee": "一组",
        })
        self.stop_server()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("DROP INDEX ops_work_order_inspection")
            db.execute("ALTER TABLE ops_work_order DROP COLUMN inspection_record_id")
            legacy = db.execute("SELECT * FROM ops_work_order").fetchall()

        self.start_server()
        self.assertEqual(self.request("GET", f"/api/workorders?id={original['id']}"), (200, original))
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT * FROM ops_work_order").fetchall(), [(*row, None) for row in legacy])
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_static_build_scope_and_duplicate_listen(self):
        (self.root / "private.txt").write_text("outside dist", encoding="utf-8")
        self.assertEqual(self.request("GET", "/"), (200, "<title>汇能智能</title>".encode("utf-8")))
        self.assertEqual(self.request("GET", "/%2e%2e/private.txt")[0], 404)
        self.assertEqual(self.request("GET", "/server.py")[0], 404)
        url = f"http://{HOST}:{self.server.server_port}/"
        self.assertTrue(existing_service(url))
        other_database = self.root / "second.sqlite3"
        with self.assertRaises(OSError):
            HuinengServer(self.server.server_port, other_database)
        self.assertFalse(other_database.exists())
        args = ["server.py", "--port", str(self.server.server_port), "--db", str(other_database), "--open"]
        with (
            patch("server.ROOT", self.root),
            patch("server.sys.argv", args),
            patch("server.webbrowser.open") as open_browser,
            patch("builtins.print"),
        ):
            self.assertEqual(main(), 0)
        open_browser.assert_called_once_with(url)
        self.assertFalse(other_database.exists())


if __name__ == "__main__":
    unittest.main()
