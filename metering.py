"""Single-station manual metering, independent of the telemetry stream.

Meter bottoms and multipliers are thousandths, rates ten-thousandths of a yuan,
consumption millionths of a unit, amounts fen. No floating point billing.
"""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import re
import sqlite3
from time import time_ns
from unicodedata import normalize

from assets import local_site, revision
from customer_accounts import AccountError, CURRENT_SITE_ID, CustomerAccounts

BOOK = "/api/metering"
REGISTER = BOOK + "/meters"
READING = BOOK + "/readings"
BILL = BOOK + "/bills"
ROUTES = {BOOK: ("GET",), REGISTER: ("POST",), READING: ("POST",), BILL: ("POST",)}
MEDIA = {"electricity": "E", "water": "W", "gas": "G",
         "steam": "S", "cooling": "C", "compressedAir": "A"}
ZONE = timezone(timedelta(hours=8))
DAY = 86_400_000
MAX_BOTTOM = 9_999_999_999_999


def check_fields(fields, required):
    if not isinstance(fields, dict) or set(fields) != set(required.split()):
        raise AccountError("计量记录的字段不完整或包含额外字段。")


def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise AccountError("计量数值超出范围或精度不符。")
    return value


def text(value, field, limit=48, *, required=True):
    if not isinstance(value, str) or len(value) > limit or not value.isprintable() or (required and not value.strip()):
        raise AccountError(f"请填写有效的{field}，最多 {limit} 个字符。")
    return value.strip()


def period_bounds(period):
    if not isinstance(period, str) or not re.fullmatch(r"[2-9][0-9]{3}-(0[1-9]|1[0-2])", period):
        raise AccountError("请选择有效账期。")
    year, month = map(int, period.split("-"))
    if (year, month) == (9999, 12):
        raise AccountError("请选择有效账期。")
    start = datetime(year, month, 1, tzinfo=ZONE)
    end = datetime(year + (month == 12), month % 12 + 1, 1, tzinfo=ZONE)
    return int(start.timestamp()) * 1000, int(end.timestamp()) * 1000


def register_serial(db, serial, key):
    serial = normalize("NFKC", text(serial, "表计编号", 32))
    if not re.fullmatch(r"[^\W_][\w .-]{0,31}", serial):
        raise AccountError("表计编号须以字母或数字开头。")
    if db.execute("SELECT 1 FROM meter_serial WHERE serial_key=?", (serial.casefold(),)).fetchone():
        raise AccountError("本站已使用该表计编号。")
    db.execute("INSERT INTO meter_serial(serial_key, meter_id) VALUES (?, ?)", (serial.casefold(), key))
    return serial


