"""Asset records and geographic positions for the local collection station."""

from contextlib import closing
from datetime import date, datetime, timezone
import re
import sqlite3
from unicodedata import normalize
from uuid import uuid4

from customer_accounts import AccountError, CURRENT_SITE_ID, CustomerAccounts


ASSET_FIELDS = (
    ("code", "资产编号"), ("name", "资产名称"), ("category", "分类"), ("areaId", "区域"),
    ("deviceId", "关联设备"), ("owner", "责任人"), ("commissionedOn", "投运日期"),
    ("warrantyUntil", "质保日期"), ("status", "状态"), ("notes", "备注"),
)
ASSET_COLUMNS = ', '.join(name for name, _ in ASSET_FIELDS)
ASSET_PROJECTION = 'id, siteId, ' + ASSET_COLUMNS + ', revision, updatedAt'
POSITION_PROJECTION = 'siteId, latitude, longitude, coordinateSystem, revision, updatedAt'
ASSET_STATUSES = {"active", "maintenance", "spare", "retired"}
AREAS = {
    "@local-low": "本机低压配电区",
    "@local-high": "本机高压配电区",
    "@local-energy": "本机光储区",
}


def device_area(identifier):
    if identifier.startswith(("pv", "ess")):
        return "@local-energy"
    return "@local-high" if identifier.startswith("hv-") else "@local-low"


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def text(value, field, limit, *, required=False, multiline=False):
    if not isinstance(value, str):
        raise AccountError(f"{field}须为文本。")
    trimmed = value.strip()
    if (required and not trimmed) or len(trimmed) > limit or any(
        not character.isprintable() and (not multiline or character not in '\r\n\t') for character in trimmed
    ):
        requirement = f"1 至 {limit}" if required else f"最多 {limit}"
        raise AccountError(f"{field}须为{requirement}个可显示字符。")
    return trimmed


def optional_date(value, field):
    if value is None or value == "":
        return None
    try:
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError
    except ValueError:
        raise AccountError(f"{field}须使用 YYYY-MM-DD 格式。") from None
    return value


def local_site(body):
    if body.get("siteId") != CURRENT_SITE_ID:
        raise AccountError("该站点不属于当前采集服务。", 404)


def revision(body, minimum=1):
    value = body.get("revision")
    if type(value) is not int or not minimum <= value < 2**63 - 1:
        raise AccountError("请提供有效的修订号。")
    return value


def coordinates(body):
    if not {"latitude", "longitude"}.issubset(body):
        raise AccountError("请同时填写或清除纬度与经度。")
    latitude, longitude = body["latitude"], body["longitude"]
    if latitude is None and longitude is None:
        return None, None
    if type(latitude) not in (int, float) or not -90 <= latitude <= 90 or \
            type(longitude) not in (int, float) or not -180 <= longitude <= 180:
        raise AccountError("纬度须在 -90 至 90 度，经度须在 -180 至 180 度。")
    return float(latitude), float(longitude)


