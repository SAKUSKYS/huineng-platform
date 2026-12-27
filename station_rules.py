"""Site-local threshold rules. Callers own the SQLite transaction and access checks."""

import json
from math import isfinite
import sqlite3
from types import SimpleNamespace
from uuid import uuid4

from gateway.model import DEVICE_NAMES, MEASURES
import calculated_points
from gateway.protocol import FRESH_MS, KNOWN_POINTS
from operations import STATION_ALARM_PREFIX


RULE_LIMIT = 100
RULE_FIELDS = {"id", "version", "name", "enabled", "pointId", "operator",
               "threshold", "recovery", "holdSeconds", "level"}
CONDITION_FIELDS = {"pointId", "operator", "threshold", "recovery"}
CONDITION_SET_VERSION = 1  # Checked by the deployment preflight before rolling back.
GROUP_LIMIT = 4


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
    # Existing rules keep their original contract. Each event owns its condition
    # set and source timestamps, independent of future edits to the live rule.
    for table in ("station_rule", "station_rule_event"):
        columns = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
        for column in ("condition_set", "observed"):
            if column not in columns:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {column} TEXT")
        if table == "station_rule_event" and "derived_snapshot" not in columns:
            db.execute("ALTER TABLE station_rule_event ADD COLUMN derived_snapshot TEXT")
            # Standalone rehearsal and downgrade checks may not have a point
            # catalogue. Only exact, still-verifiable revisions can be migrated.
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='calculated_point'").fetchone():
                groups = db.execute("""SELECT DISTINCT stream,condition_set FROM station_rule_event
                                       WHERE instr(condition_set,'calc-')""").fetchall()
                for stream, conditions in groups:
                    snapshot = _freeze_refs(db, stream, conditions)
                    if snapshot:
                        db.execute("""UPDATE station_rule_event SET derived_snapshot=?
                                      WHERE stream=? AND condition_set=?""", (snapshot, stream, conditions))


def _freeze_refs(db, stream, conditions):
    if not conditions or "calc-" not in conditions:
        return None
    refs = []
    for item in json.loads(conditions)["conditions"]:
        ref = item["pointId"]
        if not ref.startswith("calc-"):
            continue
        key, _, revision = ref.partition("@")
        row = db.execute("""SELECT name,formula,version FROM calculated_point
                            WHERE stream=? AND id=?""", (stream, key)).fetchone()
        if not row or str(row[2]) != revision:
            return None
        try:
            formula = calculated_points.Formula(row[1], dict.fromkeys(KNOWN_POINTS, SimpleNamespace(stream=stream)))
        except calculated_points.CalculationError:
            return None
        refs.append(dict(pointId=ref, name=row[0], unit=formula.unit, inputs=formula.keys))
    return json.dumps(refs, separators=(",", ":"), ensure_ascii=False) if refs else None


def _rows(db, sql, args):
    cur = db.cursor()
    cur.row_factory = sqlite3.Row
    return cur.execute(sql, args)


def _visible(row, permitted):
    return row["point_id"] in permitted and (not row["condition_set"] or all(
        item["pointId"] in permitted for item in json.loads(row["condition_set"])["conditions"]))


def _event_scope(row, permitted, include_derived):
    # Never add archived references to the editable catalogue. The original
    # physical inputs must all still be visible to this account and site.
    refs = json.loads(row["derived_snapshot"] or "[]")
    if refs:
        if not include_derived or permitted is None or any(not set(r["inputs"]) <= permitted for r in refs):
            return None
        permitted = permitted.union(r["pointId"] for r in refs)
    elif row["condition_set"] and "calc-" in row["condition_set"]:
        return None
    if permitted is not None and not _visible(row, permitted):
        return None
    return [{k: r[k] for k in ("pointId", "name", "unit")} for r in refs]


