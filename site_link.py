"""Optional outbound site heartbeats. No business reads, credentials or control actions."""
import argparse
from contextlib import suppress
from copy import deepcopy
from datetime import datetime
import hmac
from http.client import HTTPConnection, HTTPSConnection, HTTPException
import json
import os
from pathlib import Path
import re
import socket
import ssl
import stat
import sys
from tempfile import NamedTemporaryFile
from threading import Lock, Timer
import time
from urllib.parse import urlsplit

from service_health import local_response, validate_instance_id

PATH = "/internal/site-heartbeat/v1"
MAX_BODY = 4096
MAX_SKEW_MS = 90_000
STATUSES = ("healthy", "degraded", "unknown", "down")
TOKEN = re.compile(r"[A-Za-z0-9_-]{32,128}")
REPORT_KEYS = {"status", "projectId", "release", "devices", "onlineDevices", "lastSampleAt", "gateway"}
GATEWAY_KEYS = {"id", "mode", "status", "connected", "lastDeliveredAt"}
UPLOAD_COUNTS = ("attempts", "delivered", "failures")
QUEUE_COUNTS = ("pending", "replayed", "expired", "retries", "bytes")


def now_ms():
    return time.time_ns() // 1_000_000


def require(condition):
    if not condition:
        raise ValueError("联络配置或报文格式不正确。")


def exact(value, keys):
    require(isinstance(value, dict) and value.keys() == set(keys))


def unique(pairs):
    result = dict(pairs)
    require(len(pairs) == len(result))
    return result


def decode(raw):
    return json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique)


def read_json(path):
    with path.open("rb") as source:
        raw = source.read(1024 * 1024 + 1)
    require(len(raw) <= 1024 * 1024)
    try:
        return decode(raw)
    except (ValueError, RecursionError):
        raise ValueError("联络配置或缓存不是有效 JSON。") from None


def project_id(value):
    require(isinstance(value, str) and re.fullmatch(r"[a-z][a-z0-9-]{0,47}", value))
    return value


def release_number(value):
    require(isinstance(value, str) and len(value) <= 32 and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value))
    return value


def timestamp(value, now):
    if value is not None:
        require(type(value) is int and 0 < value <= now + MAX_SKEW_MS)
    return value


def port(value):
    require(type(value) is int and 1 <= value <= 65535)
    return value


def sample_time(value):
    if value is None:
        return None
    require(isinstance(value, str))
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(parsed.tzinfo is not None)
    return timestamp(int(parsed.timestamp() * 1000), now_ms())


def counts(devices, online):
    if devices is not None or online is not None:
        require(type(devices) is int and type(online) is int and 0 <= online <= devices <= 10_000_000)


def get_local(number, path, timeout):
    try:
        with local_response(port(number), "GET", path, timeout) as response:
            if response.status != 200 or response.headers.get_content_type() != "application/json":
                return None
            raw = response.read(65537)
            require(len(raw) <= 65536 and not response.length)
            value = decode(raw)
            require(isinstance(value, dict))
            return value
    except (OSError, HTTPException, RecursionError, ValueError):
        return None


class IdentityMismatch(ValueError):
    """Another process has occupied a configured local address."""


def bound(condition):
    if not condition:
        raise IdentityMismatch("本机实例或项目绑定不匹配。")


def validate_mobile(value, now_ms):
    # An optional v1 extension. Never forward IDs, names, origins or additional fields.
    exact(value, {"apiVersion", "configured", "version", "lastSeenAt"})
    require(type(value["apiVersion"]) is int and value["apiVersion"] == 1)
    require(type(value["configured"]) is bool)
    seen = timestamp(value["lastSeenAt"], now_ms)
    version = value["version"]
    if seen is None:
        require(version is None)
    else:
        require(isinstance(version, str) and re.fullmatch(r"[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}", version))
    return value


