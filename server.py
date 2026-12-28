"""Local HTTP service for the 汇能智能 demonstration station."""

import argparse
from contextlib import closing, contextmanager
from hashlib import sha256
from hmac import compare_digest
from http.cookies import CookieError, SimpleCookie
from ipaddress import ip_address
import json
import math
import mimetypes
from pathlib import Path
import re
import shutil
from secrets import token_urlsafe
import sqlite3
import sys
from threading import Lock, Thread
import time
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import urlopen
import webbrowser
import service_health as health
from project_probes import push_observation
from project_runtime import ProjectRuntime, project_info
from station_dispatch import StationDispatch
from station_rules import RuleError, change_rule, read_rules
from station_control import RECEIPTS_PATH, OperationReceipts, StationControl, ControlError, control_available
from operation_security import OperationSecurity, SECURITY
from station_models import ModelError, model_available, station_models
from gateway.local_controls import CONTROL_PATH as SIMULATOR_CONTROL_PATH
from gateway.point_table import TABLE_PATH as SIMULATOR_TABLE_PATH
from api_catalog import ApiUsage, CATALOG, catalog

from amap_service import MapServiceError, PREFIX as AMAP_PREFIX, proxy as proxy_amap, read_configuration as read_amap
from assets import AssetStore
import metering
import analysis_records
from gateway.catalog import device_name, instance_bindings, validate_inventory
from gateway.client import GatewayClient, GatewayUnavailable
from gateway.model import (DEVICE_NAMES as GATEWAY_DEVICE_NAMES, POINT_IDS as GATEWAY_POINT_IDS,
                           LEGACY_DEVICE_NAMES as DEVICE_NAMES, LEGACY_POINT_IDS as POINT_IDS,
                           MEASURES, legacy_sampled_values as sampled_values)
from gateway.protocol import DEMO_HISTORY_PATH, SCENARIOS as ALL_SCENARIOS, SIGNATURE, decode, encode, now_ms, signature
from gateway_receiver import BACKFILL_PATH, GatewayReceiver, PROBE_PATH, PUSH_PATH, ReceiverError, STALE_MS, format_snapshot
from inspections import InspectionStore
from customer_identity import CustomerIdentity
from customer_accounts import (AccountError, COOKIE_PATTERN, CURRENT_SITE_ID, CustomerAccounts, LEGACY_SESSION_COOKIE,
                               READ_PERMISSIONS, SESSION_COOKIE, SESSION_SECONDS)
from monitoring import DailyReports, DEMAND_HISTORY_STEP, HISTORY_STEPS, HOUR, STATION, MonitoringStore, ReportError, ensure_alarm_schema
from multi_gateway import MultiGatewayReceiver
from notification_preferences import NotificationPreferences, PreferenceError, expected_revision, station_settings
import field_records
import history_statistics
import history_reader
import alarm_capture
import feeder_review
import circuit_diagnostics
import workorder_costs
import device_care
import calculated_points
import mobile_access
import station_watch
from operations import OPERATOR, OperationsError, OperationsStore
from qweather import SiteForecasts
from spare_parts import SpareStore


ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
DEFAULT_PORT = 18731
DEFAULT_DB = ROOT / "data" / "huineng.sqlite3"
SERVICE_NAME = "huineng-v0.6"
BODY_LIMIT = 2 * 1024 * 1024
KINDS = {"breaker", "transformer", "bus", "load", "meter", "lamp", "text", "switch", "ct", "vt", "earth", "fuse"}
PORTS = {"top", "right", "bottom", "left"}
STATE_KINDS = {"breaker", "switch", "lamp"}
SCENARIOS = {"normal", "overload", "offline"}
LEGACY_SEED_HASH = "184c2faef83c5a4de0bfe5afaa9966de55a8b43d19a0f76d2a4a7d57218aa4b6"
MANIFEST = "/api/management/v1/manifest"
PROJECT_DIRECTORY = "/api/project-directory"
ENTERPRISE_OPERATIONS = "/api/enterprise-operations"
STATION_SUMMARY = "/internal/station-summary"
ENTERPRISE_NOTIFICATIONS = "/api/enterprise-notifications"
STATION_NOTIFICATIONS = "/api/station-notifications"
REPORT_ARCHIVE = "/api/report-archive"
PROJECT_RUNTIME = "/api/project-runtime"
EDGE_COLLECTION = "/api/edge-collection"
PROJECT_DIAGNOSTICS = {PROJECT_RUNTIME, CATALOG, EDGE_COLLECTION}
POLICY_ROUTES = {ENTERPRISE_NOTIFICATIONS, STATION_NOTIFICATIONS}
STATION_POLICY = "/internal/station-notifications"
STATION_RULES = "/api/station-rules"
STATION_CONTROL = "/api/station-control"
POINT_TABLE = "/api/point-table"
HISTORY_STATISTICS = "/api/history-statistics"
HISTORY_QUALITY = "/api/history-quality"
POINT_SIGNAL = "/api/point-signal"
HISTORY_ROUTES = ("/api/history", "/api/point-window", "/api/energy-history", HISTORY_STATISTICS, HISTORY_QUALITY, POINT_SIGNAL)
DEMO_TOOLS = (STATION_CONTROL, POINT_TABLE)
RELEASE_FIELDS = {
    "projectId": r"[a-z][a-z0-9-]{0,47}",
    **{key: r"(?=.{1,32}$)[0-9]+\.[0-9]+\.[0-9]+" for key in ("release", "frontendVersion", "backendVersion")},
    "schemaVersion": r"[1-9][0-9]{0,7}",
    "digest": r"[0-9a-f]{64}",
}
FEEDER_REVIEW = "/api/feeder-review"
DIAGNOSTICS = "/api/circuit-diagnostics"
FEEDER_ROUTES = (FEEDER_REVIEW, DIAGNOSTICS)
ALARM_ANALYSIS = (*alarm_capture.ROUTES, *FEEDER_ROUTES)
API_METHODS = {
    "/api/health": ("GET",),
    "/api/service-health": ("GET",),
    "/api/service-inventory": ("GET",),
    MANIFEST: ("GET",),
    mobile_access.PATH: ("GET", "POST"),
    "/api/draft": ("GET", "PUT"),
    "/api/publish": ("POST",),
    "/api/live": ("GET",),
    "/api/example": ("GET",),
    "/api/telemetry": ("GET",),
    **{path: ("GET",) for path in station_watch.ROUTES},
    PROJECT_DIRECTORY: ("GET",),
    ENTERPRISE_OPERATIONS: ("GET",),
    **{path: ("GET", "PUT") for path in POLICY_ROUTES},
    REPORT_ARCHIVE: ("GET", "PUT", "POST"),
    PROJECT_RUNTIME: ("GET",),
    EDGE_COLLECTION: ("GET", "POST"),
    CATALOG: ("GET",),
    **{path: ("GET",) for path in HISTORY_ROUTES},
    STATION_RULES: ("GET", "POST"),
    calculated_points.PATH: ("GET", "POST"),
    STATION_CONTROL: ("GET", "POST"),
    SECURITY: ("GET", "POST"),
    POINT_TABLE: ("GET", "POST"),
    "/api/alarms": ("GET",),
    "/api/alarm": ("GET",),
    **{path: ("GET",) for path in ALARM_ANALYSIS},
    "/api/alarms/acknowledge": ("POST",),
    "/api/alarms/notes": ("POST",),
    **{path: ("GET", "POST") for path in field_records.ROUTES},
    "/api/field-events": ("GET",),
    "/api/workorders": ("GET", "POST"),
    workorder_costs.PATH: ("GET", "POST"),
    device_care.PATH: ("GET", "POST"),
    "/api/workorders/assignment": ("POST",),
    "/api/workorders/status": ("POST",),
    "/api/workorders/notes": ("POST",),
    "/api/inspections": ("GET", "POST"),
    "/api/inspections/status": ("POST",),
    "/api/inspections/execute": ("POST",),
    "/api/inspection-records": ("GET",),
    **analysis_records.ROUTES,
    **metering.ROUTES,
    "/api/assets": ("GET", "POST", "PUT"),
    "/api/asset-site-positions": ("PUT",),
    "/api/spare-parts": ("GET", "POST", "PUT"),
    "/api/spare-movements": ("POST",),
    "/api/map-config": ("GET",),
    "/api/site-weather": ("GET",),
    "/api/site-solar": ("GET",),
    "/api/scenario": ("POST",),
    "/api/notifications/preferences": ("GET", "PUT"),
    "/api/session": ("GET",),
    "/api/session/devices": ("GET", "POST"),
    "/api/session/setup": ("POST",),
    "/api/session/login": ("POST",),
    "/api/session/exchange": ("POST",),
    "/api/session/logout": ("POST",),
    "/api/session/password": ("POST",),
    "/api/accounts": ("GET", "POST", "PUT"),
    "/api/accounts/reset-password": ("POST",),
    "/api/permission-groups": ("GET", "POST", "PUT", "DELETE"),
    "/api/organization": ("GET",),
    "/api/departments": ("POST", "PUT", "DELETE"),
    "/api/positions": ("POST", "PUT", "DELETE"),
    "/api/audit": ("GET",),
}
EDITOR_ROUTES = {"/api/draft", "/api/publish", "/api/scenario"}
OPERATOR_ROUTES = {
    *field_records.ROUTES,
    "/api/alarms/acknowledge", "/api/alarms/notes", "/api/workorders",
    "/api/workorders/assignment", "/api/workorders/status", "/api/workorders/notes",
    workorder_costs.PATH,
    device_care.PATH,
    "/api/inspections", "/api/inspections/status", "/api/inspections/execute",
}
ADMIN_ROUTES = {"/api/accounts", "/api/accounts/reset-password", "/api/permission-groups",
                "/api/organization", "/api/departments", "/api/positions", "/api/audit"}
ASSET_ROUTES = {"/api/assets", "/api/asset-site-positions"}
SPARE_ROUTES = {"/api/spare-parts", "/api/spare-movements"}
BUSINESS_PERMISSIONS = {
    ("/api/live", "GET"): {"drawings.view"},
    ("/api/example", "GET"): {"drawings.view"},
    ("/api/telemetry", "GET"): READ_PERMISSIONS,
    **{(path, "GET"): {"monitor.view"} for path in station_watch.ROUTES},
    (mobile_access.PATH, "GET"): READ_PERMISSIONS,
    (mobile_access.PATH, "POST"): READ_PERMISSIONS,
    (PROJECT_DIRECTORY, "GET"): READ_PERMISSIONS,
    (ENTERPRISE_OPERATIONS, "GET"): {"monitor.view", "analysis.view", "alarms.view"},
    **{(path, method): {"alarms.view", "notifications.manage"}
       for path in POLICY_ROUTES for method in API_METHODS[path]},
    **{(REPORT_ARCHIVE, method): {"analysis.view"} for method in API_METHODS[REPORT_ARCHIVE]},
    **{(path, "GET"): {"analysis.view", "monitor.view", "devices.view"} for path in HISTORY_ROUTES},
    (STATION_RULES, "GET"): {"alarms.view"},
    (STATION_RULES, "POST"): {"alarms.configure"},
    (calculated_points.PATH, "GET"): {"devices.view"},
    (calculated_points.PATH, "POST"): {"devices.view", "drawings.edit"},
    (STATION_CONTROL, "GET"): {"devices.view"},
    (STATION_CONTROL, "POST"): {"devices.control", "devices.view"},
    (SECURITY, "GET"): {"devices.view", "notifications.manage"},
    (SECURITY, "POST"): {"devices.control", "notifications.manage"},
    (POINT_TABLE, "GET"): {"devices.view"},
    (POINT_TABLE, "POST"): {"devices.view"},
    ("/api/alarms", "GET"): {"alarms.view"},
    ("/api/alarm", "GET"): {"alarms.view"},
    **{(path, "GET"): {"alarms.view", "analysis.view"} for path in ALARM_ANALYSIS},
    ("/api/alarms/acknowledge", "POST"): {"alarms.manage"},
    ("/api/alarms/notes", "POST"): {"alarms.manage"},
    ("/api/field-events", "GET"): {"alarms.view", "workorders.view", "inspections.view"},
    **{(path, method): {module + (".view" if method == "GET" else ".manage")}
       for path in field_records.ROUTES for method in ("GET", "POST")
       for module in ("inspections" if path == field_records.VISIT_PHOTOS else "workorders",)},
    ("/api/workorders", "GET"): {"workorders.view"},
    (workorder_costs.PATH, "GET"): {"workorders.view"},
    (device_care.PATH, "GET"): {"devices.view"},
    (device_care.PATH, "POST"): {"devices.view"},
    (workorder_costs.PATH, "POST"): {"workorders.manage", "workorders.view"},
    ("/api/workorders", "POST"): {"workorders.manage"},
    ("/api/workorders/assignment", "POST"): {"workorders.manage"},
    ("/api/workorders/status", "POST"): {"workorders.manage"},
    ("/api/workorders/notes", "POST"): {"workorders.manage"},
    ("/api/inspections", "GET"): {"inspections.view"},
    ("/api/inspections", "POST"): {"inspections.manage"},
    ("/api/inspections/status", "POST"): {"inspections.manage"},
    ("/api/inspections/execute", "POST"): {"inspections.manage"},
    ("/api/inspection-records", "GET"): {"inspections.view"},
    **{(path, method): {analysis_records.PERMISSIONS[path]}
       for path, methods in analysis_records.ROUTES.items() for method in methods},
    (metering.BOOK, "GET"): {"analysis.view"},
    (metering.REGISTER, "POST"): {"analysis.view"},
    (metering.READING, "POST"): {"analysis.readings"},
    (metering.BILL, "POST"): {"analysis.billing"},
    ("/api/assets", "GET"): {"devices.view"},
    ("/api/assets", "POST"): {"devices.view"},
    ("/api/assets", "PUT"): {"devices.view"},
    ("/api/asset-site-positions", "PUT"): {"devices.view"},
    ("/api/spare-parts", "GET"): {"devices.view"},
    ("/api/spare-parts", "POST"): {"devices.view"},
    ("/api/spare-parts", "PUT"): {"devices.view"},
    ("/api/spare-movements", "POST"): {"devices.view"},
    ("/api/draft", "GET"): {"drawings.edit", "drawings.publish"},
    ("/api/draft", "PUT"): {"drawings.edit"},
    ("/api/publish", "POST"): {"drawings.publish"},
    ("/api/scenario", "POST"): {"drawings.edit"},
    ("/api/notifications/preferences", "GET"): {"notifications.manage"},
    ("/api/notifications/preferences", "PUT"): {"notifications.manage"},
}
SITE_DATA_ROUTES = {path for path, _ in BUSINESS_PERMISSIONS if path != "/api/notifications/preferences"}
# The single-site workbenches share the customer services. Access still goes
# through the normal per-account authorization, site scope and CSRF checks.
STATION_MODULES = {
    REPORT_ARCHIVE: "reports",
    analysis_records.PLAN: "load-analysis",
    analysis_records.RESPONSES: "load-analysis",
    analysis_records.TEMPLATES: "reports",
    analysis_records.TARIFFS: "tariffs",
    analysis_records.ELECTRICITY_BILL: "tariffs",
    analysis_records.ELECTRICITY_YEAR: "tariffs",
    analysis_records.SOLAR: "solar-analysis",
    analysis_records.STORAGE: "storage-analysis",
    analysis_records.DASHBOARDS: "my-dashboard",
    device_care.PATH: "devices",
    analysis_records.BENCHMARK: "energy",
    analysis_records.EFFICIENCY: "energy",
    **{path: "metering" for path in metering.ROUTES},
    **{path: "accounts" for path in ADMIN_ROUTES},
    "/api/audit": "audit-records",
    **{path: "editor" for path in EDITOR_ROUTES},
    **{path: "spare-parts" for path in SPARE_ROUTES},
    **{path: "asset-management" for path in ASSET_ROUTES},
    **{path: "alarms" for path in API_METHODS if path.startswith("/api/alarm")},
    **{path: "workorders" for path in API_METHODS if path.startswith("/api/workorders")},
    **{path: "inspections" for path in API_METHODS if path.startswith("/api/inspections")},
    field_records.HANDOVERS: "workorders", field_records.VISIT_PHOTOS: "inspection-records",
    "/api/inspection-records": "inspection-records",
    "/api/live": "live", "/api/example": "example", "/api/history": "history", "/api/point-window": "history",
    HISTORY_STATISTICS: "history", HISTORY_QUALITY: "history", POINT_SIGNAL: "history",
}
RENEWABLE_DEVICES = {"solar": "pv1", "storage": "ess1"}
ENERGY_POINTS = {"solarKw": "pv1.p", "batteryKw": "ess1.p", "soc": "ess1.soc"}
DEMO_PREFERENCES_COOKIE = "huineng_demo_preferences_api"
LEGACY_PREFERENCES_COOKIE = "huineng_demo_preferences"
DEMO_PREFERENCES_SECONDS = 30 * 86_400


