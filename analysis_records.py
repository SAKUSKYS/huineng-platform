"""Private analysis workbooks in one customer database.

Plans and scenarios are user studies. They never update telemetry, settlement
or control. The HTTP layer authenticates the account and selects enabled pages.
"""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
import re
import sqlite3
from time import time_ns
from unicodedata import normalize

from assets import local_site, revision
from customer_accounts import AccountError, CURRENT_SITE_ID, CustomerAccounts
from gateway.model import MEASURES


PLAN = "/api/analysis/plan"
RESPONSES = "/api/analysis/responses"
TEMPLATES = "/api/analysis/report-templates"
TARIFFS = "/api/analysis/tariffs"
ELECTRICITY_BILL = "/api/analysis/electricity-bill"
ELECTRICITY_YEAR = "/api/analysis/electricity-year"
BENCHMARK = "/api/analysis/benchmark"
EFFICIENCY = "/api/analysis/efficiency"
SOLAR = "/api/analysis/solar-options"
STORAGE = "/api/analysis/storage-options"
DASHBOARDS = "/api/analysis/dashboards"
_SETTINGS = {TARIFFS: "分时电价", SOLAR: "光伏测算参数", STORAGE: "储能测算参数"}
_SCOPE = {PLAN: {"point", "date"}, ELECTRICITY_BILL: {"point", "date"},
          ELECTRICITY_YEAR: {"point", "year"},
          RESPONSES: {"point"}, TEMPLATES: set(), BENCHMARK: set(), EFFICIENCY: {"point"},
          TARIFFS: set(), SOLAR: {"source"}, STORAGE: {"source"}, DASHBOARDS: set()}
ROUTES = {path: ("GET",) if path == ELECTRICITY_YEAR else ("GET", "POST") for path in _SCOPE}
PERMISSIONS = {path: "monitor.view" if path == DASHBOARDS else "analysis.view" for path in ROUTES}
_ACTIONS = {PLAN: "analysis.plan.save", RESPONSES: "analysis.response.append",
            ELECTRICITY_BILL: "analysis.electricity-bill.save",
            BENCHMARK: "analysis.benchmark.save", EFFICIENCY: "analysis.efficiency.save",
            TEMPLATES: "analysis.templates.save", TARIFFS: "analysis.tariffs.save",
            SOLAR: "analysis.solar.save", STORAGE: "analysis.storage.save", DASHBOARDS: "analysis.dashboards.save"}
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


_STANDARD = frozenset(("峰", "平", "谷"))
_LEVELS = _STANDARD | {"尖峰", "深谷"}


def _rates(values, kinds):
    _fields(values, kinds)
    _require(all(_number(n, 0, 10000) for n in values.values()), "单价须在 0 到 10000 元/kWh 之间。")


