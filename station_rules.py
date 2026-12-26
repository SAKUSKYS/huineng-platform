"""Site-local threshold rules. Callers own the SQLite transaction and access checks."""

from math import isfinite
import sqlite3
from uuid import uuid4

from gateway.model import DEVICE_NAMES, MEASURES
from gateway.protocol import FRESH_MS, KNOWN_POINTS
from operations import STATION_ALARM_PREFIX


RULE_LIMIT = 100
RULE_FIELDS = {"id", "version", "name", "enabled", "pointId", "operator",
               "threshold", "recovery", "holdSeconds", "level"}


class RuleError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def ensure_schema(db):
    db.execute("""
        CREATE TABLE IF NOT EXISTS station_rule (
            id TEXT PRIMARY KEY, stream INTEGER NOT NULL, version INTEGER NOT NULL,
            name TEXT NOT NULL, enabled INTEGER NOT NULL, point_id TEXT NOT NULL,
            operator TEXT NOT NULL, threshold REAL NOT NULL, recovery REAL NOT NULL,
            hold_seconds INTEGER NOT NULL, level INTEGER NOT NULL,
            updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL,
            sample_time INTEGER, value REAL, valid_until INTEGER, since INTEGER,
            alarm_id INTEGER REFERENCES simulation_alarm(id)
        ) WITHOUT ROWID
    """)
    db.execute("CREATE INDEX IF NOT EXISTS station_rule_stream ON station_rule(stream, enabled)")
    # The immutable trigger row maps each alarm to its originating rule, even
    # after deletion. The shared alarm and work order schemas do not change.
    db.execute("""
        CREATE TABLE IF NOT EXISTS station_rule_event (
            id INTEGER PRIMARY KEY AUTOINCREMENT, stream INTEGER NOT NULL,
            rule_id TEXT NOT NULL, rule_name TEXT NOT NULL, version INTEGER NOT NULL,
            point_id TEXT NOT NULL, level INTEGER NOT NULL, kind TEXT NOT NULL,
            time INTEGER NOT NULL, value REAL, alarm_id INTEGER REFERENCES simulation_alarm(id),
            actor TEXT NOT NULL, operator TEXT NOT NULL, threshold REAL NOT NULL,
            recovery REAL NOT NULL, hold_seconds INTEGER NOT NULL, reason TEXT
        )
    """)
    db.execute("CREATE INDEX IF NOT EXISTS station_rule_stream_events ON station_rule_event(stream, id)")
    db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS station_rule_source
                  ON station_rule_event(alarm_id) WHERE kind='trigger'""")
    db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS station_rule_end
                  ON station_rule_event(alarm_id) WHERE kind IN ('recovery','disabled')""")


def _rows(db, sql, args):
    cur = db.cursor()
    cur.row_factory = sqlite3.Row
    return cur.execute(sql, args)


def alarm_evidence(db, stream, alarm_id):
    """Read the immutable trigger definition, even if the rule has since been edited or deleted."""
    row = _rows(db, """
        SELECT raised.*, ended.kind AS end_kind, ended.value AS end_value,
               ended.actor AS closed_by, ended.reason AS end_reason
        FROM station_rule_event AS raised
        LEFT JOIN station_rule_event AS ended ON ended.alarm_id=raised.alarm_id
            AND ended.stream=raised.stream AND ended.kind IN ('recovery','disabled')
        WHERE raised.kind='trigger' AND raised.stream=? AND raised.alarm_id=?
    """, (stream, alarm_id)).fetchone()
    if row is None:
        return {}
    manual = row["end_kind"] == "disabled"
    result = dict(stationRule=dict(
        id=row["rule_id"], name=row["rule_name"], version=row["version"], operator=row["operator"],
        threshold=row["threshold"], recovery=row["recovery"], holdSeconds=row["hold_seconds"],
        triggerValue=row["value"], endValue=row["end_value"],
        closedBy=row["closed_by"] if manual else None, reason=row["end_reason"] if manual else None))
    if manual:
        result["closedManually"] = True
    return result


def _record(db, rule, kind, at, actor, *, value=None, alarm_id=None, reason=None):
    db.execute("""
        INSERT INTO station_rule_event(stream,rule_id,rule_name,version,point_id,level,kind,
            time,value,alarm_id,actor,operator,threshold,recovery,hold_seconds,reason)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    """, (rule["stream"], rule["id"], rule["name"], rule["version"], rule["point_id"],
          rule["level"], kind, at, value, alarm_id, actor, rule["operator"],
          rule["threshold"], rule["recovery"], rule["hold_seconds"], reason))


def _definition(row):
    return dict(version=row["version"], pointId=row["point_id"], operator=row["operator"],
                threshold=row["threshold"], recovery=row["recovery"], holdSeconds=row["hold_seconds"],
                level=row["level"], alarmId=(STATION_ALARM_PREFIX + str(row["alarm_id"])
                                              if row["alarm_id"] is not None else None))