class RequestError(Exception):
    def __init__(self, status, message, code=None):
        super().__init__(message)
        self.status = status
        self.code = code


def encode_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def is_legacy_seed(encoded):
    try:
        doc = json.loads(encoded)
        canonical = json.dumps(doc, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)
        return sha256(canonical.encode("utf-8")).hexdigest() == LEGACY_SEED_HASH
    except (TypeError, ValueError, RecursionError):
        return False


def finite_number(value):
    return type(value) in (int, float) and -math.inf < value < math.inf


def nonempty_text(value):
    return isinstance(value, str) and bool(value.strip())


def validate_doc(doc, *, publishing=False, point_ids=POINT_IDS):
    if not isinstance(doc, dict) or not nonempty_text(doc.get("name")):
        raise RequestError(400, "画面必须包含名称。")
    items = doc.get("items")
    wires = doc.get("wires")
    if not isinstance(items, list) or not isinstance(wires, list):
        raise RequestError(400, "画面必须包含图元和连线列表。")

    item_ids = set()
    for item in items:
        if not isinstance(item, dict) or not nonempty_text(item.get("id")):
            raise RequestError(400, "图元缺少有效编号。")
        item_id = item["id"]
        kind = item.get("kind")
        if item_id in item_ids:
            raise RequestError(400, "图元和连线的编号不能重复。")
        item_ids.add(item_id)
        if not isinstance(kind, str) or kind not in KINDS:
            raise RequestError(400, "画面包含不支持的图元类型。")
        if not isinstance(item.get("label"), str):
            raise RequestError(400, "图元名称必须是文字。")
        if not all(finite_number(item.get(key)) for key in ("x", "y", "w", "h")):
            raise RequestError(400, "图元的位置和尺寸必须是有限数值。")
        if item["w"] <= 0 or item["h"] <= 0:
            raise RequestError(400, "图元尺寸必须大于零。")
        if "pointId" in item and not isinstance(item["pointId"], str):
            raise RequestError(400, "测点编号必须是文字。")
        if publishing:
            validate_binding(item, point_ids)

    used_ids = item_ids.copy()
    for wire in wires:
        if not isinstance(wire, dict) or not nonempty_text(wire.get("id")):
            raise RequestError(400, "连线缺少有效编号。")
        if wire["id"] in used_ids:
            raise RequestError(400, "图元和连线的编号不能重复。")
        used_ids.add(wire["id"])
        for key in ("from", "to"):
            endpoint = wire.get(key)
            if not isinstance(endpoint, dict):
                raise RequestError(400, "连线缺少有效端点。")
            endpoint_id, port = endpoint.get("id"), endpoint.get("port")
            if not isinstance(endpoint_id, str) or endpoint_id not in item_ids:
                raise RequestError(400, "连线引用了不存在的图元。")
            if not isinstance(port, str) or port not in PORTS:
                raise RequestError(400, "连线引用了无效端口。")


def validate_binding(item, point_ids=POINT_IDS):
    kind = item["kind"]
    point_id = item.get("pointId")
    label = item["label"].strip() or item["id"]
    if not point_id:
        if kind == "meter" or kind in STATE_KINDS:
            raise RequestError(400, f"「{label}」需要绑定测点。")
        return
    if point_id not in point_ids:
        raise RequestError(400, f"「{label}」绑定的测点 {point_id} 已失效。")
    is_state = point_id.endswith(".s")
    if (kind == "meter" and is_state) or (kind in STATE_KINDS and not is_state):
        raise RequestError(400, f"「{label}」绑定的测点类型不匹配。")
    if kind != "meter" and kind not in STATE_KINDS:
        raise RequestError(400, f"「{label}」不支持绑定测点。")


