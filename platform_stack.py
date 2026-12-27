"""Run the local platform as independent processes. All paths are project-relative."""
import argparse
from contextlib import closing, contextmanager, nullcontext
from hashlib import sha256
import http.client
import json
import os
from pathlib import Path
from secrets import token_urlsafe
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from uuid import uuid4
import webbrowser

from service_health import local_response, validate_instance_id
from supervision.config import configuration


ROOT = Path(__file__).resolve().parent
DEFAULT_CONFIG = ROOT / "deploy/local.json"
HOST = "127.0.0.1"
LEGACY = (ROOT / "data/huineng.sqlite3", ROOT / "data/yundian.sqlite3")


def service_url(target):
    path = "/api/service-health" if target.role == "gateway" else "/"
    return f"http://{HOST}:{target.port}{path}"


def runtime(config):
    return config.parent / ".runtime" / config.name


@contextmanager
def exclusive(path):
    """OS-owned locks are released on exit, even after an abnormal process exit."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as lock:
        lock.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise ValueError(f"该配置或数据目录正在使用中：{path.parent}") from error
        yield


def save(path, info):
    pending = path.with_suffix(".pending")
    pending.write_text(json.dumps(info), encoding="utf-8")
    pending.replace(path)


def records(config, only=None):
    result = {}
    by_port = {}
    for path in runtime(config).glob("service-*.json"):
        try:
            info = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            continue
        if not isinstance(info, dict):
            raise ValueError(f"服务运行记录无效：{path}")
        identifier = validate_instance_id(info.get("id"))
        token = info.get("token", "")
        if (info.get("config") != str(config) or path.name != f"service-{identifier}.json"
                or not isinstance(token, str) or len(token) != 32 or not token.isalnum() or type(info.get("port")) is not int
                or not 1 <= info["port"] <= 65535 or not info.get("run")):
            raise ValueError(f"服务运行记录无效：{path}")
        if not only or identifier == only:
            result[identifier] = info
            by_port.setdefault(info["port"], []).append(identifier)
    # A renamed gateway can leave an older generation's record on the same
    # port. Never let directory iteration order select a live worker. Keep
    # per-ID lookups and stopped records available for shutdown and cleanup.
    for port, identifiers in by_port.items():
        if len(identifiers) == 1 or not listening(port):
            continue
        owners = [name for name in identifiers if probe(port, result[name]["run"])]
        if len(owners) != 1:
            raise ValueError(f"端口 {port} 的服务身份无法确认，未操作")
        for name in identifiers:
            if name != owners[0]:
                del result[name]
    return result


def unlink_runtime(path):
    # On Windows an unlink can briefly return access denied while a handle
    # from the other process is closing. Keep genuine permission failures visible.
    for attempt in range(6):
        try:
            path.unlink(missing_ok=True)
            return
        except PermissionError:
            if os.name != "nt" or attempt == 5:
                raise
            time.sleep(0.02)


def stop(config, only=None):
    # Read the worker's original port and generation, even after edits or invalid JSON.
    for identifier, info in reversed(records(config, only).items()):
        record = runtime(config) / f"service-{identifier}.json"
        signal = runtime(config) / (info["token"] + ".stop")
        signal.touch()
        deadline = time.monotonic() + 12
        closed_at = None
        while record.exists():
            now = time.monotonic()
            if not listening(info["port"]):
                # Give a shutting-down worker time to retire its own files.
                # An already dead worker may have left stale metadata behind.
                closed_at = closed_at or now
                if now - closed_at >= 0.3:
                    break
            if now >= deadline:
                raise ValueError(f"{identifier} 未确认停止，请检查服务状态")
            time.sleep(0.05)
        unlink_runtime(signal)
        unlink_runtime(record)
        print(f"{identifier} 已停止")


def project_path(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("配置中的文件路径不能为空")
    return (ROOT / value).resolve()


def channel_key(path, *, existing_only=False):
    """A channel is shared by two processes. Publish the whole key atomically."""
    if not existing_only and not path.exists():
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        pending = path.with_name(uuid4().hex + ".pending")
        with os.fdopen(os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
            file.write(token_urlsafe(32))
        try:
            os.link(pending, path)
        except FileExistsError:
            pass
        finally:
            pending.unlink()
    key = path.read_text(encoding="ascii")
    if len(key) != 43 or not key.replace("_", "").replace("-", "").isalnum():
        raise ValueError("服务通道凭据无效，请核对部署目录")
    return key


def release_server(directory):
    """Switch a dedicated customer process to its verified, stdlib-only bundle."""
    import sysconfig

    # Never search the checkout, PYTHONPATH or installed packages for a missing
    # dependency. This applies to lazy imports for the entire worker lifetime.
    stdlib = [Path(sysconfig.get_path(key)) for key in ("stdlib", "platstdlib")]
    extensions = sysconfig.get_config_var("DESTSHARED")
    paths = [directory, *stdlib]
    if os.name == "nt":
        paths.append(Path(sys.base_prefix) / "DLLs")
    if extensions:
        paths.append(Path(extensions))
    sys.path[:] = [str(path) for path in dict.fromkeys(paths)]
    sys.dont_write_bytecode = True
    # The launcher itself imported service_health for its loopback checks.
    # Discard any cached customer modules before the first server import.
    bundled = {p.stem for p in directory.iterdir() if p.suffix == ".py" or p.is_dir()}
    for name in tuple(sys.modules):
        if name.partition(".")[0] in bundled:
            del sys.modules[name]
    from server import HuinengServer
    return HuinengServer


def standalone_handler(handler):
    """Keep the local demo bridges in older builds off the network, even on port 18731."""
    class StandaloneHandler(handler):
        def end_headers(self):
            # The response policy also applies when a frozen HTML meta tag permits 18732.
            self.send_header("Content-Security-Policy", "frame-src 'none'")
            super().end_headers()

        def session_response(self, *args, **kwargs):
            response = super().session_response(*args, **kwargs)
            response["serviceTicketsDemo"] = False
            return response

    return StandaloneHandler


DEMO_STATIONS = {"power-room": ("room", "HN-ROOM", "distribution"),
                 "solar-station": ("solar", "HN-PV", "solar"),
                 "storage-station": ("storage", "HN-ESS", "storage")}


def _local_demo_station(deployment, site, manifest):
    """A cloned project or an independent install must not inherit the local demo channels."""
    project = manifest.get("projectId")
    access = getattr(deployment, "_enterprise_access", None)
    return (deployment.mode == "local" and manifest.get("mode", "demo") == "demo"
            and site.id not in deployment.grants and deployment.projects.get(site.id) == project
            and (access is None or site.id not in access.bindings)
            and DEMO_STATIONS.get(project) == (site.id, site.tenant_id, manifest.get("profile"))
            and deployment.projects.get("customer") == "enterprise-demo"
            and any(p.id == "customer" and p.tenant_id == "LOCAL-PARK" for p in deployment.customers))


def linked_projects(deployment, parent, release):
    """Explicit project links only. No session or raw gateway data is shared."""
    linked = []
    for entry in release.manifest.get("subprojects", []):
        site = next((s for s in deployment.customers if s.id == entry["instance"]), None)
        if not site or site.id == parent.id or deployment.projects.get(site.id) != entry["project"]:
            continue
        if parent.tenant_id != site.tenant_id:
            # Only the preset local parent may see even the directory metadata
            # across tenants. Check the selected child before contacting its port.
            if (deployment.mode != "local" or parent.id != "customer" or parent.tenant_id != "LOCAL-PARK"
                    or release.manifest.get("projectId") != "enterprise-demo"
                    or release.manifest.get("mode", "demo") != "demo"
                    or DEMO_STATIONS.get(entry["project"]) != (site.id, site.tenant_id, entry["profile"])):
                continue
            try:
                child = deployment.release_for(site)
            except (OSError, ValueError, RuntimeError):
                continue  # A missing/unverifiable child must not prevent the parent from starting.
            if not child or not _local_demo_station(deployment, site, child.manifest):
                continue
        linked.append((site, entry))
    return linked


def project_directory(deployment, parent, release):
    linked = linked_projects(deployment, parent, release)
    lock, cache = threading.Lock(), {}

    def snapshot(site, entry):
        result = dict(id=site.id, profile=entry["profile"], name=site.name, port=site.port, status="unknown")
        try:
            with local_response(site.port, "GET", "/api/management/v1/manifest", 1.2) as response:
                if response.status == 403:
                    return dict(result, status="protected")
                if response.status != 200:
                    return result
                data = json.loads(response.read(16384))
                if not isinstance(data, dict) or data.get("instanceId") != site.id or data.get("projectId") != entry["project"]:
                    return result
                result.update(status="online", release=data.get("release"))
        except (OSError, ValueError, http.client.HTTPException):
            result.update(status="offline")
        return result

    def directory():
        with lock:
            if cache.get("expires", 0) <= time.monotonic():
                from concurrent.futures import ThreadPoolExecutor
                with ThreadPoolExecutor(max_workers=6) as pool:
                    cache["sites"] = list(pool.map(lambda pair: snapshot(*pair), linked))
                cache["expires"] = time.monotonic() + 15
            return {"sites": cache["sites"]}
    return directory


class _EnterpriseAccess:
    """One running deployment may lose scopes, never acquire or renew them."""

    def __init__(self, path, spec, grants):
        self.path = path
        self.grants = grants
        self.lock = threading.Lock()
        self.scopes = {site: set(grant["scopes"]) if grant.get("enabled", True) else set()
                       for site, grant in grants.items()}
        self.expiry = {site: grant.get("expiresAt") for site, grant in grants.items()}
        self.bindings = {site: self._binding(spec, site, grant) for site, grant in grants.items()}

    @staticmethod
    def _binding(spec, site, grant):
        # A running process must not reuse keys or a cached result when either
        # endpoint has been repointed at a different tenant, DB or gateway.
        fields = ("role", "port", "tenantId", "projectId", "db", "mode", "customerId")
        peers = {item["id"]: tuple(item.get(k) for k in fields)
                 for item in spec["services"]
                 if item["id"] in (site, grant["instance"]) or item.get("customerId") == site}
        return spec.get("deploymentMode", "local"), grant["instance"], grant["project"], peers

    def allows(self, site, scope):
        with self.lock:
            if scope not in self.scopes.get(site, ()):
                return False
            try:
                spec = json.loads(self.path.read_text(encoding="utf-8-sig"))
                configuration(config=spec)
                live = {item["id"]: item["enterpriseAccess"] for item in spec["services"]
                        if "enterpriseAccess" in item}
                # Observe all reductions together, including scopes other than
                # the one being queried. A later file restore cannot undo them.
                for code, remaining in self.scopes.items():
                    grant = live.get(code)
                    local = self.grants.get(code)
                    if (not grant or not local or not grant.get("enabled", True) or not local.get("enabled", True)
                            or (local["instance"], local["project"]) != (grant["instance"], grant["project"])
                            or self._binding(spec, code, grant) != self.bindings[code]):
                        remaining.clear()
                        continue
                    remaining.intersection_update(grant["scopes"], local["scopes"])
                    for deadline in (grant.get("expiresAt"), local.get("expiresAt")):
                        if deadline is not None:
                            self.expiry[code] = min(self.expiry[code] or deadline, deadline)
                    if self.expiry[code] is not None and time.time_ns() >= self.expiry[code] * 1_000_000_000:
                        remaining.clear()
            except (OSError, ValueError, TypeError, KeyError, RecursionError):
                # An unavailable or malformed deployment must never authorize
                # stale data. Require a validated restart to restore access.
                for remaining in self.scopes.values():
                    remaining.clear()
            return scope in self.scopes[site]


def _station_allowed(deployment, site, channel):
    access = getattr(deployment, "_enterprise_access", None)
    if access is not None and site.id in access.bindings:
        return access.allows(site.id, channel)
    grant = deployment.grants.get(site.id)
    if grant is None:
        # The launcher's preset pairing is the only implicit channel.
        preset = DEMO_STATIONS.get(deployment.projects.get(site.id))
        return bool(preset and deployment.mode == "local" and preset[:2] == (site.id, site.tenant_id))
    if access is not None:
        return False  # A new binding requires a validated restart.
    until = grant.get("expiresAt")
    return (grant.get("enabled", True) and channel in grant["scopes"]
            and (until is None or time.time_ns() < until * 1_000_000_000))


def _guard_station(service, deployment, site):
    """Recheck signed requests in the child, including immutable older releases."""
    original = getattr(service, "station_request", None)
    if not callable(original):
        return False

    def guarded(path, request):
        channel = {"/internal/station-summary": "summary",
                   "/internal/station-notifications": "notifications"}.get(path)
        if not channel or not _station_allowed(deployment, site, channel):
            return {"status": "protected"}
        result = original(path, request)
        # A history scan may have waited behind a cache fill or a DB lock.
        return result if _station_allowed(deployment, site, channel) else {"status": "protected"}

    service.station_request = guarded
    preferences = getattr(service, "notification_preferences", None)
    if hasattr(preferences, "allow_enterprise"):
        preferences.allow_enterprise = lambda: _station_allowed(deployment, site, "notifications")
    return True


def station_channels(deployment, parent, release, channel):
    """Intersect the enterprise directory with the station's explicit delegation."""
    stations = []
    if channel not in ("summary", "notifications") or release.manifest.get("mode", "demo") != "demo":
        return stations
    for site, entry in linked_projects(deployment, parent, release):
        grant = deployment.grants.get(site.id)
        if grant:
            if (parent.id != grant["instance"] or parent.tenant_id != site.tenant_id
                    or release.manifest["projectId"] != grant["project"] or channel not in grant["scopes"]
                    or not _station_allowed(deployment, site, channel)):
                continue
        elif parent.tenant_id == site.tenant_id:
            # Only linked_projects' verified local demo exception grants implicit access.
            continue
        gateway = deployment.gateways.get(site.id)
        key = None
        if gateway and gateway.mode == "simulation":
            key = channel_key(deployment.station_key_path(channel, site)).encode()
        stations.append((site, entry, gateway, key))
    return stations


