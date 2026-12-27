from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from api_catalog import CATALOG, NAMES, catalog
from provider.server import ProviderServer, ROUTES
from operation_security import SECURITY
from station_watch import ROUTES as WATCH_ROUTES
from server import API_METHODS, HOST, Handler, HuinengServer, STATION_NOTIFICATIONS, ENTERPRISE_NOTIFICATIONS, REPORT_ARCHIVE, STATION_RULES, DEMO_TOOLS, HISTORY_STATISTICS, HISTORY_QUALITY


class ApiCatalogTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))

    def start(self, app):
        self.enterContext(app)
        th = Thread(target=app.serve_forever, args=(.02,))
        th.start()
        self.addCleanup(th.join)
        self.addCleanup(app.shutdown)
        return app

    def get(self, app, path=CATALOG, status=200, **headers):
        with closing(HTTPConnection(HOST, app.server_port, timeout=4)) as c:
            c.request("GET", path, headers=headers)
            with c.getresponse() as r:
                data = json.loads(r.read())
                self.assertEqual(status, r.status, (status, path))
                self.assertIn("no-store", r.headers["Cache-Control"])
                return data

    def verify(self, data, routes):
        expected = {(p, m) for p in routes for m in routes[p]}
        self.assertEqual(expected, {(row["path"], row["method"]) for row in data["items"]})
        self.assertEqual(len(expected), len(data["items"]))
        for row in data["items"]:
            # New routes are visible automatically, but require a human-readable
            # name and explicit read-only review before testing can be enabled.
            self.assertIn(row["path"].removeprefix("/api/").lstrip("/"), NAMES)
            if row["callable"]:
                self.assertEqual(row["method"], "GET")
                self.assertTrue(row["path"].startswith("/api/"))
                self.assertFalse(row["path"].startswith(("/api/session", "/api/map-config", "/api/accounts")))

    def test_login_devices_are_not_callable_from_catalog(self):
        data = catalog("project", "site", "1", {"/api/session/devices": ("GET", "POST")})
        self.assertEqual(len(data["items"]), 2)
        for row in data["items"]:
            self.assertFalse(row["callable"])
            self.assertEqual(row["name"], "登录设备")
            self.assertEqual(row["access"], "本站个人账号")

    def test_future_endpoints_are_documented_but_not_runnable(self):
        future = catalog("project", "site", "1", {"/api/example-new": ("GET", "POST")})
        self.assertEqual(2, len(future["items"]))
        self.assertFalse(any(row["callable"] for row in future["items"]))

    def test_backfill_acknowledgements_are_explained_without_enabling_writes(self):
        data = catalog("project", "site", "1", {"/api/edge-collection": ("GET", "POST"),
                                               "/internal/telemetry-backfill": ("POST",)})
        edge = next(row for row in data["items"] if row["callable"])
        self.assertEqual(edge["method"], "GET")
        self.assertEqual(edge["role"], "operator")
        self.assertIn("lastGapReview", edge["note"])
        self.assertTrue(all(not row["callable"] for row in data["items"] if row["method"] == "POST"))
        receipt = next(row for row in data["items"] if row["path"] == "/internal/telemetry-backfill")
        self.assertIn("accepted", receipt["note"])
        self.assertIn("pointReview", receipt["note"])

    def test_project_response_extensions_and_mobile_permissions(self):
        data = catalog("project", "site", "1", {
            "/api/station-control": ("GET", "POST"), "/api/edge-collection": ("GET", "POST"),
            "/api/service-health": ("GET",), "/api/mobile-access": ("GET", "POST"),
        })
        rows = {r["path"]: r for r in data["items"] if r["callable"]}
        for row in data["items"]:
            if row["method"] == "POST":
                self.assertFalse(row["callable"])
        self.assertIn("security", rows["/api/station-control"]["optionalFields"])
        self.assertIn("devices", rows["/api/edge-collection"]["optionalFields"])
        self.assertIn("mobile", rows["/api/service-health"]["optionalFields"])
        self.assertEqual(set(rows["/api/mobile-access"]["fields"]),
                         {"name", "origin", "revision", "configured", "canManage", "qr", "mobile", "capabilities"})

    def test_telemetry_catalog_explains_point_and_gateway_freshness(self):
        data = catalog("project", "site", "1", {"/api/telemetry": ("GET",)})
        telemetry = data["items"][0]
        self.assertTrue(telemetry["callable"])
        for field in ("lastValid", "staleReason", "freshMs", "staleMs"):
            self.assertIn(field, telemetry["note"])

    def test_provider_local_only(self):
        app = self.start(ProviderServer(0, 1))
        self.get(app, status=403, Origin="http://other")
        self.get(app, "/api/health")
        data = self.get(app)
        health = next(row for row in data["items"] if row["path"] == "/api/health")
        self.assertEqual(health["usage"]["requests"], 1)
        self.assertEqual(health["usage"]["recent"][0]["status"], 200)
        self.assertEqual("provider", data["scope"])
        self.verify(data, {path: (method,) for path, method in ROUTES.items()})

    def test_usage_does_not_retain_headers_query_or_unregistered_paths(self):
        app = self.start(HuinengServer(0, self.root/"usage.db"))
        for i in range(7):
            self.get(app, "/api/history?point=not-a-real-point-" + str(i), 400,
                     Authorization="Bearer hidden-value")
        self.get(app, "/api/not-a-real-route", 404)
        data = self.get(app, **{"X-Role": "operator"})
        history = next(row for row in data["items"] if row["path"] == "/api/history")
        stats = history["usage"]
        self.assertEqual((stats["requests"], stats["failures"]), (7, 7))
        self.assertGreaterEqual(stats["meanMs"], 0)
        self.assertEqual(len(stats["recent"]), 5)
        self.assertTrue(all(s["status"] == 400 and stats["since"] <= s["at"] <= stats["asOf"]
                            for s in stats["recent"]))
        self.assertNotIn("not-a-real", json.dumps(data))
        self.assertNotIn("hidden-value", json.dumps(data))
        self.assertNotIn(("/api/not-a-real-route", "GET"), app.api_usage.rows)

    def test_project_read_scope(self):
        role = {"X-Role": "operator"}
        app = self.start(HuinengServer(0, self.root/"demo.db"))
        self.get(app, status=403)
        self.get(app, status=403, Origin="http://other", **role)
        self.get(app, CATALOG + "?instance=other", status=400, **role)
        data = self.get(app, **role)
        self.verify(data, {path: methods for path, methods in API_METHODS.items()
                           if path not in (STATION_NOTIFICATIONS, ENTERPRISE_NOTIFICATIONS, STATION_RULES, SECURITY,
                                           HISTORY_STATISTICS, HISTORY_QUALITY, "/api/point-signal", "/api/alarm-capture",
                                           "/api/circuit-diagnostics", "/api/feeder-review", "/api/alarm-captures",
                                           "/api/alarm-scene", "/api/calculated-points",
                                           *WATCH_ROUTES, *DEMO_TOOLS)})
        self.assertNotIn(str(self.root), json.dumps(data))
        with patch.object(app.identity, "resolve", return_value=(None, (dict(
                administrator=False, siteScope="all", mustChangePassword=False), "csrf"))):
            self.get(app, status=403, **role)

    def test_standalone_scope_does_not_include_foreign_points(self):
        spec = json.loads((Path(__file__).with_name("fixtures") / "solar-single.json").read_text("utf8"))
        secret = token_hex(32)
        server = self.enterContext(HuinengServer(0, self.root/"solar.db", gateway=dict(
            id="solar", secret=secret, push=True, port=1)))
        server.project_release = dict(spec, release=spec["initialRelease"])
        data = server.api_catalog()
        self.assertNotIn(secret, json.dumps(data))
        paths = {row["path"]: row for row in data["items"] if row["method"] == "GET"}
        self.assertNotIn("/api/enterprise-operations", paths)
        self.assertNotIn("/api/draft", paths)
        self.assertEqual(paths[STATION_RULES]["fields"], ["rules", "events", "canManage"])
        self.assertEqual(paths[STATION_RULES]["role"], "operator")
        self.assertTrue(paths[STATION_RULES]["callable"])
        self.assertTrue(paths["/api/calculated-points"]["callable"])
        self.assertEqual(paths["/api/calculated-points"]["detailFields"], ["generatedAt", "item", "samples"])
        param = paths["/api/history"]["params"][0]
        self.assertEqual(param["default"], "pv1.p")
        self.assertTrue(all(point.startswith("pv1.") for point in param["options"]))
        self.assertEqual(set(param["options"]), server.store.point_ids)
        quality = paths[HISTORY_QUALITY]
        self.assertTrue(quality["callable"])
        self.assertEqual(quality["group"], "采集数据")
        self.assertEqual(quality["params"][0]["key"], "date")
        self.assertIn("observedFrom", quality["note"])
        statistics = paths[HISTORY_STATISTICS]
        self.assertTrue(statistics["callable"])
        self.assertEqual(statistics["group"], "采集数据")
        self.assertEqual(statistics["params"][0], param)
        self.assertEqual(statistics["params"][1]["options"], ["1", "7", "30", "90", "365"])
        self.assertEqual(statistics["params"][2]["key"], "date")
        self.assertIn("backfillCount", statistics["note"])

    def test_deployment_without_gateway_never_starts_local_data(self):
        with patch("server.sampled_values", side_effect=AssertionError("platform generated a sample")):
            app = self.start(HuinengServer(0, self.root/"unbound.db", gateway_only=True))
            snapshot = self.get(app, "/api/telemetry")
            self.assertEqual(snapshot["scenario"], "offline")
            self.assertTrue(all(p["value"] is None and p["quality"] == "stale" for p in snapshot["points"]))
            self.get(app, "/api/history?point=in1.p", status=409)
            self.get(app, HISTORY_STATISTICS + "?point=in1.p", status=409)
            self.get(app, HISTORY_QUALITY, status=409)
            self.get(app, "/api/alarms", status=409)
            site, = self.get(app, "/api/service-inventory")["sites"]
            self.assertTrue(site["devices"])
            for device in site["devices"]:
                self.assertFalse(device["online"])
                self.assertTrue(all(p["value"] is None and p["sampledAt"] is None for p in device["points"]))
            self.assertNotIn("collector", [r["key"] for r in self.get(app, "/api/service-health")["components"]])
            data = self.get(app, **{"X-Role": "operator"})
            self.assertNotIn(REPORT_ARCHIVE, [row["path"] for row in data["items"]])