def validate_gateway_diagnostics(value, now, mode):
    """Aggregate, bounded counters only. No addresses, point names, errors or commands."""
    def counter(n):
        require(type(n) is int and 0 <= n <= 2**53 - 1)

    exact(value, {*UPLOAD_COUNTS, "intervalMs", "lastAttemptAt", "pointTable", "outbox"})
    require(type(value["intervalMs"]) is int and 1 <= value["intervalMs"] < 8000)
    for key in UPLOAD_COUNTS:
        counter(value[key])
    require(value["delivered"] <= value["attempts"])
    timestamp(value["lastAttemptAt"], now)
    table = value["pointTable"]
    if table is not None:
        require(mode == "simulation")
        exact(table, {"version", "conflict", "acknowledgedVersion"})
        counter(table["version"])
        require(type(table["conflict"]) is bool)
        if table["acknowledgedVersion"] is not None:
            counter(table["acknowledgedVersion"])
    queue = value["outbox"]
    if queue is not None:
        exact(queue, {*QUEUE_COUNTS, "oldestAt", "lastReplayAt", "healthy", "paused"})
        for key in QUEUE_COUNTS:
            counter(queue[key])
        require(type(queue["healthy"]) is bool and type(queue["paused"]) is bool)
        timestamp(queue["lastReplayAt"], now)
        timestamp(queue["oldestAt"], now)
        require((queue["pending"] == 0) == (queue["oldestAt"] is None))
    return value


def gateway_diagnostics(delivery):
    table = delivery.get("pointTable")
    if table is not None:
        require(isinstance(table, dict))
        table = {k: table.get(k) for k in ("version", "conflict", "acknowledgedVersion")}
    queue = delivery.get("outbox")
    if queue is not None:
        require(isinstance(queue, dict))
        queue = {k: queue.get(k) for k in (*QUEUE_COUNTS, "oldestAt", "lastReplayAt", "healthy", "paused")}
    summary = {k: delivery.get(k) for k in (*UPLOAD_COUNTS, "intervalMs", "lastAttemptAt")}
    summary.update(pointTable=table, outbox=queue)
    return validate_gateway_diagnostics(summary, now_ms(), delivery["mode"])


def local_status(target, role, timeout):
    health = get_local(target["port"], "/api/service-health", timeout)
    if health is None:
        return "down", None
    bound(health.get("role") == role and health.get("instanceId") == target["id"])
    status = health.get("status")
    return status if status in STATUSES else "unknown", health


def gateway_report(customer, gateway, timeout):
    bound(gateway.get("customerId") == customer["id"] and gateway["id"] != customer["id"])
    status, _ = local_status(gateway, "gateway", timeout)
    result = dict(id=gateway["id"], mode=gateway["mode"], status=status, connected=None, lastDeliveredAt=None)
    if status == "down":
        return result
    delivery = get_local(gateway["port"], "/api/delivery", timeout)
    if delivery is not None:
        bound(delivery.get("gatewayId") == gateway["id"] and delivery.get("customerId") == customer["id"]
              and delivery.get("mode") == gateway["mode"])
        try:
            require(type(delivery.get("connected")) is bool)
            last = timestamp(delivery.get("lastDeliveredAt"), now_ms())
            require(last is not None or not delivery["connected"])
            result.update(connected=delivery["connected"], lastDeliveredAt=last)
            # An older or incomplete delivery response still reports basic health.
            result["diagnostics"] = gateway_diagnostics(delivery)
        except ValueError:
            pass
    if result["connected"] is not True and status == "healthy":
        result["status"] = "degraded"
    return result


def probe(customer, gateway=None, timeout=2, *, strict=False):
    """Read an allowlist of local aggregates; never forward an upstream JSON object."""
    result = dict(status="down", projectId=None, release=None, devices=None, onlineDevices=None,
                  lastSampleAt=None, gateway=None)
    try:
        status, health = local_status(customer, "customer", timeout)
        summary = health.get("summary") if health else None
        result["status"] = status
        if status != "down":
            manifest = get_local(customer["port"], "/api/management/v1/manifest", timeout)
            if manifest is not None:
                bound(manifest.get("instanceId") == customer["id"] and manifest.get("role") == "customer"
                      and manifest.get("managementApi") == "v1")
                if manifest.get("mode") == "release":
                    actual = manifest.get("projectId")
                    bound(customer.get("projectId") in (None, actual))
                    try:
                        result.update(projectId=project_id(actual), release=release_number(manifest.get("release")))
                    except ValueError:
                        raise IdentityMismatch("发布身份无效。") from None
                else:
                    bound(not customer.get("projectId") and manifest.get("mode") == "workspace")
            elif customer.get("projectId"):
                result["status"] = "unknown"
            if (not customer.get("projectId") or result["projectId"]) and "mobile" in health:
                with suppress(ValueError):
                    result["mobile"] = validate_mobile(health["mobile"], now_ms())
            if isinstance(summary, dict) and (not customer.get("projectId") or result["projectId"]):
                try:
                    devices, online = summary.get("devices"), summary.get("onlineDevices")
                    counts(devices, online)
                    result.update(devices=devices, onlineDevices=online,
                                  lastSampleAt=sample_time(summary.get("lastSampleAt")))
                except (ValueError, OverflowError, OSError):
                    result["status"] = "degraded"
        if gateway is not None:
            result["gateway"] = gateway_report(customer, gateway, timeout)
        return result
    except IdentityMismatch:
        if strict:
            raise
        return dict(status="unknown", projectId=None, release=None, devices=None, onlineDevices=None,
                    lastSampleAt=None, gateway=None)