def enterprise_notifications(deployment, parent, release):
    from concurrent.futures import ThreadPoolExecutor
    from gateway.client import GatewayUnavailable, signed_post
    from notification_preferences import PreferenceError, expected_revision, station_settings, unavailable

    stations = station_channels(deployment, parent, release, "notifications")
    def allowed(site):
        return _station_allowed(deployment, site, "notifications")

    def exchange(station, targets, settings):
        site, entry, gateway, key = station
        row = dict(id=site.id, name=site.name, profile=entry["profile"])
        if not allowed(site):
            return dict(row, **unavailable("protected"))
        if not key:
            return dict(row, **unavailable("protected" if gateway else "unknown"))
        request = dict(entry, timestamp=time.time_ns() // 1_000_000, nonce=uuid4().hex,
                       gateway=gateway.id, action="read" if targets is None else "save")
        if targets is not None:
            request["change"] = dict(settings=settings, revision=targets[site.id])
        try:
            data = signed_post(site.port, "/internal/station-notifications", key, request, timeout=2.0)
            if data.get("status") in ("protected", "unknown"):
                return dict(row, **unavailable(data["status"]))
            revision = expected_revision(data["revision"])
            applied = station_settings(data["settings"])
            if targets is None:
                if data["status"] != "online":
                    raise ValueError
            elif data["status"] != "conflict" and (
                    data["status"] != "saved" or applied != settings or revision != targets[site.id] + 1
                    or data["updatedBy"] != "enterprise"):
                raise ValueError
            return dict(row, status=data["status"], message=data["message"], settings=applied,
                        revision=revision, updatedBy=data["updatedBy"], updatedAt=data["updatedAt"])
        except GatewayUnavailable:
            return dict(row, **unavailable("offline"))
        except (PreferenceError, KeyError, TypeError, ValueError):
            return dict(row, **unavailable("unknown"))

    def dispatch(targets, settings):
        selected = [station for station in stations if (targets is None or station[0].id in targets)
                    and allowed(station[0])]
        if targets is not None and len(selected) != len(targets):
            raise PreferenceError("所选站点未绑定到当前综合站。")
        with ThreadPoolExecutor(max_workers=3) as pool:
            rows = list(pool.map(lambda station: exchange(station, targets, settings), selected))
        visible = []
        for (site, entry, *_), row in zip(selected, rows):
            if allowed(site):
                visible.append(row)
            elif targets is not None:
                visible.append(dict(id=site.id, name=site.name, profile=entry["profile"], **unavailable("protected")))
        return visible

    return dispatch


