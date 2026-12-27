"""Read-only diagnostics for one running customer instance.

Only the local health endpoint and optional signed simulator queue status
are queried. Identity resolution, live sampling and external requests are excluded.
"""

from contextlib import closing
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from html.parser import HTMLParser
from http.client import HTTPException
import json
from math import ceil
import os
import re
import sqlite3
import time
from urllib.parse import unquote, urlsplit

import amap_service
from api_catalog import NAMES
from gateway.protocol import FRESH_MS, valid_reading
from gateway_receiver import STALE_MS
import qweather
import service_health


COMPONENTS = {
    "api": ("service", "项目接口"),
    "frontend": ("service", "前端资源"),
    "collector": ("service", "采集守护线程"),
    "reports": ("service", "日报调度"),
    "database": ("database", "SQLite 业务库"),
    "gateway": ("connection", "采集网关"),
    "telemetry": ("connection", "测点上报"),
    "control": ("connection", "授权控制中心"),
    "weather": ("connection", "和风天气"),
    "map": ("connection", "高德地图"),
    "enterprise": ("connection", "企业联动"),
}


def _result(key, status, summary, detail, *, seen=None, latency=None, **metrics):
    group, name = COMPONENTS[key]
    return dict(id=key, group=group, name=name, status=status, summary=summary, detail=detail,
                lastSeenAt=seen, latencyMs=latency,
                metrics=[dict(label=k, value=v) for k, v in metrics.items()])


def _elapsed(start):
    return round((time.perf_counter() - start) * 1000, 2)


def _api(server, now):
    start = time.perf_counter()
    try:
        # Never contact a reused port after this instance closes.
        host, port = server.socket.getsockname()
        if host != "127.0.0.1" or port != server.server_port:
            raise ValueError
        with service_health.local_response(port, "GET", "/api/health", 0.75) as response:
            if (response.status != 200 or response.headers.get_content_type() != "application/json"
                    or response.getheader("X-Huineng-Instance") != server.instance_id
                    or json.loads(response.read(256)).get("ok") is not True):
                raise ValueError
    except (HTTPException, OSError, ValueError, AttributeError):
        return _result("api", "error", "本机接口探测失败", "请检查项目进程、端口和响应实例是否匹配。",
                       latency=_elapsed(start))
    uptime = max(0, int(time.monotonic() - server.started))
    return _result("api", "ok", "本机接口响应正常", "健康接口已返回当前项目实例标识。",
                   seen=now, latency=_elapsed(start), 响应="HTTP 200", 运行时长=f"{uptime:,} 秒")


def _frontend(server, now):
    start = time.perf_counter()
    check = service_health.frontend(server.dist)
    ok = check["status"] == "healthy"
    return _result("frontend", "ok" if ok else "error", check["message"],
                   "检查首页直接引用的本地脚本和样式。" if ok else "请核对当前发布包的首页、脚本和样式文件。",
                   seen=now if ok else None, latency=_elapsed(start))


def _database(db, now, start):
    # Primary-key lookups and SQLite header metadata only. A full integrity
    # scan or counting the history tables would block the ingestion writer.
    version, valid = db.execute("""
        SELECT version, CASE WHEN json_valid(doc) THEN json_type(doc) = 'object' ELSE 0 END
        FROM published ORDER BY version DESC LIMIT 1
    """).fetchone() or (None, False)
    draft = db.execute("SELECT revision FROM draft WHERE id = 1").fetchone()
    pages = db.execute("PRAGMA page_count").fetchone()[0]
    size = db.execute("PRAGMA page_size").fetchone()[0]
    free = db.execute("PRAGMA freelist_count").fetchone()[0]
    journal = db.execute("PRAGMA journal_mode").fetchone()[0].upper()
    metrics = dict(逻辑容量=f"{pages * size / 1048576:,.2f} MiB", 数据页=f"{pages:,} 页",
                   可复用页=f"{free:,} 页", 页大小=f"{size:,} 字节", 日志模式=journal)
    if not valid or not draft:
        return _result("database", "error", "项目文档异常", "数据库可打开，请核对草稿和最近一次发布记录。",
                       latency=_elapsed(start), **metrics)
    return _result("database", "ok", "业务库只读查询正常", "已读取草稿及最新发布记录，未执行写入或全库扫描。",
                   seen=now, latency=_elapsed(start), **metrics, 发布版本=f"第 {version} 版")


def _reports(server, now, db):
    if not server.report_available():
        return _result("reports", "disabled", "日报调度未开放", "当前项目模块或采集方式不支持运行日报。")
    worker = server.reports.worker
    if not worker or not worker.is_alive():
        return _result("reports", "error", "调度线程未运行", "请检查项目进程和日报任务日志。")
    if db is None:
        return _result("reports", "unknown", "线程运行，计划未确认", "业务库不可读，无法核对本站定时计划。")
    plan, _, _ = server.reports.schedule(db, now)
    return _result("reports", "ok", "调度线程运行中" if plan["enabled"] else "调度线程待命",
                   "执行时仍需核对项目授权。" if plan["enabled"] else "本站未启用定时归档。",
                   seen=now, 定时归档="已启用" if plan["enabled"] else "未启用")


def _collector(server, now):
    if not server.receiver:
        return _result("collector", "disabled", "未启用推送守护", "当前采集方式无需后台检查推送超时。")
    channels = server.receiver.channels.values() if server.multi_gateway else (server.receiver,)
    if any(not channel.watchdog.is_alive() for channel in channels):
        return _result("collector", "error", "守护线程已停止", "请检查项目进程和采集异常日志。")
    return _result("collector", "ok", "守护线程运行中", "该线程负责检查推送超时，数据质量请查看测点上报。",
                   seen=now)


def push_observation(receiver, frame, points):
    """Identify the last actual station reading and an explicit simulated outage.

    A missing point can carry the offline frame's time. An expired point can
    still have a valid historical timestamp, even though read_at hides its value.
    """
    if frame is None:
        return None, False
    if hasattr(receiver, "channels"):
        observations = [push_observation(channel, frame["channels"][key], points)
                        for key, channel in receiver.channels.items()]
        return max((at for at, _ in observations if at), default=None), all(offline for _, offline in observations)
    gateway = receiver.gateway
    sent, samples = frame["sentAt"], frame["samples"]
    if (frame["mode"] != gateway.mode or frame["gatewayId"] != gateway.gateway_id
            or frame["customerId"] != gateway.customer_id or type(sent) is not int or sent <= 0
            or not isinstance(samples, dict)):
        raise ValueError
    if frame["scenario"] == "offline":
        if gateway.mode != "simulation" or samples:
            raise ValueError
        return None, True
    last = None
    for point in points:
        key = point["id"]
        if key not in samples:
            continue
        at, value = samples[key]
        if (type(at) is not int or at <= 0 or not 0 <= sent - at < FRESH_MS
                or (not receiver.ingest and at != sent) or not valid_reading(key, value, devices=receiver.devices)):
            raise ValueError
        last = max(last or 0, at)
    return last, False


