"""Device inspection plans and immutable execution records."""

from contextlib import closing, contextmanager
import json
import sqlite3

from operations import INSPECTION_RECORD_PREFIX, OPERATOR, OperationsError, numeric_id, text_value, work_code


DAY_MS = 86_400_000
PLAN_PREFIX = "IP-"
MAX_SCHEDULE = 253_370_764_800_000


def signature_json(strokes):
    # Store coordinates only. Never accept markup, image URLs, or client identity.
    if not isinstance(strokes, list) or not 1 <= len(strokes) <= 48:
        raise OperationsError(400, "现场签名应为 1 至 48 笔。")
    count = 0
    for stroke in strokes:
        if not isinstance(stroke, list) or len(stroke) < 4 or len(stroke) % 2:
            raise OperationsError(400, "现场签名笔迹不完整。")
        count += len(stroke) // 2
        if count > 1024 or any(type(n) is not int or not 0 <= n < (768 if i % 2 == 0 else 256)
                               for i, n in enumerate(stroke)):
            raise OperationsError(400, "现场签名超出范围。")
        if not any(n != stroke[i % 2] for i, n in enumerate(stroke)):
            raise OperationsError(400, "现场签名笔迹为空。")
    return json.dumps(strokes, separators=(",", ":"))


class InspectionStore:
    def __init__(self, documents, devices):
        self.documents = documents
        self.devices = tuple(devices)
        with self.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS ops_inspection_plan (
                    id INTEGER PRIMARY KEY,
                    device TEXT NOT NULL,
                    name TEXT NOT NULL,
                    checklist TEXT NOT NULL,
                    interval_days INTEGER NOT NULL CHECK (interval_days BETWEEN 1 AND 365),
                    next_due INTEGER NOT NULL,
                    active INTEGER NOT NULL CHECK (active IN (0, 1)),
                    last_run INTEGER,
                    revision INTEGER NOT NULL DEFAULT 1
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS ops_inspection_record (
                    id INTEGER PRIMARY KEY,
                    plan_id INTEGER NOT NULL REFERENCES ops_inspection_plan(id),
                    device TEXT NOT NULL,
                    plan_name TEXT NOT NULL,
                    checklist TEXT NOT NULL,
                    due_at INTEGER NOT NULL,
                    executed_at INTEGER NOT NULL,
                    result TEXT NOT NULL CHECK (result IN ('normal', 'abnormal')),
                    note TEXT NOT NULL,
                    actor TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE INDEX IF NOT EXISTS ops_inspection_record_plan
                ON ops_inspection_record(plan_id, id DESC)
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS ops_inspection_signature (
                    record_id INTEGER PRIMARY KEY REFERENCES ops_inspection_record(id),
                    strokes TEXT NOT NULL
                )
            """)

    @contextmanager
    def read(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            yield db

    @contextmanager
    def write(self):
        with self.documents.write() as db:
            db.row_factory = sqlite3.Row
            yield db

    @staticmethod
    def plan_data(row):
        return {
            "id": f"{PLAN_PREFIX}{row['id']:06d}", "device": row["device"], "name": row["name"],
            "checklist": row["checklist"], "intervalDays": row["interval_days"], "nextDue": row["next_due"],
            "active": bool(row["active"]), "lastRun": row["last_run"], "revision": row["revision"],
        }

    @staticmethod
    def record_data(row):
        data = {
            "id": f"{INSPECTION_RECORD_PREFIX}{row['id']:06d}", "planId": f"{PLAN_PREFIX}{row['plan_id']:06d}",
            "planName": row["plan_name"], "device": row["device"], "checklist": row["checklist"],
            "dueAt": row["due_at"], "executedAt": row["executed_at"], "result": row["result"],
            "note": row["note"], "actor": row["actor"],
            "workOrderId": work_code(row["work_id"]) if row["work_id"] is not None else None,
        }
        if row["signed_id"] is not None:
            data["signed"] = True
            if "strokes" in row.keys():
                data["signature"] = json.loads(row["strokes"])
        return data

    @staticmethod
    def get_plan(db, plan_id):
        row = db.execute("SELECT * FROM ops_inspection_plan WHERE id = ?", (plan_id,)).fetchone()
        if row is None:
            raise OperationsError(404, "找不到该巡检计划。")
        return row

    @classmethod
    def current_plan(cls, db, body):
        plan_id = numeric_id(body.get("id"), PLAN_PREFIX, "计划")
        revision = body.get("revision")
        if type(revision) is not int or revision < 1:
            raise OperationsError(400, "缺少有效的计划修订号。")
        plan = cls.get_plan(db, plan_id)
        if plan["revision"] != revision:
            raise OperationsError(409, "巡检计划已更新，请核对最新计划后重试。")
        return plan

    def plans(self, plan_code=None):
        with self.read() as db:
            if plan_code:
                return self.plan_data(self.get_plan(db, numeric_id(plan_code, PLAN_PREFIX, "计划")))
            rows = db.execute("SELECT * FROM ops_inspection_plan ORDER BY active DESC, next_due, id")
            return {"plans": [self.plan_data(row) for row in rows], "devices": list(self.devices),
                    "supportsSignature": True}

    def save(self, body):
        device = text_value(body, "device", "设备", 100, required=True)
        if device not in self.devices:
            raise OperationsError(400, "请选择站内已有设备。")
        name = text_value(body, "name", "计划名称", 100, required=True)
        checklist = text_value(body, "checklist", "检查内容", 1000, required=True)
        interval = body.get("intervalDays")
        if type(interval) is not int or interval < 1 or interval > 365:
            raise OperationsError(400, "巡检周期为 1 至 365 天。")
        due = body.get("nextDue")
        if type(due) is not int or not 0 < due <= MAX_SCHEDULE:
            raise OperationsError(400, "请选择有效的巡检日期。")

        with self.write() as db:
            if "id" not in body:
                plan_id = db.execute("""
                    INSERT INTO ops_inspection_plan(device, name, checklist, interval_days, next_due, active)
                    VALUES (?, ?, ?, ?, ?, 1)
                """, (device, name, checklist, interval, due)).lastrowid
                return self.plan_data(self.get_plan(db, plan_id)), True
            plan_id = self.current_plan(db, body)["id"]
            db.execute("""
                UPDATE ops_inspection_plan SET device = ?, name = ?, checklist = ?,
                    interval_days = ?, next_due = ?, revision = revision + 1
                WHERE id = ?
            """, (device, name, checklist, interval, due, plan_id))
            return self.plan_data(self.get_plan(db, plan_id)), False

    def change_status(self, body):
        active = body.get("active")
        if type(active) is not bool:
            raise OperationsError(400, "请选择启用或暂停。")
        with self.write() as db:
            plan = self.current_plan(db, body)
            if active != bool(plan["active"]):
                db.execute("""
                    UPDATE ops_inspection_plan SET active = ?, revision = revision + 1 WHERE id = ?
                """, (active, plan["id"]))
            return self.plan_data(self.get_plan(db, plan["id"]))

    def execute(self, body, now, *, actor=OPERATOR):
        result = body.get("result")
        if result not in ("normal", "abnormal"):
            raise OperationsError(400, "请选择有效的巡检结果。")
        note = text_value(body, "note", "巡检说明", 1000, required=result == "abnormal")
        signature = signature_json(body["signature"]) if "signature" in body else None
        with self.write() as db:
            plan = self.current_plan(db, body)
            if not plan["active"]:
                raise OperationsError(409, "巡检计划已暂停，请启用后再执行。")

            plan_id = plan["id"]
            due = plan["next_due"]
            period = plan["interval_days"] * DAY_MS
            next_due = due + (max(0, now - due) // period + 1) * period
            record_id = db.execute("""
                INSERT INTO ops_inspection_record(plan_id, device, plan_name, checklist, due_at, executed_at, result, note, actor)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (plan_id, plan["device"], plan["name"], plan["checklist"], due, now, result, note, actor)).lastrowid
            if signature:
                db.execute("INSERT INTO ops_inspection_signature(record_id, strokes) VALUES (?, ?)",
                           (record_id, signature))
            db.execute("""
                UPDATE ops_inspection_plan SET next_due = ?, last_run = ?, revision = revision + 1 WHERE id = ?
            """, (next_due, now, plan_id))
            return {"plan": self.plan_data(self.get_plan(db, plan_id)), "record": self.get_record(db, record_id)}

    @classmethod
    def get_record(cls, db, record_id):
        row = db.execute("""
            SELECT record.*, work.id AS work_id, sign.record_id AS signed_id, sign.strokes
            FROM ops_inspection_record AS record
            LEFT JOIN ops_work_order AS work ON work.inspection_record_id = record.id
            LEFT JOIN ops_inspection_signature AS sign ON sign.record_id = record.id
            WHERE record.id = ?
        """, (record_id,)).fetchone()
        if row is None:
            raise OperationsError(404, "找不到该巡检记录。")
        return cls.record_data(row)

    def records(self, record_code=None):
        with self.read() as db:
            if record_code:
                return self.get_record(db, numeric_id(record_code, INSPECTION_RECORD_PREFIX, "巡检记录"))
            return {"records": [self.record_data(row) for row in db.execute("""
                SELECT record.*, work.id AS work_id, sign.record_id AS signed_id
                FROM ops_inspection_record AS record
                LEFT JOIN ops_work_order AS work ON work.inspection_record_id = record.id
                LEFT JOIN ops_inspection_signature AS sign ON sign.record_id = record.id
                ORDER BY executed_at DESC, record.id DESC
            """)], "devices": list(self.devices)}