def _bands(items, kinds):
    _require(isinstance(items, list) and 1 <= len(items) <= 96, "请设置 1 至 96 个连续时段。")
    for item in items:
        _fields(item, {"start", "end", "kind"})
        for field in ("start", "end"):
            clock = item[field]
            _require(isinstance(clock, str) and (field == "end" and clock == "24:00" or
                     re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", clock)), "时段格式应为 HH:mm。")
        _require(isinstance(item["kind"], str) and item["kind"] in kinds and item["start"] < item["end"],
                 "无效的电价类别或时段。")
    next_start = "00:00"
    for item in sorted(items, key=lambda band: band["start"]):
        _require(item["start"] == next_start, "时段有重叠或空档。")
        next_start = item["end"]
    _require(next_start == "24:00", "时段未覆盖全天。")


def _tariffs(data):
    _fields(data, {"plan", "book"})
    plan, book = data["plan"], data["book"]
    if plan is not None:
        _fields(plan, {"rates", "bands"})
        _rates(plan["rates"], _STANDARD)
        _bands(plan["bands"], _STANDARD)
    if book is None:
        return
    _fields(book, {"current", "alternative"})
    for side, rules in book.items():
        _require(isinstance(rules, list) and len(rules) <= 100 and (side == "current" or rules),
                 "每组最多 100 条规则，备选方案须有默认规则。")
        names, periods = set(), set()
        for index, rule in enumerate(rules):
            _fields(rule, {"name", "scope", "from", "to", "flat", "rates", "bands"})
            name = _name(rule["name"], 24)
            scope, start, end = rule["scope"], rule["from"], rule["to"]
            _require(scope in ("base", "date", "range") and type(rule["flat"]) is bool)
            _require((scope == "base") == (side == "alternative" and index == 0), "默认规则位置有误。")
            _require(isinstance(start, str) and isinstance(end, str))
            if start:
                _time(start)
            if end:
                _time(end)
            if scope == "base":
                _require(not start and not end)
            elif scope == "date":
                _require(start and not end)
            else:
                _require((start or end) and (not start or not end or start <= end), "请核对生效日期范围。")
            period = (scope, start, end)
            _require(name not in names and period not in periods, "规则名称或生效日期重复。")
            names.add(name)
            periods.add(period)
            _rates(rule["rates"], _LEVELS)
            _bands(rule["bands"], _LEVELS)


# A bill worksheet stores the user's inputs, never a calculated total or an
# instruction to update tariffs. Retain the exact decimal text for later review.
_BILL_FIELDS = {
    # field: (label, decimal places, lower bound, upper bound)
    "capacity": ("计费容量", 3, 0, 10**7),
    "capacityPrice": ("容量单价", 6, 0, 10000),
    "peak": ("最大需量", 3, 0, 10**7),
    "demandPrice": ("需量单价", 6, 0, 10000),
    "contract": ("合同需量", 3, 0, 10**7),
    "allowance": ("超限宽限", 3, 0, 100),
    "multiplier": ("超限倍率", 3, 1, 100),
    "transmission": ("输配电单价", 6, 0, 1000),
    "loss": ("线损单价", 6, 0, 1000),
    "system": ("系统运行单价", 6, 0, 1000),
    "fund": ("基金及附加单价", 6, 0, 1000),
    "adjustBase": ("力调基数", 2, 0, 10**13),
    "adjustPercent": ("力调比例", 4, -100, 100),
    "other": ("其他费用", 2, -(10**13), 10**13),
    "invoice": ("账单金额", 2, -(10**13), 10**13),
}


def _bill_decimal(raw, label, places, low, high):
    if raw == "":
        return None
    sign = "-?" if low < 0 else ""
    _require(isinstance(raw, str) and len(raw) <= 32
             and re.fullmatch(rf"{sign}[0-9]+(?:\.[0-9]{{1,{places}}})?", raw),
             f"{label}须为十进制字符串，最多 {places} 位小数。")
    number = Decimal(raw)
    _require(low <= number <= high, f"{label}超出范围。")
    return number


def _electricity_bill(value):
    _fields(value, _BILL_FIELDS.keys() | {"bands", "mode"})
    bands, mode = value["bands"], value["mode"]
    _require(isinstance(bands, list) and len(bands) == 6, "请按尖峰、峰、平、谷、深谷、单一顺序提交电量和单价。")
    for row in bands:
        _fields(row, {"kwh", "price"})
        kwh = _bill_decimal(row["kwh"], "电量", 3, 0, 10**9)
        price = _bill_decimal(row["price"], "电量单价", 6, 0, 1000)
        _require((kwh is None) == (price is None), "同一档位的电量和单价须同时填写。")
    _require(bool(bands[-1]["kwh"]) != any(row["kwh"] for row in bands[:-1]), "请填写分时或单一电量，两种方式不可混用。")
    amounts = {key: _bill_decimal(value[key], *rules) for key, rules in _BILL_FIELDS.items()}
    _require(amounts["capacity"] != 0 and amounts["contract"] != 0, "计费容量和合同需量须填正数或留空。")
    _require((amounts["adjustBase"] is None) == (amounts["adjustPercent"] is None), "力调基数与比例须同时填写。")
    _require(mode in ("none", "capacity", "actual", "contract"), "基本电费计费方式无效。")
    if mode == "capacity":
        _require(amounts["capacity"] is not None and amounts["capacityPrice"] is not None, "请填写计费容量与容量单价。")
    if mode in ("actual", "contract"):
        _require(amounts["peak"] is not None and amounts["demandPrice"] is not None, "请填写最大需量与需量单价。")
    if mode == "contract":
        _require(all(amounts[key] is not None for key in ("contract", "allowance", "multiplier")),
                 "请填写合同需量、超限宽限与倍率。")


def _preferences(path, value, source, fixed_dc):
    if value is None:
        return
    if path == TARIFFS:
        _tariffs(value)
    elif path == SOLAR:
        _fields(value, {"installed", "hours", "pr", "price"})
        installed = value["installed"]
        _require(installed == "" or (source == "ingest" and not fixed_dc and _number(installed, 0.1, 100000)),
                 "请核对直流装机容量，已有装机数据时不可覆盖。")
        for field, limit in (("hours", 24), ("pr", 100), ("price", 100)):
            _require(value[field] == "" or _number(value[field], 0, limit), "光伏参数超出范围。")
    else:
        _fields(value, {"capacity", "efficiency", "low", "high", "customPrice", "rates"})
        _require(_number(value["capacity"], 0) and value["capacity"] > 0
                 and _number(value["efficiency"], 0, 100) and value["efficiency"] > 0,
                 "请核对储能容量与单向效率。")
        _require(_number(value["low"], 0, 100) and _number(value["high"], 0, 100)
                 and value["low"] < value["high"], "SOC 上限须高于下限。")
        _require(type(value["customPrice"]) is bool)
        if value["customPrice"]:
            _rates(value["rates"], _STANDARD)
        else:
            _require(value["rates"] is None, "沿用基础价时请勿提交储能专用单价。")


def _dashboard_id(value, seen):
    _require(isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_.-]{1,128}", value)
             and value not in seen, "看板或组件编号无效或重复。")
    seen.add(value)


def _dashboards(data, allowed, prior):
    if data is None:
        return None
    _fields(data, {"selected", "boards"})
    boards = data["boards"]
    _require(isinstance(boards, list) and 1 <= len(boards) <= 20, "请保留 1 至 20 个看板。")
    # Disabled points can remain in their original card for repair or removal.
    # Only the caller's previous document can grant that narrow exception.
    existing = {(b["id"], w["id"]): w["points"] for b in prior["boards"] for w in b["widgets"]} if prior else {}
    ids, result, count = set(), [], 0
    for board in boards:
        _fields(board, {"id", "name", "widgets"})
        _dashboard_id(board["id"], ids)
        widgets = board["widgets"]
        _require(isinstance(widgets, list) and len(widgets) <= 60, "每个看板最多 60 个组件。")
        count += len(widgets)
        _require(count <= 240, "全部看板合计最多 240 个组件。")
        seen, checked = set(), []
        for item in widgets:
            _fields(item, {"id", "title", "kind", "width", "points", "min", "max", "hours"})
            _dashboard_id(item["id"], seen)
            kind, points = item["kind"], item["points"]
            _require(kind in ("value", "history", "gauge", "ranking")
                     and item["width"] in ("compact", "wide", "full")
                     and type(item["hours"]) is int and item["hours"] in (1, 6, 24, 168),
                     "组件类型、宽度或历史时段无效。")
            _require(_number(item["min"]) and _number(item["max"]) and item["min"] < item["max"],
                     "请核对组件量程。")
            _require(isinstance(points, list) and (2 <= len(points) <= 8 if kind == "ranking" else len(points) == 1)
                     and all(isinstance(p, str) and 1 <= len(p) <= 128 for p in points)
                     and len(set(points)) == len(points), "组件测点数量无效或重复。")
            previous = existing.get((board["id"], item["id"]), ())
            if any(p not in allowed and p not in previous for p in points):
                raise AccountError("本站没有该测点或测点已停用。", 404)
            if kind == "ranking" and points != previous:
                measures = [p.partition(".")[2] for p in points]
                _require(all(key in MEASURES for key in measures) and len({MEASURES[key][1] for key in measures}) == 1,
                         "排行组件须选择相同单位的测点。")
            title = item["title"]
            checked.append(dict(item, title=_name(title, 80) if title != "" else ""))
        result.append(dict(board, name=_name(board["name"], 40), widgets=checked))
    _require(isinstance(data["selected"], str) and data["selected"] in ids, "请选择有效的看板。")
    return dict(selected=data["selected"], boards=result)


def _key(path, data, account, allowed, *, writing=False, source=None):
    if path not in ROUTES:
        raise AccountError("分析记录不存在。", 404)
    if writing and "POST" not in ROUTES[path]:
        raise AccountError("此分析记录仅供查询。", 405)
    if not account or not account.get("id"):
        raise AccountError("请先登录本站账号。", 401)
    sites = account.get("siteScope")
    if (PERMISSIONS[path] not in account.get("permissions", ()) or account.get("mustChangePassword")
            or not account.get("enabled", True) or writing and account.get("sso")
            or not (sites == "all" or isinstance(sites, list) and CURRENT_SITE_ID in sites)):
        raise AccountError("当前账号没有本站看板权限。" if path == DASHBOARDS else "当前账号没有本站分析权限。", 403)
    required = _SCOPE[path] | ({"siteId", "revision", "value"} if writing else set())
    if path == TEMPLATES and writing and isinstance(data, dict) and "knownIds" in data:
        required.add("knownIds")
    _fields(data, required)
    if writing:
        local_site(data)
    if path in (SOLAR, STORAGE):
        _require(data["source"] in ("simulation", "ingest"), "采集来源无效。")
        if data["source"] != source:
            raise AccountError("采集来源已变更，请重新加载。", 409)
    if path in (PLAN, RESPONSES, EFFICIENCY, ELECTRICITY_BILL, ELECTRICITY_YEAR):
        _point(data["point"], allowed)
    if path == PLAN:
        _time(data["date"])
    if path == ELECTRICITY_BILL:
        _require(isinstance(data["date"], str) and re.fullmatch(r"20[0-9]{2}-(?:0[1-9]|1[0-2])", data["date"]),
                 "电费账期须为 2000-01 至 2099-12 之间的月份。")
    if path == ELECTRICITY_YEAR:
        _require(isinstance(data["year"], str) and re.fullmatch(r"20[0-9]{2}", data["year"]),
                 "电费年度须为 2000 至 2099 之间的四位年份。")
    return (account["id"], path, data.get("point", data.get("source", "")), data.get("date", data.get("year", "")))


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


def _document_id(value):
    _require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value), "记录编号不正确。")
    return value