def _public_rule(row, now):
    fresh = row["valid_until"] is not None and row["sample_time"] <= now < row["valid_until"]
    if not row["enabled"]:
        state = "disabled"
    elif row["alarm_id"] is not None:
        state = "active"
    elif not fresh:
        state = "waiting"
    else:
        state = "pending" if row["since"] is not None else "normal"
    return dict(_definition(row), id=row["id"], name=row["name"], enabled=bool(row["enabled"]),
                state=state, since=row["since"] if state in ("active", "pending") else None,
                sampleTime=row["sample_time"] if fresh else None, value=row["value"] if fresh else None,
                updatedAt=row["updated_at"], updatedBy=row["updated_by"])


def read_rules(db, stream, permitted, now):
    visible = sorted(KNOWN_POINTS.intersection(permitted))
    if not visible:
        return dict(rules=[], events=[])
    rules = [_public_rule(row, now) for row in _rows(
        db, "SELECT * FROM station_rule WHERE stream=? ORDER BY updated_at DESC, id", (stream,))
        if row["point_id"] in permitted]
    marks = ",".join("?" for _ in visible)
    events = []
    for row in _rows(db, f"""SELECT * FROM station_rule_event WHERE stream=? AND point_id IN ({marks})
                             ORDER BY id DESC LIMIT 100""", (stream, *visible)):
        events.append(dict(_definition(row), id="event-" + str(row["id"]), ruleId=row["rule_id"],
                           ruleName=row["rule_name"], kind=row["kind"], time=row["time"],
                           value=row["value"], actor=row["actor"], reason=row["reason"]))
    return dict(rules=rules, events=events)


def _text(value, limit, field):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or not value.isprintable():
        raise RuleError(f"{field}必须为 1 至 {limit} 个可打印字符。")
    return value.strip()


def _validate(rule, permitted):
    if not isinstance(rule, dict) or rule.keys() != RULE_FIELDS:
        raise RuleError("规则字段不完整或包含未知字段。")
    point = rule["pointId"]
    if not isinstance(point, str) or point not in permitted or point not in KNOWN_POINTS:
        raise RuleError("请选择本站可用的测点。")
    if type(rule["enabled"]) is not bool or rule["operator"] not in ("gt", "lt"):
        raise RuleError("启用状态或比较方向无效。")
    if type(rule["holdSeconds"]) is not int or not 0 <= rule["holdSeconds"] <= 3600:
        raise RuleError("保持时间必须为 0 至 3600 的整数秒。")
    if type(rule["level"]) is not int or rule["level"] not in (1, 2, 3):
        raise RuleError("告警级别无效。")
    high, low = rule["threshold"], rule["recovery"]
    if any(type(v) not in (int, float) or not -1e9 <= v <= 1e9 or not isfinite(v) for v in (high, low)):
        raise RuleError("触发值和恢复值必须是 ±10 亿以内的有限数值。")
    if (rule["operator"] == "gt" and low > high) or (rule["operator"] == "lt" and low < high):
        raise RuleError("高限恢复值不能高于触发值，低限恢复值不能低于触发值。")
    return _text(rule["name"], 60, "规则名称")


def _find(db, stream, key, permitted):
    row = _rows(db, "SELECT * FROM station_rule WHERE stream=? AND id=?", (stream, key)).fetchone()
    if not row or row["point_id"] not in permitted:
        raise RuleError("找不到该规则。", 404)
    return row


def change_rule(db, stream, permitted, body, now, actor):
    action = body.get("action") if isinstance(body, dict) else None
    fields = ("id", "version", "action")
    if action == "save" and set(body) == {"action", "rule"}:
        data = body["rule"]
        name = _validate(data, permitted)
    elif ((action == "delete" and set(body) == set(fields))
          or (action == "disable" and set(body) == {*fields, "reason"})):
        data = body
    else:
        raise RuleError("规则操作或请求字段无效。")
    key, version = data["id"], data["version"]
    creating = action == "save" and key is None
    if type(version) is not int or (version != 0 if creating else version < 1):
        raise RuleError("规则版本无效。")
    if creating:
        count = db.execute("SELECT count(*) FROM station_rule WHERE stream=?", (stream,)).fetchone()[0]
        if count >= RULE_LIMIT:
            raise RuleError(f"每条采集流最多配置 {RULE_LIMIT} 条规则。", 409)
        key = "rule-" + uuid4().hex
    else:
        if not isinstance(key, str) or not 1 <= len(key) <= 64:
            raise RuleError("规则编号无效。")
        old = _find(db, stream, key, permitted)
        if old["version"] != version:
            raise RuleError("规则已变更，请刷新后重试。", 409)
        if old["alarm_id"] is not None and action != "disable":
            raise RuleError("告警尚未恢复，请等待实测恢复或填写原因后人工停用。", 409)
        if old["alarm_id"] is None and action == "disable":
            raise RuleError("当前没有活动告警，请刷新规则状态。", 409)

    if action == "delete":
        _record(db, old, "deleted", now, actor)
        db.execute("DELETE FROM station_rule WHERE id=?", (key,))
    elif action == "disable":
        reason = _text(body["reason"], 120, "停用原因")
        db.execute("""UPDATE simulation_alarm SET end=max(start, ?), message=message || '（规则已人工停用）'
                      WHERE id=? AND end IS NULL""", (now, old["alarm_id"]))
        db.execute("""UPDATE station_rule SET enabled=0, version=version+1, updated_at=?, updated_by=?,
                      since=NULL, alarm_id=NULL, valid_until=NULL, sample_time=NULL, value=NULL WHERE id=?""",
                   (now, actor, key))
        _record(db, _find(db, stream, key, permitted), "disabled", now, actor,
                alarm_id=old["alarm_id"], reason=reason)
    else:
        values = (name, data["enabled"], data["pointId"], data["operator"], data["threshold"],
                  data["recovery"], data["holdSeconds"], data["level"], now, actor)
        if creating:
            db.execute("""INSERT INTO station_rule(name,enabled,point_id,operator,threshold,recovery,
                          hold_seconds,level,updated_at,updated_by,id,stream,version)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)""", (*values, key, stream))
            kind = "created"
        else:
            db.execute("""UPDATE station_rule SET name=?,enabled=?,point_id=?,operator=?,threshold=?,
                          recovery=?,hold_seconds=?,level=?,updated_at=?,updated_by=?,version=version+1,
                          sample_time=NULL,value=NULL,since=NULL,valid_until=NULL WHERE id=?""", (*values, key))
            kind = "disabled" if old["enabled"] and not data["enabled"] else "updated"
        _record(db, _find(db, stream, key, permitted), kind, now, actor)
    return read_rules(db, stream, permitted, now)