class AssetStore:
    def set_devices(self, device_names):
        self.devices = {identifier: {"id": identifier, "name": name, "areaId": device_area(identifier)}
                        for identifier, name in device_names.items()}
        area_ids = {device["areaId"] for device in self.devices.values()}
        self.areas = {key: name for key, name in AREAS.items() if key in area_ids}
        if self.devices and all(code.startswith("pv") for code in self.devices):
            self.areas["@local-energy"] = "光伏发电区"
        elif self.devices and all(code.startswith("ess") for code in self.devices):
            self.areas["@local-energy"] = "储能设备区"

    def __init__(self, documents, device_names):
        self.documents = documents
        self.set_devices(device_names)
        with documents.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS asset_record (
                    id TEXT PRIMARY KEY, siteId TEXT NOT NULL, code TEXT NOT NULL, code_key TEXT NOT NULL,
                    name TEXT NOT NULL, category TEXT NOT NULL, areaId TEXT, deviceId TEXT, owner TEXT NOT NULL,
                    commissionedOn TEXT, warrantyUntil TEXT, status TEXT NOT NULL, notes TEXT NOT NULL,
                    revision INTEGER NOT NULL CHECK (revision >= 1), updatedAt TEXT NOT NULL,
                    UNIQUE (siteId, code_key)
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS asset_site_position (
                    siteId TEXT PRIMARY KEY, latitude REAL, longitude REAL,
                    coordinateSystem TEXT NOT NULL DEFAULT 'WGS84' CHECK (coordinateSystem IN ('WGS84', 'GCJ02')),
                    revision INTEGER NOT NULL CHECK (revision >= 1), updatedAt TEXT NOT NULL,
                    CHECK ((latitude IS NULL) = (longitude IS NULL)),
                    CHECK (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
                )
            """)
            if 'coordinateSystem' not in {row[1] for row in db.execute('PRAGMA table_info(asset_site_position)')}:
                db.execute("""ALTER TABLE asset_site_position ADD COLUMN coordinateSystem TEXT NOT NULL DEFAULT 'WGS84'
                    CHECK (coordinateSystem IN ('WGS84', 'GCJ02'))""")

    def directory(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            assets = db.execute(f"SELECT {ASSET_PROJECTION} FROM asset_record WHERE siteId = ? ORDER BY code_key, id", (CURRENT_SITE_ID,))
            positions = db.execute(f"SELECT {POSITION_PROJECTION} FROM asset_site_position WHERE siteId = ?", (CURRENT_SITE_ID,))
            return {"assets": [dict(row) for row in assets], "positions": [dict(row) for row in positions],
                    "areas": [{"id": key, "name": name} for key, name in self.areas.items()], "devices": list(self.devices.values())}

    def position(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            return db.execute("SELECT latitude, longitude FROM asset_site_position WHERE siteId = ?", (CURRENT_SITE_ID,)).fetchone()

    def data(self, body):
        code = text(body.get("code"), "资产编号", 48, required=True)
        name = text(body.get("name"), "资产名称", 80, required=True)
        category = text(body.get("category"), "分类", 48, required=True)
        area_id = body.get("areaId")
        device_id = body.get("deviceId")
        if area_id is not None and (not isinstance(area_id, str) or area_id not in self.areas):
            raise AccountError("请选择本站有效的设备区域。")
        if device_id is not None and (not isinstance(device_id, str) or device_id not in self.devices):
            raise AccountError("请选择本站有效的关联设备。")
        if area_id and device_id and self.devices[device_id]["areaId"] != area_id:
            raise AccountError("关联设备不在所选设备区域。")
        status = body.get("status")
        if not isinstance(status, str) or status not in ASSET_STATUSES:
            raise AccountError("请选择有效的资产状态。")
        return (code, name, category, area_id, device_id, text(body.get("owner", ""), "责任人", 48),
                optional_date(body.get("commissionedOn"), "投运日期"), optional_date(body.get("warrantyUntil"), "质保日期"),
                status, text(body.get("notes", ""), "备注", 500, multiline=True))

    def save(self, body, actor, *, create):
        local_site(body)
        values = self.data(body)
        code = values[0]
        code_key = normalize("NFKC", code).casefold()
        identifier = uuid4().hex if create else body.get("id")
        if not isinstance(identifier, str) or not re.fullmatch(r"[a-f0-9]{32}", identifier):
            raise AccountError("请指定有效的资产编号。")
        expected = 0 if create else revision(body)
        with self.documents.write() as db:
            db.row_factory = sqlite3.Row
            current = db.execute(f"SELECT {ASSET_PROJECTION} FROM asset_record WHERE id = ? AND siteId = ?",
                                 (identifier, CURRENT_SITE_ID)).fetchone()
            if not create and current is None:
                raise AccountError("找不到本站的这条资产。", 404)
            if current is not None and current["revision"] != expected:
                raise AccountError("资产已更新，请重新载入最新版本。", 409)
            if db.execute("SELECT 1 FROM asset_record WHERE siteId = ? AND code_key = ? AND id != ?",
                          (CURRENT_SITE_ID, code_key, identifier)).fetchone():
                raise AccountError("本站已使用此资产编号。", 409)
            changes = [label for (column, label), value in zip(ASSET_FIELDS, values) if current is None or current[column] != value]
            if not changes:
                return dict(current)
            updated = timestamp()
            if create:
                db.execute(f"""
                    INSERT INTO asset_record (id, siteId, {ASSET_COLUMNS}, code_key, revision, updatedAt)
                    VALUES (?, ?, {','.join('?' for _ in values)}, ?, 1, ?)
                """, (identifier, CURRENT_SITE_ID, *values, code_key, updated))
            else:
                assignments = ', '.join(f"{column} = ?" for column, _ in ASSET_FIELDS)
                db.execute(f"""
                    UPDATE asset_record SET {assignments}, code_key = ?, revision = revision + 1, updatedAt = ?
                    WHERE id = ? AND siteId = ?
                """, (*values, code_key, updated, identifier, CURRENT_SITE_ID))
            CustomerAccounts.audit(db, "operation", "asset.create" if create else "asset.update", actor,
                                   target_id=identifier, target_label=code, detail="新增资产档案。" if create else "变更字段：" + '、'.join(changes) + '。')
            return dict(db.execute(f"SELECT {ASSET_PROJECTION} FROM asset_record WHERE id = ?", (identifier,)).fetchone())

    def save_position(self, body, actor):
        local_site(body)
        latitude, longitude = coordinates(body)
        requested_system = body.get("coordinateSystem")
        if requested_system not in (None, "WGS84", "GCJ02"):
            raise AccountError("请选择有效的坐标系。")
        expected = revision(body, 0)
        with self.documents.write() as db:
            db.row_factory = sqlite3.Row
            current = db.execute(f"SELECT {POSITION_PROJECTION} FROM asset_site_position WHERE siteId = ?", (CURRENT_SITE_ID,)).fetchone()
            if (current["revision"] if current else 0) != expected:
                raise AccountError("站点位置已更新，请重新载入最新版本。", 409)
            coordinate_system = requested_system if latitude is not None else current["coordinateSystem"] if current else "GCJ02"
            if current is not None and (latitude, longitude, coordinate_system) == (current["latitude"], current["longitude"], current["coordinateSystem"]):
                return dict(current)
            if latitude is not None and coordinate_system != "GCJ02":
                raise AccountError("请使用高德地图坐标系 GCJ-02 保存新的站点位置。")
            updated = timestamp()
            db.execute("""
                INSERT INTO asset_site_position (siteId, latitude, longitude, coordinateSystem, revision, updatedAt)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (siteId) DO UPDATE SET latitude = excluded.latitude, longitude = excluded.longitude,
                  coordinateSystem = excluded.coordinateSystem, revision = excluded.revision, updatedAt = excluded.updatedAt
            """, (CURRENT_SITE_ID, latitude, longitude, coordinate_system, expected + 1, updated))
            CustomerAccounts.audit(db, "operation", "asset.site-position.update", actor, target_id=CURRENT_SITE_ID,
                                   target_label="当前采集站", detail="清除站点定位。" if latitude is None else "保存站点定位。")
            return {"siteId": CURRENT_SITE_ID, "latitude": latitude, "longitude": longitude, "coordinateSystem": coordinate_system,
                    "revision": expected + 1, "updatedAt": updated}