def _visible_book(book, allowed):
    if book is None:
        return None
    processes = [p for p in book["processes"] if p["point"] in allowed]
    keys = {p["id"] for p in processes}
    products = [p for p in book["products"] if p["processId"] in keys]
    ids = {p["id"] for p in products}
    rows = [r for r in book["production"] if r["productId"] in ids]
    return dict(version=1, processes=processes, products=products, production=rows)


def _benchmark(incoming, prior, allowed, now):
    """Do not relabel recorded production or replace temporarily hidden circuits."""
    _fields(incoming, {"version", "processes", "products", "production"})
    _require(type(incoming["version"]) is int and incoming["version"] == 1)
    for key, limit in (("processes", 12), ("products", 12), ("production", 4500)):
        _require(isinstance(incoming[key], list) and len(incoming[key]) <= limit, "记录数超过台账上限。")
    process_ids, product_ids = {}, {}
    names = set()
    for row in incoming["processes"]:
        _fields(row, {"id", "name", "point"})
        code = _document_id(row["id"])
        _point(row["point"], allowed)
        row["name"] = _name(row["name"], 40)
        _require(code not in process_ids and row["point"] not in process_ids.values()
                 and row["name"].casefold() not in names, "工序编号、名称和回路必须唯一。")
        process_ids[code] = row["point"]
        names.add(row["name"].casefold())
    names = set()
    linked = set()
    for row in incoming["products"]:
        _fields(row, {"id", "name", "processId", "unit", "unitTarget", "valueTarget"})
        code = _document_id(row["id"])
        process = _document_id(row["processId"])
        _require(process in process_ids and process not in linked, "请关联未被使用的工序。")
        _require(row["unit"] in ("件", "套", "kg", "t", "m³"))
        _require(all(type(row[k]) is int and 0 <= row[k] < 2**53 for k in ("unitTarget", "valueTarget")))
        row["name"] = _name(row["name"], 40)
        _require(code not in product_ids and row["name"].casefold() not in names, "产品编号和名称必须唯一。")
        product_ids[code] = (process, row["unit"])
        linked.add(process)
        names.add(row["name"].casefold())
    days = set()
    for row in incoming["production"]:
        _fields(row, {"productId", "day", "quantity", "cents", "source"})
        product = _document_id(row["productId"])
        _require(product in product_ids and 0 <= _time(row["day"]) <= now, "产品或生产日期无效。")
        _require(row["source"] == "manual" and all(type(row[k]) is int and 0 <= row[k] < 2**53
                                                  for k in ("quantity", "cents")), "请填写实际产量和产值。")
        key = (product, row["day"])
        _require(key not in days, "同一产品在同一天只能登记一条产量。")
        days.add(key)
    if not prior:
        return incoming
    visible = _visible_book(prior, allowed)
    old_processes = {p["id"]: p["point"] for p in visible["processes"]}
    old_products = {p["id"]: (p["processId"], p["unit"]) for p in visible["products"]}
    if not old_processes.keys() <= process_ids.keys() or not old_products.keys() <= product_ids.keys():
        raise AccountError("可见工序或产品已变更，请重新读取。", 409)
    for row in visible["production"]:
        product = row["productId"]
        process, unit = old_products[product]
        _require((product, row["day"]) in days and product_ids.get(product) == (process, unit)
                 and process_ids[process] == old_processes[process], "已有产量须保留原产品、工序、计量回路和单位。")
    hidden = _visible_book(prior, {p["point"] for p in prior["processes"]} - set(allowed))
    for key in ("processes", "products"):
        merged = incoming[key] + hidden[key]
        _require(len(merged) <= 12 and len({p["id"] for p in merged}) == len(merged)
                 and len({p["name"].casefold() for p in merged}) == len(merged),
                 "台账已满或名称与保留记录重复。")
    _require(len(incoming["production"]) + len(hidden["production"]) <= 4500, "最多保留 4500 条生产记录。")
    return dict(version=1, **{k: incoming[k] + hidden[k] for k in ("processes", "products", "production")})