def _delivery(server, now, db):
    receiver = server.receiver
    if not receiver:
        if server.telemetry.gateway:
            return (_result("gateway", "unknown", "已配置按需读取", "未发起网关请求，无法确认连接状态。"),
                    _result("telemetry", "disabled", "未启用推送", "仅检查已入库的推送，不主动采样。"))
        return tuple(_result(k, "disabled", "未接入采集网关", "本站未配置网关，不使用默认值判断连接。")
                     for k in ("gateway", "telemetry"))
    if db is None:
        return tuple(_result(k, "unknown", "无法读取推送记录", "请先检查业务库状态。")
                     for k in ("gateway", "telemetry"))
    if not server.multi_gateway:
        return _channel_delivery(server, receiver, now, db)
    rows = {key: _channel_delivery(server, channel, now, db) for key, channel in receiver.channels.items()}
    results = []
    for index, (kind, label) in enumerate((("gateway", "推送正常"), ("telemetry", "测点有效"))):
        statuses = [pair[index]["status"] for pair in rows.values()]
        healthy = statuses.count("ok")
        status = ("ok" if healthy == len(rows) else "warning" if healthy or "warning" in statuses
                  else "error" if "error" in statuses else "unknown")
        last = max((pair[index]["lastSeenAt"] or 0 for pair in rows.values()))
        result = _result(kind, status, f"{healthy} / {len(rows)} 条通道{label}",
                         "各网关分别核对已签收批次和设备读数。", seen=last or None)
        result["metrics"] = [dict(label=key, value=pair[index]["summary"]) for key, pair in rows.items()]
        results.append(result)
    return tuple(results)


def _channel_delivery(server, receiver, now, db):
    frame = receiver.monitoring.latest_frame(db)
    stats = receiver.monitoring.stats(db)
    received = stats["lastReceivedAt"]
    metrics = dict(网关编号=receiver.gateway.gateway_id,
                   来源="设备上报" if receiver.ingest else "网关生成", 推送周期=f"{receiver.interval_ms} 毫秒",
                   超时阈值=f"{STALE_MS // 1000} 秒", 库内批次=f"{stats['frames']:,} 批")
    if frame is None and not received and not stats["frames"]:
        return (_result("gateway", "unknown", "等待首次推送", "本站尚未收到已入库的网关批次。", **metrics),
                _result("telemetry", "unknown", "暂无测点上报", "等待本站网关推送。"))
    if (not frame or type(received) is not int or type(frame["sentAt"]) is not int or not stats["frames"]
            or frame["customerId"] != server.instance_id or frame["gatewayId"] != receiver.gateway.gateway_id
            or frame["mode"] != receiver.gateway.mode or min(frame["sentAt"], received) <= 0):
        raise ValueError
    # A signed push may commit after collection starts. Wall time can also step
    # back during commit. Tolerate sub-second inversions here only, never in
    # frame admission, and keep the original delivery timestamps.
    sent = frame["sentAt"]
    if max(received - now, sent - now, sent - received) > 1000:
        return (_result("gateway", "warning", "推送时间存在偏差", "请核对采集和接收时间以及本机时钟。", **metrics),
                _result("telemetry", "unknown", "测点时效未确认", "推送时间异常，无法判断测点是否过期。"))
    metrics["最近发送（北京时间）"] = time.strftime("%m-%d %H:%M:%S", time.gmtime(sent / 1000 + 8 * 3600))
    if received >= sent:
        metrics["发送至接收"] = f"{received - sent} 毫秒"
    snapshot = receiver.read_at(max(now, received, sent), frame)
    connected = snapshot["delivery"]["connected"]
    points = server.visible_points(snapshot["points"])
    last, offline = push_observation(receiver, frame, points)
    if not connected:
        gateway = _result("gateway", "error", "网关推送超时", "请检查网关进程和本站推送通道。", seen=received, **metrics)
    elif offline:
        gateway = _result("gateway", "ok", "网关生成 · 离线空帧已签收",
                          "推送链路正常，设备离线场景下网关只发送空帧。", seen=received, **metrics)
    else:
        gateway = _result("gateway", "ok", "推送已入库", "按最近一批的发送时间判断推送时效。", seen=received, **metrics)
    good = [p for p in points if valid_reading(p["id"], p["value"], devices=receiver.devices)]
    if not connected:
        status, summary, detail = "unknown", "等待推送恢复", "网关推送超时，无法判断当前设备通信。"
    elif offline:
        status, summary = "error", "网关生成 · 设备离线场景"
        detail = "本站已签收空帧，本批无测点读数。切回正常运行工况后可核对读数恢复情况。"
    elif receiver.ingest and not frame["samples"]:
        status, summary, detail = "error", "设备上报 · 本批无读数", "已收到网关心跳，请检查设备采集和上报周期。"
    elif receiver.ingest and not good and last is not None:
        status, summary, detail = "error", "本站测点读数均已过期", "网关仍在推送，请核对设备采样时间和上报周期。"
    elif not good:
        status, summary, detail = "error", "本站无有效测点", "网关仍在推送，请检查数据源和测点映射。"
    elif len(good) < len(points):
        status, summary, detail = "warning", "部分测点缺失或过期", "请检查本站设备上报周期和测点清单。"
    else:
        status, summary, detail = "ok", f"{len(good)} / {len(points)} 个有效测点", "仅统计本站范围内的有效读数，越限值仍计入。"
    return gateway, _result("telemetry", status, summary, detail, seen=last,
                            采集来源="设备上报" if receiver.ingest else "网关生成",
                            有效测点=f"{len(good)} / {len(points)} 个",
                            有效读数覆盖=f"{len({p['id'].partition('.')[0] for p in good})} 台")