class MeteringStore:
    def __init__(self, store):
        self.store = store
        with store.write() as db:
            # As with accounts and assets, each project's business DB has one station.
            db.execute("CREATE TABLE IF NOT EXISTS meter_version (id INTEGER PRIMARY KEY CHECK (id=1), revision INTEGER NOT NULL)")
            db.execute("INSERT OR IGNORE INTO meter_version VALUES (1, 0)")
            db.execute("""CREATE TABLE IF NOT EXISTS meter_registry (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, medium TEXT NOT NULL, role TEXT NOT NULL,
                serial TEXT NOT NULL, multiplier INTEGER NOT NULL, dailyLimit INTEGER NOT NULL
            )""")
            db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS meter_supply
                          ON meter_registry(medium) WHERE role='supply'""")
            db.execute("""CREATE TABLE IF NOT EXISTS meter_serial (
                serial_key TEXT PRIMARY KEY, meter_id TEXT NOT NULL REFERENCES meter_registry(id)
            )""")
            db.execute("""CREATE TABLE IF NOT EXISTS meter_reading (
                meterId TEXT NOT NULL REFERENCES meter_registry(id), at INTEGER NOT NULL,
                bottom INTEGER NOT NULL, note TEXT NOT NULL, flagged INTEGER NOT NULL,
                closing INTEGER, serial TEXT, multiplier INTEGER,
                actorName TEXT NOT NULL, PRIMARY KEY(meterId, at)
            )""")
            db.execute("""CREATE TABLE IF NOT EXISTS meter_bill (
                id TEXT PRIMARY KEY, meterId TEXT NOT NULL REFERENCES meter_registry(id), medium TEXT NOT NULL,
                period TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
                usage TEXT NOT NULL, rate INTEGER NOT NULL, amount TEXT NOT NULL,
                archivedAt INTEGER NOT NULL, actorName TEXT NOT NULL,
                UNIQUE(meterId, period)
            )""")

    @staticmethod
    def _version(db):
        return db.execute("SELECT revision FROM meter_version WHERE id=1").fetchone()[0]

    def directory(self, distribution):
        with closing(sqlite3.connect(self.store.path, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            meters = [dict(meter, code=meter["id"]) for meter in db.execute(
                "SELECT * FROM meter_registry WHERE NOT ? OR medium='electricity' ORDER BY rowid", (distribution,))]
            readings = []
            bills = []
            for meter in meters:
                for row in db.execute("SELECT * FROM meter_reading WHERE meterId=? ORDER BY at", (meter["id"],)):
                    reading = {key: row[key] for key in ("meterId", "at", "bottom", "note", "actorName")}
                    reading["flagged"] = bool(row["flagged"])
                    if row["serial"] is not None:
                        reading["replacement"] = {key: row[key] for key in ("closing", "serial", "multiplier")}
                    readings.append(reading)
                bills.extend(dict(row) for row in db.execute("""
                    SELECT id, meterId, medium, period, usage, rate, amount, archivedAt, actorName
                    FROM meter_bill WHERE meterId=? ORDER BY period DESC
                """, (meter["id"],)))
            return dict(siteId=CURRENT_SITE_ID, version=1, revision=self._version(db),
                        meters=meters, readings=readings, bills=bills)

    def append(self, path, body, actor, distribution):
        local_site(body)
        expected = revision(body, minimum=0)
        with self.store.write() as db:
            db.row_factory = sqlite3.Row
            if expected != self._version(db):
                raise AccountError("本站台账已更新，请刷新后核对。", 409)
            now = time_ns() // 1_000_000
            if path == REGISTER:
                meter = self._register(db, body, distribution)
                action, detail = "meter.register", meter["serial"]
            else:
                key = text(body.get("meterId"), "表计代码")
                meter = db.execute("SELECT * FROM meter_registry WHERE id=?", (key,)).fetchone()
                if meter is None or distribution and meter["medium"] != "electricity":
                    raise AccountError("本站没有该表计。", 404)
                if path == READING:
                    action, detail = self._reading(db, body, actor, meter, now)
                elif path == BILL:
                    action, detail = self._bill(db, body, actor, meter, now)
                else:
                    raise AccountError("计量操作无效。", 404)
            db.execute("UPDATE meter_version SET revision=revision+1 WHERE id=1")
            CustomerAccounts.audit(db, "operation", action, actor, target_id=meter["id"],
                                   target_label=meter["name"], detail=detail)
        return dict(revision=expected + 1, meterId=meter["id"])

    @staticmethod
    def _register(db, body, distribution):
        check_fields(body, "siteId revision medium name serial multiplier dailyLimit")
        medium = text(body["medium"], "能源介质")
        if medium not in MEDIA or distribution and medium != "electricity":
            raise AccountError("本站未启用此介质。")
        count = db.execute("SELECT count(*) FROM meter_registry WHERE medium=?", (medium,)).fetchone()[0]
        key = f"{MEDIA[medium]}-{count + 1}"
        name = text(body["name"], "表计名称")
        multiplier = integer(body["multiplier"], 1, 10_000_000)
        limit = integer(body["dailyLimit"], 1, 999_999_999)
        role = "branch" if count else "supply"
        serial = text(body["serial"], "表计编号", 32)
        db.execute("INSERT INTO meter_registry VALUES (?,?,?,?,?,?,?)",
                   (key, name, medium, role, normalize("NFKC", serial), multiplier, limit))
        register_serial(db, serial, key)
        return db.execute("SELECT * FROM meter_registry WHERE id=?", (key,)).fetchone()

    @staticmethod
    def _reading(db, body, actor, meter, now):
        change = "replacement" in body
        check_fields(body, "siteId revision meterId at bottom note confirmed" + (" replacement" if change else ""))
        key = meter["id"]
        at = integer(body["at"], 1, now)
        if at % 60_000 or type(body["confirmed"]) is not bool:
            raise AccountError("请核对抄表时刻及复核标志。")
        bottom = integer(body["bottom"], 0, MAX_BOTTOM)
        note = text(body["note"], "备注", 200, required=change)
        if db.execute("SELECT 1 FROM meter_reading WHERE meterId=? AND at=?", (key, at)).fetchone():
            raise AccountError("该表的这一时刻已有记录。")
        # A backdated change outside a closed month could still change its starting multiplier.
        if db.execute("SELECT 1 FROM meter_bill WHERE meterId=? AND end>=? AND (start<=? OR ?)",
                      (key, at, at, change)).fetchone():
            raise AccountError("该操作会影响已归档账期。")
        previous = db.execute("SELECT bottom, at FROM meter_reading WHERE meterId=? AND at<? ORDER BY at DESC LIMIT 1",
                              (key, at)).fetchone()
        upcoming = db.execute("""SELECT coalesce(closing, bottom) AS closing, at FROM meter_reading
                                 WHERE meterId=? AND at>? ORDER BY at LIMIT 1""", (key, at)).fetchone()
        active = db.execute("""SELECT multiplier FROM meter_reading WHERE meterId=? AND at<? AND multiplier IS NOT NULL
                               ORDER BY at DESC LIMIT 1""", (key, at)).fetchone()
        factor = active[0] if active else meter["multiplier"]
        closing = serial = multiplier = None
        if change:
            if not previous:
                raise AccountError("请先录入旧表读数。")
            data = body["replacement"]
            check_fields(data, "serial closing multiplier")
            closing = integer(data["closing"], 0, MAX_BOTTOM)
            multiplier = integer(data["multiplier"], 1, 10_000_000)
            serial = register_serial(db, data["serial"], key)
        spans = []
        if previous:
            spans.append(((closing if change else bottom) - previous["bottom"], factor, at - previous["at"]))
        if upcoming:
            spans.append((upcoming["closing"] - bottom, multiplier or factor, upcoming["at"] - at))
        if any(delta < 0 for delta, _, _ in spans):
            raise AccountError("表底不能倒退，请核对前后记录或登记换表。")
        flagged = any(delta * scale * DAY > meter["dailyLimit"] * 1_000_000 * duration
                      for delta, scale, duration in spans)
        if flagged and not (body["confirmed"] and note):
            raise AccountError("增量超过日用量上限，请填写说明并复核。", 422)
        db.execute("INSERT INTO meter_reading VALUES (?,?,?,?,?,?,?,?,?)",
                   (key, at, bottom, note, flagged, closing, serial, multiplier, actor["name"]))
        stamp = datetime.fromtimestamp(at // 1000, ZONE).strftime("%Y-%m-%d %H:%M")
        return ("meter.replace" if change else "meter.read"), stamp + (" · " + serial if change else "")

    @staticmethod
    def _bill(db, body, actor, meter, now):
        check_fields(body, "siteId revision meterId period rate")
        start, end = period_bounds(body["period"])
        if end > now or meter["role"] != "supply":
            raise AccountError("仅可归档已结束账期的总表账单。")
        rate = integer(body["rate"], 0, 10_000_000)
        key = meter["id"]
        rows = db.execute("""SELECT * FROM meter_reading WHERE meterId=? AND at BETWEEN ? AND ?
                             ORDER BY at""", (key, start, end)).fetchall()
        if len(rows) < 2 or rows[0]["at"] != start or rows[-1]["at"] != end:
            raise AccountError("总表缺少账期边界读数。")
        if db.execute("SELECT 1 FROM meter_bill WHERE meterId=? AND period=?", (key, body["period"])).fetchone():
            raise AccountError("该账期已有归档账单。", 409)
        active = db.execute("""SELECT multiplier FROM meter_reading WHERE meterId=? AND at<=? AND multiplier IS NOT NULL
                               ORDER BY at DESC LIMIT 1""", (key, start)).fetchone()
        factor = active[0] if active else meter["multiplier"]
        usage = 0
        for before, after in zip(rows, rows[1:]):
            closing = after["bottom"] if after["closing"] is None else after["closing"]
            usage += (closing - before["bottom"]) * factor
            factor = after["multiplier"] or factor
        amount = (usage * rate + 50_000_000) // 100_000_000
        bill_id = f"JL-{body['period'].replace('-', '')}-{key}"
        db.execute("INSERT INTO meter_bill VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                   (bill_id, key, meter["medium"], body["period"], start, end,
                    str(usage), rate, str(amount), now, actor["name"]))
        return "meter.archive", bill_id