def secret(config, folder):
    require(("tokenEnv" in config) != ("tokenFile" in config))
    if "tokenEnv" in config:
        name = config["tokenEnv"]
        require(isinstance(name, str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}", name))
        token = os.environ.get(name, "")
    else:
        require(isinstance(config["tokenFile"], str))
        path = folder / config["tokenFile"]
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        if os.name == "posix":
            require(info.st_mode & 0o077 == 0)
        with path.open("rb") as source:
            raw = source.read(131)
        require(len(raw) <= 130)
        token = raw.decode("ascii").removesuffix("\n").removesuffix("\r")
    if not TOKEN.fullmatch(token):
        raise ValueError("未配置有效的独立站点令牌。")
    return token


def validate_site(item, *, sender):
    require(isinstance(item, dict))
    props = {"id", "tenantId", "projectId", "gateway"}
    props.update(("port", "center") if sender else ("name", "tenantName"))
    for flag in ("includeMobile", "includeGatewayDiagnostics"):
        if sender and flag in item:
            require(type(item[flag]) is bool)
            props.add(flag)
    exact(item, props | (item.keys() & {"tokenEnv", "tokenFile", "intervalSeconds"}))
    validate_instance_id(item["id"])
    validate_instance_id(item["tenantId"])
    project_id(item["projectId"])
    interval = item.get("intervalSeconds", 60)
    require(type(interval) is int and 30 <= interval <= 3600)
    if sender:
        port(item["port"])
    else:
        for key in ("name", "tenantName"):
            text = item[key]
            require(isinstance(text, str) and text.strip() and len(text) <= 80 and text.isprintable())
    gateway = item["gateway"]
    if gateway is not None:
        exact(gateway, {"id", "mode", "port"} if sender else {"id", "mode"})
        require(validate_instance_id(gateway["id"]) != item["id"])
        require(gateway["mode"] in ("simulation", "ingest"))
        if sender:
            require(port(gateway["port"]) != item["port"])
    return interval


def validate_report(report, site, sent_at):
    if isinstance(report, dict) and "mobile" in report:
        exact(report, REPORT_KEYS | {"mobile"})
        require(report["projectId"] is not None)
        validate_mobile(report["mobile"], sent_at)
    else:
        exact(report, REPORT_KEYS)
    require(report["status"] in STATUSES)
    if report["projectId"] is None:
        require(report["status"] in ("down", "unknown") and report["release"] is None)
        require(all(report[key] is None for key in ("devices", "onlineDevices", "lastSampleAt")))
    else:
        require(report["status"] != "down")
        require(report["projectId"] == site["projectId"])
        release_number(report["release"])
    timestamp(report["lastSampleAt"], sent_at)
    counts(report["devices"], report["onlineDevices"])
    expected, gateway = site["gateway"], report["gateway"]
    if expected is None:
        require(gateway is None)
    else:
        if isinstance(gateway, dict) and "diagnostics" in gateway:
            exact(gateway, GATEWAY_KEYS | {"diagnostics"})
            require(gateway["status"] != "down" and gateway["connected"] is not None)
            validate_gateway_diagnostics(gateway["diagnostics"], sent_at, expected["mode"])
        else:
            exact(gateway, GATEWAY_KEYS)
        require(gateway["id"] == expected["id"] and gateway["mode"] == expected["mode"])
        require(gateway["status"] in STATUSES)
        require(gateway["connected"] is None or type(gateway["connected"]) is bool)
        timestamp(gateway["lastDeliveredAt"], sent_at)
        require(gateway["connected"] is not True or gateway["lastDeliveredAt"] is not None)
        require(gateway["status"] != "healthy" or gateway["connected"] is True)
        require(gateway["status"] != "down" or gateway["connected"] is None)


def validate_message(data, site, received_at):
    exact(data, {"id", "tenantId", "projectId", "sentAt", "report"})
    require(all(data[key] == site[key] for key in ("id", "tenantId", "projectId")))
    sent_at = data["sentAt"]
    require(type(sent_at) is int and abs(sent_at - received_at) <= MAX_SKEW_MS)
    validate_report(data["report"], site, sent_at)


def atomic_write(path, values):
    path.parent.mkdir(mode=0o700, exist_ok=True)
    handle = NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False)
    temporary = Path(handle.name)
    try:
        with handle:
            json.dump(values, handle, allow_nan=False, separators=(",", ":"))
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