def _trigger(db, rule, at, value):
    device, measure = rule["point_id"].split(".")
    name, unit = MEASURES[measure]
    relation = "高于" if rule["operator"] == "gt" else "低于"
    label = f'{rule["name"]} · {name} {value} {unit} {relation} {rule["threshold"]} {unit}'.strip()
    alarm = db.execute("""
        INSERT INTO simulation_alarm(point_id, device, message, level, start) VALUES (?,?,?,?,?)
    """, (rule["point_id"], DEVICE_NAMES[device], label, rule["level"], at)).lastrowid
    db.execute("INSERT INTO received_alarm(alarm_id, stream) VALUES (?,?)", (alarm, rule["stream"]))
    _record(db, rule, "trigger", at, "站端采集", value=value, alarm_id=alarm)
    return alarm


def disconnect(db, stream):
    # Losing communications disproves continuity, not the active alarm.
    db.execute("""UPDATE station_rule SET valid_until=NULL,
                  since=CASE WHEN alarm_id IS NULL THEN NULL ELSE since END
                  WHERE stream=? AND valid_until IS NOT NULL""", (stream,))


def evaluate(db, stream, permitted, sent, arrival, samples, old, stale_ms):
    """Process only live samples in the frame commit. Return history boundary points."""
    edges = set()
    updates = []
    for rule in _rows(db, "SELECT * FROM station_rule WHERE stream=? AND enabled=1", (stream,)):
        point = rule["point_id"]
        pair = samples.get(point) if point in permitted else None
        alarm = rule["alarm_id"]
        since = rule["since"]
        last = rule["sample_time"]
        until = rule["valid_until"]
        continuous = until is not None and arrival < until
        if not pair or pair[0] < rule["updated_at"]:
            if until is not None:
                updates.append((last, rule["value"], None, since if alarm else None, alarm, rule["id"]))
            continue
        at, value = pair
        deadline = min(sent + stale_ms, at + FRESH_MS)
        # An old sample in a new heartbeat cannot start or complete a hold.
        # A heartbeat after an interruption cannot revalidate a stale point.
        if (last is not None and at <= last) or (point in old and old[point][0] == at):
            if continuous and at == last and deadline > until:
                updates.append((last, rule["value"], deadline, since, alarm, rule["id"]))
            elif not continuous and until is not None:
                updates.append((last, rule["value"], None, since if alarm else None, alarm, rule["id"]))
            continue

        high = rule["operator"] == "gt"
        if alarm is not None:
            recovered = value <= rule["recovery"] if high else value >= rule["recovery"]
            if recovered:
                db.execute("UPDATE simulation_alarm SET end=? WHERE id=? AND end IS NULL", (at, alarm))
                _record(db, rule, "recovery", at, "站端采集", value=value, alarm_id=alarm)
                since = alarm = None
                edges.add(point)
        else:
            crossed = value > rule["threshold"] if high else value < rule["threshold"]
            if not crossed:
                since = None
            else:
                if since is None or not continuous:
                    since = at
                if at - since >= rule["hold_seconds"] * 1000:
                    alarm = _trigger(db, rule, at, value)
                    since = at
                    edges.add(point)
        updates.append((at, value, deadline, since, alarm, rule["id"]))
    if updates:
        db.executemany("""UPDATE station_rule SET sample_time=?,value=?,valid_until=?,
                          since=?,alarm_id=? WHERE id=?""", updates)
    return edges
