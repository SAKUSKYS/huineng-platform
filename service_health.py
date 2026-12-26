"""Shared, dependency-free checks for local HTTP services."""

from contextlib import closing, contextmanager, suppress
from datetime import datetime, timezone
from html.parser import HTMLParser
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import re
import socket
from threading import Timer
import time
from urllib.parse import unquote, urlsplit


class LocalServer(ThreadingHTTPServer):
    # Opening several dashboards concurrently queues asset and bridge requests
    # faster than Windows can start the first batch of handler threads.
    request_queue_size = 128

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.allow_reuse_address = False
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class LocalHandler(BaseHTTPRequestHandler):
    def send_response(self, code, message=None):
        self._rejected = code >= 400
        super().send_response(code, message)

    def finish(self):
        # A local HTTP client can send the body separately from the headers.
        # Closing with unread bytes may reset the socket on Windows and lose
        # a perfectly valid 4xx reply. Flush it first, then drain a bounded tail.
        try:
            headers = getattr(self, "headers", None)
            if (getattr(self, "_rejected", False) and self.close_connection and headers
                    and headers.get("Content-Length", "0") != "0"):
                with suppress(OSError):
                    self.wfile.flush()
                    self.connection.shutdown(socket.SHUT_WR)
                    deadline = time.monotonic() + 0.1
                    remaining = 64 * 1024
                    while remaining and (left := deadline - time.monotonic()) > 0:
                        self.connection.settimeout(left)
                        chunk = self.connection.recv(min(remaining, 8192))
                        if not chunk:
                            break
                        remaining -= len(chunk)
        finally:
            super().finish()

    def end_headers(self):
        run = getattr(self.server, "run_id", None)
        if run and getattr(self, "path", None) in ("/api/health", "/api/service-health"):
            self.send_header("X-Huineng-Run", run)
        super().end_headers()


@contextmanager
def local_response(port, method, path, timeout, *, headers=None, body=None):
    """Bound even a slow trickle of bytes. No redirects or environment proxies."""
    deadline = time.perf_counter() + timeout
    with closing(HTTPConnection("127.0.0.1", port, timeout=timeout)) as conn:
        conn.connect()

        def interrupt(sock):
            with suppress(OSError):
                sock.shutdown(socket.SHUT_RDWR)

        timer = Timer(max(0, deadline - time.perf_counter()), interrupt, (conn.sock,))
        timer.start()
        try:
            conn.request(method, path, body=body,
                         headers={"Accept": "application/json", "Connection": "close", **(headers or {})})
            with conn.getresponse() as response:
                yield response
        finally:
            timer.cancel()
            if time.perf_counter() >= deadline:
                raise TimeoutError


def validate_instance_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value):
        raise ValueError("实例 ID 仅允许 1 至 64 位英文字母、数字、下划线或短横线。")
    return value


def local_request(handler):
    """Only the local address, from a CLI probe or this service's own origin."""
    headers = handler.headers
    port = handler.server.server_port
    host = headers.get("Host")
    return (
        handler.client_address[0] == "127.0.0.1"
        and host in (f"127.0.0.1:{port}", f"localhost:{port}")
        and len(headers.get_all("Host", [])) == 1
        and headers.get_all("Origin", []) in ([], ["http://" + host])
        and headers.get_all("Sec-Fetch-Site", []) in ([], ["same-origin"], ["none"])
        and not any(k.lower() == "forwarded" or k.lower().startswith("x-forwarded-") for k in headers)
    )


def public_file(root, path):
    """Resolve a decoded web path below an already resolved static root."""
    if any(c in path for c in "\\:\x00") or path.startswith("//"):
        raise ValueError
    parts = path.removeprefix("/").split("/")
    if any(not part or part.startswith(".") or part.endswith((" ", ".")) for part in parts):
        raise ValueError
    target = root.joinpath(*parts).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise ValueError
    return target


class EntryAssets(HTMLParser):
    """Check direct local script and stylesheet links, including Vite's hashed names."""

    def __init__(self, root):
        super().__init__()
        self.root = root

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "script":
            src = attributes.get("src")
        elif tag == "link" and attributes.get("rel") == "stylesheet":
            src = attributes.get("href")
        else:
            return
        if src:
            url = urlsplit(src)
            if not url.netloc and not url.scheme:
                asset = public_file(self.root, unquote(url.path).removeprefix("./"))
                with asset.open("rb") as file:
                    if not file.read(1):
                        raise ValueError


def component(key, status, message):
    return {"key": key, "status": status, "message": message}


def frontend(root, *, required=()):
    try:
        content = public_file(root, "index.html").read_text(encoding="utf-8")
        if not content.strip():
            raise ValueError
        assets = EntryAssets(root)
        assets.feed(content)
        assets.close()
        for name in required:
            if not public_file(root, name).stat().st_size:
                raise ValueError
    except (OSError, ValueError, RuntimeError):
        return component("frontend", "down", "前端入口或依赖资源不可用")
    return component("frontend", "healthy", "前端入口及依赖资源可读")


def utc(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def report(role, server, components, summary=None):
    return {
        "role": role,
        "instanceId": server.instance_id,
        "status": "healthy" if all(c["status"] == "healthy" for c in components) else "degraded",
        "checkedAt": utc(time.time()),
        "uptimeSeconds": int(time.monotonic() - server.started),
        "components": components,
        "summary": summary,
    }