class DocumentStore:
    def __init__(self, path, seed_path, *, point_ids=POINT_IDS):
        self.path = Path(path).resolve()
        self.point_ids = frozenset(point_ids)
        seed_path = Path(seed_path).resolve()
        self.example = json.loads(seed_path.read_text(encoding="utf-8"))
        validate_doc(self.example, publishing=True, point_ids=self.point_ids)
        encoded = encode_json(self.example)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS draft (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    revision INTEGER NOT NULL,
                    doc TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS published (
                    version INTEGER PRIMARY KEY,
                    revision INTEGER NOT NULL,
                    doc TEXT NOT NULL
                )
            """)
            draft = db.execute("SELECT revision, doc FROM draft WHERE id = 1").fetchone()
            if draft is None:
                db.execute("INSERT INTO draft VALUES (1, 1, ?)", (encoded,))
                db.execute("INSERT INTO published VALUES (1, 1, ?)", (encoded,))
            elif seed_path == ROOT / "seed.json" and draft[0] == 1 and is_legacy_seed(draft[1]):
                published = db.execute("SELECT version, revision, doc FROM published ORDER BY version DESC LIMIT 1").fetchone()
                if published and published[:2] == (1, 1) and is_legacy_seed(published[2]):
                    db.execute("UPDATE draft SET doc = ? WHERE id = 1", (encoded,))
                    db.execute("UPDATE published SET doc = ? WHERE version = 1", (encoded,))

    @contextmanager
    def write(self):
        with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("BEGIN IMMEDIATE")
            yield db

    @staticmethod
    def read_state(db):
        revision, doc, version, published_revision = db.execute("""
            SELECT draft.revision, draft.doc, published.version, published.revision
              FROM draft CROSS JOIN published
             ORDER BY published.version DESC
             LIMIT 1
        """).fetchone()
        return {
            "revision": revision,
            "doc": json.loads(doc),
            "version": version,
            "publishedRevision": published_revision,
        }

    @staticmethod
    def check_revision(db, revision):
        current_revision, doc = db.execute("SELECT revision, doc FROM draft").fetchone()
        if revision != current_revision:
            raise RequestError(409, "草稿已更新，请重新加载后再试。")
        return doc

    def draft(self):
        with closing(sqlite3.connect(self.path, timeout=5)) as db:
            return self.read_state(db)

    def save(self, revision, doc):
        validate_doc(doc)
        try:
            encoded = encode_json(doc)
        except (ValueError, RecursionError):
            raise RequestError(400, "画面包含无法保存的数据。") from None
        with self.write() as db:
            self.check_revision(db, revision)
            db.execute("UPDATE draft SET revision = revision + 1, doc = ?", (encoded,))
            return self.read_state(db)

    def publish(self, revision):
        with self.write() as db:
            encoded = self.check_revision(db, revision)
            validate_doc(json.loads(encoded), publishing=True, point_ids=self.point_ids)
            db.execute(
                "INSERT INTO published SELECT MAX(version) + 1, ?, ? FROM published",
                (revision, encoded),
            )
            return self.read_state(db)

    def live(self):
        with closing(sqlite3.connect(self.path, timeout=5)) as db:
            version, doc = db.execute(
                "SELECT version, doc FROM published ORDER BY version DESC LIMIT 1"
            ).fetchone()
        return {"version": version, "doc": json.loads(doc)}


class UnboundStation:
    """A deployed project can serve its UI before a gateway has been assigned."""
    gateway = None
    ingest = False

    def read_at(self, timestamp, state):
        return format_snapshot(timestamp, "offline", {}, 0, point_ids=POINT_IDS)

    def snapshot(self, scenario=None):
        if scenario is not None:
            raise RequestError(409, "请先绑定采集网关。")
        return self.read_at(now_ms(), None)


class Simulator:
    def __init__(self, monitoring, gateway=None):
        self.monitoring = monitoring
        self.gateway = gateway
        self.ingest = gateway is not None and gateway.mode == "ingest"
        self.scenario_lock = Lock()

    def snapshot(self, scenario=None):
        if scenario is not None:
            if self.ingest:
                raise RequestError(409, "设备上报模式不支持运行工况。")
            # Do not modify the simulation timeline or alarms on a failed gateway
            # read. Only writers serialize. No database lock is held across HTTP.
            with self.scenario_lock:
                now = now_ms()
                state = self.monitoring.state()
                if not state or self.gateway and (type(state[0]) is not int or not 0 < state[0] <= now
                                                 or state[1] not in ALL_SCENARIOS):
                    raise RequestError(503, "运行工况时间异常。")
                proposed = state if state[1] == scenario else (now, scenario)
                try:
                    result = self.read_at(now, proposed)
                except GatewayUnavailable:
                    raise RequestError(503, "采集网关不可用，未更改运行工况。") from None
                self.monitoring.change(now, scenario)
                return result

        state = None if self.ingest else self.monitoring.state()
        now = now_ms()
        try:
            return self.read_at(now, state)
        except GatewayUnavailable:
            # A stopped or misconfigured gateway must never fall back to local
            # simulation. Zero denotes no known sample time, not a fresh value.
            return self.format_snapshot(now, "offline", {}, 0)

    def read_at(self, timestamp, state):
        if self.ingest:
            samples = self.gateway.read(timestamp, None)
            scenario = "normal" if any(v is not None for _, v in samples.values()) else "offline"
            return self.format_snapshot(now_ms(), scenario, samples, 0)
        since, current = state
        if self.gateway and (type(since) is not int or not 0 < since <= timestamp or current not in ALL_SCENARIOS):
            raise GatewayUnavailable
        timestamp = max(timestamp, since)
        sample_time = (since if current == "offline" else timestamp) // 1000 * 1000
        if self.gateway:
            samples = self.gateway.read(timestamp, current)
        else:
            values = {} if current == "offline" else sampled_values(sample_time, current)
            samples = {key: (sample_time, value) for key, value in values.items()}
        return self.format_snapshot(timestamp, current, samples, sample_time)

    def format_snapshot(self, timestamp, scenario, samples, missing_time):
        return format_snapshot(timestamp, scenario, samples, missing_time, self.gateway.mode if self.gateway else None,
                               point_ids=GATEWAY_POINT_IDS if self.gateway else POINT_IDS)


def demo_inventory(points, point_ids=POINT_IDS):
    """Export only the simulator's catalog, never customer asset or document fields."""
    if not 0 < len(points) == len(point_ids) <= 1024:
        raise ValueError
    devices = {}
    for point_id, point in zip(point_ids, points):
        if point["id"] != point_id or len(point_id) > 64 or not re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", point_id):
            raise ValueError
        code, measure = point_id.split(".")
        name, unit = MEASURES[measure]
        device = devices.setdefault(code, {"id": code, "name": device_name(code), "online": False, "points": []})
        if len(devices) > 128 or not all(nonempty_text(s) for s in (STATION, device["name"], name)):
            raise ValueError
        if any(not isinstance(s, str) or len(s) > 80 or not s.isprintable() for s in (STATION, device["name"], name, unit)):
            raise ValueError
        # An over-limit current is still a valid reading. A stale reading is not.
        quality = "bad" if point["quality"] == "stale" else "unknown"
        value = None
        if point["quality"] in ("good", "alarm") and finite_number(point["value"]):
            quality, value = "good", point["value"]
            device["online"] = True
        device["points"].append({
            "id": point_id, "name": name, "unit": unit, "value": value, "quality": quality,
            "sampledAt": health.utc(point["time"] / 1000) if point["time"] else None,
        })
    # Matches the live demo station in src/siteInventory.ts.
    return [{"id": "LOCAL-PARK-01", "name": STATION, "devices": list(devices.values())}]


class Handler(health.LocalHandler):
    server_version = "Huineng/0.6"

    def do_GET(self):
        self.dispatch()

    def do_HEAD(self):
        self.dispatch()

    def do_PUT(self):
        self.dispatch()

    def do_POST(self):
        self.dispatch()

    def do_PATCH(self):
        self.dispatch()

    def do_DELETE(self):
        self.dispatch()

    def do_OPTIONS(self):
        self.dispatch()

    def log_request(self, code="-", size="-"):
        if isinstance(code, int) and code >= 400:
            path = self.path.partition("?")[0]
            if unquote(path).startswith(AMAP_PREFIX):
                path = AMAP_PREFIX
            self.log_message('"%s %s %s" %s %s', self.command, path, self.request_version, code, size)

    def send_response(self, code, message=None):
        if getattr(self, "_api_path", None):
            self.server.api_usage.response(self._api_path, self.command, code, self._api_start)
        super().send_response(code, message)

    def dispatch(self):
        self._api_start = time.perf_counter()
        self._api_path = None
        try:
            url = urlsplit(self.path)
            path = unquote(url.path)
            self._api_path = path
            if path == RECEIPTS_PATH:
                if self.path != path or not self.server.receipts_available():
                    raise RequestError(404, "接口不存在。")
                if self.command != "POST":
                    self.send_json({"error": "仅接受打印终端查询。"}, 405, allow=("POST",))
                    return
                body, signed = self.server.operation_receipts.receive(self, project_info(self.server)["name"])
                self.send_json_bytes(body, 200, signed=signed)
            elif path in (STATION_SUMMARY, STATION_POLICY):
                key = self.server.summary_key if path == STATION_SUMMARY else self.server.notification_key
                if not key or self.path != path:
                    raise RequestError(404, "接口不存在。")
                if self.command != "POST":
                    self.send_json({"error": "仅接受内部摘要请求。"}, 405, allow=("POST",))
                    return
                raw = GatewayReceiver.signed_request(self, key)
                start = time.perf_counter()
                result = self.server.station_request(path, decode(raw))
                if path == STATION_SUMMARY and result.get("status") == "online":
                    self.server.project_runtime.note_link("enterprise", start, True, reason="已响应企业汇总查询")
                body = encode(result)
                self.send_json_bytes(body, 200, signed=signature(key, raw, body))
            elif path == station_watch.WATCH_PUSH:
                if self.path != path or not self.server.watch.accepts_field:
                    raise RequestError(404, "接口不存在。")
                if self.command != "POST":
                    self.send_json({"error": "仅接收监测上报。"}, 405, allow=("POST",))
                    return
                body, signed = self.server.watch.receive(self)
                self.send_json_bytes(body, 200, signed=signed)
            elif path in (PUSH_PATH, BACKFILL_PATH, PROBE_PATH):
                receiver = self.server.receiver
                if not receiver or self.path != path:
                    raise RequestError(404, "接口不存在。")
                if self.command != "POST":
                    self.send_json({"error": "仅接受采集程序推送。"}, 405, allow=("POST",))
                    return
                process = {PUSH_PATH: receiver.receive, BACKFILL_PATH: receiver.receive_backfill, PROBE_PATH: receiver.probe}
                body, signed = process[path](self)
                self.send_json_bytes(body, 200, signed=signed)
            elif self.server.project_inventory and path.startswith("/api/") and not self.server.project_readable(path, self.command):
                raise RequestError(404, "此项目未开放该接口。")
            elif path.startswith(AMAP_PREFIX + "/") or path == AMAP_PREFIX:
                self.serve_map_proxy(path, url.query)
            elif path == "/api" or path.startswith("/api/"):
                self.serve_api(path, url.query)
            elif path == "/accounts.html" and self.command in {"GET", "HEAD"} and self.server.station_project:
                self.redirect_station_account(url.query)
            elif self.command in {"GET", "HEAD"}:
                self.serve_static("/sso.html" if path == "/sso" else path)
            else:
                self.send_json({"error": "此资源仅供读取。"}, 405, allow=("GET", "HEAD"))
        except (RequestError, ReceiverError, OperationsError, AccountError, PreferenceError, MapServiceError,
                ReportError, RuleError, mobile_access.MobileError, calculated_points.CalculationError) as error:
            value = {"error": str(error)}
            if isinstance(error, RequestError) and error.code:
                value["code"] = error.code
            self.send_json(value, error.status)
        except ConnectionError:
            pass
        except (OSError, sqlite3.Error) as error:
            self.log_error("Service error: %s", error)
            self.send_json({"error": "本地服务暂时无法处理此请求，请重试。"}, 500)
        except ValueError:
            self.send_json({"error": "请求路径无效。"}, 400)

    def send_json(self, value, status=200, *, allow=(), cookies=()):
        body = encode_json(value).encode("utf-8")
        self.send_json_bytes(body, status, allow=allow, cookies=cookies)

    def send_json_bytes(self, body, status, *, allow=(), cookies=(), signed=None):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Huineng-Service", SERVICE_NAME)
        self.send_header("X-Huineng-Instance", self.server.instance_id)
        if status == 200 and self.path.partition("?")[0] in ("/api/telemetry", "/api/scenario"):
            self.send_header("X-Huineng-Server-Time", str(now_ms()))
        if signed is not None:
            self.send_header(SIGNATURE, signed)
        if allow:
            self.send_header("Allow", ", ".join(allow))
        for cookie in cookies:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
            if (self.command == "GET" and status == 200 and
                    self._api_path in ("/api/telemetry", "/api/alarms", "/api/field-events")):
                self.server.mobile_access.observe(self.headers)

    def read_json(self):
        length = self.headers.get("Content-Length", "")
        if not length.isascii() or not length.isdigit() or len(length) > 10:
            raise RequestError(400, "请求缺少有效的内容长度。")
        length = int(length)
        if length > BODY_LIMIT:
            raise RequestError(413, "请求中的画面过大。")
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            # Ensure values can be round-tripped to UTF-8 JSON for any client.
            encode_json(body).encode("utf-8")
        except (UnicodeError, ValueError, RecursionError):
            raise RequestError(400, "请求内容必须是有效的 JSON 对象。") from None
        if not isinstance(body, dict):
            raise RequestError(400, "请求内容必须是有效的 JSON 对象。")
        return body

    def serve_api(self, path, query):
        allowed = API_METHODS.get(path)
        if allowed is None:
            raise RequestError(404, "接口不存在。")
        if self.command not in allowed:
            self.send_json({"error": "此接口不支持该请求方法。"}, 405, allow=allowed)
            return
        if path in ("/api/service-health", "/api/service-inventory", MANIFEST):
            if not health.local_request(self):
                raise RequestError(403, "仅限本机同源访问。")
            if path == "/api/service-health":
                self.send_json(self.server.service_health())
            else:
                if (self.path != path or "Transfer-Encoding" in self.headers
                        or self.headers.get_all("Content-Length", []) not in ([], ["0"])):
                    raise RequestError(400, "此接口不接受参数或请求体。")
                self.send_json(self.server.management_manifest() if path == MANIFEST else self.server.service_inventory())
            return
        if path.startswith("/api/session"):
            self.serve_session(path)
            return
        if path == "/api/map-config":
            origin, _ = self.authorize_site_provider()
            config = read_amap(self.server.map_configuration)
            self.send_json({"key": config.key if config else "", "serviceHost": origin + AMAP_PREFIX if config else ""})
            return
        if path in ("/api/site-weather", "/api/site-solar"):
            self.serve_site_forecast(path, query)
            return
        if (path == ENTERPRISE_OPERATIONS or path in POLICY_ROUTES) and not health.local_request(self):
            raise RequestError(403, "仅限本机同源访问。")
        if path == SECURITY and (not self.server.receiver or not health.local_request(self)):
            raise RequestError(403, "请在本站访问操作验证。")
        if path in DEMO_TOOLS:
            if not self.server.demo_tool_available(path):
                raise RequestError(404, "当前项目未开放此功能。")
            if not health.local_request(self):
                raise RequestError(403, "仅限本机同源访问。")
        if path == calculated_points.PATH and not self.server.calculations_available():
            raise RequestError(404, "本站未开放虚拟测点。")
        if path == STATION_RULES and not self.server.rules_available():
            raise RequestError(404, "当前项目未开放站端值守。")
        if path in ALARM_ANALYSIS and not self.server.capture_enabled():
            raise RequestError(404, "当前项目未开放告警现场留档。")
        if path == REPORT_ARCHIVE and not self.server.report_available():
            raise RequestError(404, "当前项目未开放运行日报。")
        if path in PROJECT_DIAGNOSTICS:
            update = path == EDGE_COLLECTION and self.command == "POST"
            self.require_same_origin(mandatory=update)
            lengths = self.headers.get_all("Content-Length", [])
            if (self.path != path or "Transfer-Encoding" in self.headers
                    or len(self.headers.get_all("Origin", [])) > 1
                    or (not update and lengths not in ([], ["0"]))):
                raise RequestError(400, "此接口不接受附加参数或请求体。")
            if update and (not health.local_request(self) or len(lengths) != 1
                    or not lengths[0].isascii() or not lengths[0].isdigit() or len(lengths[0]) > 3
                    or not 0 < int(lengths[0]) <= 256 or len(self.headers.get_all("Content-Type", [])) != 1
                    or self.headers.get_content_type() != "application/json"):
                raise RequestError(400, "暂停上报仅接受本机 JSON 请求。")
        account = self.authorize_business(path) if path != "/api/health" else None
        if path == mobile_access.PATH:
            self.serve_mobile_access(account)
            return
        if path in PROJECT_DIAGNOSTICS:
            self.authorize_site_data(query, account)
            if path == EDGE_COLLECTION:
                action = "status"
                gateway_id = None
                if self.command == "POST":
                    body = self.read_json()
                    required = {"action", "gatewayId"} if self.server.multi_gateway else {"action"}
                    if set(body) != required or body["action"] not in ("pause", "resume"):
                        raise RequestError(400, "请选择暂停或恢复网关上报。")
                    action = body["action"]
                    gateway_id = body.get("gatewayId")
                self.send_json(self.server.edge_collection(action, local=health.local_request(self), gateway_id=gateway_id))
            else:
                self.send_json(self.server.api_catalog() if path == CATALOG else self.server.project_runtime.snapshot())
            return
        if path in ADMIN_ROUTES:
            self.serve_account_management(path, query, account)
            return
        if path in SITE_DATA_ROUTES:
            self.authorize_site_data(query, account)
        if path in DEMO_TOOLS or path == SECURITY:
            self.serve_demo_tool(path, account)
            return
        if path == calculated_points.PATH:
            self.serve_calculations(account, query)
            return
        if path == STATION_RULES:
            self.serve_station_rules(account)
            return
        if path == REPORT_ARCHIVE:
            self.serve_reports(query, account)
            return
        if path in POLICY_ROUTES:
            self.serve_notification_policy(path, account)
            return
        if path in analysis_records.ROUTES:
            self.serve_analysis_records(path, query, account)
            return
        if path in metering.ROUTES:
            if self.server.project_release and "metering" not in self.server.project_release.get("modules", ()):
                raise RequestError(404, "本站未启用用能计量。")
            if not account:
                raise RequestError(403, "请先启用本站账号。")
            if query and set(parse_qs(query, keep_blank_values=True)) != {"siteId"}:
                raise RequestError(400, "计量接口仅支持本站查询。")
            distribution = self.server.profile == "distribution"
            if path == metering.BOOK:
                self.send_json(self.server.metering.directory(distribution))
            else:
                if path == metering.REGISTER and not account["administrator"]:
                    raise RequestError(403, "仅客户管理员可登记表计。")
                self.send_json(self.server.metering.append(path, self.read_json(), account, distribution), 201)
            return
        if path in ASSET_ROUTES:
            self.serve_assets(path, account)
            return
        if path in SPARE_ROUTES:
            self.serve_spares(path, account)
            return
        if path == "/api/notifications/preferences":
            self.serve_notification_preferences(account)
            return

        store = self.server.store
        telemetry = self.server.telemetry
        operations = self.server.operations
        if isinstance(telemetry, UnboundStation) and (path in ("/api/history", "/api/energy-history") or path.startswith("/api/alarm")):
            raise RequestError(409, "尚未绑定网关，无采集记录。")
        if not self.server.receiver and telemetry.ingest and (path == "/api/history" or path.startswith("/api/alarm")):
            raise RequestError(409, "设备上报模式仅提供实时读数，未启用历史和告警记录。")
        if path == "/api/health":
            result = {"ok": True}
        elif path == "/api/live":
            result = store.live()
        elif path == "/api/example":
            result = store.example
        elif path == "/api/telemetry":
            result = self.server.visible_snapshot(telemetry.snapshot())
        elif path in station_watch.ROUTES:
            if account is None and telemetry.ingest:
                raise RequestError(401, "现场监测需登录本站。")
            result = self.server.watch.read(path, query)
        elif path in (PROJECT_DIRECTORY, ENTERPRISE_OPERATIONS):
            if self.path != path or "Transfer-Encoding" in self.headers or self.headers.get_all("Content-Length", []) not in ([], ["0"]):
                raise RequestError(400, "此接口不接受参数或请求体。")
            if path == ENTERPRISE_OPERATIONS:
                read = self.server.enterprise_operations
                start = time.perf_counter()
                try:
                    result = read() if read else {"timestamp": now_ms(), "sites": []}
                except Exception:
                    self.server.project_runtime.note_link("enterprise", start, False, reason="子站汇总请求失败")
                    raise
                if read:
                    sites = result.get("sites", [])
                    online = sum(row.get("status") == "online" for row in sites)
                    self.server.project_runtime.note_link(
                        "enterprise", start, bool(sites) and online == len(sites), total=len(sites),
                        online=online, protected=sum(row.get("status") == "protected" for row in sites),
                        reason=f"子站响应 {online}/{len(sites)}",
                        sites=[dict(name=row.get("name") or "子站", status=row.get("status", "unknown"),
                                    port=row.get("port"), updatedAt=row.get("updatedAt"),
                                    reason={"online": "已收到本站摘要", "protected": "授权限制",
                                            "offline": "子站无有效响应"}.get(row.get("status"), "无可用数据"))
                               for row in sites])
            else:
                directory = self.server.project_directory
                result = directory() if directory else {"sites": []}
        elif path == "/api/energy-history":
            if self.server.multi_gateway:
                raise RequestError(404, "多网关站请按设备功率测点查询历史。")
            if not self.server.receiver:
                raise RequestError(409, "网关推送未启用，暂无微网历史记录。")
            hours = parse_qs(query, keep_blank_values=True).get("hours", ["24"])
            if hours not in (["24"], ["168"]):
                raise RequestError(400, "微网历史范围必须为 24 或 168 小时。")
            result = self.server.monitoring.energy_history_result(int(hours[0]), now_ms())
            if self.server.profile in RENEWABLE_DEVICES:
                result["source"] = self.server.monitoring.mode
        elif path == "/api/point-window":
            if self.path != path or "Transfer-Encoding" in self.headers or self.headers.get_all("Content-Length", []) not in ([], ["0"]):
                raise RequestError(400, "此接口不接受参数或请求体。")
            end = now_ms()
            result = (self.server.monitoring.point_window(end, self.server.includes_point) if self.server.receiver
                      else dict(start=end - 300_000, end=end, stepMs=10_000, points={}))
        elif path == HISTORY_STATISTICS:
            result = self.history_statistics(query)
        elif path == HISTORY_QUALITY:
            result = self.history_quality(query)
        elif path == POINT_SIGNAL:
            result = self.point_signal(query)
        elif path in ALARM_ANALYSIS:
            result = self.read_alarm_capture(path, query)
        elif path == "/api/history":
            params = parse_qs(query)
            point_values = params.get("point", [])
            hour_values = params.get("hours", ["24"])
            resolutions = params.get("resolution")
            if (len(point_values) != 1 or point_values[0] not in self.server.point_ids
                    or not self.server.includes_point(point_values[0])):
                raise RequestError(400, "请选择一个有效的测点。")
            if not self.server.receiver and point_values[0] not in POINT_IDS:
                raise RequestError(409, "该测点仅在启用网关推送后记录历史。")
            if len(hour_values) != 1 or hour_values[0] not in {str(hours) for hours in HISTORY_STEPS}:
                raise RequestError(400, "历史范围必须为 1、6、24 或 168 小时。")
            if resolutions is not None and resolutions != ["5m"]:
                raise RequestError(400, "历史采样分辨率无效。")
            hours = int(hour_values[0])
            optional = parse_qs(query, keep_blank_values=True)
            recent = optional.get("recent")
            if recent is not None and (recent != ["1"] or hours != 1):
                raise RequestError(400, "逐帧数据仅支持 1 小时查询中的最近 5 分钟。")
            now = time.time_ns() // 1_000_000
            end = now
            end_values = optional.get("end")
            if end_values is not None:
                raw_end = end_values[0] if len(end_values) == 1 else ""
                if not raw_end.isascii() or not raw_end.isdecimal() or len(raw_end) > 16:
                    raise RequestError(400, "历史结束时间须为毫秒时间戳。")
                end = int(raw_end)
                if end > now or end - hours * HOUR < now - max(HISTORY_STEPS) * HOUR:
                    raise RequestError(400, "完整历史区间须在最近 168 小时内。")
            point = point_values[0]
            unit = MEASURES[point.split(".")[1]][1]
            resolution = DEMAND_HISTORY_STEP if resolutions else None
            if recent and self.server.receiver:
                result = self.server.monitoring.history(point, unit, hours, end, resolution=resolution,
                                                        include_recent=True)
            else:
                result = self.server.monitoring.history(point, unit, hours, end, resolution=resolution)
        elif path == "/api/alarms":
            result = operations.summaries(self.server.monitoring.alarms(time.time_ns() // 1_000_000))
            if spec := self.server.project_inventory:
                result["events"] = [event if event.get("pointId") else dict(event, device=spec["name"])
                                    for event in result["events"]
                                    if not event.get("pointId") or self.server.includes_point(event["pointId"])]
        elif path == "/api/alarm":
            result = operations.alarm(self.query_identifier(query, required=True),
                                      include_derived=self.can_read_derived(account))
        elif path == "/api/field-events":
            values = parse_qs(query, keep_blank_values=True)
            if set(values) != {"cursor"} or len(values["cursor"]) != 1:
                raise RequestError(400, "请指定事件游标。")
            topics = [key for key, module in (("alarms", "alarms"), ("orders", "workorders"), ("plans", "inspections"))
                      if (not account or module + ".view" in account["permissions"])
                      and (not self.server.project_release or module in self.server.project_release["modules"])]
            result = self.server.field_changes.wait(topics, values["cursor"][0],
                                                    account_id=account["id"] if account else None)
            # A different client may have revoked this login during the long poll.
            if account:
                self.authorize_business(path)
        elif path in field_records.ROUTES:
            self.serve_field(path, query, account)
            return
        elif path.startswith("/api/inspection"):
            self.serve_inspections(path, query, account)
            return
        elif path in OPERATOR_ROUTES:
            self.serve_operations(operations, path, query, account)
            return
        elif path == "/api/scenario":
            if self.server.receiver and not health.local_request(self):
                raise RequestError(403, "仅限本机同源访问。")
            scenario = self.read_json().get("scenario")
            if not isinstance(scenario, str) or scenario not in SCENARIOS:
                raise RequestError(400, "未知的运行工况。")
            result = self.server.visible_snapshot(telemetry.snapshot(scenario))
        elif self.command == "GET":
            result = store.draft()
        else:
            body = self.read_json()
            revision = body.get("revision")
            if type(revision) is not int or revision < 1:
                raise RequestError(400, "缺少有效的草稿修订号。")
            if path == "/api/publish":
                result = store.publish(revision)
            else:
                result = store.save(revision, body.get("doc"))
        self.send_json(result)

    def request_cookies(self):
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except CookieError:
            return SimpleCookie()
        return cookies

    def cookie_name(self, key):
        # Cookies are shared across ports. Only the original station owns the legacy names.
        return self.server.cookie_prefix + key

    def cookie_token(self, name, legacy=None):
        cookies = self.request_cookies()
        names = (name, legacy) if legacy and not self.server.cookie_prefix else (name,)
        for key in names:
            value = cookies.get(self.cookie_name(key))
            if value and COOKIE_PATTERN.fullmatch(value.value):
                return value.value
        return None

    def session_cookie(self, key, token, seconds, *, path="/api"):
        secure = "; Secure" if self.headers.get("Origin", "").startswith("https://") else ""
        return f"{self.cookie_name(key)}={token}; Path={path}; HttpOnly; SameSite=Strict; Max-Age={seconds}{secure}"

    def migrate_cookie(self, key, legacy, token, seconds):
        if self.server.cookie_prefix or legacy not in self.request_cookies():
            return []
        cookies = []
        if token and not self.cookie_token(key):
            cookies.append(self.session_cookie(key, token, seconds))
        cookies.append(self.session_cookie(legacy, "", 0, path="/"))
        return cookies

    def forget_demo_preferences(self):
        cookies = self.migrate_cookie(DEMO_PREFERENCES_COOKIE, LEGACY_PREFERENCES_COOKIE, None, DEMO_PREFERENCES_SECONDS)
        if self.cookie_name(DEMO_PREFERENCES_COOKIE) in self.request_cookies():
            cookies.append(self.session_cookie(DEMO_PREFERENCES_COOKIE, "", 0))
        return cookies

    def direct_loopback(self):
        host = urlsplit(f"http://{self.headers.get('Host', '')}")
        return (
            ip_address(self.client_address[0]).is_loopback
            and host.hostname in {"localhost", "127.0.0.1", "::1"}
            and (host.port or 80) == self.server.server_port
            and not host.username and not host.path and not host.query and not host.fragment
            and not any(name.lower() == "forwarded" or name.lower().startswith("x-forwarded-") for name in self.headers)
        )

    def require_same_origin(self, *, mandatory=False):
        origin = self.headers.get("Origin")
        site = self.headers.get("Sec-Fetch-Site")
        if site and site not in ("same-origin", "none"):
            raise RequestError(403, "请求必须来自当前平台页面。")
        if not origin:
            if mandatory:
                raise RequestError(403, "请求必须来自当前平台页面。")
            return
        source = urlsplit(origin)
        if (source.scheme not in ("http", "https") or not source.netloc or
                source.netloc.lower() != self.headers.get("Host", "").lower() or
                source.path or source.query or source.fragment or source.username):
            raise RequestError(403, "请求必须来自当前平台页面。")

    def require_csrf(self, expected):
        self.require_same_origin()
        actual = self.headers.get("X-CSRF-Token", "")
        if not COOKIE_PATTERN.fullmatch(actual) or not compare_digest(actual, expected):
            raise RequestError(403, "验证已失效，请刷新页面后重试。")

    def session_response(self, mode, *, account=None, csrf=None, can_setup=False):
        response = {"mode": mode, "canSetup": can_setup, "user": account,
                    "serviceTicketsDemo": self.server.demo_release}
        if self.policy:
            response["control"] = self.server.identity.describe(self.policy, self.server.accounts.has_administrator())
            if account:
                response["user"] = self.policy.limit(account)
        if csrf:
            response["csrfToken"] = csrf
        return response

    def send_authenticated(self, result, seconds=SESSION_SECONDS):
        token, account, csrf = result
        cookies = [self.session_cookie(SESSION_COOKIE, token, seconds)]
        cookies += self.migrate_cookie(SESSION_COOKIE, LEGACY_SESSION_COOKIE, None, SESSION_SECONDS)
        cookies += self.forget_demo_preferences()
        self.send_json(self.session_response("authenticated", account=account, csrf=csrf), cookies=cookies)

    def serve_session(self, path):
        accounts = self.server.accounts
        identity = self.server.identity
        configured = accounts.has_administrator()
        token = self.cookie_token(SESSION_COOKIE, LEGACY_SESSION_COOKIE)
        if path == "/api/session/exchange":
            self.require_same_origin(mandatory=True)
            if self.path != path or not self.direct_loopback():
                raise RequestError(403, "请从控制中心打开本站。")
            previous = accounts.read_session(token)
            if previous:
                self.require_csrf(previous[1])
            self.policy, result, seconds = identity.exchange(self.read_json().get("code"))
            if previous:
                accounts.logout(token, previous[0])
            identity.logout(token)
            self.send_authenticated(result, seconds)
            return
        self.policy, unified = identity.resolve(token)
        # Local enrollment can be available even when the release requires login.
        managed = bool(self.policy and self.policy.restricted)
        locked = not self.server.demo_release or configured or managed
        session = unified or (accounts.read_session(token) if configured else None)
        if path == "/api/session":
            cookies = self.migrate_cookie(SESSION_COOKIE, LEGACY_SESSION_COOKIE, token if session else None, SESSION_SECONDS)
            if locked or session:
                cookies += self.forget_demo_preferences()
            else:
                preferences_token = self.cookie_token(DEMO_PREFERENCES_COOKIE, LEGACY_PREFERENCES_COOKIE)
                cookies += self.migrate_cookie(DEMO_PREFERENCES_COOKIE, LEGACY_PREFERENCES_COOKIE,
                                               preferences_token, DEMO_PREFERENCES_SECONDS)
            if session:
                self.send_json(self.session_response("authenticated", account=session[0], csrf=session[1]), cookies=cookies)
            else:
                if self.cookie_name(SESSION_COOKIE) in self.request_cookies():
                    cookies.append(self.session_cookie(SESSION_COOKIE, "", 0))
                can_setup = not configured and not managed and self.direct_loopback()
                self.send_json(self.session_response("login" if locked else "demo", can_setup=can_setup), cookies=cookies)
            return
        if path == "/api/session/setup":
            if unified or managed:
                raise RequestError(403, "托管站点或统一登录会话不能认领本站管理员。")
            if not self.direct_loopback():
                raise RequestError(403, "只能在服务所在电脑打开本地地址认领管理员。")
            self.require_same_origin(mandatory=True)
            self.send_authenticated(accounts.setup(self.read_json(), client=mobile_access.session_client(self.headers)))
            return
        if path == "/api/session/login":
            self.require_same_origin(mandatory=True)
            if not configured:
                raise RequestError(409, "请先在本机认领客户管理员。")
            result = accounts.login(self.read_json(), self.client_address[0], token,
                                    client=mobile_access.session_client(self.headers))
            identity.logout(token)
            self.send_authenticated(result)
            return
        if path == "/api/session/logout":
            if session:
                self.require_csrf(session[1])
                if not unified:
                    accounts.logout(token, session[0])
            else:
                self.require_same_origin()
            identity.logout(token)
            cookies = [self.session_cookie(SESSION_COOKIE, "", 0)]
            if not self.server.cookie_prefix:
                cookies.append(self.session_cookie(LEGACY_SESSION_COOKIE, "", 0, path="/"))
            if locked:
                cookies += self.forget_demo_preferences()
            self.send_json(self.session_response("login" if locked else "demo"), cookies=cookies)
            return
        if not session:
            raise RequestError(401, "请先登录。")
        account, csrf = session
        if path == "/api/session/devices":
            if unified:
                raise RequestError(403, "统一账号请在控制中心管理。")
            if account["mustChangePassword"]:
                raise RequestError(403, "请先修改初始密码。")
            modifying = self.command == "POST"
            self.require_same_origin(mandatory=modifying)
            lengths = self.headers.get_all("Content-Length", [])
            if (self.path != path or "Transfer-Encoding" in self.headers
                    or len(self.headers.get_all("Origin", [])) > 1
                    or (not modifying and lengths not in ([], ["0"]))
                    or (modifying and (len(lengths) != 1 or not re.fullmatch(r"[1-9][0-9]{0,2}", lengths[0])
                                       or self.headers.get_content_type() != "application/json"))):
                raise RequestError(400, "请使用本站的登录管理页面。")
            if modifying:
                self.require_csrf(csrf)
            devices = accounts.devices(token, account, self.read_json() if modifying else None)
            if devices.get("revoked"):
                self.server.field_changes.wake_account(account["id"])
            self.send_json(devices)
            return
        self.require_csrf(csrf)
        if unified:
            raise RequestError(403, "统一账号请在控制中心管理。")
        self.send_authenticated(accounts.change_password(
            account["id"], token, self.read_json(), self.client_address[0], client=mobile_access.session_client(self.headers)))

    def serve_analysis_records(self, path, query, account):
        release = self.server.project_release
        if release and STATION_MODULES[path] not in release.get("modules", ()):
            raise RequestError(404, "本站未启用此分析页面。")
        if not account:
            raise RequestError(403, "请先启用本站账号。")
        # Another tab may have replaced the session cookie since this page loaded.
        actors = self.headers.get_all("X-Analysis-Account", [])
        if actors and (len(actors) != 1 or unquote(actors[0]) != account["id"]):
            raise RequestError(403, "登录账号已变更，请重新进入分析页面。")
        points = frozenset(p for p in self.server.point_ids if self.server.includes_point(p)
                           and (path == analysis_records.DASHBOARDS or re.fullmatch(r"(?:in1|out[0-9]+)\.p", p)))
        records = self.server.analysis_records
        context = {}
        if path in (analysis_records.SOLAR, analysis_records.STORAGE):
            receiver = self.server.receiver
            if not receiver and not getattr(self.server.telemetry, "gateway", None):
                raise RequestError(409, "本站尚未绑定采集来源。")
            context["source"] = "ingest" if self.server.telemetry.ingest else "simulation"
            if path == analysis_records.SOLAR:
                panels = [b for b in getattr(receiver, "bindings", ()) if b["model"] == "solar-inverter"]
                context["fixed_dc"] = bool(panels) and all(b.get("dcKwp") for b in panels)
        if self.command == "POST":
            if query:
                raise RequestError(400, "保存分析记录不接受网址参数。")
            result = records.write(path, self.read_json(), account, points, **context)
        else:
            params = parse_qs(query, keep_blank_values=True)
            if any(len(values) != 1 for values in params.values()):
                raise RequestError(400, "请勿重复提交分析参数。")
            scope = {key: values[0] for key, values in params.items() if key != "siteId"}
            result = records.read(path, scope, account, points, **context)
        self.send_json(result)

    def authorize_business(self, path):
        accounts = self.server.accounts
        token = self.cookie_token(SESSION_COOKIE, LEGACY_SESSION_COOKIE)
        policy, unified = self.server.identity.resolve(token)
        if self.server.demo_release and not unified and not accounts.has_administrator() and not (policy and policy.restricted):
            if (path in (REPORT_ARCHIVE, STATION_RULES) or path in PROJECT_DIAGNOSTICS) and not health.local_request(self):
                raise RequestError(403, "此功能仅限本机同源访问。")
            if path in POLICY_ROUTES or path in (REPORT_ARCHIVE, STATION_RULES, SECURITY, *DEMO_TOOLS) or path in PROJECT_DIAGNOSTICS:
                if self.server.telemetry.ingest or self.headers.get_all("X-Role", []) != ["operator"]:
                    raise RequestError(403, "需要客户管理员权限或本站运维角色。")
            if path in (PROJECT_DIRECTORY, ENTERPRISE_OPERATIONS) and self.server.telemetry.ingest:
                raise RequestError(403, "需要客户管理员权限。")
            if path in ADMIN_ROUTES:
                raise RequestError(403, "请先认领客户管理员。")
            if path in EDITOR_ROUTES and self.headers.get("X-Role") != "editor":
                raise RequestError(403, "需要编辑角色才能访问此接口。")
            if ((self.command == "POST" and path in OPERATOR_ROUTES) or path == "/api/notifications/preferences") and \
                    self.headers.get("X-Role") != "operator":
                raise RequestError(403, "需要运维角色才能执行此操作。")
            return None
        session = unified or accounts.read_session(token)
        if ((path in (PROJECT_DIRECTORY, ENTERPRISE_OPERATIONS) or path in POLICY_ROUTES)
                and (not session or not session[0]["administrator"])):
            raise RequestError(403, "需要客户管理员权限。")
        if not session:
            raise RequestError(401, "请先登录。")
        account, csrf = session
        if account["mustChangePassword"]:
            raise RequestError(403, "请先修改初始密码。")
        if path in ADMIN_ROUTES or path in PROJECT_DIAGNOSTICS:
            if path in PROJECT_DIAGNOSTICS and policy and not policy.active:
                raise RequestError(403, "本站授权已停用或过期。", "policy_inactive")
            if not account["administrator"]:
                raise RequestError(403, "需要客户管理员权限。")
        else:
            if policy:
                if not policy.active:
                    raise RequestError(403, "本站授权已停用或过期。", "policy_inactive")
                if (path in HISTORY_ROUTES or path in ALARM_ANALYSIS or path == REPORT_ARCHIVE
                        or analysis_records.PERMISSIONS.get(path) == "analysis.view") and "analysis" not in policy.modules:
                    raise RequestError(403, "本站未开通历史分析。", "module_denied")
                account = policy.limit(account)
            if unified and self.command != "GET":
                raise RequestError(403, "统一登录仅允许读取本站数据。")
            allowed = BUSINESS_PERMISSIONS.get((path, self.command), set())
            if (path in (ENTERPRISE_OPERATIONS, STATION_CONTROL, calculated_points.PATH) or path in ALARM_ANALYSIS
                    or path in POLICY_ROUTES) and not allowed.issubset(account["permissions"]):
                raise RequestError(403, "当前账号缺少所需的功能权限。")
            # Keep pre-upgrade display and device-only accounts out of history.
            if self.server.project_inventory and path in HISTORY_ROUTES:
                allowed = {"analysis.view"}
            if self.server.legacy_inventory and path == "/api/telemetry":
                allowed = {"monitor.view", "devices.view", "analysis.view", "alarms.view"}
            if not allowed.intersection(account["permissions"]):
                raise RequestError(403, "当前账号没有访问此功能的权限。")
        if self.command not in ("GET", "HEAD"):
            self.require_csrf(csrf)
        return account

    def serve_mobile_access(self, account):
        modifying = self.command == "POST"
        self.require_same_origin(mandatory=modifying)
        lengths = self.headers.get_all("Content-Length", [])
        if (self.path != mobile_access.PATH or "Transfer-Encoding" in self.headers
                or len(self.headers.get_all("Origin", [])) > 1
                or (not modifying and lengths not in ([], ["0"]))
                or (modifying and (len(lengths) != 1 or not re.fullmatch(r"[1-9][0-9]{0,3}", lengths[0])
                                   or int(lengths[0]) > 2048 or self.headers.get_content_type() != "application/json"))):
            raise RequestError(400, "移动端设置仅接受本站的配置表单。")
        site = self.server
        can_manage = bool(account["administrator"]) if account else (
            site.demo_release and not site.telemetry.ingest and health.local_request(self)
            and self.headers.get_all("X-Role", []) == ["operator"])
        if modifying and not can_manage:
            raise RequestError(403, "需要本站管理员权限。")

        def enabled(route):
            return not site.project_inventory or site.project_readable(route, "GET")

        capabilities = dict(workorders=enabled("/api/workorders"), inspections=enabled("/api/inspections"),
                            photos=enabled(field_records.ORDER_PHOTOS) or enabled(field_records.VISIT_PHOTOS),
                            notifications=enabled("/api/alarms"))
        self.send_json(site.mobile_access.settings(project_info(site)["name"], can_manage, capabilities,
                                                   self.read_json() if modifying else None, account))

    def serve_demo_tool(self, path, account):
        modifying = self.command == "POST"
        self.require_same_origin(mandatory=modifying)
        lengths = self.headers.get_all("Content-Length", [])
        if (self.path != path or "Transfer-Encoding" in self.headers
                or len(self.headers.get_all("Origin", [])) > 1
                or (not modifying and lengths not in ([], ["0"]))
                or (modifying and (len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit()
                                   or len(lengths[0]) > 4 or not 0 < int(lengths[0]) <= 8192
                                   or len(self.headers.get_all("Content-Type", [])) != 1
                                   or self.headers.get_content_type() != "application/json"))):
            raise RequestError(400, "请使用本站接口和 JSON 请求体。")
        try:
            security = self.server.operation_security
            if path == SECURITY:
                result = (security.update(account, self.headers.get("X-CSRF-Token"), self.read_json())
                          if modifying else security.describe(account))
            elif path == POINT_TABLE:
                if account and (not account["administrator"] or account.get("sso")):
                    raise RequestError(403, "请使用本站管理员账号查看或发布点表。")
                actor = account["username"] if account else "本站运维"
                result = station_models(self.server, self.read_json() if modifying else None, actor)
            else:
                service = self.server.station_control
                allowed = account is None or (not account.get("sso") and "devices.control" in account["permissions"])
                if modifying:
                    if not allowed:
                        raise RequestError(403, "需要本站开关操作权限。")
                    operation = security.authorize(account, self.headers.get("X-CSRF-Token"), self.read_json())
                    result = service.submit(operation, account, can_control=allowed)
                else:
                    result = service.snapshot(account, can_control=allowed)
                    if result["canControl"]:
                        result["security"] = security.describe(account, brief=True)
        except (ControlError, ModelError) as exc:
            raise RequestError(exc.status, str(exc)) from None
        except GatewayUnavailable:
            raise RequestError(503, "未收到采集网关应答，请刷新核对结果。") from None
        self.send_json(result)

    def serve_calculations(self, account, query):
        post = self.command == "POST"
        self.require_same_origin(mandatory=post)
        server = self.server
        lengths = self.headers.get_all("Content-Length", [])
        if ("Transfer-Encoding" in self.headers or len(self.headers.get_all("Origin", [])) > 1
                or (not post and lengths not in ([], ["0"]))
                or (post and (self.path != calculated_points.PATH or len(lengths) != 1
                              or not re.fullmatch(r"[1-9][0-9]{0,3}", lengths[0]) or int(lengths[0]) > 4096
                              or len(self.headers.get_all("Content-Type", [])) != 1
                              or self.headers.get_content_type() != "application/json"))):
            raise RequestError(400, "请核对虚拟测点请求格式。")
        if query and not re.fullmatch(r"id=calc-[0-9a-f]{32}", query):
            raise RequestError(400, "请提供有效的虚拟测点编号。")
        manage = ((not account.get("sso") and "drawings.edit" in account["permissions"]) if account
                  else health.local_request(self) and not server.telemetry.ingest)
        if post and (not manage or (not account and self.headers.get_all("X-Role", []) != ["editor"])):
            raise RequestError(403, "需要本站测点和组态编辑权限。")
        modules = (server.project_release or {}).get("modules")
        history = ((modules is None or "history" in modules)
                   and (not account or "analysis.view" in account["permissions"]))
        body = self.read_json() if post else None
        write = post and body.get("action") in ("save", "delete")
        stores = server.monitoring.stores.values() if server.multi_gateway else (server.monitoring,)
        with server.store.write() if write else server.monitoring.read() as db:
            if not write:
                db.execute("BEGIN")
            result = calculated_points.request(
                db, stores, server.store.point_ids, now_ms(), manage=manage, history=history,
                actor=account["username"] if post and account else "本站运维",
                query_id=query[3:] if query else None, body=body)
        self.send_json(result)

    def can_read_derived(self, account):
        return self.server.calculations_available() and (account is None or "devices.view" in account["permissions"])

    def serve_station_rules(self, account):
        modifying = self.command == "POST"
        self.require_same_origin(mandatory=modifying)
        lengths = self.headers.get_all("Content-Length", [])
        if (self.path != STATION_RULES or "Transfer-Encoding" in self.headers
                or len(self.headers.get_all("Origin", [])) > 1
                or (not modifying and lengths not in ([], ["0"]))
                or (modifying and (len(lengths) != 1 or len(self.headers.get_all("Content-Type", [])) != 1
                                  or self.headers.get_content_type() != "application/json"))):
            raise RequestError(400, "请使用本站值守接口和 JSON 请求体。")
        server = self.server
        monitoring = server.monitoring
        writable = account is None or (not account.get("sso") and "alarms.configure" in account["permissions"])
        permitted = server.store.point_ids & monitoring.review_scope
        include_derived = self.can_read_derived(account)
        def rule_scope(db):
            if include_derived:
                return calculated_points.rule_inputs(db, monitoring, permitted)
            return {}
        if modifying:
            if not writable:
                raise RequestError(403, "需要站端值守规则配置权限。")
            body = self.read_json()
            actor = account["username"] if account else "本站运维"
            with server.store.write() as db:
                derived = rule_scope(db)
                result = change_rule(db, monitoring.stream, permitted.union(derived), body, now_ms(), actor,
                                     include_derived=include_derived)
        else:
            with monitoring.read() as db:
                db.execute("BEGIN")
                derived = rule_scope(db)
                result = read_rules(db, monitoring.stream, permitted.union(derived), now_ms(),
                                    include_derived=include_derived)
        if derived:
            result["derived"] = [dict(pointId=k, name=name, unit=formula.unit)
                                 for k, (name, formula) in derived.items()]
        # Routing is asynchronous. A read must never drain the queue or hold a write lock.
        server.station_dispatch.attach(result["events"])
        self.send_json(dict(result, canManage=writable))

    def read_alarm_capture(self, path, query):
        if not self.server.receiver:
            raise RequestError(409, "网关推送未启用，暂无现场留档。")
        if ("Transfer-Encoding" in self.headers or self.headers.get_all("Content-Length", []) not in ([], ["0"])):
            raise RequestError(400, "留档查询不接受请求体。")
        if path in FEEDER_ROUTES:
            if not self.server.has_feeders():
                raise RequestError(409, "本站未配置回路测点。")
            try:
                params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=2)
            except ValueError:
                raise RequestError(400, "回路查询参数无效。") from None
            device = params.pop("device", []) if path == DIAGNOSTICS else []
            days = params.pop("days", ["1"])
            if params or days not in (["1"], ["7"]):
                raise RequestError(400, "供电分析仅支持 1 天或 7 天。")
            if path == DIAGNOSTICS and (len(device) != 1 or not device[0]):
                raise RequestError(400, "请选择一个回路。")
            source = self.server.monitoring
            stores = list(source.stores.values()) if self.server.multi_gateway else [source]
            template = self.server.feeder_template()
            with source.read() as db:
                db.execute("BEGIN")
                scope = (db, stores, self.server.store.point_ids, self.server.device_names,
                         now_ms(), int(days[0]), template)
                if path == DIAGNOSTICS:
                    try:
                        return circuit_diagnostics.review(*scope, device[0])
                    except KeyError:
                        raise RequestError(404, "本站未找到该回路。") from None
                return feeder_review.review(*scope)
        listing = path == alarm_capture.INDEX
        keys = {"days", "before", "point"} if listing else {"id"}
        try:
            params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=len(keys))
        except ValueError:
            raise RequestError(400, "留档查询参数无效。") from None
        if params.keys() - keys or any(len(values) != 1 for values in params.values()):
            raise RequestError(400, "留档查询参数无效。")
        alarm_id = 10**15
        if not listing or "before" in params:
            code = params.get("before" if listing else "id", [""])[0]
            if not re.fullmatch(re.escape(alarm_capture.STATION_ALARM_PREFIX) + r"[1-9][0-9]{0,14}", code):
                raise RequestError(400, "请提供一个有效的告警编号。")
            alarm_id = int(code.removeprefix(alarm_capture.STATION_ALARM_PREFIX))
        source = self.server.monitoring
        stores = source.stores.values() if self.server.multi_gateway else (source,)
        with source.read() as db:
            db.execute("BEGIN")
            if listing:
                allowed = frozenset(p for p in self.server.point_ids if self.server.includes_point(p))
                point = params.get("point", [None])[0]
                days = params.get("days", ["30"])[0]
                if days not in {"1", "7", "30"} or (point is not None and point not in allowed):
                    raise RequestError(400, "请选择有效的测点和查询时段。")
                return alarm_capture.directory(db, stores, allowed, self.server.device_names,
                                               int(days), alarm_id, point, now_ms())
            event = db.execute("""SELECT stream, point_id, start FROM received_alarm
                                  JOIN simulation_alarm ON alarm_id=id WHERE alarm_id=?""", (alarm_id,)).fetchone()
            store = next((s for s in stores if event and s.stream == event[0]), None)
            if not store or not store.owns_alarm(code, db):
                raise RequestError(404, "本站未找到该告警。")
            _, point, trigger = event
            if point is None:
                raise RequestError(409, "站级通信告警没有触发测点。")
            if point not in self.server.point_ids or not self.server.includes_point(point):
                raise RequestError(404, "本站未找到该告警。")
            if path == alarm_capture.SCENE:
                scene = alarm_capture.scene(db, store, alarm_id, point, trigger,
                                            self.server.store.point_ids, self.server.device_names, now_ms())
                scene["template"] = self.server.feeder_template()
                return scene
            unit = MEASURES[point.split(".")[1]][1]
            return alarm_capture.read(db, store, alarm_id, point, trigger, unit, now_ms())

    def point_signal(self, query):
        if not self.server.receiver:
            raise RequestError(409, "本站未开启网关推送。")
        if "Transfer-Encoding" in self.headers or self.headers.get_all("Content-Length", []) not in ([], ["0"]):
            raise RequestError(400, "采样诊断不接受请求体。")
        try:
            args = parse_qs(query, strict_parsing=True, keep_blank_values=True, max_num_fields=1)
            point = args["point"][0]
            if not point:
                raise ValueError()
        except (KeyError,ValueError):
            raise RequestError(400, "请选择一个测点。") from None
        source = self.server.monitoring
        stores = list(source.stores.values()) if self.server.multi_gateway else [source]
        try:
            return history_statistics.signal(stores, self.server.store.point_ids, point, now_ms())
        except KeyError:
            raise RequestError(404, "本站未找到该测点。") from None

    def history_quality(self, query):
        if not self.server.receiver:
            raise RequestError(409, "网关推送未启用，暂无采集质量记录。")
        if "Transfer-Encoding" in self.headers or self.headers.get_all("Content-Length", []) not in ([], ["0"]):
            raise RequestError(400, "采集质量查询不接受请求体。")
        try:
            params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=1)
        except ValueError:
            raise RequestError(400, "请提供一个有效的查询日期。") from None
        if params.keys() - {"date"}:
            raise RequestError(400, "仅支持日期参数。")
        source = self.server.monitoring
        stores = list(source.stores.values()) if self.server.multi_gateway else [source]
        scope = frozenset(p for p in self.server.point_ids if self.server.includes_point(p))
        try:
            return history_statistics.quality(stores, scope, params.get("date", [None])[0], now_ms())
        except ValueError as error:
            raise RequestError(400, str(error)) from None

    def history_statistics(self, query):
        if not self.server.receiver:
            raise RequestError(409, "网关推送未启用，暂无测点统计。")
        if "Transfer-Encoding" in self.headers or self.headers.get_all("Content-Length", []) not in ([], ["0"]):
            raise RequestError(400, "测点统计查询不接受请求体。")
        try:
            params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=4)
        except ValueError:
            raise RequestError(400, "测点统计查询参数无效。") from None
        if params.keys() - {"point", "days", "date", "hour"} or any(len(v) != 1 for v in params.values()):
            raise RequestError(400, "仅支持测点、天数、结束日期和小时，各限一次。")
        point = params.get("point", [""])[0]
        if point not in self.server.point_ids or not self.server.includes_point(point):
            raise RequestError(400, "请选择一个有效的测点。")
        days = params.get("days", ["30"])[0]
        if days not in {"1", "7", "30", "90", "365"}:
            raise RequestError(400, "统计天数须为 1、7、30、90 或 365。")
        hour = params.get("hour", [None])[0]
        if hour is not None and not re.fullmatch(r"[0-9]|1[0-9]|2[0-3]", hour):
            raise RequestError(400, "请选择 0 至 23 时。")
        unit = MEASURES[point.split(".")[1]][1]
        try:
            return self.server.monitoring.history_statistics(
                point, unit, int(days), params.get("date", [None])[0], now_ms(),
                hour=int(hour) if hour is not None else None)
        except ValueError as error:
            raise RequestError(400, str(error)) from None

    def serve_reports(self, query, account):
        self.require_same_origin(mandatory=self.command != "GET")
        if ("Transfer-Encoding" in self.headers or len(self.headers.get_all("Content-Length", [])) > 1
                or len(self.headers.get_all("Origin", [])) > 1):
            raise RequestError(400, "日报请求头无效。")
        reports = self.server.reports
        can_manage = account is None or account["administrator"]
        if self.command == "GET":
            if self.headers.get("Content-Length", "0") != "0":
                raise RequestError(400, "日报查询不接受请求体。")
            params = parse_qs(query, keep_blank_values=True, max_num_fields=4)
            if any(len(values) != 1 for values in params.values()):
                raise RequestError(400, "请勿重复提交日报查询条件。")
            params.pop("siteId", None)  # already checked by authorize_site_data
            self.send_json(reports.query({key: values[0] for key, values in params.items()}, can_manage))
            return
        if not can_manage:
            raise RequestError(403, "需要客户管理员权限。")
        if query or self.headers.get_content_type() != "application/json":
            raise RequestError(400, "请用 JSON 提交日报请求，不接受查询参数。")
        if int(self.headers.get("Content-Length", "0")) > 4096:
            raise RequestError(413, "日报请求内容过大。")
        operation = reports.configure if self.command == "PUT" else reports.manual
        self.send_json(operation(self.read_json(), account))

    def serve_assets(self, path, account):
        if not account:
            raise RequestError(403, "启用本站账号后可访问正式资产档案。")
        assets = self.server.assets
        if self.command == "GET":
            self.send_json(assets.directory())
            return
        if not account["administrator"]:
            raise RequestError(403, "需要客户管理员权限才能维护本站资产。")
        body = self.read_json()
        if path == "/api/asset-site-positions":
            self.send_json(assets.save_position(body, account))
        else:
            create = self.command == "POST"
            self.send_json(assets.save(body, account, create=create), 201 if create else 200)

    def serve_spares(self, path, account):
        if not account:
            raise RequestError(403, "启用本站账号后可访问正式备件档案。")
        if self.command == "GET":
            self.send_json(self.server.spares.directory())
            return
        if not account["administrator"]:
            raise RequestError(403, "需要客户管理员权限才能维护本站备件。")
        body = self.read_json()
        if path == "/api/spare-movements":
            self.send_json(self.server.spares.move(body, account), 201)
        else:
            create = self.command == "POST"
            self.send_json(self.server.spares.save(body, account, create=create), 201 if create else 200)

    def authorize_site_provider(self):
        host = self.headers.get("Host", "")
        local_hosts = {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}
        origin = "http://" + host
        if host not in local_hosts or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none") or \
                self.headers.get("Origin") not in (None, origin):
            raise RequestError(403, "请从本站访问地图或气象服务。")
        account = self.authorize_business("/api/assets")
        self.authorize_site_data("", account)
        return origin, account

    def serve_map_proxy(self, path, query):
        if self.command != "GET":
            self.send_json({"error": "此地图服务仅供读取。"}, 405, allow=("GET",))
            return
        origin, _ = self.authorize_site_provider()
        config = read_amap(self.server.map_configuration)
        if not config:
            raise RequestError(503, "本站尚未配置高德地图。")
        start = time.perf_counter()
        try:
            media_type, data = proxy_amap(path, query, config, origin)
        except MapServiceError as exc:
            if exc.status >= 500:
                self.server.project_runtime.note_link("map", start, False, reason=f"地图代理 HTTP {exc.status}")
            raise
        self.server.project_runtime.note_link("map", start, True, reason="已收到地图响应")
        self.send_response(200)
        self.send_header("Content-Type", media_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def serve_site_forecast(self, path, query):
        _, account = self.authorize_site_provider()
        solar = path == "/api/site-solar"
        accepted = {"siteId"}
        if solar:
            accepted.update(("hours", "tilt", "azimuth"))
        if not account:
            accepted.update(("latitude", "longitude", "coordinateSystem"))
        params = parse_qs(query, keep_blank_values=True, max_num_fields=10)
        if set(params) - accepted or any(len(values) != 1 for values in params.values()):
            raise RequestError(400, "气象查询参数无效。")
        args = {key: values[0] for key, values in params.items()}
        site_id = args.get("siteId", "")
        if account:
            if site_id != CURRENT_SITE_ID:
                raise RequestError(404, "该站点不属于当前采集服务。")
            location = self.server.assets.position()
        else:
            if self.server.station_project:
                if site_id not in (CURRENT_SITE_ID, self.server.project_inventory["siteId"]):
                    raise RequestError(404, "该站点不属于当前采集服务。")
            elif not re.fullmatch(r"[A-Za-z0-9][\w.-]{0,127}", site_id):
                raise RequestError(400, "请选择有效的站点。")
            location = self.demo_forecast_location(args)
        forecast_options = self.solar_options(args) if solar else None
        self.send_json(self.server.site_forecasts.get(location, forecast_options))

    @staticmethod
    def demo_forecast_location(args):
        scheme = args.get("coordinateSystem")
        if scheme not in (None, "WGS84", "GCJ02"):
            raise RequestError(400, "请选择有效的坐标系。")
        values = (args.get("latitude"), args.get("longitude"))
        if values == (None, None):
            return None
        if any(value is None or not re.fullmatch(r"[+-]?\d{1,3}(?:\.\d{1,12})?", value, re.ASCII) for value in values):
            raise RequestError(400, "请提供有效的站点经纬度。")
        latitude, longitude = map(float, values)
        if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
            raise RequestError(400, "请提供有效的站点经纬度。")
        return latitude, longitude

    @staticmethod
    def solar_options(args):
        hours = args.get("hours", "24")
        if hours not in ("24", "72"):
            raise RequestError(400, "太阳辐射预报支持未来 24 或 72 小时。")
        options = {"hours": hours, "interval": "15"}
        tilt, azimuth = args.get("tilt"), args.get("azimuth")
        if tilt is None and azimuth is None:
            return options
        if tilt is None or azimuth is None or not re.fullmatch(r"[0-9]{1,2}", tilt) or not re.fullmatch(r"[0-9]{1,3}", azimuth) or \
                int(tilt) > 90 or int(azimuth) > 359:
            raise RequestError(400, "请同时填写整数倾角 0 至 90 和方位角 0 至 359。")
        return {**options, "extra": "poa", "tilt": str(int(tilt)), "azimuth": str(int(azimuth))}

    @staticmethod
    def authorize_site_data(query, account):
        if account:
            scope = account["siteScope"]
            if scope != "all" and CURRENT_SITE_ID not in scope:
                raise RequestError(403, "当前账号没有访问本站点数据的权限。", "site_scope_denied")
        params = parse_qs(query, keep_blank_values=True)
        if "siteId" in params and params["siteId"] != [CURRENT_SITE_ID]:
            raise RequestError(404, "该站点不属于当前采集服务。")

    def serve_account_management(self, path, query, actor):
        accounts = self.server.accounts
        if path == "/api/accounts/reset-password":
            result = accounts.reset_password(self.read_json(), actor)
        elif path == "/api/accounts":
            if self.command == "GET":
                result = accounts.accounts()
            else:
                result = accounts.save_account(self.read_json(), create=self.command == "POST", actor=actor)
        elif path == "/api/organization":
            result = accounts.organization()
        elif path in ("/api/departments", "/api/positions"):
            kind = "department" if path == "/api/departments" else "position"
            if self.command == "DELETE":
                result = accounts.delete_organization_item(kind, self.query_identifier(query, required=True), actor)
            else:
                save = accounts.save_department if kind == "department" else accounts.save_position
                result = save(self.read_json(), create=self.command == "POST", actor=actor)
        elif path == "/api/audit":
            result = accounts.audit_events(parse_qs(query, keep_blank_values=True))
        elif self.command == "GET":
            result = accounts.groups()
        elif self.command == "DELETE":
            result = accounts.delete_group(self.query_identifier(query, required=True), actor)
        else:
            result = accounts.save_group(self.read_json(), create=self.command == "POST", actor=actor)
        status = 201 if self.command == "POST" and path != "/api/accounts/reset-password" else 200
        self.send_json(result, status)

    def serve_notification_policy(self, path, account):
        service = self.server
        enterprise = path == ENTERPRISE_NOTIFICATIONS
        if not (service.enterprise_notifications if enterprise else service.station_project):
            raise RequestError(404, "当前项目未开放该接口。")
        if (self.path != path or "Transfer-Encoding" in self.headers
                or len(self.headers.get_all("Content-Length", [])) > 1):
            raise RequestError(400, "不接受查询参数或分块请求。")
        change = None
        if self.command == "PUT":
            self.require_same_origin(mandatory=True)
            if self.headers.get_content_type() != "application/json":
                raise RequestError(400, "通知配置必须是 JSON。")
            change = self.read_json()
        elif self.headers.get("Content-Length", "0") != "0":
            raise RequestError(400, "读取通知配置时不接受请求体。")
        preferences = service.notification_preferences
        if enterprise:
            targets, settings = None, None
            if change is not None:
                selection = change.get("targets")
                if (change.keys() != {"targets", "settings"} or not isinstance(selection, list)
                        or not 1 <= len(selection) <= 3):
                    raise PreferenceError("请选择需要下发的站点。")
                settings = station_settings(change["settings"])
                targets = {}
                for target in selection:
                    if (not isinstance(target, dict) or target.keys() != {"id", "revision"}
                            or not isinstance(target["id"], str) or target["id"] in targets):
                        raise PreferenceError("站点编号或版本无效，请勿重复提交。")
                    targets[target["id"]] = expected_revision(target["revision"])
            rows = service.enterprise_notifications(targets, settings)
            if change is not None:
                preferences.audit_batch(account, rows)
        else:
            name = service.project_inventory["name"]
            result = preferences.station(service.instance_id, name, account=account, change=change)
            rows = [dict(result, id=service.instance_id, name=name, profile=service.profile)]
        self.send_json({"sites": rows})

    def serve_notification_preferences(self, account):
        cookies = []
        if account:
            owner = account["id"]
        else:
            self.require_same_origin()
            token = self.cookie_token(DEMO_PREFERENCES_COOKIE, LEGACY_PREFERENCES_COOKIE)
            if not token:
                token = token_urlsafe(32)
                cookies.append(self.session_cookie(DEMO_PREFERENCES_COOKIE, token, DEMO_PREFERENCES_SECONDS))
                cookies += self.migrate_cookie(DEMO_PREFERENCES_COOKIE, LEGACY_PREFERENCES_COOKIE, None, DEMO_PREFERENCES_SECONDS)
            else:
                cookies += self.migrate_cookie(DEMO_PREFERENCES_COOKIE, LEGACY_PREFERENCES_COOKIE, token, DEMO_PREFERENCES_SECONDS)
            owner = "demo:" + sha256(token.encode("ascii")).hexdigest()
        preferences = self.server.notification_preferences
        station = self.server.station_project
        result = (preferences.get(owner, station=station) if self.command == "GET"
                  else preferences.save(owner, self.read_json(), station=station))
        self.send_json(result, cookies=cookies)

    @staticmethod
    def query_identifier(query, *, required=False):
        values = parse_qs(query, keep_blank_values=True).get("id")
        if values is None and not required:
            return None
        if not values or len(values) != 1 or not values[0]:
            raise RequestError(400, "请输入一个有效的记录编号。")
        return values[0]

    def serve_field(self, path, query, account):
        if account is None and (not health.local_request(self) or self.server.telemetry.ingest):
            raise RequestError(403, "请登录本站账号。")
        body = self.read_json() if self.command == "POST" else None
        store = self.server.operations
        if path == field_records.HANDOVERS:
            if query:
                raise RequestError(400, "交接班不接受查询参数。")
            candidates = []
            if body is not None and "id" not in body and account:
                candidates = [u for u in self.server.accounts.accounts()["accounts"]
                              if u["enabled"] and {"workorders.view", "workorders.manage"}.issubset(u["permissions"])
                              and (u["siteScope"] == "all" or CURRENT_SITE_ID in u["siteScope"])]
            result, status = field_records.handovers(store, account, body, candidates)
        else:
            params = parse_qs(query, keep_blank_values=True)
            if (body is not None and query) or any(k not in ("id", "photo") or len(v) != 1 for k, v in params.items()):
                raise RequestError(400, "照片参数无效。")
            code = self.query_identifier(query, required=True) if body is None else body.get("id")
            result, status = field_records.photos(store, path, account["username"] if account else OPERATOR,
                                                 code, body, params.get("photo", [None])[0])
        self.send_json(result, status)

    def serve_operations(self, operations, path, query, account):
        if path == device_care.PATH:
            self.serve_care(query, account)
            return
        if path == workorder_costs.PATH:
            if account is None and (not health.local_request(self) or self.server.telemetry.ingest):
                raise RequestError(403, "请登录本站账号。")
            enabled = not self.server.project_inventory or self.server.project_readable("/api/spare-parts", "GET")
            costs = self.server.work_costs
            if self.command == "GET":
                if set(parse_qs(query, keep_blank_values=True)) != {"id"}:
                    raise RequestError(400, "请提供一个工单编号。")
                self.send_json(costs.get(self.query_identifier(query, required=True), account, enabled))
            else:
                if query:
                    raise RequestError(400, "费用登记不接受查询参数。")
                self.send_json(costs.post(self.read_json(), account, enabled))
            return
        if self.command == "GET":
            order_id = self.query_identifier(query)
            self.send_json(operations.order(order_id) if order_id else operations.orders())
            return

        actor = account["username"] if account is not None else OPERATOR
        body = self.read_json()
        now = time.time_ns() // 1_000_000
        if path == "/api/workorders":
            if (body.get("inspectionRecordId") is not None and account is not None
                    and "inspections.view" not in account["permissions"]):
                raise RequestError(403, "从巡检记录创建工单需要巡检查看权限。")
            if not self.server.receiver and (self.server.telemetry.ingest or isinstance(self.server.telemetry, UnboundStation)) and body.get("alarmId") is not None:
                raise RequestError(409, "设备上报模式不能关联工况告警。")
            order, created = operations.create_order(body, now, actor=actor)
            self.send_json(order, 201 if created else 200)
        elif path.startswith("/api/alarms/"):
            kind = "acknowledge" if path.endswith("/acknowledge") else "note"
            self.send_json(operations.record_alarm(kind, body, now, actor=actor,
                                                   include_derived=self.can_read_derived(account)))
        else:
            kind = path.rsplit("/", 1)[-1]
            self.send_json(operations.update_order(kind, body, now, actor=actor))

    def serve_care(self, query, account):
        if account is None and (not health.local_request(self) or self.server.telemetry.ingest):
            raise RequestError(403, "请登录本站账号。")
        manage = not account or bool(account["administrator"] and not account.get("sso"))
        try:
            params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=2)
        except ValueError:
            raise RequestError(400, "维保查询参数无效。") from None
        if set(params) - {"device", "file"} or len(params.get("device", [])) != 1:
            raise RequestError(400, "请选择一个设备。")
        device = params["device"][0]
        if not any(p.startswith(device + ".") for p in self.server.store.point_ids):
            raise RequestError(404, "本站未找到该设备。")
        file = params.get("file", [None])[0]
        care = self.server.device_care
        if self.command == "GET":
            if file is not None and not re.fullmatch(r"[1-9][0-9]{0,3}", file):
                raise RequestError(400, "附件编号无效。")
            self.send_json(care.read(device, manage, int(file) if file else None))
            return
        if not manage:
            raise RequestError(403, "请使用本站管理员账号登记维保。")
        if file is not None or self.headers.get_content_type() != "application/json":
            raise RequestError(400, "请提交维保登记表单。")
        self.send_json(care.save(device, self.read_json(), account["username"] if account else OPERATOR))

    def serve_inspections(self, path, query, account):
        inspections = self.server.inspections
        if self.command == "GET":
            record_id = self.query_identifier(query)
            self.send_json(inspections.records(record_id) if path == "/api/inspection-records" else inspections.plans(record_id))
            return
        body = self.read_json()
        if path == "/api/inspections":
            plan, created = inspections.save(body)
            self.send_json(plan, 201 if created else 200)
        elif path == "/api/inspections/status":
            self.send_json(inspections.change_status(body))
        else:
            actor = account["username"] if account is not None else OPERATOR
            self.send_json(inspections.execute(body, time.time_ns() // 1_000_000, actor=actor), 201)

    def redirect_station_account(self, query):
        # Old bookmarks used /accounts.html?return=/%23/display. The new SPA
        # prompts for login on the destination itself. Never echo a URL here.
        values = parse_qs(query, keep_blank_values=True).get("return", [])
        page = "accounts"
        if len(values) == 1:
            match = re.fullmatch(r"/?#/([a-z][a-z0-9-]{0,47})", values[0])
            if match and ("screen" if match[1] == "display" else match[1]) in self.server.project_release["modules"]:
                page = match[1]
        self.send_response(302)
        self.send_header("Location", "/#/" + page)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def serve_clip(self, file_path):
        size = file_path.stat().st_size
        first, last = 0, size - 1
        ranges = self.headers.get_all("Range", [])
        if ranges:
            match = re.fullmatch(r"bytes=([0-9]{0,15})-([0-9]{0,15})", ranges[0]) if len(ranges) == 1 else None
            if match and (match[1] or match[2]):
                first = int(match[1]) if match[1] else max(0, size - int(match[2]))
                if match[1] and match[2]:
                    last = min(last, int(match[2]))
            else:
                first = size
            if first > last:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        with file_path.open("rb") as file:
            self.send_response(206 if ranges else 200)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(last - first + 1))
            if ranges:
                self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command == "GET":
                file.seek(first)
                left = last - first + 1
                while left:
                    block = file.read(min(64 * 1024, left))
                    if not block:
                        break
                    self.wfile.write(block)
                    left -= len(block)

    def serve_static(self, path):
        dist = self.server.dist
        try:
            file_path = health.public_file(dist, "index.html" if path == "/" else path)
        except (OSError, ValueError, RuntimeError):
            if path == "/" and not dist.is_dir():
                raise RequestError(503, "找不到前端构建产物，请先生成 dist 目录。")
            # An open tab may still import Vite chunks by their previous content hash.
            # Never fall back for HTML, API responses, configuration or unhashed paths.
            previous = getattr(self.server, "previous_assets", None)
            if (not previous or time.time() >= previous[1]
                    or not re.fullmatch(r"/assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:js|css)", path)):
                raise RequestError(404, "页面不存在。")
            try:
                file_path = health.public_file(previous[0], path)
            except (OSError, ValueError, RuntimeError):
                raise RequestError(404, "页面不存在。") from None
        if file_path.suffix == ".mp4":
            return self.serve_clip(file_path)
        content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        if file_path.suffix in {".js", ".mjs"}:
            content_type = "text/javascript"
        if content_type.startswith("text/"):
            content_type += "; charset=utf-8"
        with file_path.open("rb") as file:
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(file_path.stat().st_size))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command == "GET":
                shutil.copyfileobj(file, self.wfile)