def _efficiency(value, now):
    _fields(value, {"daily", "weekly", "projects"})
    _require(all(value[k] is None or (_number(value[k], 0, 1e10) and value[k] > 0)
                 for k in ("daily", "weekly")), "电量预算必须为正数。")
    _require(isinstance(value["projects"], list) and len(value["projects"]) <= 40, "最多保存 40 个节能项目。")
    ids = set()
    for row in value["projects"]:
        _fields(row, {"id", "name", "before", "after", "price"})
        code = _document_id(row["id"])
        _require(code not in ids, "项目编号重复。")
        ids.add(code)
        row["name"] = _name(row["name"], 40)
        _require(0 <= _time(row["before"]) < _time(row["after"]) <= now - _DAY,
                 "基准日应早于评估日，且两日均已结束。")
        _require(row["price"] is None or _number(row["price"], 0, 10000), "单价须在 0 到 10000 元/kWh 之间。")
    return value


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
        owner, path, point, period = key
        if path == ELECTRICITY_YEAR:
            # One snapshot of the twelve possible monthly keys. Missing months
            # remain absent and each worksheet retains its own save revision.
            months = [f"{period}-{m:02d}" for m in range(1, 13)]
            rows = db.execute("""SELECT day, revision, document FROM analysis_document
                                 WHERE owner=? AND kind=? AND point=? AND day IN (?,?,?,?,?,?,?,?,?,?,?,?)
                                 ORDER BY day""", (owner, ELECTRICITY_BILL, point, *months))
            return 0, [dict(date=day, revision=rev, value=json.loads(raw)) for day, rev, raw in rows]
        if path == RESPONSES:
            rows = db.execute("""SELECT revision, document FROM analysis_response
                                 WHERE owner=? AND point=? ORDER BY revision DESC""", (owner, point)).fetchall()
            return (rows[0][0] if rows else 0), [row[1] for row in rows]
        row = db.execute("""SELECT revision, document FROM analysis_document
                            WHERE owner=? AND kind=? AND point=? AND day=?""", key).fetchone()
        return (row[0], json.loads(row[1])) if row else (0, [] if path == TEMPLATES else None)

    def read(self, path, scope, account, allowed_points, *, source=None, fixed_dc=False):
        key = _key(path, scope, account, allowed_points, source=source)
        with closing(sqlite3.connect(self.store.path.as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
            version, items = self._load(db, key)
        if path == RESPONSES:
            items = [json.loads(raw) for raw in items]
        elif path == TEMPLATES:
            items = [item for item in items if _visible(item, allowed_points)]
        elif path == BENCHMARK:
            items = _visible_book(items, allowed_points)
        elif path == SOLAR and fixed_dc and items is not None:
            items["installed"] = ""
        return _result(version, items)

    def write(self, path, body, account, allowed_points, *, source=None, fixed_dc=False):
        key = _key(path, body, account, allowed_points, writing=True, source=source)
        owner, _, point, day = key
        expected = revision(body, minimum=0)
        incoming = body["value"]
        if path == TEMPLATES:
            incoming = _templates(incoming, allowed_points)
        elif path == ELECTRICITY_BILL:
            _electricity_bill(incoming)
        elif path in _SETTINGS:
            _preferences(path, incoming, source, fixed_dc)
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
                elif path == ELECTRICITY_BILL:
                    value = stored = incoming
                    detail, target = day, "月度电费底稿"
                elif path == BENCHMARK:
                    stored = _benchmark(incoming, prior, allowed_points, now)
                    value = _visible_book(stored, allowed_points)
                    detail, target = f"{len(value['production'])} 条生产记录", "能效对标"
                elif path == EFFICIENCY:
                    value = stored = _efficiency(incoming, now)
                    detail, target = f"{len(value['projects'])} 个节能项目", "用能预算与节能项目"
                elif path == DASHBOARDS:
                    value = stored = _dashboards(incoming, allowed_points, prior)
                    target = "我的看板"
                    detail = "恢复默认" if value is None else f"{len(value['boards'])} 个看板"
                elif path in _SETTINGS:
                    value = stored = incoming
                    target = _SETTINGS[path]
                    detail = "恢复默认" if value is None else "更新个人参数"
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
            target_id = path.rsplit("/", 1)[1] if path in _SETTINGS or path in (DASHBOARDS, BENCHMARK) else point or "reports"
            CustomerAccounts.audit(db, "operation", _ACTIONS[path], account,
                                   target_id=target_id, target_label=target,
                                   detail=f"{detail} · 修订 {version}")
        if path == RESPONSES:
            value = [value, *(json.loads(raw) for raw in prior)]
        return _result(version, value)
