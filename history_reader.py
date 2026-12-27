"""Bounded, verified history reads for a frozen station (standard library only)."""
from contextlib import closing
import hmac
from http.client import HTTPConnection
import json
import os
import secrets
import sqlite3
import threading
import time

MODES = {"local": "本机查询", "compare": "双库核对", "prefer": "优先副本"}
REASONS = {"lag": "副本滞后", "unavailable": "副本不可用", "mismatch": "结果不符",
           "identity": "归属不符", "unverified": "尚未核对", "busy": "查询繁忙",
           "configuration": "配置异常", "timeout": "查询超时"}
RESOURCE = "/v1/history-slots"
LIMIT = 2_000_000
AUTH = "X-Huineng-Signature"


def encode(data):
    return json.dumps(data, allow_nan=False, separators=(",", ":")).encode()


def signature(key, raw, reply=None):
    message = b"request\n" + raw if reply is None else b"reply\n" + raw + b"\n" + reply
    return hmac.digest(bytes.fromhex(key), message, "sha256").hex()


def endpoint(path):
    return path.with_name(path.name + ".history-read.local.json")


def fetch(route, request):
    raw = encode(dict(request, nonce=secrets.token_hex(16), at=time.time_ns() // 1_000_000))
    with closing(HTTPConnection("127.0.0.1", route["port"], timeout=1.5)) as conn:
        conn.request("POST", RESOURCE, raw, {AUTH: signature(route["key"], raw)})
        with conn.getresponse() as response:
            if response.status != 200 or response.getheader("Transfer-Encoding"):
                raise ValueError
            length = int(response.getheader("Content-Length", "-1"))
            if not 0 < length <= LIMIT:
                raise ValueError
            body = response.read(length)
            if not hmac.compare_digest(signature(route["key"], raw, body), response.getheader(AUTH, "")):
                raise ValueError
            return json.loads(body)


class Reader:
    def __init__(self, path, instance):
        self.path = endpoint(path)
        self.instance = instance
        self._limit = threading.BoundedSemaphore(3)
        self._last = None

    def route(self):
        try:
            st = self.path.lstat()
            if (st.st_nlink != 1 or self.path.resolve() != self.path or not self.path.is_file()
                    or st.st_size > 2048 or (os.name != "nt" and st.st_mode & 0o077)):
                raise ValueError
            data = json.loads(self.path.read_bytes())
            if (data["instance"] != self.instance or data["mode"] not in ("compare", "prefer")
                    or type(data["port"]) is not int or not 1024 <= data["port"] <= 65535
                    or len(bytes.fromhex(data["key"])) != 32 or len(data["epoch"]) != 32
                    or len(data["scope"]) != 64):
                raise ValueError
            return data
        except FileNotFoundError:
            return {"mode": "local"}
        except (OSError, KeyError, ValueError, TypeError, RuntimeError):
            return {"mode": "local", "error": "configuration"}

    def diagnostic(self):
        route = self.route()
        last = self._last
        label = MODES[route["mode"]]
        if not last or last[0] != route:
            return label, "—", REASONS.get(route.get("error"), "—"), None
        _, info, at = last
        status = REASONS.get(info.get("reason"), "一致" if info["state"] == "matched" else "本机查询")
        return label, "MySQL" if info["servedBy"] == "mysql" else "SQLite", status, at

    @staticmethod
    def snapshot(db, route, stream, gateway, mode, point, start, end, width):
        """Capture eligibility at the same instant as the authoritative SQLite rows."""
        if route["mode"] == "local":
            return route.get("error")
        try:
            row = db.execute("""SELECT scope,epoch,head,heartbeat,phase,seeded,verified,flight
                                FROM hn_mirror_state WHERE id=1""").fetchone()
            if not row or row[:2] != (route["scope"], route["epoch"]):
                return "identity"
            scope, epoch, head, beat, phase, seeded, verified, flight = row
            if not seeded or not verified:
                return "unverified"
            if phase != "ok" or not -5000 <= time.time_ns() // 1_000_000 - beat <= 30000:
                return "unavailable"
            if flight or db.execute("""SELECT 1 FROM hn_mirror_queue WHERE stream=? AND step=?
                                       AND bucket>=? AND bucket<? LIMIT 1""", (stream, width, start, end)).fetchone():
                return "lag"
            return dict(scope=scope, epoch=epoch, head=head, stream=stream, gateway=gateway, mode=mode,
                        point=point, start=start, end=end, width=width)
        except (sqlite3.Error, TypeError, ValueError):
            return "unavailable"

    def select(self, route, request, rows):
        """Caller must close the local read transaction before contacting the peer."""
        info = dict(mode=route["mode"], servedBy="sqlite", state="local")
        reason = request
        if isinstance(request, dict):
            if not self._limit.acquire(blocking=False):
                reason = "busy"
            else:
                try:
                    result = fetch(route, request)
                    reason = result.get("reason")
                    if reason not in REASONS:
                        same = isinstance(result.get("rows"), list) and len(result["rows"]) == len(rows)
                        if same:
                            same = all(isinstance(r, list) and len(r) == 10 and
                                       all(type(x) is type(y) and x == y for x, y in zip(r, local))
                                       for r, local in zip(result["rows"], rows))
                        if same:
                            info["state"] = "matched"
                            if route["mode"] == "prefer":
                                rows = result["rows"]
                                info["servedBy"] = "mysql"
                            reason = None
                        else:
                            reason = "mismatch"
                except TimeoutError:
                    reason = "timeout"
                except Exception:
                    reason = "unavailable"
                finally:
                    self._limit.release()
        if reason:
            info.update(state="fallback", reason=reason)
        self._last = route, info, time.time_ns() // 1_000_000
        return rows, info