def _control(server, now):
    identity = server.identity
    if not identity.control:
        return _result("control", "disabled", "未接入控制中心", "本实例未配置授权同步通道。")
    seen = identity.synced_at * 1000 if identity.synced_at else None
    if not identity.worker or not identity.worker.is_alive():
        return _result("control", "error", "授权同步线程已停止", "请检查项目进程和授权同步日志。", seen=seen)
    if not identity.online and identity.sync_failed_at is not None:
        return _result("control", "error", "最近一次授权同步失败", "请检查控制中心运行状态和本实例授权配置。",
                       seen=seen)
    if not seen:
        return _result("control", "unknown", "等待首次授权同步", "尚无授权同步结果。")
    # The poller checks every five seconds. Never infer continued connectivity
    # from the presence of a cached policy, even if the worker is still alive.
    if not 0 <= now - seen <= 20_000:
        return _result("control", "warning", "授权同步记录已过期", "请检查同步线程和主机时钟。", seen=seen)
    if identity.cached.version and identity.acknowledged != identity.cached.version:
        return _result("control", "warning", "授权已同步，回执待确认", "下次同步将重试版本回执。", seen=seen)
    return _result("control", "ok", "授权同步正常", "最近一次策略同步成功，仅反映授权通道的通信状态。",
                   seen=seen, 同步周期="5 秒")


def _configured(path, *fields):
    # Shipped example files contain blank fields. Only an attempted
    # configuration (or an unreadable/malformed file) merits a warning.
    try:
        with path.open("rb") as file:
            raw = file.read(4097)
        if len(raw) > 4096:
            return True
        if not raw.strip():
            return False
        doc = json.loads(raw.decode("utf-8-sig"))
        return (not isinstance(doc, dict) or bool(set(doc) - set(fields))
                or any(not isinstance(value, str) or value.strip() for value in doc.values()))
    except FileNotFoundError:
        return False
    except (OSError, ValueError, RecursionError):
        return True


def _weather(server, now):
    if server.legacy_inventory:
        return _result("weather", "disabled", "本站未开放气象接口", "当前项目版本不提供气象查询。")
    forecasts = server.site_forecasts
    config = qweather.read_configuration(forecasts.configuration)
    if not config:
        if _configured(forecasts.configuration, "apiHost", "apiKey"):
            return _result("weather", "warning", "气象配置无效", "请核对本站气象服务配置。")
        return _result("weather", "disabled", "未配置气象服务", "本站未启用和风天气查询。")
    # Only inspect cache entries for the active credentials. Translate TTL
    # deadlines into observation ages without exposing locations or responses.
    host, key = config
    prefix = (host, sha256(key.encode("ascii")).digest())
    with forecasts.lock:
        current = time.monotonic()
        # A short-lived failure must not reveal an older success as "latest" on expiry.
        latest = max(((expires - (qweather.SUCCESS_TTL if result["status"] == "ok" else qweather.FAILURE_TTL),
                       expires, result["status"]) for request, (expires, result) in forecasts.cache.items()
                      if request[:2] == prefix), default=None)
    if not latest or latest[1] <= current:
        return _result("weather", "unknown", "已配置，暂无近期响应", "等待本站发起气象查询，不额外请求外部服务。")
    at, _, status = latest
    if status != "ok":
        return _result("weather", "warning", "近期气象查询失败", "请核对气象服务配置及网络。")
    return _result("weather", "ok", "近期气象查询成功", "依据当前配置下最近一次有效期内的查询结果。",
                   seen=now - int((current - at) * 1000))


def _recent_link(server, key, now):
    runtime = getattr(server, "project_runtime", None)
    link = runtime.get_link(key) if runtime else None
    if not link or not 0 <= now - link["at"] < 300_000:
        return _result(key, "unknown", "已配置，暂无近期响应", "仅查看近 5 分钟的业务调用，不主动请求。")
    metrics = {}
    seen = link["at"] if link["success"] else None
    if key == "enterprise" and "total" in link:
        total, online, protected = link["total"], link["online"], link["protected"]
        metrics = dict(正常响应=f"{online} / {total} 站", 受保护=f"{protected} 站")
        if not total or protected == total:
            return _result(key, "unknown", "暂无可核实的站点响应", "最近一次查询未返回可用站点数据。",
                           latency=link["latencyMs"], **metrics)
        if online + protected < total:
            return _result(key, "warning", "近期联动存在未响应站点", "依据近 5 分钟最近一次业务查询结果。",
                           seen=link["at"] if online else None, latency=link["latencyMs"], **metrics)
        if protected:
            return _result(key, "ok", "可访问站点均有响应", "最近一次业务查询中，受保护的站点未计为异常。",
                           seen=link["at"], latency=link["latencyMs"], **metrics)
    return _result(key, "ok" if link["success"] else "warning",
                   "最近一次请求成功" if link["success"] else "最近一次请求失败",
                   "仅反映近 5 分钟最近一次业务调用的结果。", seen=seen, latency=link["latencyMs"], **metrics)


def _map(server, now):
    if server.legacy_inventory:
        return _result("map", "disabled", "本站未开放地图接口", "当前项目版本不提供地图代理。")
    if amap_service.read_configuration(server.map_configuration):
        return _recent_link(server, "map", now)
    env = ("HUINENG_AMAP_KEY", "HUINENG_AMAP_SECURITY_CODE")
    attempted = (any(os.environ.get(k, "").strip() for k in env) if any(k in os.environ for k in env)
                 else _configured(server.map_configuration, "key", "securityJsCode"))
    if attempted:
        return _result("map", "warning", "地图配置无效", "请核对本站地图服务配置。")
    return _result("map", "disabled", "未配置地图服务", "本站未启用高德地图代理。")


def _enterprise(server, now):
    if server.project_directory:
        return _recent_link(server, "enterprise", now)
    if not server.summary_key and not server.notification_key:
        return _result("enterprise", "disabled", "未配置企业联动", "本项目未设置企业联动通道。")
    release = server.project_release or {}
    if (not server.receiver or server.telemetry.ingest or not server.station_project
            or release.get("mode", "demo") != "demo" or "alarms" not in release["modules"]):
        return _result("enterprise", "disabled", "企业联动未开放", "当前项目不支持企业联动。")
    return _recent_link(server, "enterprise", now)


