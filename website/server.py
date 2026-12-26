"""Company pages with an optional link to a local, explicitly selected demo."""
from pathlib import Path
from urllib.parse import unquote, urlsplit
import json
import time

import service_health as health
from website import inquiries


SITE = Path(__file__).resolve().parent / "site"
PAGES = ("index.html", "products.html", "solutions.html", "about.html", "contact.html")
ASSETS = (
    *PAGES, "assets/css/style.css",
    *(f"assets/js/{name}.js" for name in ("main", "catalog", "milestones", "screen-carousel", "work-flow")),
    *(f"assets/img/{name}" for name in (
        "cabinet-front.png", "company-linework.png", "favicon-32.png", "gateway-front.webp", "gongan.png",
        "hn9200-a-thumb.png", "hn9200-b-thumb.png", "logo.png", "mark-180.png", "mark-64.png",
        "mark.png", "meter-front.webp")),
    *(f"assets/img/catalog/{name}.svg" for name in (
        "cloud", "commissioning", "configuration", "custom", "energy-management", "fire-detector",
        "gateway", "hn9200-a", "hn9200-b", "meter", "microgrid", "operations", "park", "protection",
        "protocol-converter", "pv", "retrofit", "scada", "server", "storage", "survey", "switch",
        "system", "vertical-encryption", "wireless-sensor")),
    *(f"assets/img/milestone-art/{number}.svg" for number in range(1, 5)),
)
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml",
         ".png": "image/png", ".webp": "image/webp"}


class Handler(health.LocalHandler):
    timeout = 8

    def log_request(self, *args):
        pass

    def reply(self, status, data, mime="application/json; charset=utf-8"):
        if isinstance(data, dict):
            data = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
        self.send_header("Cache-Control", "no-store" if self.command == "POST" else "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def do_POST(self):
        if self.path != "/api/inquiries":
            return self.reply(404, {"error": "页面不存在"})
        return self.reply(*inquiries.receive(self))

    def do_GET(self):
        if self.path in ("/api/health", "/api/service-health"):
            if not health.local_request(self):
                return self.reply(403, {"error": "仅限本机检查"})
            if self.path == "/api/health":
                return self.reply(200, dict(ok=True, role="website", port=self.server.server_port))
            return self.reply(200, health.report("website", self.server, [health.frontend(SITE, required=ASSETS)]))
        try:
            path = unquote(urlsplit(self.path).path, errors="strict").removeprefix("/") or "index.html"
            if path not in ASSETS:
                raise ValueError
            file = health.public_file(SITE, path)
            mime = TYPES[file.suffix]
            body = file.read_bytes()
        except (KeyError, ValueError, OSError, RuntimeError):
            return self.reply(404, {"error": "页面不存在"})
        if path in PAGES and self.server.demo_port is not None and health.local_request(self):
            link = (f'<a href="http://127.0.0.1:{self.server.demo_port}/" target="_blank" '
                    'rel="noopener noreferrer" class="site-demo">综合站演示</a>')
            body = body.replace(b'<!-- customer-login -->', link.encode(), 1)
        return self.reply(200, body, mime)

    do_HEAD = do_GET


class WebsiteServer(health.LocalServer):
    def __init__(self, port, instance_id, demo_port=None, *, inquiries_db=None):
        self.inquiries_db = Path(inquiries_db) if inquiries_db is not None else inquiries.DATABASE
        self.instance_id = health.validate_instance_id(instance_id)
        if demo_port is not None and (type(demo_port) is not int or not 1 <= demo_port <= 65535):
            raise ValueError("综合站演示端口无效")
        self.demo_port = demo_port
        self.started = time.monotonic()
        super().__init__(("127.0.0.1", port), Handler)
