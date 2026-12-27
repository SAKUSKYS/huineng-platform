"""Private analysis workbooks in one customer database.

Plans and scenarios are user studies. They never update telemetry, settlement
or control. The HTTP layer authenticates the account and selects enabled pages.
"""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
import re
import sqlite3
from time import time_ns
from unicodedata import normalize

from assets import local_site, revision
from customer_accounts import AccountError, CURRENT_SITE_ID, CustomerAccounts


PLAN = "/api/analysis/plan"
RESPONSES = "/api/analysis/responses"
TEMPLATES = "/api/analysis/report-templates"
_SCOPE = {PLAN: {"point", "date"}, RESPONSES: {"point"}, TEMPLATES: set()}
ROUTES = {path: ("GET", "POST") for path in _SCOPE}
_ACTIONS = {PLAN: "analysis.plan.save", RESPONSES: "analysis.response.append",
            TEMPLATES: "analysis.templates.save"}
_FIELDS = {"energy", "peak", "peakTime", "minimum", "minimumTime", "average", "coverage", "count", "missing"}
_ZONE = timezone(timedelta(hours=8))
_DAY = 86_400_000
_MAX_TIME = 8_640_000_000_000_000 - _DAY
MAX_RESPONSES = 500


def _require(condition, message="分析记录格式不正确。"):
    if not condition:
        raise AccountError(message)


def _fields(value, required):
    _require(isinstance(value, dict) and value.keys() == required, "分析记录字段不完整或包含额外字段。")


def _name(value, limit):
    _require(isinstance(value, str))
    result = normalize("NFKC", value).strip()
    _require(result and result.isprintable() and len(result.encode("utf-16-le")) <= 2 * limit,
             f"名称须为 1 至 {limit} 个可显示字符。")
    return result


def _time(value, *, minute=False):
    pattern = r"[0-9]{4}-[0-9]{2}-[0-9]{2}" + (r"T[0-9]{2}:[0-9]{2}" if minute else "")
    _require(isinstance(value, str) and re.fullmatch(pattern, value), "日期或时刻格式无效。")
    try:
        local = datetime.fromisoformat(value).replace(tzinfo=_ZONE)
    except ValueError:
        raise AccountError("日期或时刻不存在。") from None
    return int((local - datetime(1970, 1, 1, tzinfo=timezone.utc)).total_seconds()) * 1000


def _number(value, low=-1e9, high=1e9):
    return type(value) in (float, int) and low <= value <= high


def _point(value, allowed):
    if not isinstance(value, str) or not value.endswith(".p") or value not in allowed:
        raise AccountError("本站没有该有功功率测点。", 404)


def _key(path, data, account, allowed, *, writing=False):
    if path not in ROUTES:
        raise AccountError("分析记录不存在。", 404)
    if not account or not account.get("id"):
        raise AccountError("请先登录本站账号。", 401)
    sites = account.get("siteScope")
    if ("analysis.view" not in account.get("permissions", ()) or account.get("mustChangePassword")
            or not account.get("enabled", True) or writing and account.get("sso")
            or not (sites == "all" or isinstance(sites, list) and CURRENT_SITE_ID in sites)):
        raise AccountError("当前账号没有本站分析权限。", 403)
    required = _SCOPE[path] | ({"siteId", "revision", "value"} if writing else set())
    if path == TEMPLATES and writing and isinstance(data, dict) and "knownIds" in data:
        required.add("knownIds")
    _fields(data, required)
    if writing:
        local_site(data)
    if path != TEMPLATES:
        _point(data["point"], allowed)
    if path == PLAN:
        _time(data["date"])
    return (account["id"], path, data.get("point", ""), data.get("date", ""))


def _plan(plan, day, prior, now):
    _fields(plan, {"createdAt", "updatedAt", "values", "baseline", "threshold"})
    for key in ("values", "baseline"):
        series = plan[key]
        _require(isinstance(series, list) and len(series) == 48 and any(p is not None for p in series)
                 and all(p is None or _number(p) for p in series), "请核对全天 48 个时段的功率值。")
    _require(_number(plan["threshold"], 0, 100), "偏差阈值须在 0% 至 100% 之间。")
    _require(all(type(plan[k]) is int and 0 <= plan[k] <= _MAX_TIME for k in ("createdAt", "updatedAt")))
    start = _time(day)
    if prior:
        if now < prior["updatedAt"]:
            raise AccountError("服务器时间早于上次保存，请核对时钟。", 409)
        if prior["createdAt"] < start <= now:
            raise AccountError("当日已开始，日前计划已锁定。", 409)
        if prior["baseline"] != plan["baseline"]:
            raise AccountError("首次编制的基线不可修改，请刷新后核对。", 409)
    # A historical trial is always stamped as such, even if a client backdates it.
    return dict(plan, createdAt=prior["createdAt"] if prior else now, updatedAt=now)