class Receiver:
    """Single-process central intake. The HTTP handler checks the path, method and local origin."""

    def __init__(self, path, reserved_ids):
        path = Path(path)
        self._state_file = path.parent / ".runtime" / f"{path.stem}.state.json"
        self._sites, self._tokens, self._last = {}, {}, {}
        self._lock = Lock()
        if not path.exists():
            return
        config = read_json(path)
        exact(config, {"sites"})
        require(isinstance(config["sites"], list) and len(config["sites"]) <= 256)
        used = set(reserved_ids)
        for item in config["sites"]:
            interval = validate_site(item, sender=False)
            for target in (item, item["gateway"]):
                if target:
                    require(target["id"] not in used)
                    used.add(target["id"])
            token = secret(item, path.parent)
            require(token not in self._tokens.values())
            self._tokens[item["id"]] = token
            self._sites[item["id"]] = dict(
                {k: item[k] for k in ("id", "name", "tenantId", "tenantName", "projectId", "gateway")},
                intervalSeconds=interval)
        if self._sites and self._state_file.exists():
            values = read_json(self._state_file)
            require(isinstance(values, dict))
            for key, item in values.items():
                site = self._sites.get(key)
                if site is None:
                    continue
                exact(item, {"receivedAt", "message"})
                received_at = timestamp(item["receivedAt"], now_ms())
                require(received_at is not None)
                data = item["message"]
                if isinstance(data, dict) and (data.get("projectId"), data.get("tenantId")) != (
                        site["projectId"], site["tenantId"]):
                    continue
                if isinstance(data, dict) and isinstance(data.get("report"), dict):
                    old_gateway = data["report"].get("gateway")
                    if isinstance(old_gateway, dict):
                        old_gateway = {field: old_gateway.get(field) for field in ("id", "mode")}
                    if old_gateway != site["gateway"]:
                        continue
                validate_message(data, site, received_at)
                self._last[key] = item

    def snapshot(self):
        with self._lock:
            result = []
            for key, site in self._sites.items():
                last = self._last.get(key)
                result.append(dict(
                    deepcopy(site),
                    lastContactAt=last["receivedAt"] if last else None,
                    report=deepcopy(last["message"]["report"]) if last else None))
            return result

    def receive(self, headers, rfile):
        auth = headers.get_all("Authorization", [])
        if len(auth) != 1 or not auth[0].startswith("Bearer ") or not TOKEN.fullmatch(auth[0][7:]):
            return 401, {"error": "认证失败。"}
        key = next((k for k, token in self._tokens.items() if hmac.compare_digest(token, auth[0][7:])), None)
        if key is None:
            return 401, {"error": "认证失败。"}
        lengths = headers.get_all("Content-Length", [])
        if ("Transfer-Encoding" in headers or "Content-Encoding" in headers or len(lengths) != 1 or
                not re.fullmatch(r"[1-9][0-9]{0,9}", lengths[0])):
            return 400, {"error": "请求长度无效。"}
        length = int(lengths[0])
        if length > MAX_BODY:
            return 413, {"error": "请求体过大。"}
        types = headers.get_all("Content-Type", [])
        if len(types) != 1 or not re.fullmatch(r"application/json(?:;\s*charset=utf-8)?", types[0], re.I):
            return 415, {"error": "需要 JSON 报文。"}
        try:
            raw = rfile.read(length)
            require(len(raw) == length)
            data = decode(raw)
            received_at = now_ms()
            if isinstance(data, dict) and data.get("id") != key:
                return 403, {"error": "站点绑定不匹配。"}
            validate_message(data, self._sites[key], received_at)
        except (ValueError, OSError, RecursionError):
            return 400, {"error": "报文内容、绑定或时间无效。"}
        with self._lock:
            previous = self._last.get(key)
            if previous and previous["message"]["sentAt"] >= data["sentAt"]:
                return 409, {"error": "重复或过期的联络报文。"}
            proposed = {**self._last, key: dict(message=data, receivedAt=received_at)}
            try:
                atomic_write(self._state_file, proposed)
            except OSError:
                return 503, {"error": "暂时无法保存联络状态。"}
            self._last = proposed
        return 200, {"ok": True}


