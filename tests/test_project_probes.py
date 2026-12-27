"""Project diagnostics against a disposable instance and its own loopback port."""

from contextlib import closing
import json
import os
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import Mock, patch

from gateway.protocol import encode, FRESH_MS, now_ms, SIGNATURE, signature
from gateway.server import GatewayServer
from gateway_receiver import PUSH_PATH, STALE_MS
from project_probes import collect, enrich
from server import HuinengServer
import service_health


class ProjectProbes(unittest.TestCase):
    def start(self, *, gateway=None, site=False, mode="ingest", manifest=None):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ))
        for key in ("HUINENG_AMAP_KEY", "HUINENG_AMAP_SECURITY_CODE"):
            os.environ.pop(key, None)
        dist = self.root / "web"
        dist.mkdir()
        (dist / "index.html").write_text('<script src="/main.js"></script>', encoding="utf-8")
        (dist / "main.js").write_text("true", encoding="utf-8")
        self.secret = token_hex(32)
        config = dict(id="meter", port=1, secret=self.secret, mode=mode, push=gateway == "push")
        self.db = self.root / "private.db"
        app = self.app = self.enterContext(HuinengServer(
            0, self.db, instance_id="local", dist=dist, gateway=config if gateway else None))
        if manifest:
            app.project_release = manifest
        elif site:
            app.project_release = dict(projectId="only-here", profile="distribution", modules=["history", "reports"],
                                       inventory=dict(siteId="private", name="local", devices=["in1"],
                                                      excludePoints=[p for p in app.point_ids
                                                                     if p not in ("in1.p", "in1.i")]))
        if app.report_available():
            app.reports.start()
        # Exercise the real request handler without starting a second sampler.
        thread = Thread(target=service_health.LocalServer.serve_forever, args=(app, 0.01))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(app.shutdown)
        self.enterContext(patch.object(app.identity, "resolve", side_effect=AssertionError("active authorization")))
        self.enterContext(patch.object(app.telemetry, "snapshot", side_effect=AssertionError("active sampling")))
        return app

    def check(self, at=None):
        result = collect(self.app, at if at is not None else now_ms())
        self.assertEqual(len(result), len({r["id"] for r in result}))
        for row in result:
            self.assertEqual(set(row), {"id", "group", "name", "status", "summary", "detail", "latencyMs",
                                        "lastSeenAt", "metrics"})
            for entry in row["metrics"]:
                self.assertTrue(isinstance(entry["value"], str) and entry["value"])
        data = json.dumps(result, ensure_ascii=False, allow_nan=False)
        for sensitive in (self.db.name, self.root.name, self.secret):
            self.assertNotIn(sensitive, data)
        return {r["id"]: r for r in result}

    def health(self, *, managed=False):
        # The separate service-health endpoint checks management policy. Keep
        # resolve() forbidden during the passive project probes.
        with (patch.object(self.app.identity, "restricted", return_value=managed),
              service_health.local_response(self.app.server_port, "GET", "/api/service-health", 2) as response):
            self.assertEqual(response.status, 200)
            report = json.loads(response.read())
        self.assertNotIn(self.secret, str(report))
        return next(c for c in report["components"] if c["key"] == "collector"), report["summary"]

    def push(self, sent, *points, scenario=None, age=0):
        body = encode(dict(gatewayId="meter", customerId="local", mode=self.app.receiver.gateway.mode, scenario=scenario,
                           sentAt=sent, samples={p: [sent - age, 0] for p in points}))
        headers = {"Content-Type": "application/json", SIGNATURE: signature(self.secret.encode(), body)}
        with service_health.local_response(self.app.server_port, "POST", PUSH_PATH, 2,
                                           headers=headers, body=body) as response:
            self.assertEqual(response.status, 200)
            self.assertTrue(json.loads(response.read())["ok"])

    def test_read_only_real_checks_without_simulation_or_external_work(self):
        app = self.start()
        before = self.db.read_bytes()
        with patch("server.sampled_values", side_effect=AssertionError("local simulation")):
            rows = self.check()
        for key in ("api", "database", "frontend", "reports"):
            self.assertEqual(rows[key]["status"], "ok", rows[key])
        for key in ("collector", "gateway", "telemetry", "control", "map", "weather", "enterprise"):
            self.assertEqual(rows[key]["status"], "disabled", key)
        self.assertEqual(before, self.db.read_bytes())
        self.assertGreaterEqual(rows["api"]["latencyMs"], 0)
        fields = {m["label"] for m in rows["database"]["metrics"]}
        self.assertTrue({"数据页", "逻辑容量", "日志模式", "可复用页"} <= fields)
        (app.dist / "main.js").unlink()
        app.reports.close()
        rows = self.check()
        self.assertEqual(rows["frontend"]["status"], "error")
        self.assertEqual(rows["reports"]["status"], "error")
        self.assertEqual(rows["api"]["status"], "ok")

    def test_sqlite_busy_missing_and_corrupt_degrade_independently(self):
        app = self.start(gateway="push")
        # No background reader may hold the file open during the missing-file test on Windows.
        app.reports.close()
        app.receiver.close()
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("BEGIN EXCLUSIVE")
            self.assertEqual(self.check()["database"]["status"], "warning")
        self.db.unlink()
        rows = self.check()
        self.assertEqual(rows["database"]["status"], "error")
        self.assertEqual(rows["api"]["status"], "ok")
        self.assertEqual(rows["gateway"]["status"], "unknown")
        self.assertFalse(self.db.exists())
        self.db.write_bytes(b"invalid database")
        self.assertEqual(self.check()["database"]["status"], "error")

    def test_committed_frames_point_scope_heartbeat_and_worker(self):
        app = self.start(gateway="push", site=True)
        self.assertEqual(self.check()["gateway"]["status"], "unknown")
        at = now_ms() - 1000
        self.push(at, "ess1.p")
        rows = self.check()
        self.assertEqual(rows["gateway"]["status"], "ok")
        self.assertEqual(rows["telemetry"]["status"], "error")
        self.push(at + 1, "in1.p")
        self.assertEqual(self.check()["telemetry"]["status"], "warning")
        self.push(at + 2, "in1.i", "in1.p", "ess1.p")
        before = self.db.read_bytes()
        rows = self.check()
        self.assertEqual(rows["telemetry"]["status"], "ok")
        self.assertIn("2 / 2 个", [m["value"] for m in rows["telemetry"]["metrics"]])
        self.assertIn("3 批", [m["value"] for m in rows["gateway"]["metrics"]])
        self.assertEqual(rows["gateway"]["lastSeenAt"], app.monitoring.stats()["lastReceivedAt"])
        self.assertEqual(self.check(at + 2 + STALE_MS - 1)["gateway"]["status"], "ok")
        late = self.check(at + 2 + STALE_MS)
        self.assertEqual(late["gateway"]["status"], "error")
        self.assertEqual(late["telemetry"]["status"], "unknown")
        self.assertEqual(self.db.read_bytes(), before)
        app.receiver.close()
        self.assertEqual(self.check()["collector"]["status"], "error")

    def test_gateway_simulation_does_not_fall_back_to_local_samples(self):
        app = self.start(gateway="push", mode="simulation", site=True)
        waiting, summary = self.health()
        self.assertIn("首次推送", waiting["message"])
        self.assertIsNone(summary["lastSampleAt"])
        at = now_ms() - 500
        with patch("server.sampled_values", side_effect=AssertionError("local fallback")):
            self.push(at, *app.point_ids, scenario="normal")
            rows = self.check()
            self.assertIn("网关生成", [m["value"] for m in rows["gateway"]["metrics"]])
            self.assertEqual(rows["telemetry"]["status"], "ok")
            with patch("server.now_ms", return_value=at + STALE_MS):
                expired, summary = self.health()
            self.assertIn("超时", expired["message"])
            self.assertEqual(summary["lastSampleAt"], service_health.utc(at / 1000))
            self.assertEqual(summary["onlineDevices"], 0)
            self.push(at + 1, scenario="offline")
            rows = self.check()
            self.assertEqual(rows["gateway"]["status"], "ok")
            self.assertIn("离线空帧已签收", rows["gateway"]["summary"])
            self.assertEqual(rows["telemetry"]["status"], "error")
            self.assertIsNone(rows["telemetry"]["lastSeenAt"])
            self.assertIn("已签收空帧", rows["telemetry"]["detail"])
            self.assertNotIn("映射", rows["telemetry"]["detail"])
            self.assertIsNone(self.health(managed=True)[1])
            late = self.check(at + 1 + STALE_MS)
            self.assertEqual(late["telemetry"]["status"], "unknown")
            self.assertIn("超时", late["telemetry"]["detail"])
            with patch("server.now_ms", return_value=at + 1 + STALE_MS):
                expired, summary = self.health()
            self.assertIn("超时", expired["message"])
            self.assertIsNone(summary["lastSampleAt"])

    def test_ingest_empty_heartbeat_and_expired_readings_are_not_simulation(self):
        self.start(gateway="push", site=True)
        at = now_ms() - 500
        self.push(at)
        empty = self.check()["telemetry"]
        self.assertEqual(empty["status"], "error")
        self.assertIsNone(empty["lastSeenAt"])
        self.assertNotIn("仿真", str(empty))
        self.assertIn("网关心跳", empty["detail"])
        self.push(at + 1, "in1.p", "in1.i", age=FRESH_MS - 1)
        stale = self.check(at + 2)
        self.assertEqual(stale["gateway"]["status"], "ok")
        self.assertEqual(stale["telemetry"]["status"], "error")
        self.assertIn("过期", stale["telemetry"]["summary"])
        self.assertEqual(stale["telemetry"]["lastSeenAt"], at + 2 - FRESH_MS)
        collector, summary = self.health()
        self.assertIsNone(summary)
        self.assertEqual(collector["message"], "暂无有效设备上报")
        self.push(at + 2, "in1.p", "in1.i")
        self.assertEqual(self.health()[0]["status"], "healthy")

    def test_invalid_frame_cannot_corrupt_or_disclose_unrelated_checks(self):
        app = self.start(gateway="push")
        self.push(now_ms() - 500, "in1.p")
        with app.store.write() as db:
            db.execute("UPDATE received_stream SET frame=?", (self.secret,))
        rows = self.check()
        self.assertEqual(rows["database"]["status"], "ok")
        self.assertEqual(rows["gateway"]["status"], "error")
        self.assertEqual(rows["telemetry"]["status"], "unknown")
        failed, summary = self.health()
        self.assertEqual(failed["status"], "down")
        self.assertIsNone(summary)

    def test_invalid_simulation_frame_is_not_a_sample_or_offline_exercise(self):
        app = self.start(gateway="push", mode="simulation", site=True)
        at = now_ms() - 500
        self.push(at, *app.point_ids, scenario="normal")
        original = app.monitoring.latest_frame()
        for changed in (dict(scenario="offline"), dict(mode="ingest"), dict(samples={"in1.i": [at, -1]}),
                        dict(samples={"in1.p": [at + 1, 4]})):
            with self.subTest(fields=list(changed)):
                with app.store.write() as db:
                    db.execute("UPDATE received_stream SET frame=?", (json.dumps(original | changed),))
                rows = self.check()
                self.assertEqual(rows["gateway"]["status"], "error")
                self.assertIsNone(rows["telemetry"]["lastSeenAt"])
                failed, summary = self.health()
                self.assertEqual(failed["message"], "采集状态不可用")
                self.assertIsNone(summary)

    def test_real_gateway_delivery_interruption_and_recovery_per_release(self):
        projects = Path(__file__).resolve().parents[1] / "projects"
        for project, count in (("enterprise-demo", 196), ("power-room", 148),
                               ("solar-station", 18), ("storage-station", 22)):
            with self.subTest(project=project):
                path = (Path(__file__).with_name("fixtures") / "solar-single.json" if project == "solar-station"
                        else projects / project / "project.json")
                manifest = json.loads(path.read_text(encoding="utf-8"))
                app = self.start(gateway="push", manifest=manifest, mode="simulation")
                # Use the actual publisher and signed loopback receiver. Trigger sends
                # manually to test deterministic gaps without a second timer.
                with GatewayServer(0, instance_id="meter", customer_id=app.instance_id,
                                   customer_port=app.server_port, secret=self.secret) as source:
                    sent = source.publisher.send("normal")
                    rows = self.check(sent)
                    stored = app.monitoring.stats()["lastReceivedAt"]
                    self.assertEqual(rows["gateway"]["lastSeenAt"], stored)
                    self.assertEqual(rows["telemetry"]["lastSeenAt"], sent)
                    collector, summary = self.health()
                    self.assertEqual(collector["status"], "healthy")
                    self.assertEqual(summary["lastSampleAt"], service_health.utc(sent / 1000))
                    self.assertIn(f"{count} / {count} 个", [m["value"] for m in rows["telemetry"]["metrics"]])
                    self.assertIn(f"{stored - sent} 毫秒", [m["value"] for m in rows["gateway"]["metrics"]])
                    self.assertEqual(self.check(sent + STALE_MS)["gateway"]["status"], "error")
                    source.publisher.send("offline")
                    empty = self.check()
                    self.assertEqual(empty["gateway"]["status"], "ok")
                    self.assertEqual(empty["telemetry"]["status"], "error")
                    self.assertIn("网关生成", empty["telemetry"]["summary"])
                    collector, summary = self.health()
                    self.assertEqual(collector["status"], "down")
                    self.assertIn("网关生成", collector["message"])
                    self.assertIn("空帧", collector["message"])
                    self.assertEqual(summary["onlineDevices"], 0)
                    self.assertIsNone(summary["lastSampleAt"])
                    resumed = source.publisher.send("normal")
                    recovered = self.check()
                    self.assertEqual(recovered["gateway"]["status"], "ok")
                    self.assertEqual(recovered["telemetry"]["status"], "ok")
                    collector, summary = self.health()
                    self.assertEqual(collector["status"], "healthy")
                    self.assertEqual(summary["lastSampleAt"], service_health.utc(resumed / 1000))
                    self.assertEqual(app.monitoring.stats()["frames"], 3)
                    self.assertEqual(source.publisher.status()["delivered"], 3)

    def test_same_millisecond_and_clock_step_between_validation_and_commit(self):
        self.start(gateway="push", site=True)
        sent = now_ms() - 100
        with patch("received_samples.now_ms", return_value=sent):
            self.push(sent, "in1.p", "in1.i")
        self.assertEqual(self.check(sent)["gateway"]["status"], "ok")
        with patch("received_samples.now_ms", return_value=sent - 18):
            self.push(sent + 1, "in1.p", "in1.i")
        rows = self.check(sent - 20)
        self.assertEqual(rows["gateway"]["status"], "ok")
        self.assertEqual(rows["telemetry"]["status"], "ok")
        self.assertNotIn("发送至接收", [m["label"] for m in rows["gateway"]["metrics"]])
        self.assertEqual(self.check(sent - 2000)["gateway"]["status"], "warning")

    def test_pull_gateway_not_contacted(self):
        app = self.start(gateway="pull")
        with patch.object(app.telemetry.gateway, "read") as read:
            rows = self.check()
        read.assert_not_called()
        self.assertEqual(rows["gateway"]["status"], "unknown")
        self.assertEqual(rows["reports"]["status"], "disabled")

    def test_policy_first_poll_failure_success_and_staleness(self):
        identity = self.start().identity
        identity.control = {"tenantId": "private", "secret": self.secret, "port": 1}
        post = self.enterContext(patch.object(identity, "post", side_effect=OSError(self.secret)))
        identity.start()
        self.assertEqual(self.check()["control"]["status"], "unknown")
        type(identity).resolve(identity, None)
        self.assertEqual(self.check()["control"]["status"], "error")
        post.side_effect = None
        post.return_value = {"ok": True}
        identity.receive(dict(instanceId="local", tenantId="private", version=7, managed=True,
                              enabled=True, expiresAt=None, modules=["monitor"]))
        self.assertEqual(self.check()["control"]["status"], "ok")
        self.assertEqual(self.check(now_ms() + 25_000)["control"]["status"], "warning")
        self.assertEqual(post.call_count, 2)

    def test_blank_provider_templates_are_disabled_not_outages(self):
        app = self.start()
        app.map_configuration.write_text(json.dumps(dict(key="", securityJsCode=" ")))
        app.site_forecasts.configuration.write_text(json.dumps(dict(apiHost="", apiKey="")))
        rows = self.check()
        for key in ("weather", "map"):
            self.assertEqual(rows[key]["status"], "disabled")
        app.map_configuration.write_text(json.dumps(dict(key=self.secret, securityJsCode="")))
        app.site_forecasts.configuration.write_text("unreadable")
        rows = self.check()
        for key in ("weather", "map"):
            self.assertEqual(rows[key]["status"], "warning")

    def test_passive_external_checks_without_credentials_or_requests(self):
        app = self.start()
        app.project_directory = Mock(side_effect=AssertionError("cross-project request"))
        app.map_configuration.write_text(json.dumps(dict(key=self.secret, securityJsCode="b" * 36)))
        app.site_forecasts.configuration.write_text(json.dumps(dict(apiHost="example.qweatherapi.com",
                                                                     apiKey=self.secret)))
        rows = self.check()
        for key in ("map", "weather", "enterprise"):
            self.assertEqual(rows[key]["status"], "unknown")
        with patch("qweather.qweather_request", return_value=None), patch("qweather.normalize_weather",
                                                                        return_value={"temp": 0}):
            app.site_forecasts.get((32, 111))
        stamp = now_ms()
        runtime = app.project_runtime
        runtime.links = dict(map=dict(at=stamp, success=False, latencyMs=7),
                             enterprise=dict(at=stamp, success=False, latencyMs=18, total=2, online=1, protected=0))
        rows = self.check()
        self.assertEqual(rows["weather"]["status"], "ok")
        self.assertEqual(rows["map"]["status"], "warning")
        self.assertEqual(rows["enterprise"]["status"], "warning")
        runtime.links["map"]["success"] = True
        runtime.links["enterprise"]["protected"] = 1
        rows = self.check()
        self.assertEqual(rows["map"]["status"], "ok")
        self.assertEqual(rows["enterprise"]["status"], "ok")
        self.assertEqual(self.check(stamp + 300_000)["map"]["status"], "unknown")
        app.project_directory.assert_not_called()


    def details(self):
        at = now_ms()
        data = collect(self.app, at)
        self.assertIs(enrich(self.app, at, data), data)
        for item in data:
            info = item["inspection"]
            self.assertEqual(set(info), {"route", "protocol", "direction", "facts", "tables"})
            self.assertTrue(info["facts"])
            self.assertGreaterEqual(len(info["route"]), 2)
            for value in info["route"] + [info["protocol"], info["direction"]]:
                self.assertIsInstance(value, str)
                self.assertTrue(value)
            for fact in info["facts"]:
                self.assertEqual(set(fact), {"label", "value"})
                self.assertTrue(all(isinstance(v, str) and v for v in fact.values()))
            for table in info["tables"]:
                self.assertEqual(set(table), {"title", "columns", "rows"})
                for row in table["rows"]:
                    self.assertEqual(len(row), len(table["columns"]))
                    self.assertTrue(all(isinstance(v, str) and v for v in row))
        raw = json.dumps(data, ensure_ascii=False, allow_nan=False)
        for secret in (self.secret, self.root.name, self.db.name, "main.js", "/api/", "/internal/", "private"):
            self.assertNotIn(secret, raw)
        return {item["id"]: item for item in data}

    def test_database_history_intervals_and_mirror_are_local_and_read_only(self):
        from scripts import history_mirror as mirror

        self.start(gateway="push", site=True)
        self.push(now_ms()-100, "in1.p")
        def inspect():
            data = self.details()["database"]["inspection"]
            return {row["label"]: row["value"] for row in data["facts"]}, data["tables"]

        fields, tables = inspect()
        self.assertEqual(fields["历史副本"], "未启用")
        rows = next(t["rows"] for t in tables if t["title"] == "历史统计覆盖")
        self.assertEqual([r[:2] for r in rows], [["meter", "分钟"], ["meter", "小时"]])
        self.assertTrue(all(r[2] == r[3] != "—" for r in rows))
        owner = dict(tenantId="test", instanceId="local", projectId="test", schemaVersion="1",
                     bindingDigest="test", channels=[dict(id="meter", mode="ingest")])
        with closing(sqlite3.connect(self.db)) as db:
            mirror.install(db, owner, self.secret)
            self.assertEqual(inspect()[0]["历史副本"], "初始化")
            with db:
                db.execute("UPDATE hn_mirror_state SET synced=heartbeat,seeded=1")
            self.assertEqual(inspect()[0]["历史副本"], "已同步")
            self.push(now_ms(), "in1.p")
            fields, _ = inspect()
            self.assertEqual((fields["历史副本"], fields["待同步时段"]), ("追平中", "2"))
            mirror.beat(db, "offline")
            self.assertEqual(inspect()[0]["历史副本"], "连接异常")
            with db:
                db.execute("UPDATE hn_mirror_state SET heartbeat=heartbeat-31000")
            self.assertEqual(inspect()[0]["历史副本"], "心跳超时")
            mirror.beat(db, "review")
            self.assertEqual(inspect()[0]["历史副本"], "待复核")

    def test_runtime_reads_local_backup_index_but_not_the_database_copy(self):
        self.start(site=True)
        self.assertIn("暂无登记", str(self.details()["database"]))
        folder = self.root / ".backup-only-here-cd1_ab00"
        folder.mkdir()
        db = folder / "business.sqlite3"
        db.write_bytes(b"not opened by monitoring")
        receipt = folder / "snapshot.json"
        receipt.write_text("{}", encoding="utf8")
        checked = "2026-12-27T08:01:02+00:00"
        row = dict(folder=folder.name, release="1.0.2", createdAt="2026-12-27T08:00:00+00:00",
                   bytes=db.stat().st_size, modifiedNs=db.stat().st_mtime_ns,
                   receiptNs=receipt.stat().st_mtime_ns, verifiedAt=None)
        owner = dict(instanceId="local", tenantId="private-tenant")
        (self.root / ".huineng-instance.json").write_text(json.dumps(owner), encoding="utf8")
        path = self.root / ".huineng-backups.json"

        def status(entry, **identity):
            index = dict(owner=dict({**owner, "projectId": "only-here"}, **identity), copies=[entry])
            path.write_text(json.dumps(index), encoding="utf8")
            result = str(self.details()["database"])
            self.assertNotIn(folder.name, result)
            self.assertNotIn("business.sqlite3", result)
            self.assertNotIn("private-tenant", result)
            return result

        self.assertIn("创建快检", status(row))
        row["verifiedAt"] = checked
        self.assertIn("已完整校验", status(row))
        self.assertIn("2026-12-27 16:01:02", status(row))
        for wrong in ("projectId", "instanceId", "tenantId"):
            self.assertIn("登记异常", status(row, **{wrong: "other"}))
        for change in (dict(folder="../private"), dict(folder=".backup-other-cd1_ab00"),
                       dict(verifiedAt="invalid"), dict(bytes=-1), dict(release=self.secret)):
            self.assertIn("登记异常", status(dict(row, **change)))
        self.assertIn("清单已变化", status(dict(row, receiptNs=1)))
        self.assertIn("文件已变化", status(dict(row, modifiedNs=1)))
        db.write_bytes(b"x")
        self.assertIn("文件已变化", status(row))
        receipt.unlink()
        self.assertIn("清单缺失", status(row))
        db.unlink()
        self.assertIn("文件缺失", status(row))
        path.write_bytes(b"x" * 32769)
        self.assertIn("登记异常", str(self.details()["database"]))

    def test_details_are_scoped_read_only_and_report_actual_activity(self):
        app = self.start(gateway="push", site=True)
        at = now_ms() - 600
        self.push(at, "in1.i", "in1.p")
        self.push(at+100, "in1.i", "ess1.p")
        app.api_usage.response("/api/alarms", "GET", 403, time.perf_counter()-.025)
        app.project_runtime.rows["gateway"] = {"latencyMs": 10}
        before = self.db.read_bytes()
        with patch.object(app, "edge_collection") as queue:
            results = self.details()
            queue.assert_not_called()
        self.assertEqual(before, self.db.read_bytes())
        self.assertNotIn("明细不可用", str(results))
        self.assertIn("HTTP 403 访问受限", str(results["api"]))
        self.assertIn("入口资源", str(results["frontend"]))
        self.assertIn("脚本", str(results["frontend"]))
        self.assertIn("归档对象", str(results["reports"]))
        self.assertIn("主要业务表结构", str(results["database"]))
        self.assertIn("最近实时批次间隔", str(results["gateway"]))
        self.assertIn("耗时较上次", str(results["gateway"]))
        self.assertEqual(results["gateway"]["latencyMs"], app.monitoring.stats()["lastReceivedAt"] - at - 100)
        self.assertIn("超时检查截止", str(results["collector"]))
        devices = results["telemetry"]["inspection"]["tables"][0]["rows"]
        self.assertEqual(len(devices), 1)
        self.assertEqual(devices[0][:5], ["1号进线", "2", "1", "0", "1"])
        self.assertEqual(devices[0][-1], "本帧缺测 1")
        self.assertNotEqual(devices[0][-2], "暂无记录")
        self.push(at+200)
        silent = self.details()["telemetry"]["inspection"]["tables"][0]["rows"][0]
        self.assertEqual(silent[:5], ["1号进线", "2", "0", "0", "2"])
        self.assertEqual(silent[-2], devices[0][-2], "空心跳不得刷新最后有效采样")
        self.assertEqual(silent[-1], "本帧缺测 2")

    def test_simulation_queue_and_site_backfill_do_not_disclose_raw_data(self):
        app = self.start(gateway="push", mode="simulation", site=True)
        at = now_ms() - 100
        self.push(at, scenario="offline")
        queue = dict(paused=True, healthy=True, pending=12, bytes=5200, oldestAt=at-9000, latestAt=at-50,
                     replayed=42, expired=1, lastReplayAt=at, error=self.secret, retries=1,
                     delivered=93, attempts=94, failures=1, lastAttemptAt=at, lastDeliveredAt=at)
        archive = dict(frames=41, lastReceivedAt=at,
                       ranges=[dict(start=at-20000, end=at-12000, receivedAt=at, count=5)])
        with patch.object(app, "edge_collection", return_value=dict(outbox=queue, backfill=archive)) as status:
            results = self.details()
            status.assert_called_once_with("status", local=True)
        self.assertIn("设备离线空帧", str(results["telemetry"]))
        info = results["gateway"]["inspection"]
        values = {f["label"]: f["value"] for f in info["facts"]}
        self.assertIn("已暂停", values["现场链路"])
        self.assertEqual(values["待补传"], "12 帧")
        self.assertEqual(values["本站补传签收"], "41 帧")
        self.assertEqual(values["补传读数核对"], "暂无逐点回执")
        self.assertEqual(values["累计补传确认"], "42 帧")
        self.assertEqual(values["累计发送失败"], "1 次")
        self.assertIn("近期补传签收", str(info))
        batch_rows = next(t for t in info["tables"] if t["title"] == "近期补传签收")["rows"]
        self.assertEqual(batch_rows[0][-4:], ["未知"] * 4)
        with patch.object(app, "edge_collection", side_effect=OSError(self.secret)):
            failed = self.details()
        self.assertIn("明细不可用", str(failed["gateway"]))
        self.assertNotIn("明细不可用", str(failed["telemetry"]))
        self.assertEqual(failed["api"]["status"], "ok")

    def test_backfill_counts_retained_after_gateway_snapshot_is_lost(self):
        app = self.start(gateway="push", mode="ingest", site=True)
        at = now_ms() - 50
        self.assertIsNone(app.receiver.field_status)
        batch = dict(receivedAt=at, total=18, written=12, duplicate=2, expired=0, skipped=4,
                     details=[dict(pointId=self.secret, time=at-200, sentAt=at-100, reason="written")])
        earlier = dict(batch, receivedAt=at-5000, written=10, expired=2)
        batch_range = dict(start=at-2000, end=at-100, receivedAt=at, count=2,
                           counts=dict(total=18, written=12, duplicate=2, expired=0, skipped=4))
        stats = dict(frames=9, lastReceivedAt=at, ranges=[batch_range], pointReview=batch, lastGapReview=earlier)
        with patch.object(app.monitoring, "backfill_stats", return_value=stats), patch.object(app, "edge_collection") as queue:
            info = self.details()["gateway"]["inspection"]
            queue.assert_not_called()
            values = {item["label"]: item["value"] for item in info["facts"]}
            self.assertEqual(values["本站补传签收"], "9 帧")
            self.assertEqual(values["本批补传读数"], "18 条")
            self.assertEqual(values["补传写入"], "12 条")
            self.assertEqual(values["补传过期"], "0 条")
            self.assertEqual(values["补传重复"], "2 条")
            self.assertEqual(values["补传站外跳过"], "4 条")
            self.assertEqual(values["该批补传过期"], "2 条")
            rows = next(t for t in info["tables"] if t["title"] == "近期补传签收")["rows"]
            self.assertEqual(rows[0][-4:], ["12", "2", "0", "4"])
            self.assertNotIn(self.secret, str(info))
            stats["pointReview"] = earlier
            same = self.details()["gateway"]["inspection"]
            self.assertNotIn("该批补传过期", str(same))

    def test_passive_call_details_and_protected_sites(self):
        app = self.start()
        app.project_directory = Mock(side_effect=AssertionError("cross-site read"))
        app.map_configuration.write_text(json.dumps(dict(key=self.secret, securityJsCode="b" * 36)))
        app.site_forecasts.configuration.write_text(json.dumps(dict(apiHost="example.qweatherapi.com",
                                                                     apiKey=self.secret)))
        runtime = app.project_runtime
        runtime.note_link("map", time.perf_counter()-.3, False, reason="地图代理 HTTP 502")
        runtime.note_link("weather", time.perf_counter()-.2, False, reason="天气响应字段无效")
        runtime.note_link("enterprise", time.perf_counter(), False, reason="子站响应 1/2",
                          total=2, online=1, protected=1, sites=[
                              dict(name="配电站", status="online", port=8020, updatedAt=now_ms(),
                                   reason="已收到本站摘要", value=self.secret),
                              dict(name=self.secret, status="protected", reason=self.secret, updatedAt=None)])
        with patch("qweather.qweather_request") as weather, patch("amap_service.proxy") as proxy:
            rows = self.details()
            app.project_directory.assert_not_called()
            weather.assert_not_called()
            proxy.assert_not_called()
        self.assertIn("地图代理 HTTP 502", str(rows["map"]))
        self.assertIn("天气响应字段无效", str(rows["weather"]))
        self.assertNotIn("qweatherapi", str(rows["weather"]))
        self.assertIn("受保护", str(rows["enterprise"]))
        self.assertIn("配电站", str(rows["enterprise"]))
        self.assertIn("8020", str(rows["enterprise"]))

    def test_locked_database_skips_optional_queue_query(self):
        app = self.start(gateway="push", mode="simulation")
        app.reports.close()
        app.receiver.close()
        with closing(sqlite3.connect(self.db)) as writer, patch.object(app, "edge_collection") as queue:
            writer.execute("BEGIN EXCLUSIVE")
            rows = self.details()
            queue.assert_not_called()
        self.assertIn("等待锁超时", str(rows["database"]))
        self.assertEqual(rows["api"]["status"], "ok")
