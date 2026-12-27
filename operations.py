"""Local alarm dispositions and maintenance work orders."""

from contextlib import closing, contextmanager
import re
import sqlite3


STATION_ALARM_PREFIX = "simulation-"
INSPECTION_RECORD_PREFIX = "IR-"
OPERATOR = "本机运维"
PRIORITIES = {"low", "normal", "high", "urgent"}
STATUSES = {"pending", "in_progress", "completed"}
NEXT_STATUS = {"pending": "in_progress", "in_progress": "completed"}


class OperationsError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def text_value(body, key, label, limit, *, required=False):
    raw = body.get(key, "")
    if not isinstance(raw, str):
        raise OperationsError(400, f"{label}必须为文本。")
    value = raw.strip()
    if required and not value:
        raise OperationsError(400, f"请填写{label}。")
    if len(value) > limit:
        raise OperationsError(400, f"{label}最多 {limit} 个字。")
    return value


def numeric_id(value, prefix, label):
    if not isinstance(value, str) or not re.fullmatch(re.escape(prefix) + "[0-9]{1,15}", value):
        raise OperationsError(400, f"无效的{label}编号。")
    return int(value[len(prefix):])


def work_code(order_id):
    return f"WO-{order_id:06d}"


def validate_priority(value):
    if not isinstance(value, str) or value not in PRIORITIES:
        raise OperationsError(400, "请选择有效的工单优先级。")
    return value