def center_origin(origin):
    require(isinstance(origin, str) and re.fullmatch(
        r"(?:https?://)(?:[A-Za-z0-9.-]+|\[[A-Fa-f0-9:]+\])(?::[0-9]{1,5})?/?", origin))
    parsed = urlsplit(origin)
    require(parsed.hostname and (parsed.scheme == "https" or parsed.hostname == "127.0.0.1"))
    if parsed.port is not None:
        port(parsed.port)
    return parsed


def post(origin, token, message):
    """Send one bounded request. Never follow a redirect or execute response content."""
    dest = center_origin(origin)
    require(TOKEN.fullmatch(token))
    raw = json.dumps(message, allow_nan=False, separators=(",", ":")).encode("utf-8")
    require(len(raw) <= MAX_BODY)
    if dest.scheme == "https":
        conn = HTTPSConnection(dest.hostname, dest.port, timeout=6, context=ssl.create_default_context())
    else:
        conn = HTTPConnection("127.0.0.1", dest.port, timeout=6)
    timer = None
    try:
        conn.connect()

        def stop(sock):
            with suppress(OSError):
                sock.shutdown(socket.SHUT_RDWR)

        timer = Timer(8, stop, (conn.sock,))
        timer.start()
        conn.request("POST", PATH, body=raw, headers={
            "Authorization": "Bearer " + token, "Content-Type": "application/json", "Connection": "close"})
        with conn.getresponse() as response:
            if response.status != 200:
                raise ValueError("中心未确认本次联络。")
            reply = response.read(257)
            require(len(reply) <= 256 and not response.length)
            data = decode(reply)
            exact(data, {"ok"})
            require(data["ok"] is True)
    finally:
        if timer is not None:
            timer.cancel()
        conn.close()


class SiteLink:
    def __init__(self, config_path):
        path = Path(config_path)
        item = read_json(path)
        self.interval = validate_site(item, sender=True)
        # Keep sending the original strict schema until the central receiver is upgraded.
        self._include_mobile = item.get("includeMobile", False)
        self._include_diagnostics = item.get("includeGatewayDiagnostics", False)
        center_origin(item["center"])
        self._token = secret(item, path.parent)
        self._origin = item["center"]
        self._ids = {k: item[k] for k in ("id", "tenantId", "projectId")}
        self._customer = dict(self._ids, port=item["port"])
        self._gateway = dict(item["gateway"], customerId=item["id"]) if item["gateway"] else None

    def send(self):
        report = probe(self._customer, self._gateway, strict=True)
        if not self._include_mobile:
            report.pop("mobile", None)
        if report["gateway"] and not self._include_diagnostics:
            report["gateway"].pop("diagnostics", None)
        data = dict(self._ids, sentAt=now_ms(), report=report)
        validate_message(data, dict(self._ids, gateway=self._gateway), now_ms())
        post(self._origin, self._token, data)


def main(argv=None):
    parser = argparse.ArgumentParser(description="向指定中心单向上报本机站点汇总状态")
    parser.add_argument("--config", required=True, type=Path, help="私有联络配置文件")
    parser.add_argument("--once", action="store_true", help="只联络一次")
    args = parser.parse_args(argv)
    try:
        agent = SiteLink(args.config)
    except (OSError, ValueError, RecursionError):
        print("联络配置无效，请检查中心地址、实例、间隔和令牌来源。", file=sys.stderr)
        return 2
    while True:
        try:
            agent.send()
            if args.once:
                print("中心已确认联络。")
                return 0
        except (OSError, ValueError, HTTPException, RecursionError):
            print("联络未成功，请核对绑定、凭据、时钟和中心可用性。", file=sys.stderr)
            if args.once:
                return 1
        time.sleep(agent.interval)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