def _response(case, now):
    _fields(case, {"date", "from", "to", "basis", "compare", "target", "price",
                   "name", "readings", "capturedAt", "savedAt"})
    day = _time(case["date"])
    basis = case["basis"]
    _require(basis in ("mean", "date", "prior") and isinstance(case["compare"], str))
    if basis == "date":
        _require(_time(case["compare"]) < day, "基准日必须早于响应日。")
    elif case["compare"]:
        _time(case["compare"])
    _require(type(case["from"]) is int and type(case["to"]) is int and 0 <= case["from"] < case["to"] <= 48,
             "响应时段无效。")
    _require(_number(case["target"]) and case["target"] > 0 and _number(case["price"], 0, 1e6),
             "请核对削减目标与补贴单价。")
    _require(type(case["capturedAt"]) is int and 0 < case["capturedAt"] <= now
             and type(case["savedAt"]) is int and 0 < case["savedAt"] < _MAX_TIME, "响应记录时间无效。")
    _require(isinstance(case["readings"], list) and len(case["readings"]) == 48, "响应读数须包含 48 个时段。")
    for row in case["readings"]:
        _fields(row, {"actual", "baseline", "coverage", "complete", "samples"})
        _require(all(row[k] is None or _number(row[k]) for k in ("actual", "baseline"))
                 and type(row["complete"]) is bool and _number(row["coverage"], 0, 1)
                 and type(row["samples"]) is int and 0 <= row["samples"] <= 5, "响应读数或覆盖率无效。")
    return dict(case, name=_name(case["name"], 48), savedAt=now)