class OperationsStore:
    def __init__(self, documents, devices, *, alarm_source=None):
        self.alarm_source = alarm_source
        self.documents = documents
        self.devices = tuple(devices)
        self.station_name = None
        with self.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS ops_alarm_record (
                    id INTEGER PRIMARY KEY,
                    alarm_id INTEGER NOT NULL REFERENCES simulation_alarm(id),
                    kind TEXT NOT NULL CHECK (kind IN ('acknowledge', 'note')),
                    time INTEGER NOT NULL,
                    actor TEXT NOT NULL,
                    message TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE INDEX IF NOT EXISTS ops_alarm_record_alarm ON ops_alarm_record(alarm_id, id)
            """)
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS ops_alarm_record_ack
                ON ops_alarm_record(alarm_id) WHERE kind = 'acknowledge'
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS ops_work_order (
                    id INTEGER PRIMARY KEY,
                    alarm_id INTEGER UNIQUE REFERENCES simulation_alarm(id),
                    device TEXT NOT NULL,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    assignee TEXT NOT NULL,
                    priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
                    status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'completed')),
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    completion TEXT,
                    completed_at INTEGER,
                    revision INTEGER NOT NULL DEFAULT 1,
                    inspection_record_id INTEGER REFERENCES ops_inspection_record(id)
                )
            """)
            if not any(row["name"] == "inspection_record_id" for row in db.execute("PRAGMA table_info(ops_work_order)")):
                db.execute("ALTER TABLE ops_work_order ADD COLUMN inspection_record_id INTEGER REFERENCES ops_inspection_record(id)")
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS ops_work_order_inspection ON ops_work_order(inspection_record_id)
                WHERE inspection_record_id IS NOT NULL
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS ops_work_record (
                    id INTEGER PRIMARY KEY,
                    order_id INTEGER NOT NULL REFERENCES ops_work_order(id),
                    kind TEXT NOT NULL CHECK (kind IN ('create', 'assignment', 'status', 'note')),
                    time INTEGER NOT NULL,
                    actor TEXT NOT NULL,
                    message TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE INDEX IF NOT EXISTS ops_work_record_order ON ops_work_record(order_id, id)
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

    def summaries(self, monitoring_feed):
        with self.read() as db:
            summaries = {
                f"{STATION_ALARM_PREFIX}{row['id']}": row for row in db.execute("""
                    SELECT alarm.id, ack.time AS acknowledged_at, work.id AS work_order
                    FROM simulation_alarm AS alarm
                    LEFT JOIN ops_alarm_record AS ack ON ack.alarm_id = alarm.id AND ack.kind = 'acknowledge'
                    LEFT JOIN ops_work_order AS work ON work.alarm_id = alarm.id
                    WHERE ack.id IS NOT NULL OR work.id IS NOT NULL
                """)
            }
        for event in monitoring_feed["events"]:
            summary = summaries.get(event["id"])
            event["acknowledgedAt"] = summary["acknowledged_at"] if summary else None
            event["workOrderId"] = work_code(summary["work_order"]) if summary and summary["work_order"] else None
        return monitoring_feed

    def alarm_record(self, db, alarm_id):
        if self.alarm_source is None:
            allowed = not db.execute("SELECT 1 FROM received_alarm WHERE alarm_id = ?", (alarm_id,)).fetchone()
        else:
            allowed = self.alarm_source.owns_alarm(f"{STATION_ALARM_PREFIX}{alarm_id}", db)
        if not allowed:
            raise OperationsError(404, "找不到该告警。")
        alarm = db.execute("SELECT * FROM simulation_alarm WHERE id = ?", (alarm_id,)).fetchone()
        if alarm is None or (alarm["point_id"] and alarm["point_id"] not in self.documents.point_ids):
            raise OperationsError(404, "找不到该告警。")
        if self.station_name and not alarm["point_id"]:
            return dict(alarm, device=self.station_name)
        return alarm

    @staticmethod
    def activity(db, table, key, identifier):
        return [
            dict(row) for row in db.execute(
                f"SELECT kind, time, actor, message FROM {table} WHERE {key} = ? ORDER BY id DESC",
                (identifier,),
            )
        ]

    def alarm_details(self, db, alarm_id, *, include_derived=False):
        row = self.alarm_record(db, alarm_id)
        records = self.activity(db, "ops_alarm_record", "alarm_id", alarm_id)
        work = db.execute("SELECT id FROM ops_work_order WHERE alarm_id = ?", (alarm_id,)).fetchone()
        evidence = getattr(self.alarm_source, "alarm_evidence", None)
        return {
            "id": f"{STATION_ALARM_PREFIX}{alarm_id}",
            "device": row["device"],
            "pointId": row["point_id"],
            "message": row["message"],
            "level": row["level"],
            "start": row["start"],
            "end": row["end"],
            "acknowledgedAt": next((record["time"] for record in records if record["kind"] == "acknowledge"), None),
            "workOrderId": work_code(work["id"]) if work else None,
            "records": records,
            **(evidence(db, alarm_id, include_derived=include_derived) if evidence else {}),
        }

    def alarm(self, alarm_code, *, include_derived=False):
        alarm_id = numeric_id(alarm_code, STATION_ALARM_PREFIX, "告警")
        with self.read() as db:
            return self.alarm_details(db, alarm_id, include_derived=include_derived)

    def record_alarm(self, kind, body, now, *, actor=OPERATOR, include_derived=False):
        alarm_id = numeric_id(body.get("id"), STATION_ALARM_PREFIX, "告警")
        message = "确认已查看告警" if kind == "acknowledge" else text_value(body, "message", "备注", 1000, required=True)
        with self.write() as db:
            self.alarm_record(db, alarm_id)
            db.execute("""
                INSERT INTO ops_alarm_record(alarm_id, kind, time, actor, message)
                VALUES (?, ?, ?, ?, ?) ON CONFLICT(alarm_id) WHERE kind = 'acknowledge' DO NOTHING
            """, (alarm_id, kind, now, actor, message))
            return self.alarm_details(db, alarm_id, include_derived=include_derived)

    @staticmethod
    def order_summary(row):
        alarm_id = row["alarm_id"]
        inspection_id = row["inspection_record_id"]
        return {
            "id": work_code(row["id"]),
            "alarmId": f"{STATION_ALARM_PREFIX}{alarm_id}" if alarm_id is not None else None,
            "alarmLevel": row["alarm_level"],
            "inspectionRecordId": f"{INSPECTION_RECORD_PREFIX}{inspection_id:06d}" if inspection_id is not None else None,
            "device": row["device"],
            "title": row["title"],
            "description": row["description"],
            "assignee": row["assignee"],
            "priority": row["priority"],
            "status": row["status"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
            "completedAt": row["completed_at"],
            "completion": row["completion"],
            "revision": row["revision"],
        }

    @staticmethod
    def work_record(db, order_id):
        row = db.execute("""
            SELECT work.*, alarm.level AS alarm_level FROM ops_work_order AS work
            LEFT JOIN simulation_alarm AS alarm ON alarm.id = work.alarm_id
            WHERE work.id = ?
        """, (order_id,)).fetchone()
        if row is None:
            raise OperationsError(404, "找不到该工单。")
        return row

    @classmethod
    def order_details(cls, db, order_id):
        order = cls.order_summary(cls.work_record(db, order_id))
        order["records"] = cls.activity(db, "ops_work_record", "order_id", order_id)
        return order

    def orders(self):
        with self.read() as db:
            orders = db.execute("""
                SELECT work.*, alarm.level AS alarm_level FROM ops_work_order AS work
                LEFT JOIN simulation_alarm AS alarm ON alarm.id = work.alarm_id
                ORDER BY work.created_at DESC, work.id DESC
            """)
            return {"orders": [self.order_summary(row) for row in orders], "devices": list(self.devices)}

    def order(self, code):
        order_id = numeric_id(code, "WO-", "工单")
        with self.read() as db:
            return self.order_details(db, order_id)

    @staticmethod
    def add_work_record(db, order_id, kind, message, now, actor):
        db.execute("""
            INSERT INTO ops_work_record(order_id, kind, time, actor, message) VALUES (?, ?, ?, ?, ?)
        """, (order_id, kind, now, actor, message))

    def create_order(self, body, now, *, actor=OPERATOR):
        alarm_code = body.get("alarmId")
        alarm_id = numeric_id(alarm_code, STATION_ALARM_PREFIX, "告警") if alarm_code is not None else None
        inspection_code = body.get("inspectionRecordId")
        inspection_id = numeric_id(inspection_code, INSPECTION_RECORD_PREFIX, "巡检记录") if inspection_code is not None else None
        if alarm_id is not None and inspection_id is not None:
            raise OperationsError(400, "请选择一个工单来源。")
        title = text_value(body, "title", "工单标题", 100, required=True)
        description = text_value(body, "description", "任务说明", 1000, required=True)
        assignee = text_value(body, "assignee", "负责人", 60)
        priority = validate_priority(body.get("priority", "normal"))

        with self.write() as db:
            if alarm_id is not None:
                alarm = self.alarm_record(db, alarm_id)
                existing = db.execute("SELECT id FROM ops_work_order WHERE alarm_id = ?", (alarm_id,)).fetchone()
                if existing:
                    return self.order_details(db, existing["id"]), False
                device = alarm["device"]
                source = "由告警创建工单"
            elif inspection_id is not None:
                inspection = db.execute("SELECT device, result FROM ops_inspection_record WHERE id = ?", (inspection_id,)).fetchone()
                if inspection is None:
                    raise OperationsError(404, "找不到该巡检记录。")
                if inspection["result"] != "abnormal":
                    raise OperationsError(400, "只有异常巡检记录可以创建工单。")
                existing = db.execute("SELECT id FROM ops_work_order WHERE inspection_record_id = ?", (inspection_id,)).fetchone()
                if existing:
                    return self.order_details(db, existing["id"]), False
                device = inspection["device"]
                source = "由巡检异常创建工单"
            else:
                device = text_value(body, "device", "设备", 100, required=True)
                if device not in self.devices:
                    raise OperationsError(400, "请选择站内已有设备。")
                source = "手动创建工单"
            order_id = db.execute("""
                INSERT INTO ops_work_order(alarm_id, inspection_record_id, device, title, description, assignee, priority, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
            """, (alarm_id, inspection_id, device, title, description, assignee, priority, now, now)).lastrowid
            self.add_work_record(db, order_id, "create", source, now, actor)
            if assignee:
                self.add_work_record(db, order_id, "assignment", f"指派给 {assignee}", now, actor)
            return self.order_details(db, order_id), True

    def update_order(self, action, body, now, *, actor=OPERATOR):
        order_id = numeric_id(body.get("id"), "WO-", "工单")
        revision = body.get("revision")
        if type(revision) is not int or revision < 1:
            raise OperationsError(400, "缺少有效的工单修订号。")

        with self.write() as db:
            order = self.work_record(db, order_id)
            if revision != order["revision"]:
                raise OperationsError(409, "工单已更新，请核对最新记录后重试。")
            now = max(now, order["updated_at"])
            if action == "assignment":
                self.update_assignment(db, order, body, now, actor)
            elif action == "status":
                self.update_status(db, order, body, now, actor)
            else:
                message = text_value(body, "message", "处理记录", 1000, required=True)
                self.add_work_record(db, order_id, "note", message, now, actor)
                db.execute("UPDATE ops_work_order SET updated_at = ?, revision = revision + 1 WHERE id = ?", (now, order_id))
            return self.order_details(db, order_id)

    def update_assignment(self, db, order, body, now, actor):
        if order["status"] == "completed":
            raise OperationsError(409, "已完工工单不能修改负责人或优先级。")
        assignee = text_value(body, "assignee", "负责人", 60, required=order["status"] == "in_progress")
        priority = validate_priority(body.get("priority"))
        changes = []
        if assignee != order["assignee"]:
            changes.append(f"负责人由「{order['assignee'] or '未指派'}」改为「{assignee or '未指派'}」")
        if priority != order["priority"]:
            labels = {"low": "低", "normal": "普通", "high": "高", "urgent": "紧急"}
            changes.append(f"优先级由「{labels[order['priority']]}」改为「{labels[priority]}」")
        if changes:
            db.execute("""
                UPDATE ops_work_order SET assignee = ?, priority = ?, updated_at = ?, revision = revision + 1 WHERE id = ?
            """, (assignee, priority, now, order["id"]))
            self.add_work_record(db, order["id"], "assignment", "，".join(changes), now, actor)

    def update_status(self, db, order, body, now, actor):
        status = body.get("status")
        if not isinstance(status, str) or status not in STATUSES:
            raise OperationsError(400, "请选择有效的处理状态。")
        if NEXT_STATUS.get(order["status"]) != status:
            raise OperationsError(409, "工单当前状态不支持此操作。")

        if status == "in_progress":
            if not order["assignee"]:
                raise OperationsError(400, "请先保存负责人再开始处理。")
            completion = None
            self.add_work_record(db, order["id"], "status", "开始处理", now, actor)
        else:
            completion = text_value(body, "completion", "完工说明", 1000, required=True)
            self.add_work_record(db, order["id"], "status", f"提交完工：{completion}", now, actor)
        db.execute("""
            UPDATE ops_work_order SET status = ?, completion = ?, completed_at = ?, updated_at = ?, revision = revision + 1
            WHERE id = ?
        """, (status, completion, now if completion else None, now, order["id"]))
