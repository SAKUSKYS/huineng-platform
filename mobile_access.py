"""Station QR publication and a bounded, non-authoritative Android observation."""

from contextlib import closing
from ipaddress import ip_address
import json
import re
import sqlite3
from threading import Lock
from time import time_ns
from unicodedata import category
from urllib.parse import urlsplit

PATH = "/api/mobile-access"
APP_HEADER = "X-Huineng-App"
_ANDROID = re.compile(r"android/([0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9})")
_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


class MobileError(Exception):
    def __init__(self, message, status=400):
        self.status = status
        super().__init__(message)


def android_version(headers):
    values = headers.get_all(APP_HEADER, [])
    if len(values) == 1 and (match := _ANDROID.fullmatch(values[0])):
        return match[1]
    return None


def session_client(headers):
    # An untrusted display label only. Never retain the raw UA or device identifiers.
    version = android_version(headers)
    agent = headers.get("User-Agent", "")
    if version or agent == "Huineng-Android":
        return "android", version
    if agent.startswith("Mozilla/"):
        return "web", None
    return "unknown", None


def site_name(value):
    if isinstance(value, str) and value and len(value.encode('utf-16-le')) <= 160:
        if (category(value[0])[0] in "LN" and value == value.strip() and
                all(category(c)[0] in "LMN" or c in " ._()#·–—（）-" for c in value)):
            return value
    raise MobileError("站点名称须以文字或数字开头，最多 80 个字符。")


def site_origin(value):
    """The URI must have the same interpretation in Android URI and browser URL."""
    if value == "":
        return ""
    invalid = MobileError("请填写完整的 HTTPS 站点地址，不含账号、路径或参数。")
    if (not isinstance(value, str) or len(value) > 320 or not value.isascii()
            or not re.fullmatch(r"https://[a-zA-Z0-9.\[\]:-]+/?", value, re.I)):
        raise invalid
    try:
        parsed = urlsplit(value)
        host, port = parsed.hostname, parsed.port
        if not host or port == 0 or parsed.netloc.endswith(":"):
            raise invalid
        # Reject e.g. bracketed addresses with trailing junk or ambiguous ports.
        if parsed.netloc.lower() != (f"[{host}]" if ":" in host else host) + (f":{port}" if port else ""):
            raise invalid
    except ValueError:
        raise invalid from None
    try:
        ip = ip_address(host)
    except ValueError:
        labels = host.split(".")
        if (len(host) > 253 or not all(map(_LABEL.fullmatch, labels)) or labels[-1] == "localhost"
                or re.fullmatch(r"(?:[0-9]+|0x[0-9a-f]*)", labels[-1]) or host == "appassets.androidplatform.net"):
            raise invalid
    else:
        effective = getattr(ip, "ipv4_mapped", None) or ip
        if effective.is_loopback or effective.is_unspecified or effective.is_multicast:
            raise MobileError("请使用手机可访问的站点地址。")
        host = f"[{ip.compressed}]" if ip.version == 6 else str(ip)
    return "https://" + host + (f":{port}" if port and port != 443 else "")


class MobileAccess:
    def __init__(self, store, accounts):
        self.store, self.accounts = store, accounts
        self.lock = Lock()
        self.observation = (None, None)
        with store.write() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS mobile_access (
                          id INTEGER PRIMARY KEY CHECK (id=1),
                          name TEXT NOT NULL, origin TEXT NOT NULL, revision INTEGER NOT NULL)""")

    @staticmethod
    def read(db, default):
        row = db.execute("SELECT name,origin,revision FROM mobile_access WHERE id=1").fetchone()
        return row or (default, "", 0)

    def observe(self, headers):
        # Only after a successful monitoring response. Never grant access on
        # this header, identify an individual, or write on every mobile poll.
        if version := android_version(headers):
            with self.lock:
                self.observation = (time_ns() // 1_000_000, version)

    def status(self, configured, visible=True):
        with self.lock:
            seen, version = self.observation if visible else (None, None)
        return dict(apiVersion=1, configured=configured, lastSeenAt=seen, version=version)

    def health(self, db):
        return self.status(bool(self.read(db, "")[1]))

    def settings(self, default, can_manage, capabilities, data=None, actor=None):
        if data is None:
            with closing(sqlite3.connect(self.store.path.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
                name, origin, revision = self.read(db, default)
        else:
            if not can_manage:
                raise MobileError("需要本站管理员权限。", 403)
            if (set(data) != {"name", "origin", "revision"} or type(data["revision"]) is not int
                    or data["revision"] < 0):
                raise MobileError("请核对站点名称、地址和配置版本。")
            name, origin = site_name(data["name"]), site_origin(data["origin"])
            with self.store.write() as db:
                old_name, old_origin, revision = self.read(db, default)
                if revision != data["revision"]:
                    raise MobileError("移动端设置已变更，请刷新后核对。", 409)
                if name != old_name or origin != old_origin:
                    revision += 1
                    db.execute("INSERT OR REPLACE INTO mobile_access(id,name,origin,revision) VALUES (1,?,?,?)",
                               (name, origin, revision))
                    self.accounts.audit(db, "operation", "mobile-access.update", actor,
                                        detail=("更新绑定信息" if origin else "撤下站点码") + f" · 版本 {revision}")
        qr = json.dumps(dict(type="huineng-station", version=1, origin=origin, name=name),
                        ensure_ascii=False, separators=(",", ":")) if origin else None
        return dict(name=name, origin=origin, revision=revision, canManage=can_manage, qr=qr,
                    configured=bool(origin), mobile=self.status(bool(origin), can_manage), capabilities=capabilities)