def alarm_evidence(db, stream, alarm_id, permitted=None, *, include_derived=False):
    """Read the immutable trigger definition, even if the rule has since been edited or deleted."""
    row = _rows(db, """
        SELECT raised.*, ended.kind AS end_kind, ended.value AS end_value,
               ended.actor AS closed_by, ended.reason AS end_reason, ended.observed AS end_samples
        FROM station_rule_event AS raised
        LEFT JOIN station_rule_event AS ended ON ended.alarm_id=raised.alarm_id
            AND ended.stream=raised.stream AND ended.kind IN ('recovery','disabled')
        WHERE raised.kind='trigger' AND raised.stream=? AND raised.alarm_id=?
    """, (stream, alarm_id)).fetchone()
    if row is None or (permitted is not None and row["point_id"] not in permitted):
        return {}
    manual = row["end_kind"] == "disabled"
    refs = _event_scope(row, permitted, include_derived)
    if refs is None:
        return {"closedManually": True} if manual else {}
    result = dict(stationRule=dict(
        id=row["rule_id"], name=row["rule_name"], version=row["version"], operator=row["operator"],
        threshold=row["threshold"], recovery=row["recovery"], holdSeconds=row["hold_seconds"],
        triggerValue=row["value"], endValue=row["end_value"],
        closedBy=row["closed_by"] if manual else None, reason=row["end_reason"] if manual else None))
    if row["condition_set"]:
        result["stationRule"].update(json.loads(row["condition_set"]),
                                     triggerReadings=json.loads(row["observed"]),
                                     endReadings=json.loads(row["end_samples"]) if row["end_samples"] else None)
    if manual:
        result["closedManually"] = True
    if refs:
        result["stationRule"]["derived"] = refs
    return result


def _record(db, rule, kind, at, actor, *, value=None, alarm_id=None, reason=None, observed=None):
    db.execute("""
        INSERT INTO station_rule_event(stream,rule_id,rule_name,version,point_id,level,kind,
            time,value,alarm_id,actor,operator,threshold,recovery,hold_seconds,reason,condition_set,observed,derived_snapshot)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    """, (rule["stream"], rule["id"], rule["name"], rule["version"], rule["point_id"],
          rule["level"], kind, at, value, alarm_id, actor, rule["operator"],
          rule["threshold"], rule["recovery"], rule["hold_seconds"], reason, rule["condition_set"], observed,
          _freeze_refs(db, rule["stream"], rule["condition_set"])))


def _definition(row):
    return dict(version=row["version"], pointId=row["point_id"], operator=row["operator"],
                threshold=row["threshold"], recovery=row["recovery"], holdSeconds=row["hold_seconds"],
                level=row["level"], alarmId=(STATION_ALARM_PREFIX + str(row["alarm_id"])
                                              if row["alarm_id"] is not None else None),
                **(json.loads(row["condition_set"]) if row["condition_set"] else {}))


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
    result = dict(_definition(row), id=row["id"], name=row["name"], enabled=bool(row["enabled"]),
                state=state, since=row["since"] if state in ("active", "pending") else None,
                sampleTime=row["sample_time"] if fresh else None, value=row["value"] if fresh else None,
                updatedAt=row["updated_at"], updatedBy=row["updated_by"])
    if row["condition_set"]:
        result["readings"] = json.loads(row["observed"]) if fresh else None
    return result


def read_rules(db, stream, permitted, now, *, include_derived=False):
    visible = sorted(KNOWN_POINTS.intersection(permitted))
    if not visible:
        return dict(rules=[], events=[])
    rules = [_public_rule(row, now) for row in _rows(
        db, "SELECT * FROM station_rule WHERE stream=? ORDER BY updated_at DESC, id", (stream,))
        if _visible(row, permitted)]
    marks = ",".join("?" for _ in visible)
    events = []
    for row in _rows(db, f"""SELECT * FROM station_rule_event WHERE stream=? AND point_id IN ({marks})
                             ORDER BY id DESC LIMIT 100""", (stream, *visible)):
        refs = _event_scope(row, permitted, include_derived)
        if refs is None:
            continue
        events.append(dict(_definition(row), id="event-" + str(row["id"]), ruleId=row["rule_id"],
                           ruleName=row["rule_name"], kind=row["kind"], time=row["time"],
                           value=row["value"], actor=row["actor"], reason=row["reason"]))
        if row["observed"]:
            events[-1]["readings"] = json.loads(row["observed"])
        if refs:
            events[-1]["derived"] = refs
    return dict(rules=rules, events=events)