def enterprise_operations(deployment, parent, release):
    from concurrent.futures import ThreadPoolExecutor
    from gateway.client import GatewayUnavailable, signed_post

    stations = station_channels(deployment, parent, release, "summary")

    def snapshot(station, at):
        site, entry, gateway, key = station
        if not _station_allowed(deployment, site, "summary"):
            return None
        empty = dict(energyKwh=None, chargeKwh=None, dischargeKwh=None, coverage=None)
        row = dict(id=site.id, name=site.name, port=site.port, profile=entry["profile"], status="unknown",
                   source=None, updatedAt=None, powerKw=None, soc=None, totalDevices=None, onlineDevices=None,
                   today=empty, yesterday=empty, trend=[], alarms=None)
        if not key:
            return dict(row, status="protected" if gateway else "unknown")
        try:
            data = signed_post(site.port, "/internal/station-summary", key, timeout=2.0,
                               data=dict(entry, timestamp=at, nonce=uuid4().hex, gateway=gateway.id))
            if data.get("status") == "protected":
                return dict(row, status="protected")
            if data.get("status") != "online" or data.get("source") != "simulation" or len(data["trend"]) != 672:
                return row
            step = 900_000
            start = at - at % step - (len(data["trend"]) - 1) * step
            trend = [dict(time=start + index * step, powerKw=kw) for index, kw in enumerate(data["trend"])]
            return dict(row, status="online", release=data["release"], source="simulation",
                        updatedAt=data["updatedAt"], powerKw=data["powerKw"], soc=data["soc"],
                        totalDevices=data["totalDevices"], onlineDevices=data["onlineDevices"],
                        today=data["today"], yesterday=data["yesterday"], trend=trend, alarms=data["alarms"])
        except GatewayUnavailable:
            return dict(row, status="offline")
        except (KeyError, TypeError, ValueError):
            return row

    def read():
        at = time.time_ns() // 1_000_000
        with ThreadPoolExecutor(max_workers=3) as pool:
            rows = list(pool.map(lambda station: snapshot(station, at), stations))
        return dict(timestamp=at, sites=[row for (site, *_), row in zip(stations, rows)
                                        if row and _station_allowed(deployment, site, "summary")])

    return read