def _storage(server, now):
    start = time.perf_counter()
    db = None
    try:
        db = sqlite3.connect(server.store.path.as_uri() + "?mode=ro", uri=True, timeout=0.25)
        db.execute("BEGIN")
        database = _database(db, now, start)
    except sqlite3.Error as exc:
        if db is not None:
            db.close()
            db = None
        if getattr(exc, "sqlite_errorcode", None) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            database = _result("database", "warning", "业务库繁忙", "只读查询等待超时，请检查长事务。",
                               latency=_elapsed(start))
        else:
            database = _result("database", "error", "业务库不可读", "请检查数据库文件、读取权限和业务表。",
                               latency=_elapsed(start))
    try:
        try:
            reports = _reports(server, now, db)
        except (sqlite3.Error, ValueError, TypeError, AttributeError, OverflowError):
            reports = _result("reports", "error", "计划读取失败", "请检查本站日报计划和数据表。")
        try:
            gateway, telemetry = _delivery(server, now, db)
        except (sqlite3.Error, ValueError, TypeError, IndexError, KeyError, AttributeError, OverflowError, RecursionError):
            gateway = _result("gateway", "error", "推送记录异常", "请检查本站最新推送记录、网关绑定和时钟。")
            telemetry = _result("telemetry", "unknown", "测点状态未知", "无法核对最新推送记录。")
        return database, reports, gateway, telemetry
    finally:
        if db is not None:
            db.close()


def collect(server, now_ms: int) -> list[dict]:
    """Return independent observations. No raw server state or exceptions leave the instance."""
    start = time.perf_counter()
    database, reports, gateway, telemetry = _storage(server, now_ms)
    results = {r["id"]: r for r in (database, reports, gateway, telemetry)}
    for key, probe in (("api", _api), ("frontend", _frontend), ("collector", _collector),
                       ("control", _control), ("weather", _weather), ("map", _map), ("enterprise", _enterprise)):
        try:
            # Allow for a concurrent successful sync or request during the prior checks.
            results[key] = probe(server, now_ms + ceil(_elapsed(start)))
        except Exception:
            results[key] = _result(key, "unknown", "当前无法核实状态", "本次检查未完成，将在下次采样时重试。")
    return [results[key] for key in COMPONENTS]



def _when(at):
    if type(at) is int and 0 < at < 4_102_444_800_000:
        return time.strftime("%m-%d %H:%M:%S", time.gmtime(at / 1000 + 8 * 3600)) + f".{at % 1000:03}"
    return "暂无记录"


def _ms(value):
    if type(value) not in (int, float) or not 0 <= value < 1e12:
        return "未测得"
    return f"{value:,} 毫秒" if type(value) is int else f"{value:,.2f} 毫秒"


def _count(value, unit=""):
    return f"{value:,}{unit}" if type(value) is int and value >= 0 else "未知"


def _facts(info, **fields):
    info["facts"].extend(dict(label=label, value=value) for label, value in fields.items())


def _table(info, title, columns, rows):
    if rows:
        info["tables"].append(dict(title=title, columns=columns.split(), rows=rows))


def _routes(server):
    app = f"项目端口 {server.server_port}"
    gateway = server.telemetry.gateway
    field = f"网关端口 {gateway.port}" if gateway else "未绑定网关"
    if server.multi_gateway:
        field = f"{len(server.receiver.channels)} 条独立采集通道"
    control = server.identity.control
    center = f"控制端口 {control['port']}" if control else "未绑定控制中心"
    links = {
        "api": (["本机调用方", app, "项目接口"], "本机 HTTP · JSON", "入站请求"),
        "frontend": (["浏览器", app, "本地发布资源"], "同源 HTTP · 静态资源", "入站读取"),
        "collector": (["采集守护线程", "批次截止时间", "超时告警"], "进程内定时检查", "本机后台任务"),
        "reports": (["日报调度线程", "本站历史", "日报归档"], "进程内调度 · SQLite", "站内读写"),
        "database": (["项目进程", "业务库", "只读事务"], "SQLite · 本地文件", "本机查询"),
        "gateway": ([field, app, "签收回执"], "本机 HTTP · 双向签名", "网关推送"),
        "telemetry": ([field, "实时批次", "本站测点"], "JSON · 时间与质量检查", "入站采样"),
        "control": ([app, center, "策略缓存", "版本回执"], "本机 HTTP · 令牌认证", "请求与回执"),
        "weather": (["站点气象查询", "本站缓存", "和风天气"], "HTTPS · JSON", "按需出站"),
        "map": (["地图组件", "本站代理", "高德地图"], "HTTPS · 代理转发", "按需出站"),
        "enterprise": (["企业项目", "站点摘要", "企业汇总"], "本机 HTTP · 签名", "企业查询子站"),
    }
    if getattr(server, "field_binding", False) and gateway:
        label = field if server.multi_gateway else f"现场网关 {gateway.gateway_id}"
        links["gateway"] = ([label, app, "签收回执"], "HTTP · 双向签名", "独立现场端推送")
        links["telemetry"] = ([label, "实时批次", "本站测点"], "JSON · 时间与质量检查", "入站采样")
    if not server.receiver:
        links["gateway"] = ([app, field], "本机 HTTP · 双向签名", "按需读取" if gateway else "未接入")
        links["telemetry"] = ([field, "本站测点"], "未启用批次接收", "无推送")
    if not server.project_directory:
        links["enterprise"] = (["企业查询", app, "本站摘要"], "本机 HTTP · 签名", "本站接收入站请求")
    return {key: dict(route=route, protocol=protocol, direction=direction, facts=[], tables=[])
            for key, (route, protocol, direction) in links.items()}


_HTTP_ERRORS = {400: "参数或格式无效", 401: "身份验证失败", 403: "访问受限", 404: "资源不存在",
                405: "请求方法不支持", 409: "状态冲突", 413: "请求过大", 429: "请求受限",
                500: "内部错误", 502: "上游错误", 503: "服务不可用", 504: "上游超时"}


def _usage(server, rows):
    usage = server.api_usage
    items = [dict(path=p, method=m) for p, m in sorted(usage.allowed)]
    usage.attach(items)
    used = [item for item in items if item["usage"]["requests"]]
    used.sort(key=lambda x: -x["usage"]["requests"])
    api = rows["api"]["inspection"]
    _facts(api, 探测超时="750 毫秒", 统计起点=_when(usage.since),
           已调用接口=_count(len(used), " 个"), 请求总数=_count(sum(x["usage"]["requests"] for x in used)),
           错误响应=_count(sum(x["usage"]["failures"] for x in used)))
    hot, errors, pushes = [], [], []
    for item in used:
        stats = item["usage"]
        key = item["path"].removeprefix("/api/").lstrip("/")
        label = NAMES.get(key, "其他接口") + " · " + item["method"]
        latest = stats["recent"][0]
        hot.append([label, _count(stats["requests"]), _count(stats["failures"]), _ms(stats["meanMs"]),
                    f"HTTP {latest['status']}", _when(latest["at"])])
        for record in stats["recent"]:
            code = record["status"]
            result = f"HTTP {code} " + _HTTP_ERRORS.get(code, "成功" if code < 400 else "请求失败")
            entry = [_when(record["at"]), label, result, _ms(record["elapsedMs"])]
            if code >= 400:
                errors.append((record["at"], entry))
            if key in ("internal/telemetry", "internal/telemetry-backfill", "internal/telemetry-probe"):
                pushes.append((record["at"], entry))
    _table(api, "本次启动以来的高频接口", "接口 调用 错误 平均耗时 最近响应 最近调用", hot[:8])
    for info, title, records in ((api, "近期错误响应", errors),
                                 (rows["gateway"]["inspection"], "项目端近期签收结果", pushes)):
        _table(info, title, "时间 接口 响应 处理耗时", [entry for _, entry in sorted(records, reverse=True)[:8]])