class HuinengServer(health.LocalServer):
    # Older packages do not understand this flag. The launcher opts in only for
    # compatible runtimes. Directly constructed legacy fixtures still work.
    supports_gateway_only = True

    def __init__(self, port, db_path, *, seed_path=ROOT / "seed.json", dist=ROOT / "dist", instance_id="customer",
                 control=None, gateway=None, gateway_only=False):
        self.instance_id = health.validate_instance_id(instance_id)
        self.watch = station_watch.StationWatch(self)
        self.api_usage = ApiUsage({**API_METHODS, station_watch.WATCH_PUSH: ("POST",),
                                   PUSH_PATH: ("POST",), BACKFILL_PATH: ("POST",), PROBE_PATH: ("POST",),
                                   STATION_SUMMARY: ("POST",), RECEIPTS_PATH: ("POST",),
                                   STATION_POLICY: ("POST",)})
        self.project_directory = None
        self.enterprise_operations = None
        self.summary_key = None
        self.enterprise_notifications = None
        self.notification_key = None
        self.summary_lock = Lock()
        self.summary_cache = (None, None)
        self.multi_gateway = gateway is not None and "channels" in gateway
        client = GatewayClient(instance_id, gateway) if gateway is not None else None
        if self.multi_gateway and not gateway.get("push"):
            raise ValueError("多网关站必须启用推送。")
        self.device_names = GATEWAY_DEVICE_NAMES
        # The standalone demo retains its original equipment and local driver.
        # Additional readings are supplied exclusively by the external gateway.
        self.point_ids = GATEWAY_POINT_IDS if client else POINT_IDS
        devices = GATEWAY_DEVICE_NAMES if client else DEVICE_NAMES
        if gateway and type(gateway.get("push", False)) is not bool:
            raise ValueError("网关推送标志无效。")
        self.receiver = None
        self.station_dispatch = None
        self.operation_receipts = None
        self.cookie_prefix = "" if instance_id == "customer" else f"hn.{instance_id}."
        self.started = time.monotonic()
        self.dist = Path(dist).resolve()
        db_path = Path(db_path).resolve()
        if any(db_path.is_relative_to(path) for path in (self.dist, ROOT / "dist", ROOT / "provider" / "site")):
            raise ValueError("SQLite 文件不能放在公开的前端目录中。")
        binding = db_path.parent / ".huineng-instance.json"
        if binding.exists():
            owner = json.loads(binding.read_text(encoding="utf-8"))
            if not isinstance(owner, dict) or owner.get("instanceId") != instance_id:
                raise ValueError("数据目录已绑定其他客户实例。")
        super().__init__((HOST, port), Handler, bind_and_activate=False)
        try:
            self.server_bind()
            self.store = DocumentStore(db_path, seed_path, point_ids=self.point_ids)
            self.map_configuration = self.store.path.parent / "amap.local.json"
            self.site_forecasts = SiteForecasts(self.store.path.parent / "qweather.local.json")
            self.accounts = CustomerAccounts(self.store)
            self.mobile_access = mobile_access.MobileAccess(self.store, self.accounts)
            self.identity = CustomerIdentity(self.store, instance_id, control)
            self.assets = AssetStore(self.store, devices)
            self.metering = metering.MeteringStore(self.store)
            self.analysis_records = analysis_records.AnalysisRecords(self.store)
            self.spares = SpareStore(self.store)
            self.notification_preferences = NotificationPreferences(self.store)
            self.operation_security = OperationSecurity(self)
            if gateway and gateway.get("push"):
                if self.multi_gateway:
                    self.receiver = MultiGatewayReceiver(self.store, instance_id, gateway)
                    self.point_ids = self.receiver.point_ids
                    self.store.point_ids = frozenset(self.point_ids)
                    self.device_names = devices = {b["deviceId"]: b["name"] for b in self.receiver.bindings}
                    self.assets.set_devices(devices)
                else:
                    self.receiver = GatewayReceiver(self.store, client, gateway.get("intervalMs", 2000))
                self.monitoring = self.receiver.monitoring
                with self.store.write() as db:
                    calculated_points.ensure_schema(db)
                self.history_reader = history_reader.Reader(self.store.path, instance_id)
                stores = self.monitoring.stores.values() if self.multi_gateway else (self.monitoring,)
                for stream in stores:
                    stream.history_reader = self.history_reader
                self.station_control = None
                if not self.multi_gateway:
                    self.station_dispatch = StationDispatch(self.store, self.monitoring, identity=self.identity)
                    if not self.receiver.ingest:
                        self.station_control = StationControl(self)
                        self.operation_receipts = OperationReceipts.configured(client)
                self.telemetry = self.receiver
            elif gateway_only and client is None:
                with self.store.write() as db:
                    ensure_alarm_schema(db)
                self.telemetry = UnboundStation()
                self.monitoring = None
            else:
                self.monitoring = MonitoringStore(self.store, now_ms(), sampled_values, DEVICE_NAMES)
                self.simulator = Simulator(self.monitoring, client)
                self.telemetry = self.simulator
            self.inspections = InspectionStore(self.store, devices.values())
            self.operations = OperationsStore(self.store, devices.values(),
                                              alarm_source=self.monitoring if self.receiver else None)
            self.field_changes = field_records.Changes(self.operations)
            self.work_costs = workorder_costs.WorkCosts(self.operations, self.spares)
            self.device_care = device_care.DeviceCare(self.operations)
            self.reports = DailyReports(self)
            self.project_runtime = ProjectRuntime(self)
            self.site_forecasts.observer = self.project_runtime.note_link
            self.server_activate()
            self.identity.start()
            if self.receiver:
                self.receiver.start()
        except BaseException:
            self.server_close()
            raise

    def serve_forever(self, poll_interval=0.5):
        # The launcher installs the verified release and point scope after
        # construction. Only now may the scheduler resume a persisted plan.
        if self.report_available() and not self.reports.worker:
            self.reports.start()
        if self.receiver and not self.multi_gateway:
            self.receiver.station_dispatch = self.station_dispatch if self.rules_available() else None
            self.receiver.station_control = self.station_control if self.demo_tool_available(STATION_CONTROL) else None
        self.project_runtime.start()
        super().serve_forever(poll_interval)

    def server_close(self):
        if hasattr(self, "project_runtime"):
            self.project_runtime.close()
        if hasattr(self, "reports"):
            self.reports.close()
        if self.receiver:
            self.receiver.close()
        if hasattr(self, "identity"):
            self.identity.close()
        super().server_close()

    def report_available(self):
        return (not self.legacy_inventory and self.monitoring is not None and (self.receiver is not None or not self.telemetry.ingest)
                and (self.project_release is None
                     or {"reports", "history"}.issubset(self.project_release.get("modules", ()))))

    def report_points(self):
        catalog = self.point_ids if self.receiver else POINT_IDS
        return {p: self.device_names[p.partition(".")[0]] + " 有功功率" for p in catalog
                if p.endswith(".p") and self.includes_point(p)}

    def report_authorized(self, demo):
        if not self.report_available():
            return False
        policy, _ = self.identity.resolve(None)
        if policy and (not policy.active or "analysis" not in policy.modules):
            return False
        if demo:
            return ((self.project_release or {}).get("mode", "demo") == "demo" and not self.telemetry.ingest
                    and not self.accounts.has_administrator() and not (policy and policy.restricted))
        return self.accounts.has_administrator()

    def station_state(self, db):
        if self.receiver:
            return self.monitoring.latest_frame(db)
        return None if self.telemetry.ingest or self.monitoring is None else self.monitoring.latest(db)

    @property
    def project_release(self):
        return getattr(self, "_project_release", None)

    @project_release.setter
    def project_release(self, release):
        # The launcher supplies the verified manifest after construction and
        # before serve_forever. Keep the wire catalog intact for frame validation.
        self._project_release = release
        if self.station_dispatch:
            self.station_dispatch.site_name = (release or {}).get("name") or self.instance_id
        if self.multi_gateway:
            expected_mode = "customer" if self.receiver.ingest else "demo"
            if self.profile != self.receiver.profile or release.get("mode", "demo") != expected_mode:
                raise ValueError("多网关站与发布包不匹配。")
            spec = self.project_inventory
            validate_inventory(spec, self.profile)
            resolved = instance_bindings(spec, list(self.receiver.channels))
            expected = {b["deviceId"]: b for items in resolved.values() for b in items}
            if expected != {b["deviceId"]: b for b in self.receiver.bindings}:
                raise ValueError("网关分配与发布包中的设备绑定不符。")
        elif self.receiver:
            self.monitoring.station_rules_enabled = self.rules_available()
            # Legacy inventories restrict what can be shown even when they keep
            # the full wire catalog for their existing storage path.
            self.monitoring.review_scope = frozenset(p for p in self.point_ids if self.includes_point(p))
            self.monitoring.demo_incomer = bool(
                release and release.get("mode", "demo") == "demo" and
                (self.profile == "distribution" or release.get("projectId") == "enterprise-demo"))
        if not self.station_project:
            return
        spec = self.project_inventory
        if not spec:
            raise ValueError("站点发布包缺少设备和测点范围。")
        renewable = RENEWABLE_DEVICES.get(self.profile)
        if renewable:
            if not self.multi_gateway and (spec["devices"] != [renewable] or "bindings" in spec):
                raise ValueError("站点发布包与能源设备类型不符。")
            if not self.receiver:
                raise ValueError("光伏和储能站需要独立的推送网关。")
        elif not self.multi_gateway and "bindings" in spec:
            raise ValueError("配电设备已绑定网关，不能使用未分配通道的采集服务。")
        elif not spec["devices"] or not set(spec["devices"]).issubset(DEVICE_NAMES):
            raise ValueError("配电站发布包包含无效的设备范围。")
        devices = {code: self.device_names[code] for code in spec["devices"]}
        self.store.point_ids = frozenset(p for p in self.point_ids if self.includes_point(p))
        if self.multi_gateway:
            self.monitoring.set_scope(self.store.point_ids)
        elif self.receiver:
            self.monitoring.point_scope = self.store.point_ids
            self.monitoring.energy_points = {key: p for key, p in ENERGY_POINTS.items() if p in self.store.point_ids}
        self.assets.set_devices(devices)
        self.inspections.devices = self.operations.devices = tuple(devices.values())
        self.operations.station_name = spec["name"]

    @property
    def demo_release(self):
        # Workspaces and releases predating the mode field are local demos.
        return (self.project_release or {}).get("mode", "demo") == "demo"

    @property
    def project_inventory(self):
        return (self.project_release or {}).get("inventory")

    @property
    def profile(self):
        return self.project_release.get("profile") if isinstance(self.project_release, dict) else None

    @property
    def station_project(self):
        return self.profile == "distribution" or self.profile in RENEWABLE_DEVICES

    @property
    def legacy_inventory(self):
        return bool(self.project_inventory) and not self.station_project

    def includes_point(self, point):
        spec = self.project_inventory
        return not spec or (point.partition(".")[0] in spec["devices"] and point not in spec["excludePoints"])

    def visible_points(self, points):
        return [p for p in points if self.includes_point(p["id"])] if self.project_inventory else points

    def visible_snapshot(self, snapshot):
        if release := self.project_release:
            # Use only the loaded project's public identity. Never expose
            # connection details, tenant bindings or the raw deployment spec.
            inventory = self.project_inventory or {}
            snapshot = dict(snapshot, site=dict(id=inventory.get("siteId"), name=inventory.get("name"),
                                                instanceId=self.instance_id, projectId=release.get("projectId"),
                                                release=release.get("release")))
            if self.multi_gateway:
                snapshot["site"]["bindings"] = self.receiver.bindings
        if self.project_inventory:
            snapshot = dict(snapshot, points=self.visible_points(snapshot["points"]))
            if self.profile in RENEWABLE_DEVICES:
                if energy := snapshot.get("energy"):
                    snapshot["energy"] = {key: energy[key] for key in ("timestamp", *self.monitoring.energy_points)
                                          if key in energy}
            else:
                snapshot.pop("energy", None)
        return snapshot

    def edge_collection(self, action, *, local, gateway_id=None):
        if not self.multi_gateway:
            return self._channel_status(self.receiver, action, local)
        channels = self.receiver.channels
        if action != "status" and (not isinstance(gateway_id, str) or gateway_id not in channels):
            raise RequestError(400, "请选择本站已绑定的网关。")
        rows = [dict(self._channel_status(channel, action if key == gateway_id else "status", local),
                     devices=list(channel.devices)) for key, channel in channels.items()]
        selected = next((row for row in rows if row["gatewayId"] == gateway_id), rows[0])
        return dict(selected, channels=rows)

    def _channel_status(self, receiver, action, local):
        gateway = receiver.gateway if receiver else None
        simulation = bool(gateway and not receiver.ingest)
        allowed = simulation and local and (self.project_release or {}).get("mode", "demo") == "demo"
        if action != "status" and not allowed:
            raise RequestError(403, "暂停上报仅向本机网关模型开放。")
        queue = None
        if simulation:
            try:
                queue = gateway.edge_link(action)
            except GatewayUnavailable:
                if action != "status":
                    raise RequestError(503, "未收到现场端确认，请刷新连接状态。") from None
        elif receiver:
            with receiver.status_lock:
                queue = receiver.field_status
        # Report the last committed sample even when the independent gateway is down.
        stats = dict(frames=0, firstSampleAt=None, lastSampleAt=None, lastReceivedAt=None, ranges=[])
        latest = None
        if receiver:
            with closing(sqlite3.connect(receiver.path.as_uri() + "?mode=ro", uri=True, timeout=.25)) as db:
                db.execute("BEGIN")
                latest = receiver.monitoring.latest_frame(db)
                stats = receiver.monitoring.backfill_stats(db)
        at = now_ms()
        connected = bool(latest and 0 <= at - latest["sentAt"] < STALE_MS and not (queue and queue["paused"]))
        return dict(gatewayId=gateway.gateway_id if gateway else "", mode=gateway.mode if gateway else "unbound",
                    canSimulate=bool(allowed and queue), intervalMs=receiver.interval_ms if receiver else 0,
                    serverTime=at, connected=connected, outbox=queue, backfill=stats)

    def demo_tool_available(self, path):
        if self.multi_gateway:
            return False
        modules = (self.project_release or {}).get("modules")
        if modules is not None and "devices" not in modules:
            return False
        return control_available(self) if path == STATION_CONTROL else model_available(self)

    def receipts_available(self):
        # Enterprise channel keys and the project point scope are installed
        # by the launcher after construction.
        return bool(self.operation_receipts and self.demo_tool_available(STATION_CONTROL)
                    and self.operation_receipts.key not in (self.summary_key, self.notification_key))

    def calculations_available(self):
        modules = (self.project_release or {}).get("modules")
        return bool(self.receiver and not self.legacy_inventory and (modules is None or "points" in modules))

    def rules_available(self):
        modules = (self.project_release or {}).get("modules")
        return bool(self.receiver and not self.multi_gateway and not self.legacy_inventory and
                    (modules is None or {"automation", "alarms"}.issubset(modules)))

    def feeder_template(self):
        release = self.project_release or {}
        return (release.get("mode", "demo") == "demo" and not self.telemetry.ingest
                and release.get("projectId", "enterprise-demo") in ("enterprise-demo", "power-room"))

    def has_feeders(self):
        allowed = self.store.point_ids
        return any(voltage in allowed or f"{device}.s" in allowed
                   for device, (_, voltage) in feeder_review.CIRCUITS.items())

    def capture_enabled(self):
        modules = (self.project_release or {}).get("modules")
        return not self.legacy_inventory and (modules is None or {"history", "alarms"}.issubset(modules))

    def api_catalog(self):
        routes = {}
        for path, methods in API_METHODS.items():
            if path == calculated_points.PATH and not self.calculations_available():
                continue
            if (path in analysis_records.ROUTES and self.project_release
                    and STATION_MODULES[path] not in self.project_release.get("modules", ())):
                continue
            if path in metering.ROUTES and self.project_release and "metering" not in self.project_release.get("modules", ()):
                continue
            if path in station_watch.ROUTES and not self.watch.enabled(path):
                continue
            if path in (SECURITY, HISTORY_STATISTICS, HISTORY_QUALITY, POINT_SIGNAL) and not self.receiver:
                continue
            if path in FEEDER_ROUTES and not self.has_feeders():
                continue
            if path in ALARM_ANALYSIS and not (self.receiver and self.capture_enabled()):
                continue
            if path in DEMO_TOOLS and not self.demo_tool_available(path):
                continue
            if path == STATION_RULES and not self.rules_available():
                continue
            if path == REPORT_ARCHIVE and not self.report_available():
                continue
            if path == ENTERPRISE_NOTIFICATIONS and not self.enterprise_notifications:
                continue
            if path == STATION_NOTIFICATIONS and not self.station_project:
                continue
            routes[path] = tuple(method for method in methods if not self.project_inventory or
                                 self.project_readable(path, method))
        for path, enabled in ((PUSH_PATH, self.receiver), (RECEIPTS_PATH, self.receipts_available()),
                              (STATION_SUMMARY, self.summary_key),
                              (STATION_POLICY, self.notification_key)):
            if enabled:
                routes[path] = ("POST",)
        if self.receiver:
            routes[PROBE_PATH] = ("POST",)
            routes[BACKFILL_PATH] = ("POST",)
            if self.telemetry.ingest:
                if self.watch.accepts_field:
                    routes[station_watch.WATCH_PUSH] = ("POST",)
                routes["/api/ingest"] = ("POST",)
            else:
                if not self.multi_gateway or self.profile == "distribution" and "in1.p" in self.store.point_ids:
                    routes[DEMO_HISTORY_PATH] = ("POST",)
                if any(self.watch.enabled(path) for path in station_watch.ROUTES):
                    routes["/internal/watch-source"] = ("POST",)
                routes["/internal/edge-link"] = ("POST",)
                if self.demo_tool_available(STATION_CONTROL):
                    routes[SIMULATOR_CONTROL_PATH] = ("POST",)
                if self.demo_tool_available(POINT_TABLE):
                    routes[SIMULATOR_TABLE_PATH] = ("POST",)
        info = project_info(self)
        points = sorted(point for point in self.point_ids if self.includes_point(point)
                        and (self.receiver or point in POINT_IDS))
        return catalog("project", info["name"], info["version"], routes, points, usage=self.api_usage)

    def project_readable(self, path, method):
        if path == calculated_points.PATH:
            return self.calculations_available()
        if path in FEEDER_ROUTES and not self.has_feeders():
            return False
        if path in ALARM_ANALYSIS:
            return self.capture_enabled() and method == "GET"
        if path in station_watch.ROUTES:
            return self.watch.enabled(path)
        if path == SECURITY:
            return bool(self.receiver)
        if path in DEMO_TOOLS:
            return self.demo_tool_available(path)
        if path == STATION_RULES:
            return self.rules_available()
        if path in PROJECT_DIAGNOSTICS or path == mobile_access.PATH:
            return self.station_project
        modules = self.project_release["modules"]
        if path in ("/api/health", "/api/service-health", "/api/service-inventory", MANIFEST, "/api/telemetry"):
            return True
        if self.station_project:
            if path == STATION_NOTIFICATIONS:
                return "alarms" in modules
            if (path.startswith("/api/session") or path.startswith(AMAP_PREFIX + "/") or
                    path in (AMAP_PREFIX, "/api/map-config", "/api/site-weather", "/api/notifications/preferences")):
                return True
            if self.profile in RENEWABLE_DEVICES:
                if path == "/api/energy-history":
                    return "history" in modules and not self.multi_gateway
                if path == "/api/site-solar":
                    return self.profile == "solar" and "solar-monitoring" in modules
                if path in EDITOR_ROUTES or path in ("/api/live", "/api/example"):
                    return False
            if path == "/api/field-events":
                return any(key in modules for key in ("workorders", "alarms", "inspections"))
            return STATION_MODULES.get(path) in modules
        # Older inventory projects expose only the account service and read-only monitoring.
        if path in ("/api/session", "/api/session/setup", "/api/session/login", "/api/session/logout",
                    "/api/session/password", "/api/session/devices", "/api/accounts", "/api/accounts/reset-password"):
            return True
        if path == "/api/permission-groups" and method == "GET":
            return True
        if path == "/api/alarms":
            return "alarms" in modules
        return path in ("/api/history", HISTORY_STATISTICS, HISTORY_QUALITY, POINT_SIGNAL) and "history" in modules

    def management_manifest(self):
        # Only the running process knows which release was loaded. Never look up
        # a mutable deployment plan, open the business DB or serialize the raw record.
        release = getattr(self, "project_release", None)
        result = dict(role="customer", instanceId=self.instance_id, managementApi="v1",
                      capabilities=["service-health", "service-inventory"],
                      mode="workspace" if release is None else "release")
        if release is None:
            return result | dict.fromkeys(RELEASE_FIELDS)
        if not isinstance(release, dict) or release.get("managementApi") != "v1":
            raise RequestError(503, "运行版本信息无效。")
        for key, pattern in RELEASE_FIELDS.items():
            value = release.get(key)
            if not isinstance(value, str) or not re.fullmatch(pattern, value):
                raise RequestError(503, "运行版本信息无效。")
            result[key] = value
        if "modules" in release:
            modules = release["modules"]
            routes = {}
            if "devices" in modules:
                routes["device"] = "devices" if self.legacy_inventory else "device"
            if self.legacy_inventory and "history" in modules:
                routes["point"] = "history"
            elif "points" in modules:
                routes["point"] = "points"
            if "display" in modules or "screen" in modules:
                routes["display"] = "display"
            result["routes"] = routes
        return result

    def station_request(self, path, request):
        """A separate credential for each operation family and each demo tenant."""
        release = self.project_release
        at = request.get("timestamp")
        if (type(at) is not int or not 0 <= now_ms() - at < 5000
                or not self.receiver or not self.station_project
                or request.get("instance") != self.instance_id or request.get("project") != release["projectId"]
                or request.get("profile") != self.profile or request.get("gateway") != self.receiver.gateway.gateway_id):
            raise RequestError(400, "项目或采集通道不匹配。")
        if (self.telemetry.ingest or release.get("mode", "demo") != "demo" or "alarms" not in release["modules"]
                or self.identity.restricted()):
            return {"status": "protected"}
        if path == STATION_POLICY:
            if request.get("action") not in ("read", "save") or (
                    request["action"] == "save" and not isinstance(request.get("change"), dict)):
                raise RequestError(400, "通知操作无效。")
            return self.notification_preferences.station(
                self.instance_id, self.project_inventory["name"], remote=True, deadline=at + 1500,
                change=request["change"] if request["action"] == "save" else None)
        point = {"distribution": "in1.p", "solar": "pv1.p", "storage": "ess1.p"}[self.profile]
        aggregate = self.multi_gateway and self.profile in RENEWABLE_DEVICES
        power_points = [device + ".p" for device in self.device_names] if aggregate else [point]
        if "history" not in release["modules"] or any(not self.includes_point(p) for p in power_points):
            return {"status": "protected"}
        with self.monitoring.read() as db:
            db.execute("BEGIN")
            if self.accounts.configured(db):
                return {"status": "protected"}
            frame = self.monitoring.latest_frame(db)
            snapshot = self.receiver.read_at(now_ms(), frame)
            points = self.visible_points(snapshot["points"])
            values = {p["id"]: p["value"] for p in points if finite_number(p["value"])}
            alarms = self.monitoring.active_alarms(db, self.project_inventory["name"])
        # Cache the expensive history scan only. Access, live values and alarm
        # state are always checked again, including just after a local setup.
        with self.summary_lock:
            bucket = at // 10_000
            if self.summary_cache[0] != bucket:
                self.summary_cache = (bucket, self.monitoring.station_totals(point, at))
            totals = self.summary_cache[1]
        power = sum(values[p] for p in power_points) if all(p in values for p in power_points) else None
        updated_at = snapshot["timestamp"]
        if self.multi_gateway and self.profile == "distribution":
            updated_at = next((p["time"] for p in points if p["id"] == point), None)
        return dict(status="online", source="simulation", release=release["release"],
                    updatedAt=updated_at or None, powerKw=power,
                    soc=values.get("ess1.soc") if not self.multi_gateway else None,
                    totalDevices=len(self.project_inventory["devices"]),
                    onlineDevices=len({p.partition(".")[0] for p in values}), alarms=alarms, **totals)

    def service_inventory(self):
        # Check the account boundary before reading even the station state.
        # This endpoint never uses a browser session to unlock customer data.
        managed = self.identity.restricted()
        try:
            with closing(sqlite3.connect(self.store.path.as_uri() + "?mode=ro", uri=True, timeout=0.5)) as db:
                db.execute("BEGIN")
                restricted = not self.demo_release or self.telemetry.ingest or managed or self.accounts.configured(db)
                state = None if restricted else self.station_state(db)
            now = time.time_ns() // 1_000_000
            sites = []
            if not restricted and (not self.receiver or state is not None):
                if self.monitoring is not None and not self.receiver and (not state or type(state[0]) is not int or state[0] <= 0
                        or state[1] not in ALL_SCENARIOS):
                    raise ValueError
                sites = demo_inventory(self.telemetry.read_at(now, state)["points"], self.point_ids)
                if spec := self.project_inventory:
                    devices = {item["id"]: item for item in sites[0]["devices"]}
                    if self.multi_gateway:
                        for binding in self.receiver.bindings:
                            devices[binding["deviceId"]].update(name=binding["name"], gatewayId=binding["gatewayId"])
                    selected = []
                    for code in spec["devices"]:
                        if code in devices:
                            item = devices[code]
                            points = self.visible_points(item["points"])
                            if points:
                                selected.append(dict(item, points=points, online=any(p["quality"] == "good" for p in points)))
                    sites = [dict(id=spec["siteId"], name=spec["name"], devices=selected)]
            result = {
                "role": "customer", "instanceId": self.instance_id, "port": self.server_port,
                "generatedAt": health.utc(now / 1000), "access": "restricted" if restricted else "demo",
                "sites": sites,
            }
            if len(encode_json(result).encode("utf-8")) > 256 * 1024:
                raise ValueError
            return result
        except (GatewayUnavailable, sqlite3.Error, OSError, ValueError, TypeError, OverflowError, KeyError):
            raise RequestError(503, "采集目录暂时不可用。") from None

    def service_health(self):
        # One read-only snapshot for the account boundary and station data.
        # The usual SQLite connect() would silently recreate a missing database.
        components = [health.frontend(self.dist)]
        summary = None
        managed = self.identity.restricted()
        try:
            with closing(sqlite3.connect(self.store.path.as_uri() + "?mode=ro", uri=True, timeout=0.5)) as db:
                db.execute("BEGIN")
                configured = managed or self.accounts.configured(db)
                mobile = self.mobile_access.health(db)
                try:
                    state = self.station_state(db)
                    invalid_state = False
                except (ValueError, IndexError, TypeError, RecursionError):
                    invalid_state = True
                document = db.execute("SELECT doc FROM published ORDER BY version DESC LIMIT 1").fetchone()
        except sqlite3.Error:
            components.extend([
                health.component("api", "degraded", "业务接口依赖不可用"),
                health.component("database", "down", "SQLite 业务库不可读"),
                health.component("collector", "unknown", "无法读取采集状态"),
            ])
            return health.report("customer", self, components)

        components.append(health.component("database", "healthy", "SQLite 业务库可读"))
        try:
            if not document or not isinstance(json.loads(document[0]), dict):
                raise ValueError
            components.append(health.component("api", "healthy", "业务接口及发布数据可读"))
        except (ValueError, TypeError, RecursionError):
            components.append(health.component("api", "degraded", "发布数据不可用"))

        if isinstance(self.telemetry, UnboundStation):
            # A project with no configured collector still serves its API, UI
            # and device catalogue. Never report a healthy or failed gateway.
            return health.report("customer", self, components) | {"mobile": mobile}
        try:
            if invalid_state:
                raise ValueError
            if not self.receiver and not self.telemetry.ingest and (not state or state[1] not in ALL_SCENARIOS):
                raise ValueError
            now = now_ms()
            snapshot = self.telemetry.read_at(now, state)
            points = self.visible_points(snapshot["points"])
            if self.receiver:
                last, offline = push_observation(self.receiver, state, points)
                if state and state["sentAt"] > now:
                    raise ValueError
            devices = {p["id"].partition(".")[0] for p in points}
            online = {p["id"].partition(".")[0] for p in points if finite_number(p["value"])}
            if self.demo_release and not configured and not self.telemetry.ingest:
                if not self.receiver:
                    last = max((p["time"] for p in points), default=None)
                sampled_at = health.utc(last / 1000) if last else None
                summary = {"sites": 1, "devices": len(devices), "onlineDevices": len(online),
                           "lastSampleAt": sampled_at, "simulated": True}
            if self.receiver and not snapshot["delivery"]["connected"]:
                message = "网关推送已超时" if state else "等待网关首次推送"
                components.append(health.component("collector", "down", message))
            elif self.telemetry.ingest:
                if not online:
                    components.append(health.component("collector", "down", "暂无有效设备上报"))
                elif any(p["quality"] == "stale" for p in points):
                    components.append(health.component("collector", "degraded", "部分测点未上报或已过期"))
                else:
                    components.append(health.component("collector", "healthy", "设备上报正常"))
            elif self.receiver:
                if offline:
                    components.append(health.component("collector", "down", "网关生成 · 设备离线场景，已签收空帧，本批无测点读数"))
                elif not online:
                    components.append(health.component("collector", "down", "网关生成 · 已收到推送，本站无有效测点"))
                elif any(p["quality"] == "stale" for p in points):
                    components.append(health.component("collector", "degraded", "等待网关推送完整测点目录"))
                else:
                    components.append(health.component("collector", "healthy", "网关持续推送，已收到有效测点"))
            elif online == devices:
                components.append(health.component("collector", "healthy", "网关测点可按需采样"))
            else:
                components.append(health.component("collector", "down", "现场采集通信中断"))
        except GatewayUnavailable:
            components.append(health.component("collector", "down", "采集网关未连接或响应无效"))
        except (OSError, ValueError, TypeError, OverflowError, KeyError, AttributeError, IndexError):
            components.append(health.component("collector", "down", "采集状态不可用"))
        return health.report("customer", self, components, summary) | {"mobile": mobile}