class Deployment:
    def __init__(self, config):
        self.config = Path(config).resolve()
        spec = json.loads(self.config.read_text(encoding="utf-8-sig"))
        if not isinstance(spec, dict):
            raise ValueError("部署配置必须为 JSON 对象")
        self.targets, self.interval, self.timeout = configuration(config=spec)
        self.mode = spec.get("deploymentMode", "local")
        self.monitor = next((s for s in self.targets if s.role == "monitor"), None)
        providers = [s for s in self.targets if s.role == "provider"]
        self.customers = [s for s in self.targets if s.role == "customer"]
        if self.mode == "local" and (len(providers) != 1 or not self.customers):
            raise ValueError("本地部署需要一个服务方主平台和至少一个客户实例")
        if len({s.id.casefold() for s in self.targets}) != len(self.targets):
            raise ValueError("实例编号不能仅以大小写区分")
        self.provider = providers[0] if providers else None
        self.control = next((s for s in self.targets if s.role == "control"), None)
        self.website = next((s for s in self.targets if s.role == "website"), None)
        self.gateway_groups = {}
        self.field_channels = {item["id"]: item["fieldChannels"] for item in spec["services"]
                               if "fieldChannels" in item}
        for service in self.targets:
            if service.role == "gateway":
                self.gateway_groups.setdefault(service.customer_id, []).append(service)
        # Legacy routes and station summaries identify the group by its first channel.
        self.gateways = {owner: group[0] for owner, group in self.gateway_groups.items()}
        self.grants = {s["id"]: s["enterpriseAccess"] for s in spec["services"] if "enterpriseAccess" in s}
        self._enterprise_access = _EnterpriseAccess(self.config, spec, self.grants)
        # Bring up receivers before their publishers, then start the independent probes.
        priority = {"control": 0, "provider": 1, "customer": 2, "gateway": 3, "website": 4, "monitor": 5}
        self.targets.sort(key=lambda item: priority[item.role])
        self.monitor_db = project_path(spec.get("monitorDb", "data/supervision.sqlite3")) if self.monitor else None
        self.runtime = runtime(self.config)
        self.databases = {}
        self.frontends = {}
        self.projects = {}
        self._releases = {}
        entries = {item["id"]: item for item in spec["services"]}
        for item in entries.values():
            if "projectId" in item:
                from project_release import validate_project_id
                if item["role"] != "customer" or "dist" in item:
                    raise ValueError("projectId 仅适用于客户实例，且不能同时指定 dist")
                project_id = validate_project_id(item["projectId"])
                if project_id in self.projects.values():
                    raise ValueError("各客户实例必须使用不同的 projectId")
                self.projects[item["id"]] = project_id
        self.control_db = project_path(entries[self.control.id].get("db", "data/control/tenants.sqlite3")) if self.control else None
        customer_names = {}
        for target in self.customers:
            item = entries[target.id]
            if not target.tenant_id or not target.tenant_name:
                raise ValueError(f"{target.id} 需要 tenantId 和 tenantName")
            if customer_names.setdefault(target.tenant_id, target.tenant_name) != target.tenant_name:
                raise ValueError("同一客户编号对应了不同的客户名")
            # Keep the legacy single-site database when upgrading an old checkout.
            if target.id == "customer" and self.mode == "local":
                default, legacy = LEGACY
                if legacy.is_file() and not default.exists():
                    default = legacy
            else:
                default = ROOT / "data/instances" / target.id / "huineng.sqlite3"
            self.databases[target.id] = project_path(item.get("db", str(default)))
            if target.id not in self.projects:
                self.frontends[target.id] = project_path(item.get("dist", "dist"))
        databases = list(self.databases.values())
        if self.monitor_db:
            databases.append(self.monitor_db)
        if self.control_db:
            if self.control_db in LEGACY or self.control_db.parent in {p.parent for p in self.databases.values()}:
                raise ValueError("控制中心须使用独立的数据目录")
            databases.append(self.control_db)
        # Keep the gateway's pending data separate from both the application DB and the versioned runtime.
        self.field_queues = {}
        self.field_settings = {}
        for owner in self.customers:
            for gateway in self.gateway_groups.get(owner.id, []):
                if gateway.mode != "simulation":
                    continue
                parent = self.databases[owner.id].parent
                queue = (parent / "field" / f"{owner.tenant_id}.{owner.id}.{gateway.id}.sqlite3").resolve()
                if not queue.is_relative_to(parent):
                    raise ValueError("现场队列须位于本站数据目录。")
                self.field_queues[gateway.id] = queue
                settings = queue.with_suffix(".settings.sqlite3")
                if settings.resolve().parent != queue.parent:
                    raise ValueError("仿真网关设置须位于本站现场目录。")
                self.field_settings[gateway.id] = settings
                databases.extend((queue, settings))
        if len(set(databases)) != len(databases) or len({p.parent for p in self.databases.values()}) != len(self.customers):
            raise ValueError("各客户需要独立的数据目录，监测库不得与业务库共用文件")
        public = {*self.frontends.values(), *((ROOT / p).resolve() for p in ("provider/site", "dist", "control/site", "website/site"))}
        if self.projects:
            # Protect even inactive and currently invalid releases, without
            # opening another customer's package when starting a single site.
            public.add((ROOT / "releases").resolve())
        if any(self.config.is_relative_to(folder) or self.runtime.resolve().is_relative_to(folder) for folder in public):
            raise ValueError("配置和运行记录不能放入公开的前端目录")
        for path in databases:
            if path.suffix.lower() not in (".db", ".sqlite", ".sqlite3") or path.is_dir():
                raise ValueError("数据库路径应指向 .sqlite3、.sqlite 或 .db 文件")
            if any(path.is_relative_to(folder) for folder in public):
                raise ValueError("数据库不能放在可访问的前端目录中")
        files = [p.stat() for p in databases if p.is_file()]
        if any(s.st_nlink > 1 for s in files):
            raise ValueError("数据库不能是硬链接")
        spec_key = [str(ROOT), [s.public() for s in self.targets], self.interval, self.timeout,
                    self.monitor_db, self.databases, self.frontends]
        if self.control_db:
            spec_key.append(self.control_db)
        if self.projects:
            spec_key.append(self.projects)
        if self.grants:
            spec_key.append(self.grants)
        if self.field_channels:
            spec_key.append(self.field_channels)
        self.signature = sha256(json.dumps(spec_key, sort_keys=True, default=str).encode()).hexdigest()

    def preflight_release(self, package):
        """Check one candidate using the normal launcher checks, without selecting it."""
        from copy import copy
        project = package.manifest["projectId"]
        target = next((site for site in self.customers if self.projects.get(site.id) == project), None)
        if not target:
            raise ValueError(f"部署清单中没有绑定项目 {project} 的客户实例")
        trial = copy(self)
        trial._releases = {target.id: package}
        trial.frontends = {**self.frontends, target.id: package.web}
        trial.validate_resources([target])
        trial.validate_database(target)
        return trial

    def release_for(self, target):
        """Resolve only selected projects, once per invocation and again in each worker."""
        if target.id not in self.projects:
            return None
        if target.id not in self._releases:
            from project_release import resolve_release
            release = resolve_release(self.projects[target.id], root=ROOT)
            self._releases[target.id] = release
            self.frontends[target.id] = release.web
        return self._releases[target.id]

    def channel_bindings(self, owner):
        group = self.gateway_groups.get(owner.id, [])
        release = self.release_for(owner)
        manifest = release.manifest if release else {}
        inv = manifest.get("inventory", {})
        profile = manifest.get("profile")
        if profile == "distribution" and "bindings" in inv:
            from project_release import require_distribution_bindings
            require_distribution_bindings(release.runtime)
        if external := self.field_channels.get(owner.id):
            if (not release or profile not in ("distribution", "solar", "storage") or manifest.get("mode") != "customer"
                    or not inv.get("bindings") or not (release.runtime / "multi_gateway.py").is_file()
                    or b"supports_field_bindings = True" not in (release.runtime / "multi_gateway.py").read_bytes()):
                raise ValueError("现场分通道采集需要含完整设备绑定的配电、光伏或储能客户版发布包。")
            from gateway.catalog import field_bindings, instance_bindings, validate_inventory
            validate_inventory(inv, profile)
            bound = instance_bindings(inv, [c["id"] for c in external])
            for code, items in bound.items():
                field_bindings(items, code)
            return bound
        if (len(group) <= 1 and "bindings" not in inv and
                (profile not in ("solar", "storage") or inv.get("devices") in (["pv1"], ["ess1"]))):
            return {}
        if (not group or not release or profile not in ("distribution", "solar", "storage")
                or manifest.get("mode", "demo") != "demo" or any(g.mode != "simulation" for g in group)
                or not (release.runtime / "multi_gateway.py").is_file()):
            raise ValueError(f"{owner.id} 需要支持多设备采集的配电、光伏或储能仿真版本和对应网关。")
        from gateway.catalog import instance_bindings, point_ids, validate_inventory
        from gateway.protocol import MAX_BATCH_BYTES
        validate_inventory(inv, profile)
        bindings = instance_bindings(inv, [g.id for g in group])
        for gateway_id, items in bindings.items():
            points = point_ids(b["deviceId"] for b in items)
            # Reserve space for timestamp/value pairs and signed frame metadata.
            if sum(44 + len(p) for p in points) + 512 > MAX_BATCH_BYTES:
                raise ValueError(f"{gateway_id} 单帧测点过多，请将设备分配到更多网关。")
        return bindings

    @staticmethod
    def binding_digest(items):
        return sha256(json.dumps(items, sort_keys=True).encode()).hexdigest()

    def instance_signature(self, target):
        if target.role == "gateway" and target.id in self.field_settings:
            owner = next(c for c in self.customers if c.id == target.customer_id)
            if items := self.channel_bindings(owner).get(target.id):
                return self.binding_digest([self.signature, target.id, "bound-v1", items])
            if self.simulator_tools(owner):
                # A web-only release or another customer's upgrade must not
                # restart a compatible gateway. A wire protocol change must.
                key = [self.signature, target.id, "simulator-tools-v1"]
                return sha256(json.dumps(key).encode()).hexdigest()
        release = self.release_for(target)
        if not release:
            return self.signature
        key = [self.signature, target.id, release.manifest]
        return sha256(json.dumps(key, sort_keys=True).encode()).hexdigest()

    def version_label(self, target):
        release = self.release_for(target)
        if not release:
            return ""
        return f"{self.projects[target.id]}@{release.manifest['release']}   "

    def selected(self, only):
        selected = [s for s in self.targets if not only or s.id == only]
        if not selected:
            raise ValueError(f"没有编号为 {only} 的实例")
        return selected

    def lock(self, target):
        if target.role == "control":
            return self.control_db.parent / ".huineng-control.lock"
        if target.role == "monitor":
            return self.monitor_db.with_name("." + self.monitor_db.name + ".lock")
        if target.role == "customer":
            return self.databases[target.id].parent / ".huineng-instance.lock"

    def validate_resources(self, targets):
        site = ROOT / "provider/site"
        required = set()
        for target in targets:
            if target.role == "customer":
                self.release_for(target)
                required.add(self.frontends[target.id] / "index.html")
                if self.control:
                    required.add(self.frontends[target.id] / "sso.html")
            elif target.role == "control":
                required.update(ROOT / "control/site" / name for name in ("index.html", "app.js", "style.css"))
            elif target.role == "website":
                from website.server import ASSETS
                required.update(ROOT / "website/site" / name for name in ASSETS)
            elif target.role in ("provider", "monitor"):
                required.update(site / name for name in ("status.html", "status.css", "status.js"))
                if target.role == "provider":
                    from provider.architecture import ASSETS
                    required.update(site / name for name in ("index.html", "app.js", "desk.js", "desk.css", *ASSETS))
        for asset in required:
            if not asset.is_file():
                raise ValueError(f"缺少前端资源 {asset}")

    def validate_database(self, target, *, claim=False):
        if target.role == "control":
            from control.store import validate_database
            validate_database(self.control_db)
            return
        if target.role == "gateway":
            owner = next(c for c in self.customers if c.id == target.customer_id)
            self.validate_simulator_release(owner)
            return
        if target.role not in ("monitor", "customer"):
            return
        path = self.monitor_db if target.role == "monitor" else self.databases[target.id]
        tables = set()
        if path.is_file():
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
                tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if target.role == "monitor":
            allowed = {"service_samples", "service_details", "service_events", "sqlite_sequence"}
            if path in LEGACY or (tables and ("service_samples" not in tables or tables - allowed)):
                raise ValueError("监测库请使用独立的 SQLite 文件")
            return
        if tables and (not {"draft", "published"} <= tables or "service_samples" in tables):
            raise ValueError(f"{target.id} 的数据库属于其他应用")
        binding = path.parent / ".huineng-instance.json"
        identity = {"instanceId": target.id, "tenantId": target.tenant_id}
        legacy = path in LEGACY and target.id == "customer" and target.tenant_id == "LOCAL-PARK"
        if path in LEGACY and not legacy:
            raise ValueError("原始站点数据库仅允许 LOCAL-PARK 的 customer 实例接管")
        bound = binding.exists()
        if bound:
            if json.loads(binding.read_text(encoding="utf-8")) != identity:
                raise ValueError(f"{target.id} 的数据目录已绑定其他客户或实例")
        elif tables and not legacy:
            raise ValueError(f"{target.id} 不可接管未绑定的已有客户库，请指定独立的新目录")
        self.validate_simulator_release(target)
        if target.id in self.projects and {"station_rule", "received_stream"} <= tables:
            self.validate_station_rules(target, path)
        if claim and not bound:
            save(binding, identity)

    def simulator_tools(self, owner):
        gateway = self.gateways.get(owner.id)
        if not gateway or gateway.id not in self.field_settings:
            return False
        release = self.release_for(owner)
        if not release:
            return True
        spec = release.manifest
        modules = spec.get("modules")
        return (not self.channel_bindings(owner) and spec.get("mode", "demo") == "demo" and (modules is None or "devices" in modules)
                and (not spec.get("inventory") or spec.get("profile") in ("distribution", "solar", "storage"))
                and (release.runtime / "station_control.py").is_file()
                and (release.runtime / "station_models.py").is_file())

    def validate_simulator_release(self, target):
        bindings = self.channel_bindings(target)
        for member in self.gateway_groups.get(target.id, []):
            path = self.field_queues.get(member.id)
            if path and path.is_file():
                from gateway.catalog import queue_route
                with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
                    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='edge_route'").fetchone():
                        continue
                    row = db.execute("SELECT destination FROM edge_route WHERE id=1").fetchone()
                    if (row and row[0] != queue_route(bindings.get(member.id))
                            and db.execute("SELECT 1 FROM edge_frames LIMIT 1").fetchone()):
                        raise ValueError(f"{member.id} 有未确认的采集数据，请按原设备绑定完成补传后再切换。")
        if bindings:
            return
        gateway = self.gateways.get(target.id)
        if not gateway or gateway.id not in self.field_settings or target.id not in self.projects:
            return
        from gateway.point_table import has_versioned_backlog, read_simulator_settings
        settings = self.field_settings[gateway.id]
        opened, adjusted = read_simulator_settings(settings, gateway.id, target.id)
        release = self.release_for(target)
        if (not (release.runtime / "station_models.py").is_file()
                and has_versioned_backlog(self.field_queues[gateway.id], gateway.id, target.id)):
            raise ValueError(f"{target.id} 采集缓存仍有带点表版本的待补传帧，目标版本无法签收。"
                             "请先在支持点表的版本中恢复上报并完成补传。")
        if not opened and not adjusted:
            return
        inventory = release.manifest.get("inventory")
        compatible = self.simulator_tools(target)
        if inventory:
            compatible = compatible and all(
                p.split(".")[0] in inventory["devices"] and p not in inventory.get("excludePoints", ())
                for p in opened | adjusted)
        if not compatible:
            raise ValueError(f"{target.id} 仍有已分闸的仿真出线或调整中的模拟量，目标版本无法管理。"
                             "请先在原版本恢复仿真开关与点表并核对回读。")

    def validate_station_rules(self, target, path):
        # Older receivers key open alarms by point alone. Check only the stream
        # this project will resume, both before restart and under the worker lock.
        gateway = self.gateways.get(target.id)
        if not gateway:
            return
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
            # A pre-combination runtime would present even a disabled group as
            # an editable single-point rule. Do not silently discard conditions.
            if any(col[1] == "condition_set" for col in db.execute("PRAGMA table_info(station_rule)")):
                combined = db.execute("""
                    SELECT 1 FROM received_stream AS s JOIN station_rule AS r ON r.stream=s.id
                    WHERE s.gateway=? AND s.mode=? AND r.condition_set IS NOT NULL LIMIT 1
                """, (gateway.id, gateway.mode)).fetchone()
                if combined:
                    source = self.release_for(target).runtime / "station_rules.py"
                    if not source.is_file() or b"CONDITION_SET_VERSION = 1" not in source.read_bytes():
                        raise ValueError(f"{target.id} 当前采集流仍有组合规则，目标版本不支持多条件值守。"
                                         "请先处理活动告警，并删除组合规则或改为单测点规则。")
            active = db.execute("""
                SELECT 1 FROM received_stream AS s JOIN station_rule AS r ON r.stream=s.id
                WHERE s.gateway=? AND s.mode=? AND (r.enabled=1 OR r.alarm_id IS NOT NULL)
                LIMIT 1
            """, (gateway.id, gateway.mode)).fetchone()
        if not active:
            return
        release = self.release_for(target)
        manifest = release.manifest
        modules = manifest.get("modules")
        legacy = manifest.get("inventory") and manifest.get("profile") not in ("distribution", "solar", "storage")
        if (legacy or not (release.runtime / "station_rules.py").is_file()
                or (modules is not None and not {"automation", "alarms"}.issubset(modules))):
            raise ValueError(
                f"{target.id} 当前采集流仍有已启用的自定义规则或未恢复的规则告警，目标版本不支持站端规则。"
                "请先在支持站端规则的版本中处理活动告警并停用规则，再切换版本。"
            )

    def key_path(self, channel, customer):
        return self.runtime / "channels" / f"{channel}.{customer.tenant_id}.{customer.id}.key"

    def station_key_path(self, channel, customer):
        if grant := self.grants.get(customer.id):
            # A change of parent or project cannot inherit another delegation's key.
            identity = [grant["instance"], grant["project"], self.projects[customer.id]]
            channel += "." + self.binding_digest(identity)
        return self.key_path(channel, customer)

    def gateway_options(self, owner, gateway, bindings, *, existing_only=False):
        options = dict(id=gateway.id, port=gateway.port, mode=gateway.mode, push=True, intervalMs=2000)
        channel = "gateway"
        if bindings:
            channel += "." + gateway.id
            options.update(devices=[b["deviceId"] for b in bindings], bindings=bindings)
        options["secret"] = channel_key(self.key_path(channel, owner), existing_only=existing_only)
        return options

    def field_options(self, owner, bindings, *, existing_only=False):
        # These are remote senders, not local workers. Port numbers are local
        # to the field PCs and must never be used for callbacks or health probes.
        entries = []
        for row in self.field_channels[owner.id]:
            code = row["id"]
            items = bindings[code]
            secret = channel_key(self.key_path("field." + code, owner), existing_only=existing_only)
            entries.append(dict(id=code, port=row["port"], push=True, mode="ingest", intervalMs=2000,
                                devices=[b["deviceId"] for b in items], bindings=items, secret=secret))
        return dict(entries[0], channels=entries)

    def service(self, target, *, dedicated=False):
        if target.role == "control":
            from control.server import ControlServer
            return ControlServer(target.port, self.control_db, self.customers, instance_id=target.id,
                                 secrets_by_id={s.id: channel_key(self.key_path("control", s)) for s in self.customers},
                                 provider_port=self.provider.port)
        if target.role == "website":
            from website.server import WebsiteServer
            demo_port = next((s.port for s in self.customers if self.projects.get(s.id) == "enterprise-demo"), None)
            return WebsiteServer(target.port, target.id, demo_port)
        if target.role == "gateway":
            from gateway.server import GatewayServer
            owner = next(c for c in self.customers if c.id == target.customer_id)
            enable_tools = self.simulator_tools(owner)
            bindings = self.channel_bindings(owner).get(target.id)
            options = self.gateway_options(owner, target, bindings)
            return GatewayServer(target.port, instance_id=target.id, customer_id=owner.id,
                                 secret=options["secret"], mode=target.mode, bindings=bindings,
                                 customer_port=owner.port, interval_ms=2000,
                                 outbox_path=self.field_queues.get(target.id),
                                 point_table_path=self.field_settings.get(target.id) if enable_tools else None)
        if target.role == "monitor":
            from supervision.server import MonitorServer
            return MonitorServer(self.targets, self.interval, self.timeout, self.monitor_db)
        if target.role == "provider":
            from provider.architecture import Architecture
            from provider.server import ProviderServer
            return ProviderServer(target.port, self.monitor.port, instance_id=target.id,
                                  topology_config=self.config.with_suffix(".links.local.json"),
                                  topology_projects=self.projects,
                                  architecture=Architecture(self.targets, self.interval, self.timeout))
        bindings = self.channel_bindings(target)
        release = self.release_for(target)
        if release:
            if not dedicated:
                raise ValueError("独立项目只能通过 start 或 run 在单独进程中运行")
            from project_release import previous_web_assets
            previous_assets = previous_web_assets(release, ROOT)
            HuinengServer = release_server(release.runtime)
        else:
            from server import HuinengServer
        links = {}
        if getattr(HuinengServer, "supports_gateway_only", False):
            links["gateway_only"] = True
        if self.control:
            links["control"] = dict(port=self.control.port, tenantId=target.tenant_id,
                                    secret=channel_key(self.key_path("control", target)))
        if target.id in self.field_channels:
            links["gateway"] = self.field_options(target, bindings)
        if gateway := self.gateways.get(target.id):
            channels = [self.gateway_options(target, g, bindings.get(g.id)) for g in self.gateway_groups[target.id]]
            links["gateway"] = channels[0] if not bindings else dict(channels[0], channels=channels)
        service = HuinengServer(target.port, self.databases[target.id],
                                dist=self.frontends[target.id], instance_id=target.id, **links)
        if target.id in self.field_channels:
            service.field_binding = True
        if self.provider and hasattr(service, "operation_security"):
            service.operation_security.provider_port = self.provider.port
        if release:
            service.project_release = release.manifest
            service.previous_assets = previous_assets
            if release.manifest.get('subprojects'):
                service.project_directory = project_directory(self, target, release)
                if hasattr(service, "enterprise_operations"):
                    service.enterprise_operations = enterprise_operations(self, target, release)
                if hasattr(service, "enterprise_notifications"):
                    service.enterprise_notifications = enterprise_notifications(self, target, release)
            scopes = self.grants.get(target.id, {}).get("scopes", ())
            if _local_demo_station(self, target, release.manifest):
                scopes = ("summary", "notifications")
            elif scopes:
                scopes = [scope for scope in scopes if _station_allowed(self, target, scope)]
                if scopes and not _guard_station(service, self, target):
                    scopes = ()
            if release.manifest.get("mode", "demo") == "demo" and gateway and gateway.mode == "simulation":
                if "summary" in scopes and hasattr(service, "summary_key"):
                    service.summary_key = channel_key(self.station_key_path("summary", target)).encode()
                if "notifications" in scopes and hasattr(service, "notification_key"):
                    service.notification_key = channel_key(self.station_key_path("notifications", target)).encode()
        # Browser-only demonstration bridges are bound to these sample tenants and origins.
        # A customer clone on a reused port must never inherit another site's demo account.
        demo_pair = {
            ("customer", "LOCAL-PARK", 18731): "enterprise-demo",
            ("room", "HN-ROOM", 18741): "power-room",
            ("solar", "HN-PV", 18751): "solar-station",
            ("storage", "HN-ESS", 18761): "storage-station",
        }.get((target.id, target.tenant_id, target.port))
        reserved_origin = target.port in (18731, 18741, 18751, 18761)
        if (self.mode == "standalone" or (release and release.manifest.get("mode") == "customer")
                or (reserved_origin and (not self.provider or self.provider.port != 18732 or not demo_pair
                                         or (release and release.manifest["projectId"] != demo_pair)))):
            service.RequestHandlerClass = standalone_handler(service.RequestHandlerClass)
        return service

    def foreground(self, target):
        """One supervised process for systemd, Windows wrappers or Compose."""
        self.validate_resources([target])
        lock = self.lock(target)
        with exclusive(lock) if lock else nullcontext():
            self.validate_database(target, claim=True)
            self.check_running_simulator(target)
            with self.service(target, dedicated=True) as service:
                def stop_requested(*_):
                    threading.Thread(target=service.shutdown, daemon=True).start()
                signal.signal(signal.SIGINT, stop_requested)
                signal.signal(signal.SIGTERM, stop_requested)
                if hasattr(signal, "SIGBREAK"):
                    signal.signal(signal.SIGBREAK, stop_requested)
                print(f"{target.name}   {service_url(target)}", flush=True)
                service.serve_forever(poll_interval=0.25)

    def check_running_simulator(self, target):
        """Foreground supervisors have no manager records. Check only a live paired simulator."""
        for gateway in self.gateway_groups.get(target.id, []):
            self.check_publisher(target, gateway)

    def check_publisher(self, target, gateway):
        if gateway.id not in self.field_settings or not listening(gateway.port):
            return
        try:
            with local_response(gateway.port, "GET", "/api/delivery", 1) as response:
                data = json.loads(response.read(32_768))
                if (response.status != 200 or not isinstance(data, dict)
                        or data.get("gatewayId") != gateway.id or data.get("customerId") != target.id
                        or data.get("mode") != "simulation"):
                    raise ValueError
        except (ValueError, OSError, http.client.HTTPException, RecursionError):
            raise ValueError(f"无法确认 {target.id} 对应的仿真网关，请先检查 {gateway.id}。") from None
        bound = self.channel_bindings(target).get(gateway.id, ())
        if (data.get("simulatorTools", False) is not self.simulator_tools(target)
                or data.get("devices", []) != [b["deviceId"] for b in bound]):
            raise ValueError(f"{target.id} 与仿真网关 {gateway.id} 的点表协议不一致。"
                             "请先停止该网关，启动项目站后再启动网关。")

    def record(self, target):
        return self.runtime / f"service-{target.id}.json"

    def preflight(self, targets, restart_all):
        occupied = {}
        for info in records(self.config).values():
            port = info["port"]
            if not listening(port):
                continue
            if not probe(port, info["run"]):
                raise ValueError(f"端口 {port} 的服务身份无法确认，未操作")
            if not restart_all and info.get("deploymentSignature", info.get("signature")) != self.signature:
                raise ValueError("配置已更改，请整组 restart 以重载配置")
            occupied[port] = info
        for target in self.targets:
            # An unowned customer with the right ID would give the monitor misleading readings.
            if target.port not in occupied and listening(target.port):
                raise ValueError(f"{target.name} 端口 {target.port} 已被其他进程占用，未操作")
        locks = {item.get("lock") for item in occupied.values()}
        for target in targets:
            self.validate_database(target)
            lock = self.lock(target)
            if lock and lock.is_file() and str(lock) not in locks:
                with exclusive(lock):
                    pass
        return occupied

    def paired_targets(self, target, active, *, restart):
        """Couple only the running peer, and only across a simulator protocol boundary."""
        if target.role == "customer":
            owner, gateway = target, self.gateways.get(target.id)
        elif target.role == "gateway" and target.id in self.field_settings:
            owner, gateway = next(c for c in self.customers if c.id == target.customer_id), target
        else:
            return [target]
        if owner.id in self.field_channels:
            digest = self.binding_digest(self.channel_bindings(owner))
            if owner.port in active and active[owner.port].get("bindingDigest") != digest:
                raise ValueError(f"{owner.id} 的现场绑定已改变，请先核对各通道补传与配对。")
            return [target]
        if not gateway or gateway.id not in self.field_settings:
            return [target]
        if self.channel_bindings(owner):
            # Release-only upgrades keep the other channels collecting. A change
            # to the acquisition plan must be coordinated with every live peer.
            mismatched = [g for g in self.gateway_groups[owner.id] if g.port in active
                          and active[g.port].get("signature") != self.instance_signature(g)]
            expected = self.binding_digest(self.channel_bindings(owner))
            if mismatched or (owner.port in active and active[owner.port].get("bindingDigest") != expected):
                raise ValueError(f"{owner.id} 的采集绑定已改变，请先完成补传，再按本站部署清单重启。")
            return [target]
        peer = gateway if target == owner else owner
        running = active.get(peer.port)
        if not running:
            return [target]
        tools = self.simulator_tools(owner)
        mismatch = (running.get("signature") != self.instance_signature(gateway) if peer == gateway
                    else running.get("simulatorTools", False) != tools)
        if not mismatch:
            return [target]
        if not restart:
            raise ValueError(f"{owner.id} 与仿真网关 {gateway.id} 的点表协议不一致，"
                             f"请执行 restart --only {owner.id} 联动重启。")
        self.validate_resources([peer])
        self.validate_database(peer)
        return [owner, gateway]

    def worker(self, target, token):
        record = self.record(target)
        signal = self.runtime / f"{token}.stop"
        finished = threading.Event()
        lock = self.lock(target)
        with exclusive(lock) if lock else nullcontext():
            self.validate_database(target, claim=True)
            with self.service(target, dedicated=True) as service:
                def stop_on_request():
                    while not finished.wait(0.1):
                        if signal.exists():
                            service.shutdown()
                            return

                service.run_id = uuid4().hex
                extra = {}
                if release := self.release_for(target):
                    extra = dict(deploymentSignature=self.signature, release=release.manifest["release"])
                if target.id in self.field_settings:
                    extra["deploymentSignature"] = self.signature
                elif target.role == "customer" and target.id in self.field_channels:
                    extra["bindingDigest"] = self.binding_digest(self.channel_bindings(target))
                elif target.role == "customer" and target.id in self.gateways:
                    extra["simulatorTools"] = self.simulator_tools(target)
                    if bindings := self.channel_bindings(target):
                        extra["bindingDigest"] = self.binding_digest(bindings)
                save(record, dict(config=str(self.config), signature=self.instance_signature(target), id=target.id,
                                  pid=os.getpid(), token=token, run=service.run_id, port=target.port,
                                  lock=str(lock) if lock else None, **extra))
                threading.Thread(target=stop_on_request, daemon=True).start()
                try:
                    service.serve_forever(poll_interval=0.1)
                finally:
                    finished.set()
        # Removing the record last acknowledges that the socket, lock and
        # stop marker have all been released. Never retire a later generation.
        unlink_runtime(signal)
        if records(self.config, target.id).get(target.id, {}).get("token") == token:
            unlink_runtime(record)

    def start(self, target):
        path = self.runtime / f"{target.role}-{target.port}.log"
        token = uuid4().hex
        options = dict(creationflags=subprocess.CREATE_NO_WINDOW) if os.name == "nt" else dict(start_new_session=True)
        command = [sys.executable, "-X", "utf8", str(Path(__file__).resolve()), "_worker",
                   "--config", str(self.config), "--only", target.id, "--token", token,
                   "--signature", self.instance_signature(target)]
        with path.open("ab") as log:
            process = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.DEVNULL,
                                       stdout=log, stderr=log, **options)
        deadline = time.monotonic() + 15
        while process.poll() is None and time.monotonic() < deadline:
            info = records(self.config, target.id).get(target.id)
            if info and info["token"] == token and probe(target.port, info["run"], target):
                print(f"{target.name} 已启动")
                return
            time.sleep(0.1)
        if process.poll() is None:
            (self.runtime / f"{token}.stop").touch()
        raise ValueError(f"{target.name} 未就绪，查看 {path}")