def _assets(server, info):
    assets = [("首页", "index.html")]

    class Resources(HTMLParser):
        def handle_starttag(self, tag, attrs):
            fields = dict(attrs)
            if tag == "script":
                kind, src = "脚本", fields.get("src")
            elif tag == "link" and fields.get("rel") == "stylesheet":
                kind, src = "样式", fields.get("href")
            else:
                return
            if src and len(assets) < 13:
                url = urlsplit(src)
                if not url.scheme and not url.netloc:
                    assets.append((kind, unquote(url.path).removeprefix("./")))

    with service_health.public_file(server.dist, "index.html").open(encoding="utf-8") as html:
        Resources().feed(html.read(131072))
    checks = []
    for kind, name in assets:
        try:
            stat = service_health.public_file(server.dist, name).stat()
            checks.append([kind, "正常" if stat.st_size else "空文件", _count(stat.st_size, " 字节"),
                           _when(stat.st_mtime_ns // 1_000_000)])
        except (ValueError, OSError, RuntimeError):
            checks.append([kind, "缺失或不可读", "未知", "未知"])
    _facts(info, 检查范围="首页及直接引用的脚本、样式", 资源明细="最多展示 12 个本地引用")
    _table(info, "入口资源", "类型 状态 大小 修改时间", checks)


def _control_details(server, info):
    identity = server.identity
    if not identity.control:
        _facts(info, 同步对象="未绑定", 策略轮询="未启动")
        return
    policy = identity.cached
    _facts(info, 轮询周期="5 秒", 请求超时="700 毫秒", 同步时效="20 秒",
           同步线程="运行中" if identity.worker and identity.worker.is_alive() else "已停止",
           策略版本=_count(policy.version) if policy else "尚未同步",
           确认版本=_count(identity.acknowledged) if identity.acknowledged else "暂无回执",
           最近同步=_when(identity.synced_at * 1000 if identity.synced_at else None),
           最近失败=_when(identity.sync_failed_at * 1000 if identity.sync_failed_at else None))



def _database_details(server, info, db):
    start = time.perf_counter()
    pages = db.execute("PRAGMA page_count").fetchone()[0]
    free = db.execute("PRAGMA freelist_count").fetchone()[0]
    size = db.execute("PRAGMA page_size").fetchone()[0]
    mode = db.execute("PRAGMA locking_mode").fetchone()[0]
    objects = dict(db.execute("SELECT type,count(*) FROM sqlite_schema GROUP BY type"))
    elapsed = _elapsed(start)
    _facts(info, 主文件大小=_count(server.store.path.stat().st_size, " 字节"),
           已用空间=f"{(pages - free) * size / 1048576:,.2f} MiB", 已用页=_count(pages - free),
           数据表数=_count(objects.get("table", 0)), 索引=_count(objects.get("index", 0)),
           只读连接锁模式="普通" if mode == "normal" else "独占", 读取结果="只读事务成功",
           元数据查询=f"5 条，共 {_ms(elapsed)}")
    # Inspect known table definitions only. Never count business rows or export arbitrary schema names.
    tables = {"published": "发布版本", "draft": "组态草稿", "daily_report": "运行日报",
              "received_stream": "最新推送", "received_frame": "实时批次", "received_sample": "测点历史",
              "received_delivery": "签收记录", "received_series": "补传历史"}
    schema = []
    for table, title in tables.items():
        fields = db.execute("SELECT pk FROM pragma_table_info(?)", (table,)).fetchall()
        if fields:
            indices = db.execute("SELECT count(*) FROM pragma_index_list(?)", (table,)).fetchone()[0]
            schema.append([title, _count(len(fields)), _count(sum(bool(pk) for pk, in fields)), _count(indices)])
    _table(info, "主要业务表结构", "业务表 字段数 主键字段数 索引数", schema)


def _storage_details(server, info, db, now):
    def stamp(at):
        if type(at) is int and 0 < at < 4_102_444_800_000:
            return time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(at / 1000 + 8 * 3600))
        return "—"

    if reader := getattr(server, "history_reader", None):
        policy, source, result, at = reader.diagnostic()
        _facts(info, 历史查询策略=policy, 最近查询库=source, 查询核对=result, 查询时间=stamp(at))

    # Seek both ends of the primary key. Only report currently bound channels.
    coverage = []
    if server.receiver:
        channels = server.receiver.channels.values() if server.multi_gateway else (server.receiver,)
        for channel in channels:
            for step, label in ((60000, "分钟"), (3600000, "小时")):
                bounds = []
                for order in ("ASC", "DESC"):
                    row = db.execute("SELECT bucket FROM history_bucket WHERE stream=? AND step=? "
                                     f"ORDER BY bucket {order} LIMIT 1", (channel.monitoring.stream, step)).fetchone()
                    bounds.append(stamp(row[0]) if row else "—")
                coverage.append([channel.gateway.gateway_id, label, *bounds])
    _table(info, "历史统计覆盖", "网关 粒度 最早时段 最近时段", coverage)
    if not db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hn_mirror_state'").fetchone():
        _facts(info, 历史副本="未启用")
        return
    beat, synced, verified, phase, seeded = db.execute(
        "SELECT heartbeat,synced,verified,phase,seeded FROM hn_mirror_state WHERE id=1").fetchone()
    # Bound the read even during a prolonged outage. No credentials or network calls here.
    pending = db.execute("SELECT count(*) FROM (SELECT 1 FROM hn_mirror_queue LIMIT 10001)").fetchone()[0]
    if phase == "review":
        state = "待复核"
    elif not beat or not -5000 <= now - beat <= 30000:
        state = "心跳超时"
    elif phase == "offline":
        state = "连接异常"
    elif not seeded:
        state = "初始化"
    else:
        state = "追平中" if pending or not synced else "已同步"
    _facts(info, 历史副本=state, 待同步时段="10000+" if pending > 10000 else str(pending),
           最近同步=stamp(synced), 副本心跳=stamp(beat), 副本核对=stamp(verified))


def _backup_time(value):
    if not isinstance(value, str):
        raise ValueError
    instant = datetime.fromisoformat(value)
    if instant.tzinfo is None:
        raise ValueError
    return instant.astimezone(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")


def _backup_meta(path):
    if not path.is_file() or path.resolve() != path or path.stat().st_nlink != 1:
        raise ValueError
    with path.open("rb") as source:
        data = source.read(32769)
    if len(data) > 32768:
        raise ValueError
    item = json.loads(data)
    if not isinstance(item, dict):
        raise ValueError
    return item


def _backup_row(parent, project, entry):
    if not isinstance(entry, dict):
        raise ValueError
    folder = entry["folder"]
    match = re.fullmatch(r"\.(backup|upgrade)-" + re.escape(project) + r"-[a-z0-9_]{8}", folder)
    version = entry["release"]
    size = entry["bytes"]
    if (not match or len(version) > 32 or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
            or type(size) is not int or not 0 < size < 2**63 or type(entry["modifiedNs"]) is not int):
        raise ValueError
    created = _backup_time(entry["createdAt"])
    checked = _backup_time(entry["verifiedAt"]) if entry.get("verifiedAt") else "—"
    state = "已完整校验" if checked != "—" else "创建快检"
    directory = parent / folder
    data = directory / "business.sqlite3"
    receipt = directory / "snapshot.json"
    # The browser receives no paths, tenant identifiers, checksums or database content.
    # File metadata is a change indicator, never a replacement for a full CLI check.
    if directory.resolve() != directory or data.resolve() != data or receipt.resolve() != receipt:
        state = "路径异常"
    elif not data.is_file():
        state = "文件缺失"
    elif not receipt.is_file():
        state = "清单缺失"
    elif receipt.stat().st_mtime_ns != entry.get("receiptNs"):
        state = "清单已变化"
    else:
        current = data.stat()
        if (current.st_nlink != 1 or current.st_size != size or current.st_mtime_ns != entry["modifiedNs"]
                or any(os.path.lexists(str(data) + s) for s in ("-wal", "-shm", "-journal"))):
            state = "文件已变化"
    return [created, "升级前" if match[1] == "upgrade" else "手动", version,
            f"{size / 1048576:,.2f} MiB", state, checked]


def _backup_details(server, info):
    parent = server.store.path.parent
    path = parent / ".huineng-backups.json"
    project = (server.project_release or {}).get("projectId")
    if not project or not os.path.lexists(path):
        _facts(info, 本机备份="暂无登记")
        return
    try:
        binding = _backup_meta(parent / ".huineng-instance.json")
        index = _backup_meta(path)
        entries = index["copies"]
        if (binding.get("instanceId") != server.instance_id or not binding.get("tenantId")
                or index.get("owner") != dict(binding, projectId=project)
                or not isinstance(entries, list) or not 1 <= len(entries) <= 8):
            raise ValueError
        rows = [_backup_row(parent, project, row) for row in entries]
    except (OSError, ValueError, KeyError, TypeError, OverflowError, RecursionError, RuntimeError):
        _facts(info, 本机备份="登记异常")
        return
    _facts(info, 本机备份=rows[0][0], 最近备份状态=rows[0][4])
    _table(info, "本机备份", "生成时间 来源 版本 大小 文件状态 最近完整校验", rows)


def _report_details(server, now, info, db):
    reports = server.reports
    plan, _, _ = reports.schedule(db, now)
    points = server.report_points()
    clock = plan["time"]
    _facts(info, 计划版本=_count(plan["revision"]), 归档对象=points.get(plan["pointId"], "未选择"),
           每日执行=clock if re.fullmatch(r"\d\d:\d\d", clock) else "时刻无效",
           下次归档=_when(plan["nextRunAt"]) if plan["enabled"] else "计划未启用",
           失败重试="间隔至少 1 小时，每日每个测点最多自动尝试 3 次")
    records = db.execute("""SELECT day,point,status,attempted,attempts FROM daily_report
                            WHERE site=? ORDER BY day DESC LIMIT 8""", (reports.site,))
    names = {"ready": "已归档", "empty": "连续数据不足", "failed": "历史汇总失败"}
    _table(info, "本站近期归档", "日期 测点 结果 尝试次数 最近执行",
           [[day, points[p], names.get(status, "未知"), _count(n), _when(at)]
            for day, p, status, at, n in records if p in points and re.fullmatch(r"\d{4}-\d\d-\d\d", day)])


def _frame_details(server, now, rows, db):
    if server.multi_gateway:
        for key, channel in server.receiver.channels.items():
            _channel_details(server, channel, now, rows, db, key + " · ")
    else:
        _channel_details(server, server.receiver, now, rows, db)


def _channel_details(server, receiver, now, rows, db, prefix=""):
    monitoring = receiver.monitoring
    gateway = rows["gateway"]
    info = gateway["inspection"]
    collector = rows["collector"]["inspection"]
    telemetry = rows["telemetry"]["inspection"]
    stats = monitoring.stats(db)
    frame = monitoring.latest_frame(db)
    received = stats["lastReceivedAt"]
    if prefix:
        for section in (info, collector, telemetry):
            _facts(section, 网关编号=receiver.gateway.gateway_id)
    _facts(info, 库内首批=_when(stats["firstSampleAt"]), 最近签收=_when(received))
    _facts(collector, 最近签收=_when(received), 入库实时批次=_count(stats["frames"]))
    if not frame:
        return
    sent = frame["sentAt"]
    if (frame["customerId"] != server.instance_id or frame["gatewayId"] != receiver.gateway.gateway_id
            or frame["mode"] != receiver.gateway.mode or type(sent) is not int or type(received) is not int
            or min(sent, received) <= 0 or max(received - now, sent - now, sent - received) > 1000):
        raise ValueError
    if received >= sent and not prefix:
        gateway["latencyMs"] = received - sent
    deadline = db.execute("SELECT deadline FROM received_stream WHERE id=?", (monitoring.stream,)).fetchone()[0]
    _facts(collector, 最近发送=_when(sent), 超时检查截止=_when(deadline) if deadline else "无待查批次",
           当前批次="已超时" if now - sent >= STALE_MS else "时效内")
    batches = db.execute("""SELECT seq,sent FROM received_frame WHERE stream=?
                            ORDER BY sent DESC LIMIT 7""", (monitoring.stream,)).fetchall()
    recent = [[_count(seq), _when(at), _ms(at - prior), "跨过超时阈值" if at - prior >= STALE_MS else "时效内"]
              for (seq, at), (_, prior) in zip(batches, batches[1:])]
    _table(info, prefix + "最近实时批次间隔", "序号 发送时间 间隔 时效", recent)
    snapshot = receiver.read_at(max(sent, now, received), frame, last_valid=monitoring.last_valid(db, frame))
    points = server.visible_points(snapshot["points"])
    devices = {}
    for point in points:
        device = point["id"].partition(".")[0]
        devices.setdefault(device, []).append(point)
    quality = []
    reason_names = {"gatewayTimeout": "网关断联", "deviceOffline": "设备离线", "neverReported": "从未上报",
                    "sampleExpired": "读数过期", "missing": "本帧缺测", "waiting": "等待上报", "clockSkew": "时钟异常"}
    for device, group in devices.items():
        valid = [p for p in group if valid_reading(p["id"], p["value"], devices=receiver.devices)]
        alarm = sum(p["quality"] == "alarm" for p in valid)
        latest = max((p["lastValid"]["time"] for p in group if p.get("lastValid")), default=None)
        reasons = {}
        for p in group:
            if p["quality"] == "stale":
                label = reason_names.get(p.get("staleReason"), "原因未知")
                reasons[label] = reasons.get(label, 0) + 1
        reason = " · ".join(f"{name} {n}" for name, n in reasons.items()) or "—"
        quality.append([receiver.device_names[device], _count(len(group)), _count(len(valid)), _count(alarm),
                        _count(len(group) - len(valid)), _when(latest), reason])
    _facts(telemetry, 最近批次=_when(sent), 设备总数=_count(len(devices)),
           批次内容="设备离线空帧" if frame["scenario"] == "offline" else
           "无采样值" if not frame["samples"] else "含测点数据", 质量口径="越限点仍计入有效点")
    _table(telemetry, prefix + "本站最新批次的设备质量", "设备 总点数 有效 越限 缺失或过期 最后有效采样 失效原因与点数", quality)


def _queue_details(server, info):
    # Only after closing the inspection transaction. The signed request can time out.
    state = server.edge_collection("status", local=True)
    if "channels" in state:
        rows = []
        for channel in state["channels"]:
            queue = channel["outbox"]
            status = "已暂停" if queue and queue["paused"] else "推送正常" if channel["connected"] else "未连接"
            rows.append([channel["gatewayId"], status, _count(queue["pending"] if queue else None),
                         _count(channel["backfill"]["frames"]), _when(channel["backfill"]["lastReceivedAt"])])
        _table(info, "分通道补传", "网关 推送 待补传 已签收 最近补传签收", rows)
        return
    queue = state.get("outbox")
    if queue:
        if queue.get("reportedAt"):
            _facts(info, 现场状态采样=_when(queue["reportedAt"]))
        link = "已暂停，仍在本地采样" if queue["paused"] else "上报正常" if state["connected"] else "未确认"
        _facts(info, 现场链路=link, 缓存状态="正常" if queue["healthy"] else "读写或补传异常",
               本次启动实时发送=_count(queue.get("attempts"), " 次"), 实时确认=_count(queue.get("delivered"), " 次"),
               采集或发送失败=_count(queue.get("failures"), " 次"), 最近发送帧采集=_when(queue.get("lastAttemptAt")),
               最近确认帧采集=_when(queue.get("lastDeliveredAt")), 待补传=_count(queue["pending"], " 帧"),
               缓存占用=_count(queue["bytes"], " 字节"), 最早积压=_when(queue["oldestAt"]),
               待传末帧采集=_when(queue["latestAt"]), 累计补传确认=_count(queue["replayed"], " 帧"),
               累计发送失败=_count(queue.get("retries"), " 次"), 超期清理=_count(queue["expired"], " 帧"),
               最近补传确认=_when(queue["lastReplayAt"]), 缓存保留="7 天")
    else:
        _facts(info, 现场队列="未收到签名状态，网关未响应或未启用缓存")
    _backfill_details(info, state["backfill"])


def _backfill_details(info, archive):
    """Expose only aggregate receipt counts. Keep individual point IDs in the station's edge view."""
    _facts(info, 本站补传签收=_count(archive["frames"], " 帧"), 最近补传签收=_when(archive["lastReceivedAt"]))
    current = archive.get("pointReview")
    gap = archive.get("lastGapReview")
    if current:
        _facts(info, 补传核对时间=_when(current["receivedAt"]), 本批补传读数=_count(current["total"], " 条"),
               补传写入=_count(current["written"], " 条"), 补传重复=_count(current["duplicate"], " 条"),
               补传过期=_count(current["expired"], " 条"), 补传站外跳过=_count(current["skipped"], " 条"))
    elif archive["frames"]:
        _facts(info, 补传读数核对="暂无逐点回执")
    if gap and gap != current:
        _facts(info, 最近补传缺口=_when(gap["receivedAt"]), 该批补传过期=_count(gap["expired"], " 条"))
    rows = []
    for record in archive["ranges"][:6]:
        totals = record.get("counts") or {}
        rows.append([_when(record["start"]), _when(record["end"]), _count(record["count"]),
                     _when(record["receivedAt"]),
                     *(_count(totals.get(k)) for k in ("written", "duplicate", "expired", "skipped"))])
    _table(info, "近期补传签收", "起始采集 结束采集 帧数 签收时间 实写 重复 过期 站外跳过", rows)



def _reason(text, default):
    # Only short outcome labels. A raw exception, URL or credential is not a diagnosis.
    if isinstance(text, str) and (re.fullmatch(r"[\u3400-\u9fff，。 、（）]{1,40}", text)
                                  or re.fullmatch(r"地图代理 HTTP [45]\d\d|子站响应 \d{1,4}/\d{1,4}", text)):
        return text
    return default


def _sites(info, link):
    states = {"online": "正常响应", "offline": "未响应", "protected": "受保护", "unknown": "未确认"}
    sites = []
    for site in link.get("sites", [])[:32]:
        name, port = site.get("name"), site.get("port")
        if (not isinstance(name, str) or not re.fullmatch(r"[\u3400-\u9fffA-Za-z0-9 ()（）·_-]{1,48}", name)
                or re.search(r"[A-Za-z0-9_-]{24}", name)):
            name = "子站"
        sites.append([name, str(port) if type(port) is int and 0 < port <= 65535 else "未提供",
                      states.get(site.get("status"), "未确认"), _when(site.get("updatedAt")),
                      _reason(site.get("reason"), "未提供")])
    _table(info, "上次汇总的子站响应", "子站 端口 结果 数据时间 说明", sites)


def _external_details(server, now, row):
    key, info = row["id"], row["inspection"]
    if row["status"] == "disabled":
        _facts(info, 调用状态=row["summary"])
        return
    if key == "weather":
        _facts(info, 上游超时="4 秒", 成功缓存=_count(qweather.SUCCESS_TTL, " 秒"),
               失败缓存=_count(qweather.FAILURE_TTL, " 秒"), 并发上限="4 个不同请求")
        forecasts = server.site_forecasts
        config = qweather.read_configuration(forecasts.configuration)
        if config:
            prefix = (config[0], sha256(config[1].encode("ascii")).digest())
            with forecasts.lock:
                current = time.monotonic()
                active = [data["status"] for req, (expires, data) in forecasts.cache.items()
                          if req[:2] == prefix and expires > current]
                running = sum(req[:2] == prefix for req in forecasts.running)
            _facts(info, 有效成功缓存=_count(active.count("ok")), 有效失败缓存=_count(active.count("unavailable")),
                   请求进行中=_count(running))
    elif key == "map":
        _facts(info, 代理范围="地图样式、坐标转换", 上游超时="5 秒",
               单次响应上限=f"{amap_service.MAX_PAYLOAD // 1048576} MiB")
    elif server.project_directory:
        _facts(info, 单站超时="2 秒", 并发上限="3 个子站")
    else:
        _facts(info, 运行摘要="已绑定" if server.summary_key else "未绑定",
               告警策略同步="已绑定" if server.notification_key else "未绑定")
    runtime = server.project_runtime
    link = runtime.get_link(key)
    calls = runtime.link_history(key)[:12] or ([link] if link else [])
    if not calls:
        _facts(info, 请求记录="进程启动后暂无业务请求")
        return
    last = calls[0]
    if 0 <= now - last["at"] < 300_000:
        row["latencyMs"] = last["latencyMs"]
    _facts(info, 最近调用=_when(last["at"]), 最近耗时=_ms(last["latencyMs"]),
           最近请求结果=_reason(last.get("reason"), "成功" if last["success"] else "未成功"),
           近期成功请求=f"{sum(bool(c['success']) for c in calls)} / {len(calls)} 次")
    if key == "enterprise" and link:
        _sites(info, link)
    history = []
    for call in calls:
        result = "成功" if call["success"] else ("未全部响应" if key == "enterprise" else "失败")
        history.append([_when(call["at"]), result, _ms(call["latencyMs"]), _reason(call.get("reason"), result)])
    _table(info, "最近业务调用", "时间 结果 耗时 说明", history)


def _inspect(info, check, *args):
    try:
        check(*args)
    except Exception:
        # Never serialize a provider error, a storage path or the failing record.
        _facts(info, 明细读取="部分明细不可用，下次巡检重试")


def _local_details(server, now, rows, details):
    database = rows["database"]
    info = details["database"]
    _facts(info, 读取锁等待上限="250 毫秒", 主查询耗时=_ms(database["latencyMs"]))
    if database["status"] != "ok":
        _facts(info, 读取结果="等待锁超时" if database["status"] == "warning" else database["summary"])
        return
    # Keep metadata, report and point queries in one short snapshot. No HTTP here.
    receiver = server.receiver
    local_receipts = receiver and not server.multi_gateway and receiver.ingest and receiver.field_status is None
    with closing(sqlite3.connect(server.store.path.as_uri() + "?mode=ro", uri=True, timeout=.1)) as db:
        db.execute("BEGIN")
        _inspect(info, _database_details, server, info, db)
        _inspect(info, _storage_details, server, info, db, now)
        if rows["reports"]["status"] != "disabled":
            _inspect(details["reports"], _report_details, server, now, details["reports"], db)
        if receiver:
            _inspect(details["telemetry"], _frame_details, server, now, rows, db)
            if local_receipts:
                # The signed field snapshot is in memory. After a restart the station
                # can still show its own receipts before the first new heartbeat.
                info = details["gateway"]
                _inspect(info, lambda: _backfill_details(info, receiver.monitoring.backfill_stats(db)))
    # A passive receiver has no address to query. Use its signed snapshot when available.
    if receiver and not local_receipts:
        _inspect(details["gateway"], _queue_details, server, details["gateway"])


def enrich(server, now_ms, readings):
    """Add bounded, display-ready diagnostics in memory. Keep collect() independently usable."""
    rows = {row["id"]: row for row in readings}
    details = _routes(server)
    for key, row in rows.items():
        row["inspection"] = details[key]
    receiver = server.receiver
    if receiver:
        _facts(details["collector"], 检查周期="2 秒", 超时阈值=_ms(STALE_MS))
        _facts(details["gateway"], 采集来源="设备上报" if receiver.ingest else "网关生成",
               推送周期=_ms(receiver.interval_ms), 失联阈值=_ms(STALE_MS))
        _facts(details["telemetry"], 批次超时=_ms(STALE_MS), 单点过期=_ms(FRESH_MS),
               本站配置点数=_count(sum(server.includes_point(p) for p in server.point_ids)))
    elif server.telemetry.gateway:
        _facts(details["gateway"], 读取方式="仅由业务请求触发，本次未发起采样")
    _inspect(details["database"], _local_details, server, now_ms, rows, details)
    _inspect(details["database"], _backup_details, server, details["database"])
    _inspect(details["api"], _usage, server, rows)
    _inspect(details["frontend"], _assets, server, details["frontend"])
    _inspect(details["control"], _control_details, server, details["control"])
    for key in ("map", "weather", "enterprise"):
        _inspect(details[key], _external_details, server, now_ms, rows[key])
    runtime = server.project_runtime
    with runtime.lock:
        previous = runtime.rows
    for key, row in rows.items():
        info = details[key]
        latency = row.get("latencyMs")
        prior = previous.get(key, {}).get("latencyMs")
        if latency is not None and prior is not None:
            diff = latency - prior
            _facts(info, 耗时较上次="持平" if not diff else ("增加 " if diff > 0 else "减少 ") + _ms(abs(diff)))
        if not info["facts"]:
            _facts(info, 本次检查=row["summary"], 检查说明=row["detail"])
    return readings
