"""Start four real launcher workers on disposable ports, then interrupt delivery."""

from contextlib import ExitStack, closing
import json
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest

from platform_stack import HOST, ROOT, records
from service_health import local_response


class PushDeploymentTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.config = root / "push.json"
        self.database = root / "park" / "station.sqlite3"
        # No build step or running development server is needed for HTTP probes.
        site = root / "site"
        site.mkdir()
        (site / "index.html").write_text("<title>Test station</title>", encoding="utf-8")
        self.ports = {}
        with ExitStack() as sockets:
            for name in ("provider", "park", "meter", "monitor"):
                sock = sockets.enter_context(socket.socket())
                sock.bind((HOST, 0))
                self.ports[name] = sock.getsockname()[1]
        spec = dict(
            monitorPort=self.ports["monitor"], monitorDb=str(root / "monitor.sqlite3"),
            intervalSeconds=2, timeoutSeconds=1,
            services=[
                dict(role="provider", id="provider", name="主平台", port=self.ports["provider"]),
                dict(role="customer", id="park", name="客户站", port=self.ports["park"],
                     tenantId="test", tenantName="测试客户", db=str(self.database), dist=str(site)),
                dict(role="gateway", id="meter", name="网关", port=self.ports["meter"],
                     customerId="park", mode="simulation"),
            ])
        self.config.write_text(json.dumps(spec), encoding="utf-8")
        self.addCleanup(self.launch, "stop")

    def launch(self, *args):
        proc = subprocess.run([sys.executable, "-X", "utf8", str(ROOT / "platform_stack.py"),
                               *args, "--config", str(self.config)],
                              cwd=ROOT, capture_output=True, encoding="utf-8", timeout=70)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)

    def get(self, path, service="park"):
        with local_response(self.ports[service], "GET", path, 4) as response:
            self.assertEqual(response.status, 200, path)
            return json.load(response)

    def wait_for(self, read, ready, timeout=8):
        deadline = time.monotonic() + timeout
        while True:
            result = read()
            if ready(result):
                return result
            if time.monotonic() >= deadline:
                self.fail(f"Timed out waiting for {read.__name__}, last result: {result}")
            time.sleep(0.15)

    def frame_times(self):
        # Observe commits without requesting telemetry, inventory or history.
        with closing(sqlite3.connect(self.database.as_uri() + "?mode=ro", uri=True)) as db:
            return [row[0] for row in db.execute("SELECT sent FROM received_frame ORDER BY sent")]

    def states(self):
        report = self.get("/api/service-status", "provider")
        return {s["id"]: s["status"] for s in report["services"]}

    def telemetry(self):
        return self.get("/api/telemetry")

    def load(self):
        return self.get("/api/history?point=in1.p&hours=1")

    def test_autonomous_delivery_outage_recovery_and_customer_restart(self):
        self.launch("start")
        initial = records(self.config)
        self.assertEqual({k: rec["port"] for k, rec in initial.items()}, self.ports)
        before = self.wait_for(self.frame_times, lambda times: len(times) >= 3)
        first = self.telemetry()["delivery"]
        self.assertTrue(first["connected"])
        self.assertGreaterEqual(first["frames"], len(before))
        self.assertEqual(first["firstSampleAt"], before[0])
        self.wait_for(self.frame_times, lambda times: len(times) >= first["frames"] + 2)
        self.assertGreater(self.telemetry()["delivery"]["frames"], first["frames"])
        healthy = dict.fromkeys(self.ports, "healthy")
        self.wait_for(self.states, lambda result: result == healthy)

        self.launch("stop", "--only", "meter")
        self.assertNotIn("meter", records(self.config))
        sent = self.frame_times()
        last = self.telemetry()
        self.assertEqual(last["delivery"]["frames"], len(sent))
        self.assertEqual(last["timestamp"], sent[-1])
        self.assertEqual(last["energy"]["timestamp"], sent[-1])
        point = next(p for p in last["points"] if p["id"] == "in1.p")
        history = self.load()
        recent = history["recent"]
        self.assertEqual([r["time"] for r in recent], sent)
        self.assertTrue(all(r["value"] is not None for r in recent))
        self.assertEqual(recent[-1], {"time": point["time"], "value": point["value"]})
        self.assertTrue(all(r["time"] in sent for r in history["samples"] if r["value"] is not None))

        # Wait through the eight-second deadline and one watchdog cycle with no page open.
        time.sleep(10.1)
        self.assertEqual(self.frame_times(), sent)
        outage = self.telemetry()
        self.assertFalse(outage["delivery"]["connected"])
        self.assertEqual(outage["delivery"]["lastReceivedAt"], last["delivery"]["lastReceivedAt"])
        self.assertEqual(outage["timestamp"], sent[-1])
        self.assertIsNone(outage["energy"])
        self.assertTrue(all(p["value"] is None and p["quality"] == "stale" and p["time"] == sent[-1]
                            for p in outage["points"]))
        self.assertEqual(self.get("/api/service-health")["summary"]["onlineDevices"], 0)
        self.wait_for(self.states, lambda result: result == dict(healthy, meter="down", park="degraded"))
        alarm, = [a for a in self.get("/api/alarms")["events"] if a["pointId"] is None]
        self.assertIsNone(alarm["end"])
        self.assertEqual(alarm["start"], sent[-1] + 8000)
        gap = {"time": alarm["start"], "value": None}
        self.assertEqual(self.load()["recent"], [*recent, gap])

        self.launch("start", "--only", "meter")
        recovered = self.wait_for(self.telemetry, lambda data: data["delivery"]["connected"])
        self.assertGreater(recovered["delivery"]["frames"], len(sent))
        self.assertGreater(recovered["timestamp"], alarm["start"])
        self.assertTrue(all(p["value"] is not None for p in recovered["points"]))
        self.wait_for(self.states, lambda result: result == healthy)
        alarm_path = "/api/alarm?id=" + alarm["id"]
        closed = self.get(alarm_path)
        self.assertGreater(closed["end"], alarm["start"])
        self.assertLessEqual(closed["end"], recovered["timestamp"])

        # A fresh customer process must keep old samples, the outage and later readings.
        self.launch("restart", "--only", "park")
        self.assertNotEqual(records(self.config)["park"]["run"], initial["park"]["run"])
        after = self.wait_for(self.telemetry, lambda data: data["timestamp"] > recovered["timestamp"])
        self.assertEqual(after["delivery"]["firstSampleAt"], sent[0])
        self.assertGreater(after["delivery"]["frames"], recovered["delivery"]["frames"])
        self.assertEqual(self.get(alarm_path)["end"], closed["end"])
        rows = self.load()["recent"]
        self.assertEqual(rows[:len(sent) + 1], [*recent, gap])
        self.assertEqual(rows[len(sent) + 1]["time"], closed["end"])
        self.assertIsNotNone(rows[-1]["value"])