def _templates(items, allowed):
    _require(isinstance(items, list) and len(items) <= 30, "最多保存 30 个报表模板。")
    result, ids, names = [], set(), set()
    for item in items:
        _fields(item, {"id", "name", "enabled", "config"})
        code = item["id"]
        name = _name(item["name"], 40)
        _require(isinstance(code, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", code)
                 and type(item["enabled"]) is bool, "模板编号或启用状态无效。")
        _require(code not in ids and name.casefold() not in names, "模板编号或名称重复。")
        ids.add(code)
        names.add(name.casefold())
        cfg = item["config"]
        _fields(cfg, {"circuits", "fields", "granularity", "from", "to"})
        circuits, fields = cfg["circuits"], cfg["fields"]
        _require(isinstance(circuits, list) and 1 <= len(circuits) <= 12, "请选择 1 至 12 条回路。")
        for circuit in circuits:
            _point(circuit, allowed)
        _require(len(circuits) == len(set(circuits)), "不可重复选择同一条回路。")
        _require(isinstance(fields, list) and 1 <= len(fields) <= len(_FIELDS)
                 and all(isinstance(f, str) and f in _FIELDS for f in fields)
                 and len(fields) == len(set(fields)), "请核对报表字段。")
        _require(cfg["granularity"] in ("window", "hour", "day", "shift"), "请选择有效的统计粒度。")
        span = _time(cfg["to"], minute=True) - _time(cfg["from"], minute=True)
        _require(0 < span <= 7 * _DAY, "模板统计时长须在七日以内。")
        result.append(dict(item, name=name))
    return result


def _visible(template, allowed):
    return all(point in allowed for point in template["config"]["circuits"])


def _result(version, value):
    return dict(siteId=CURRENT_SITE_ID, revision=version, value=value)


class AnalysisRecords:
    def __init__(self, store):
        self.store = store
        with store.write() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS analysis_document (
                owner TEXT NOT NULL, kind TEXT NOT NULL, point TEXT NOT NULL, day TEXT NOT NULL,
                revision INTEGER NOT NULL, document TEXT NOT NULL,
                PRIMARY KEY(owner, kind, point, day)
            ) WITHOUT ROWID""")
            # Insert one immutable row per response, never overwrite a caller-supplied list.
            db.execute("""CREATE TABLE IF NOT EXISTS analysis_response (
                owner TEXT NOT NULL, point TEXT NOT NULL, revision INTEGER NOT NULL, document TEXT NOT NULL,
                PRIMARY KEY(owner, point, revision)
            ) WITHOUT ROWID""")

    @staticmethod
    def _load(db, key):
        owner, path, point, _ = key
        if path == RESPONSES:
            rows = db.execute("""SELECT revision, document FROM analysis_response
                                 WHERE owner=? AND point=? ORDER BY revision DESC""", (owner, point)).fetchall()
            return (rows[0][0] if rows else 0), [row[1] for row in rows]
        row = db.execute("""SELECT revision, document FROM analysis_document
                            WHERE owner=? AND kind=? AND point=? AND day=?""", key).fetchone()
        return (row[0], json.loads(row[1])) if row else (0, None if path == PLAN else [])

    def read(self, path, scope, account, allowed_points):
        key = _key(path, scope, account, allowed_points)
        with closing(sqlite3.connect(self.store.path.as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
            version, items = self._load(db, key)
        if path == RESPONSES:
            items = [json.loads(raw) for raw in items]
        elif path == TEMPLATES:
            items = [item for item in items if _visible(item, allowed_points)]
        return _result(version, items)

    def write(self, path, body, account, allowed_points):
        key = _key(path, body, account, allowed_points, writing=True)
        owner, _, point, day = key
        expected = revision(body, minimum=0)
        incoming = body["value"]
        if path == TEMPLATES:
            incoming = _templates(incoming, allowed_points)
        # DocumentStore.write reserves the writer before the revision check.
        # The records and their audit event must commit or roll back together.
        with self.store.write() as db:
            version, prior = self._load(db, key)
            if version != expected:
                raise AccountError("分析记录已更新，请刷新后核对。", 409)
            version += 1
            now = time_ns() // 1_000_000
            if path == RESPONSES:
                if len(prior) >= MAX_RESPONSES:
                    raise AccountError(f"本回路已存 {MAX_RESPONSES} 条响应记录，未覆盖历史记录。", 409)
                value = _response(incoming, now)
                db.execute("INSERT INTO analysis_response VALUES(?,?,?,?)",
                           (owner, point, version, json.dumps(value, allow_nan=False)))
                detail, target = value["date"], "需求响应"
            else:
                if path == PLAN:
                    value = stored = _plan(incoming, day, prior, now)
                    detail, target = day, "用电计划"
                else:
                    # A narrowed point inventory must neither disclose nor erase
                    # pre-existing templates for the now inaccessible circuits.
                    # An inventory expansion can uncover templates without changing
                    # the workbook revision. An older tab must not delete them.
                    known = body.get("knownIds", [])
                    _require(isinstance(known, list) and len(known) <= 30 and all(
                        isinstance(code, str) and len(code) <= 64 for code in known))
                    visible = [item["id"] for item in prior if _visible(item, allowed_points)]
                    if sorted(known) != sorted(visible):
                        raise AccountError("可见模板清单已变更，请重新加载。", 409)
                    hidden = [item for item in prior if not _visible(item, allowed_points)]
                    stored = incoming + hidden
                    _require(len(stored) <= 30, "最多保存 30 个报表模板。")
                    _require(len({t["id"] for t in stored}) == len(stored)
                             and len({t["name"].casefold() for t in stored}) == len(stored),
                             "模板编号或名称重复。")
                    value = incoming
                    detail, target = f"{len(value)} 个模板", "自定义报表"
                db.execute("""INSERT INTO analysis_document VALUES(?,?,?,?,?,?)
                             ON CONFLICT(owner,kind,point,day) DO UPDATE SET
                             revision=excluded.revision, document=excluded.document""",
                           (*key, version, json.dumps(stored, allow_nan=False)))
            CustomerAccounts.audit(db, "operation", _ACTIONS[path], account,
                                   target_id=point or "reports", target_label=target,
                                   detail=f"{detail} · 修订 {version}")
        if path == RESPONSES:
            value = [value, *(json.loads(raw) for raw in prior)]
        return _result(version, value)
