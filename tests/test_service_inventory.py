"""Loopback checks for the read-only simulator inventory."""

from contextlib import closing
from datetime import datetime, timezone
from http.client import HTTPConnection
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import Mock, patch

from server import DEVICE_NAMES, HOST, POINT_IDS, Handler, HuinengServer


INVENTORY = "/api/service-inventory"


class ServiceInventoryTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.server = self.enterContext(HuinengServer(0, root / "test.db", instance_id="park_2"))
        self.origin = f"http://{HOST}:{self.server.server_port}"
        self.enterContext(patch.object(Handler, "log_request"))
        thread = Thread(target=self.server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, path=INVENTORY, method="GET", body=None, **headers):
        with closing(HTTPConnection(HOST, self.server.server_port, timeout=3)) as client:
            client.request(method, path, body=body, headers=headers)
            with client.getresponse() as response:
                raw = response.read()
                return response.status, json.loads(raw) if raw else None, response.headers

    def test_only_live_simulator_catalog_and_samples_without_writes(self):
        before = self.server.store.path.read_bytes()
        with patch("server.time.time_ns", return_value=1790000000123000000):
            telemetry = self.request("/api/telemetry")[1]
            status, data, headers = self.request(Origin=self.origin)
        self.assertEqual(status, 200)
        self.assertEqual(self.server.store.path.read_bytes(), before)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertNotIn("Set-Cookie", headers)
        self.assertLessEqual(int(headers["Content-Length"]), 256 * 1024)
        self.assertEqual(data, dict(role="customer", instanceId="park_2", port=self.server.server_port,
                                    generatedAt=data["generatedAt"], access="demo", sites=data["sites"]))
        self.assertIs(datetime.fromisoformat(data["generatedAt"]).tzinfo, timezone.utc)
        site, = data["sites"]
        self.assertEqual(site, dict(id="LOCAL-PARK-01", name="园区配电站", devices=site["devices"]))
        self.assertCountEqual([device["id"] for device in site["devices"]], DEVICE_NAMES.keys())
        remaining = {point["id"]: point for point in telemetry["points"]}
        self.assertCountEqual(remaining.keys(), POINT_IDS)
        self.assertEqual((len(site["devices"]), len(remaining)), (9, 45))
        self.assertEqual(self.request("/api/history?point=ess1.soc")[0], 400)
        for device in site["devices"]:
            code = device["id"]
            self.assertEqual(device, dict(id=code, name=DEVICE_NAMES[code], online=True, points=device["points"]))
            for point in device["points"]:
                self.assertTrue(point["id"].startswith(code + "."))
                sample = remaining.pop(point["id"])
                self.assertEqual(point, dict(id=sample["id"], name=sample["name"], unit=sample["unit"],
                                             value=sample["value"], quality="good", sampledAt=point["sampledAt"]))
                self.assertEqual(datetime.fromisoformat(point["sampledAt"]).timestamp() * 1000, sample["time"])
        self.assertFalse(remaining)

    def test_project_directory_is_server_selected_and_admin_only_after_setup(self):
        path = "/api/project-directory"
        self.assertEqual(self.request(path)[:2], (200, {"sites": []}))
        directory = dict(sites=[dict(id="PV-01")])
        callback = self.server.project_directory = Mock(return_value=directory)
        self.assertEqual(self.request(path)[:2], (200, directory))
        self.assertEqual(self.request(path + "?project=other")[0], 400)
        self.assertEqual(self.request(path, body=b"{}")[0], 400)
        self.assertEqual(self.request(path, method="POST")[0], 405)
        admin = dict(username="admin1", name="管理员", password="fixture-password-123")
        status, data, headers = self.request("/api/session/setup", "POST", json.dumps(admin), Origin=self.origin)
        self.assertEqual(status, 200)
        cookie = headers["Set-Cookie"].partition(";")[0]
        self.assertEqual(self.request(path)[0], 403)
        viewer = dict(username="member", name="查看人员", password="fixture-password-456", groupId="viewer", grants=[], denials=[])
        self.assertEqual(self.request("/api/accounts", "POST", json.dumps(viewer), Origin=self.origin, Cookie=cookie,
                                      **{"X-CSRF-Token": data["csrfToken"]})[0], 201)
        login = dict(username="member", password=viewer["password"])
        status, _, headers = self.request("/api/session/login", "POST", json.dumps(login), Origin=self.origin)
        self.assertEqual(status, 200)
        self.assertEqual(self.request(path, Cookie=headers["Set-Cookie"].partition(";")[0])[0], 403)
        callback.assert_called_once_with()
        self.assertEqual(self.request(path, Cookie=cookie)[:2], (200, directory))

    def test_overload_preserves_readings_and_offline_clears_values(self):
        self.server.simulator.snapshot("overload")
        devices = self.request()[1]["sites"][0]["devices"]
        motor = next(d for d in devices if d["id"] == "out1")
        self.assertTrue(motor["online"])
        self.assertGreater(next(p["value"] for p in motor["points"] if p["id"] == "out1.i"), 140)
        offline = self.server.simulator.snapshot("offline")
        devices = self.request()[1]["sites"][0]["devices"]
        self.assertEqual(len(devices), len(DEVICE_NAMES))
        for device in devices:
            self.assertFalse(device["online"])
            for point in device["points"]:
                self.assertEqual(point["quality"], "bad")
                self.assertIsNone(point["value"])
                self.assertEqual(datetime.fromisoformat(point["sampledAt"]).timestamp() * 1000,
                                 offline["points"][0]["time"])
        self.assertEqual(self.request("/api/service-health")[1]["summary"]["onlineDevices"], 0)

    def test_configured_instance_is_restricted_even_with_admin_session(self):
        admin = dict(username="admin1", name="private-account", password="fixture-password-123")
        status, _, headers = self.request("/api/session/setup", "POST", json.dumps(admin), Origin=self.origin)
        self.assertEqual(status, 200)
        cookie = headers["Set-Cookie"].partition(";")[0]
        self.assertEqual(self.request("/api/telemetry", Cookie=cookie)[0], 200)
        before = self.server.store.path.read_bytes()
        with patch.object(self.server.monitoring, "latest") as latest:
            for auth in ({}, {"Cookie": cookie}, {"Authorization": "Bearer secret"}):
                status, data, headers = self.request(**auth)
                self.assertEqual(status, 200)
                self.assertNotIn("Set-Cookie", headers)
                self.assertEqual(data, dict(role="customer", instanceId="park_2", port=self.server.server_port,
                                            generatedAt=data["generatedAt"], access="restricted", sites=[]))
            latest.assert_not_called()
        self.assertEqual(self.server.store.path.read_bytes(), before)

    def test_local_only_get_without_parameters_or_body(self):
        for headers in ({"Origin": "null"}, {"Origin": "http://localhost:2000"}, {"Host": "example.com"},
                        {"Sec-Fetch-Site": "same-site"}, {"X-Forwarded-For": HOST}, {"Forwarded": "for=local"}):
            self.assertEqual(self.request(**headers)[0], 403)
        for method in ("PUT", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS"):
            status, _, headers = self.request(method=method)
            self.assertEqual((status, headers["Allow"]), (405, "GET"))
        self.assertEqual(self.request(INVENTORY + "?siteId=other")[0], 400)
        self.assertEqual(self.request(body=b"{}")[0], 400)

    def test_corrupt_or_missing_database_returns_generic_failure(self):
        with self.server.store.write() as db:
            db.execute("UPDATE simulation_scenario SET scenario = 'private-state'")
        failure = (503, {"error": "采集目录暂时不可用。"})
        self.assertEqual(self.request()[:2], failure)
        database = self.server.store.path
        # Windows cannot rename a file during the independent runtime reader’s transaction.
        self.server.project_runtime.close()
        database.rename(database.with_suffix(".backup"))
        self.assertEqual(self.request()[:2], failure)
        self.assertFalse(database.exists())

    def test_invalid_and_extraneous_simulator_fields_are_not_exposed(self):
        sample = self.server.simulator.snapshot()
        first = sample["points"][0]
        first.update(name="private-field", value=float("nan"), extra="private-field")
        with patch.object(self.server.simulator, "read_at", return_value=sample):
            status, data, _ = self.request()
            self.assertEqual(status, 200)
            self.assertNotIn("private-field", str(data))
            point = data["sites"][0]["devices"][0]["points"][0]
            self.assertEqual((point["quality"], point["value"]), ("unknown", None))
            first["id"] = "other.id"
            self.assertEqual(self.request()[0], 503)