def _text(value, limit, field):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or not value.isprintable():
        raise RuleError(f"{field}必须为 1 至 {limit} 个可打印字符。")
    return value.strip()


def _condition(rule, permitted, secondary=False):
    point = rule["pointId"]
    if (not isinstance(point, str) or point not in permitted
            or (point not in KNOWN_POINTS and not (secondary and point.startswith("calc-")))):
        raise RuleError("请选择本站可用的测点。")
    if rule["operator"] not in ("gt", "lt"):
        raise RuleError("比较方向无效。")
    high, low = rule["threshold"], rule["recovery"]
    if any(type(v) not in (int, float) or not -1e9 <= v <= 1e9 or not isfinite(v) for v in (high, low)):
        raise RuleError("触发值和恢复值必须是 ±10 亿以内的有限数值。")
    if (rule["operator"] == "gt" and low > high) or (rule["operator"] == "lt" and low < high):
        raise RuleError("高限恢复值不能高于触发值，低限恢复值不能低于触发值。")
    return point


def _validate(rule, permitted):
    if not isinstance(rule, dict) or rule.keys() not in (RULE_FIELDS, RULE_FIELDS | {"logic", "conditions"}):
        raise RuleError("规则字段不完整或包含未知字段。")
    if type(rule["enabled"]) is not bool:
        raise RuleError("启用状态无效。")
    if type(rule["holdSeconds"]) is not int or not 0 <= rule["holdSeconds"] <= 3600:
        raise RuleError("保持时间必须为 0 至 3600 的整数秒。")
    if type(rule["level"]) is not int or rule["level"] not in (1, 2, 3):
        raise RuleError("告警级别无效。")
    seen = {_condition(rule, permitted)}
    logic, extra = rule.get("logic", "all"), rule.get("conditions", [])
    if logic not in ("all", "any") or not isinstance(extra, list) or len(extra) >= GROUP_LIMIT:
        raise RuleError("请选择全部或任一条件，最多支持 4 个测点。")
    for item in extra:
        if not isinstance(item, dict) or item.keys() != CONDITION_FIELDS:
            raise RuleError("附加条件字段无效。")
        point = _condition(item, permitted, secondary=True)
        if point in seen:
            raise RuleError("组合规则中的测点不能重复。")
        seen.add(point)
    group = json.dumps(dict(logic=logic, conditions=extra), separators=(",", ":")) if extra else None
    return _text(rule["name"], 60, "规则名称"), group


def _find(db, stream, key, permitted):
    row = _rows(db, "SELECT * FROM station_rule WHERE stream=? AND id=?", (stream, key)).fetchone()
    if not row or not _visible(row, permitted):
        raise RuleError("找不到该规则。", 404)
    return row