def listening(port):
    # A short-lived exclusive bind also detects a conflicting wildcard listener.
    with socket.socket() as sock:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((HOST, port))
            return False
        except OSError:
            return True


def probe(port, run, target=None):
    path = "/api/health" if not target or target.role == "monitor" else "/api/service-health"
    try:
        with local_response(port, "GET", path, 2) as response:
            if response.getheader("X-Huineng-Run") != run:
                return None
            if not target:
                return "owned"
            if response.status != 200:
                return None
            data = json.loads(response.read(65536))
            if not isinstance(data, dict) or data.get("role") != target.role:
                return None
            if target.role == "monitor":
                return "healthy" if data.get("ok") and data.get("port") == port else None
            if data.get("instanceId") == target.id and data.get("status") in ("healthy", "degraded"):
                return data["status"]
    except (OSError, http.client.HTTPException, ValueError):
        return None


def main():
    parser = argparse.ArgumentParser(description="汇能智能本地服务管理")
    parser.add_argument("action", choices=["start", "stop", "restart", "status", "check", "run", "_worker"])
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--only", help="单独操作指定的实例编号")
    parser.add_argument("--open", action="store_true", help="启动后打开客户站，中心模式打开主平台")
    parser.add_argument("--token", help=argparse.SUPPRESS)
    parser.add_argument("--signature", help=argparse.SUPPRESS)
    args = parser.parse_args()
    config = args.config.resolve()
    if args.action == "_worker":
        stack = Deployment(config)
        target = stack.selected(args.only)[0]
        if (not args.only or not args.token or len(args.token) != 32 or not args.token.isalnum()
                or args.signature != stack.instance_signature(target)):
            parser.error("缺少启动标识或配置已变更")
        stack.worker(target, args.token)
        return 0
    action = args.action
    changing = action in ("start", "stop", "restart")
    with exclusive(runtime(config) / "manager.lock") if changing else nullcontext():
        if action == "stop":
            stop(config, args.only)
            return 0
        stack = Deployment(config)
        targets = stack.selected(args.only)
        if action == "run":
            if not args.only:
                parser.error("前台运行须以 --only 指定一个服务")
            stack.foreground(targets[0])
            return 0
        if action != "status":
            stack.validate_resources(targets)
        if action == "check":
            for target in targets:
                stack.validate_database(target)
                print(f"{target.id}   {target.name}   {stack.version_label(target)}配置有效   {service_url(target)}")
            return 0
        if changing:
            active = stack.preflight(targets, action == "restart" and not args.only)
            if args.only:
                targets = stack.paired_targets(targets[0], active, restart=action == "restart")
            if action == "restart":
                if args.only and len(targets) == 2:
                    owner, gateway = targets
                    print(f"{owner.id} 点表协议已变化，将联动重启仿真网关 {gateway.id}")
                    stop(config, gateway.id)
                    # A final in-flight frame may have entered the queue after preflight.
                    stack.validate_simulator_release(owner)
                    stop(config, owner.id)
                else:
                    if not args.only:
                        # Drain publishers before stopping their receivers on a
                        # group downgrade. Otherwise a final queued v1 frame
                        # might strand the old receiver immediately on restart.
                        for owner in stack.customers:
                            gateway = stack.gateways.get(owner.id)
                            if not gateway or gateway.id not in stack.field_settings:
                                continue
                            info = active.get(gateway.port, {})
                            if (info.get("id") == gateway.id and not stack.simulator_tools(owner)
                                    and info.get("signature") != stack.instance_signature(gateway)):
                                stop(config, gateway.id)
                                stack.validate_simulator_release(owner)
                    stop(config, args.only)
            else:
                for target in targets:
                    item = active.get(target.port)
                    if item and item.get("signature") != stack.instance_signature(target):
                        raise ValueError(f"{target.id} 项目版本未生效，请执行 restart --only {target.id}")
            for target in targets:
                if action == "start" and target.port in active:
                    print(f"{target.name} 已在运行")
                else:
                    stack.start(target)
        info = records(config)
        ok = True
        for target in targets:
            item = info.get(target.id)
            result = None
            try:
                version = stack.version_label(target)
                signature = stack.instance_signature(target)
            except (OSError, ValueError) as error:
                ok = False
                print(f"{target.id}   {target.name}   项目版本无效（{error}）   {service_url(target)}")
                continue
            if item and item.get("signature") == signature:
                result = probe(target.port, item["run"], target)
            state = {"healthy": "正常", "degraded": "降级", None: "未就绪或配置不匹配"}[result]
            if (version and item and item.get("deploymentSignature") == stack.signature
                    and item.get("signature") != signature and probe(target.port, item["run"])):
                state = f"版本未生效（运行中 {item.get('release', '未知')}），请执行 restart --only {target.id}"
            if not result or (action == "status" and result != "healthy"):
                ok = False
            print(f"{target.id}   {target.name}   {version}{state}   {service_url(target)}")
            if target.id in stack.field_queues and result:
                print(f"    {target.name} · 现场采集   http://{HOST}:{target.port}/")
            if version and result:
                modules = stack.release_for(target).manifest.get("modules", ())
                if "screen" in modules or "display" in modules:
                    print(f"    {target.name} · 值守屏   {service_url(target)}#/display")
        if ok and changing and args.open:
            target = targets[0] if args.only else (stack.customers[0] if stack.customers else stack.provider)
            webbrowser.open(service_url(target))
        return int(not ok)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f"服务管理失败。{error}", file=sys.stderr)
        raise SystemExit(1)
