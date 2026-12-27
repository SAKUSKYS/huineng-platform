"""Device service schedules and append-only evidence, scoped to one customer station."""
import base64
import binascii
from datetime import date, datetime, timedelta, timezone
import json
import math
import re
from operations import OperationsError

PATH = "/api/device-care"
CST = timezone(timedelta(hours=8))
CATEGORIES = {"service", "test", "contract", "document"}


def require(ok, message):
    if not ok:
        raise OperationsError(400, message)


def text(value, maximum=80, required=True):
    require(isinstance(value, str) and len(value) <= maximum and
            (not required or value.strip()) and all(c.isprintable() or c == "\n" for c in value),
            "请核对名称、说明或单位。")
    return value.strip()


def number(value, *, integer=False):
    if value is None:
        return None
    require(type(value) in (int, float) and -1e12 <= value <= 1e12 and math.isfinite(value)
            and (not integer or type(value) is int and value >= 0), "数值超出范围。")
    return value


def day(value):
    require(isinstance(value, str) and bool(re.fullmatch(r"20[0-9]{2}-[0-9]{2}-[0-9]{2}", value)), "日期格式无效。")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise OperationsError(400, "日期无效。") from None


def validate(row):
    kind = row.get("kind")
    require(isinstance(kind, str) and kind in CATEGORIES, "记录类型无效。")
    clean = dict(kind=kind, title=text(row.get("title")), note=text(row.get("note", ""), 600, False))
    if kind != "document":
        clean.update(due=day(row.get("due")).isoformat())
    if kind == "contract":
        clean.update(vendor=text(row.get("vendor")), start=day(row.get("start")).isoformat())
        require(clean["start"] <= clean["due"], "合同起始日期不能晚于截止日期。")
    elif kind in ("test", "service"):
        basis = row.get("basis", "date")
        require(basis in ("date", "hours", "starts"), "请选择维保依据。")
        clean.update(basis=basis)
        if basis != "date":
            current = number(row.get("current"), integer=True)
            limit = number(row.get("limit"), integer=True)
            require(limit and current is not None, "请填写累计读数和到期读数。")
            clean.update(current=current, limit=limit)
    return clean


def attachment(value):
    if value is None:
        return None
    require(isinstance(value, str) and 0 < len(value) <= 1398104, "附件限 1 MiB。")
    try:
        payload = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise OperationsError(400, "附件格式无效。") from None
    require(len(payload) <= 1048576 and payload.startswith(b"%PDF-") and payload.rstrip().endswith(b"%%EOF"),
            "请上传完整的 PDF 文件。")
    return payload


class DeviceCare:
    def __init__(self, store):
        self.store = store
        with store.write() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS device_care (
                device TEXT NOT NULL, seq INTEGER NOT NULL, item TEXT NOT NULL, pdf BLOB,
                PRIMARY KEY(device,seq))""")

    def read(self, device, manage, file=None):
        with self.store.read() as db:
            if file is not None:
                row = db.execute("SELECT pdf FROM device_care WHERE device=? AND seq=?", (device, file)).fetchone()
                if not row or not row[0]:
                    raise OperationsError(404, "附件不存在。")
                return dict(pdf=base64.b64encode(row[0]).decode("ascii"))
            return self.report(db, device, manage)

    @staticmethod
    def report(db, device, manage):
        today = datetime.now(CST).date()
        rows = [json.loads(r[0]) for r in db.execute(
            "SELECT item FROM device_care WHERE device=? ORDER BY seq", (device,))]
        tasks = {}
        for row in rows:
            if "parent" in row:
                parent = tasks[row["parent"]]
                parent["history"].insert(0, row)
                if row["kind"] == "reading":
                    parent["current"] = row["current"]
                else:
                    parent["closed"] = True
                continue
            row.update(history=[], closed=False)
            tasks[row["id"]] = row
        for row in tasks.values():
            if "due" in row:
                row["daysLeft"] = (day(row["due"]) - today).days
                row["dueNow"] = not row["closed"] and (row["daysLeft"] <= 0 or
                    "limit" in row and row["current"] >= row["limit"])
        return dict(device=device, revision=len(rows), today=today.isoformat(), canManage=manage,
                    items=list(reversed(tasks.values())))

    def save(self, device, body, actor):
        with self.store.write() as db:
            view = self.report(db, device, True)
            if type(body.get("revision")) is not int or view["revision"] != body["revision"]:
                raise OperationsError(409, "记录已变更，请刷新后核对。")
            seq = view["revision"] + 1
            require(seq <= 2000, "本站设备记录已达上限，请归档。")
            kind = body.get("kind")
            if kind in ("reading", "complete", "retire"):
                parent = body.get("parent")
                require(type(parent) is int, "关联编号无效。")
                task = next((r for r in view["items"] if r["id"] == parent), None)
                require(task and not task["closed"], "记录已关闭或不存在。")
                row = dict(kind=kind, parent=parent, note=text(body.get("note"), 600))
                if kind == "reading":
                    value = number(body.get("current"), integer=True)
                    require("limit" in task and value is not None and value >= task["current"], "累计读数不能回退。")
                    row.update(current=value)
                elif kind == "complete":
                    require(task["kind"] in ("service", "test"), "请选择维保或试验。")
                    require(body.get("result") in ("pass", "fail"), "请记录复核结果。")
                    row["result"] = body["result"]
                    if body.get("before") is not None or body.get("after") is not None:
                        before, after = number(body.get("before")), number(body.get("after"))
                        require(None not in (before, after), "请同时填写前后两次读数。")
                        row.update(before=before, after=after, measure=text(body.get("measure"), 40),
                                   unit=text(body.get("unit"), 16))
            else:
                row = validate(body)
            blob = attachment(body.get("pdf"))
            require(kind != "document" or blob is not None, "请附上 PDF。")
            if blob:
                size = db.execute("SELECT SUM(length(pdf)) FROM device_care WHERE device=?", (device,)).fetchone()[0]
                require((size or 0) + len(blob) <= 32 * 1048576, "单设备附件空间不足。")
            row.update(id=seq, actor=actor, at=datetime.now(CST).isoformat(timespec="seconds"), bytes=len(blob or b""))
            db.execute("INSERT INTO device_care VALUES (?,?,?,?)",
                       (device, seq, json.dumps(row, ensure_ascii=False, allow_nan=False), blob))
            return self.report(db, device, True)