def existing_service(url, instance_id="customer"):
    try:
        with urlopen(url + "api/health", timeout=2) as response:
            return (
                response.headers.get("X-Huineng-Service") == SERVICE_NAME
                and response.headers.get("X-Huineng-Instance", "customer") == instance_id
                and json.load(response) == {"ok": True}
            )
    except (OSError, ValueError):
        return False


def main():
    parser = argparse.ArgumentParser(description="汇能智能 V0.6 本机运维服务")
    parser.add_argument("--port", default=DEFAULT_PORT, type=int, help="本机端口，0 表示自动选取")
    parser.add_argument("--db", type=Path, help="SQLite 文件路径")
    parser.add_argument("--instance-id", default="customer", help="客户服务实例 ID")
    parser.add_argument("--field-binding", type=Path, help="独立现场端配对文件，必须指定独立的 --db")
    parser.add_argument("--dist", type=Path, default=ROOT / "dist", help="客户前端构建目录")
    parser.add_argument("--open", action="store_true", help="在默认浏览器打开工作台")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("端口必须介于 0 与 65535 之间。")
    gateway = None
    if args.field_binding:
        from gateway.binding import bind_database

        if not args.db or args.instance_id != "customer":
            parser.error("配对启动请指定 --db，实例名称由配对文件提供。")
        try:
            binding = args.field_binding.resolve(strict=True)
            args.db = args.db.resolve()
            if any(file.is_relative_to(public) for file in (binding, args.db)
                   for public in (args.dist.resolve(), ROOT / "dist", ROOT / "provider" / "site")):
                raise ValueError
            with binding.open("rb") as stream:
                fields = decode(stream.read(4097).removeprefix(b"\xef\xbb\xbf"))
            if (fields.keys() != {"customerId", "gatewayId", "secret", "mode", "intervalMs", "port"}
                    or type(fields["intervalMs"]) is not int or not 200 <= fields["intervalMs"] < STALE_MS
                    or fields["mode"] != "ingest"):
                raise ValueError
            args.instance_id = health.validate_instance_id(fields["customerId"])
            gateway = dict(id=fields["gatewayId"], secret=fields["secret"], mode="ingest",
                           intervalMs=fields["intervalMs"], port=fields["port"], push=True)
            GatewayClient(args.instance_id, gateway)
        except (ValueError, OSError, TypeError, RecursionError):
            parser.error("配对文件无效，或配对文件、数据库位于前端目录。")
    if args.instance_id != "customer" and args.db is None:
        parser.error("自定义实例请通过 --db 指定独立 SQLite 文件。")
    if args.open and not (args.dist / "index.html").is_file():
        print("找不到前端 index.html。请先构建前端，再启动汇能智能。", file=sys.stderr)
        return 1

    db_path = args.db
    if db_path is None:
        legacy_db = DEFAULT_DB.with_name("yundian.sqlite3")
        db_path = legacy_db if not DEFAULT_DB.exists() and legacy_db.is_file() else DEFAULT_DB
    try:
        if gateway:
            bind_database(db_path, args.instance_id, gateway["id"])
        server = HuinengServer(args.port, db_path, dist=args.dist, instance_id=args.instance_id,
                                gateway_only=True, gateway=gateway)
        if gateway:
            server.field_binding = True
    except OSError as error:
        url = f"http://{HOST}:{args.port}/"
        if args.open and not gateway and args.port and (
            error.errno in {48, 98, 10048} or getattr(error, "winerror", None) in {10013, 10048}
        ):
            for _ in range(5):
                if existing_service(url, args.instance_id):
                    print(f"汇能智能已运行，正在打开 {url}", flush=True)
                    webbrowser.open(url)
                    return 0
                time.sleep(0.15)
        print(f"无法启动汇能智能。{error}", file=sys.stderr)
        return 1
    except (sqlite3.Error, ValueError, RequestError) as error:
        print(f"无法初始化汇能智能。{error}", file=sys.stderr)
        return 1

    with server:
        url = f"http://{HOST}:{server.server_port}/"
        print(f"汇能智能已启动 {url} [{server.instance_id}]", flush=True)
        if args.open:
            Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