def change_rule(db, stream, permitted, body, now, actor, *, include_derived=False):
    action = body.get("action") if isinstance(body, dict) else None
    fields = ("id", "version", "action")
    if action == "save" and set(body) == {"action", "rule"}:
        data = body["rule"]
        name, group = _validate(data, permitted)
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
        if action == "save" and old["condition_set"] and "conditions" not in data:
            raise RuleError("请使用支持组合条件的页面编辑此规则。", 409)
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
                      since=NULL, alarm_id=NULL, valid_until=NULL, sample_time=NULL, value=NULL, observed=NULL WHERE id=?""",
                   (now, actor, key))
        _record(db, _find(db, stream, key, permitted), "disabled", now, actor,
                alarm_id=old["alarm_id"], reason=reason)
    else:
        values = (name, data["enabled"], data["pointId"], data["operator"], data["threshold"],
                  data["recovery"], data["holdSeconds"], data["level"], now, actor, group)
        if creating:
            db.execute("""INSERT INTO station_rule(name,enabled,point_id,operator,threshold,recovery,
                          hold_seconds,level,updated_at,updated_by,condition_set,id,stream,version)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1)""", (*values, key, stream))
            kind = "created"
        else:
            db.execute("""UPDATE station_rule SET name=?,enabled=?,point_id=?,operator=?,threshold=?,
                          recovery=?,hold_seconds=?,level=?,updated_at=?,updated_by=?,version=version+1,
                          condition_set=?,observed=NULL,sample_time=NULL,value=NULL,since=NULL,valid_until=NULL
                          WHERE id=?""", (*values, key))
            kind = "disabled" if old["enabled"] and not data["enabled"] else "updated"
        _record(db, _find(db, stream, key, permitted), kind, now, actor)
    return read_rules(db, stream, permitted, now, include_derived=include_derived)


def _trigger(db, rule, at, value, observed):
    device, measure = rule["point_id"].split(".")
    name, unit = MEASURES[measure]
    relation = "高于" if rule["operator"] == "gt" else "低于"
    label = f'{rule["name"]} · {name} {value} {unit} {relation} {rule["threshold"]} {unit}'.strip()
    if observed:
        group = json.loads(rule["condition_set"])
        match = "全部满足" if group["logic"] == "all" else "任一满足"
        label = f'{rule["name"]} · {1 + len(group["conditions"])} 项条件 · {match}'
    alarm = db.execute("""
        INSERT INTO simulation_alarm(point_id, device, message, level, start) VALUES (?,?,?,?,?)
    """, (rule["point_id"], DEVICE_NAMES[device], label, rule["level"], at)).lastrowid
    db.execute("INSERT INTO received_alarm(alarm_id, stream) VALUES (?,?)", (alarm, rule["stream"]))
    _record(db, rule, "trigger", at, "站端采集", value=value, alarm_id=alarm, observed=observed)
    return alarm


def disconnect(db, stream):
    # Losing communications disproves continuity, not the active alarm.
    db.execute("""UPDATE station_rule SET valid_until=NULL,
                  since=CASE WHEN alarm_id IS NULL THEN NULL ELSE since END
                  WHERE stream=? AND valid_until IS NOT NULL""", (stream,))


def _at_primary(rule, permitted, samples, old, arrival):
    """Join only fresh inputs at or before the primary device timestamp.

    When meters report asynchronously, a later secondary reading must not be
    used to explain an earlier primary sample. At most the prior live frame
    can supply its as-of value. Missing inputs are never filled in.
    """
    group = json.loads(rule["condition_set"])
    anchor = samples[rule["point_id"]]
    observed = {rule["point_id"]: anchor}
    crossed = []
    recovered = []
    primary = dict(pointId=rule["point_id"], operator=rule["operator"],
                   threshold=rule["threshold"], recovery=rule["recovery"])
    for condition in [primary, *group["conditions"]]:
        point = condition["pointId"]
        pair = samples.get(point) if point in permitted else None
        if pair and pair[0] > anchor[0]:
            pair = old.get(point)
        if (not pair or pair[0] < rule["updated_at"] or pair[0] > anchor[0]
                or arrival - pair[0] >= FRESH_MS):
            return None
        observed[point] = pair
        high = condition["operator"] == "gt"
        crossed.append(pair[1] > condition["threshold"] if high else pair[1] < condition["threshold"])
        recovered.append(pair[1] <= condition["recovery"] if high else pair[1] >= condition["recovery"])
    if group["logic"] == "all":
        return observed, all(crossed), any(recovered)
    return observed, any(crossed), all(recovered)


def evaluate(db, stream, permitted, sent, arrival, samples, old, stale_ms, store=None):
    """Process only live samples in the frame commit. Return history boundary points."""
    edges = set()
    updates = []
    rules = list(_rows(db, "SELECT * FROM station_rule WHERE stream=? AND enabled=1", (stream,)))
    derived = {}
    if store and any("calc-" in (r["condition_set"] or "") for r in rules):
        derived = calculated_points.rule_inputs(db, store, permitted)
        samples = dict(samples)
        permitted = permitted.union(derived)
        for key, (_, formula) in derived.items():
            # No mixing devices across sample times or live and replay frames.
            if not all(k in samples for k in formula.keys) or len({samples[k][0] for k in formula.keys}) != 1:
                continue
            at, value, reason = calculated_points._evaluate(formula, samples, sent, arrival)
            if not reason:
                samples[key] = (at, value)
    for rule in rules:
        point = rule["point_id"]
        pair = samples.get(point) if point in permitted else None
        alarm = rule["alarm_id"]
        since = rule["since"]
        last = rule["sample_time"]
        until = rule["valid_until"]
        continuous = until is not None and arrival < until
        group = _at_primary(rule, permitted, samples, old, arrival) if pair and rule["condition_set"] else None
        previous = rule["observed"]
        if not pair or pair[0] < rule["updated_at"] or (rule["condition_set"] and not group):
            if until is not None:
                updates.append((last, rule["value"], None, since if alarm else None, alarm, previous, rule["id"]))
            continue
        at, value = pair
        repeated = (last is not None and at <= last) or (point in old and old[point][0] == at)
        if group:
            inputs, crossed, recovered = group
            prior = json.loads(previous) if previous else {}
            earliest = min(p[0] for p in inputs.values())
            # All devices must advance before an alarm can start or recover.
            # A contradictory observation can cancel a pending hold immediately.
            repeated |= any(p[0] <= prior[key][0] for key, p in inputs.items() if key in prior)
        else:
            earliest = at
            high = rule["operator"] == "gt"
            crossed = value > rule["threshold"] if high else value < rule["threshold"]
            recovered = value <= rule["recovery"] if high else value >= rule["recovery"]
        deadline = min(sent + stale_ms, earliest + FRESH_MS)
        # An old sample in a new heartbeat cannot start or complete a hold.
        # A heartbeat after an interruption cannot revalidate a stale point.
        if repeated:
            if continuous:
                if group and prior:
                    deadline = min(deadline, min(p[0] for p in prior.values()) + FRESH_MS)
                if not alarm and not crossed:
                    since = None
                if deadline > until or since != rule["since"]:
                    updates.append((last, rule["value"], max(deadline, until), since, alarm, previous, rule["id"]))
            elif until is not None:
                updates.append((last, rule["value"], None, since if alarm else None, alarm, previous, rule["id"]))
            continue

        observed = json.dumps(inputs, separators=(",", ":")) if group else None
        boundary = inputs.keys() if group else (point,)
        if alarm is not None:
            if recovered:
                db.execute("UPDATE simulation_alarm SET end=? WHERE id=? AND end IS NULL", (at, alarm))
                _record(db, rule, "recovery", at, "站端采集", value=value, alarm_id=alarm, observed=observed)
                since = alarm = None
                edges.update(boundary)
        else:
            if not crossed:
                since = None
            else:
                if since is None or not continuous:
                    since = at
                if not rule["hold_seconds"] or earliest - since >= rule["hold_seconds"] * 1000:
                    alarm = _trigger(db, rule, at, value, observed)
                    since = at
                    edges.update(boundary)
        updates.append((at, value, deadline, since, alarm, observed, rule["id"]))
    if updates:
        db.executemany("""UPDATE station_rule SET sample_time=?,value=?,valid_until=?,
                          since=?,alarm_id=?,observed=? WHERE id=?""", updates)
    for key in edges.intersection(derived):
        edges.remove(key)
        edges.update(derived[key][1].keys)
    return edges
