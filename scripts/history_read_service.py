"""Local, SELECT-only history reader for one installed customer station."""
import argparse
from contextlib import closing, contextmanager, ExitStack
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import sqlite3
import sys
from tempfile import NamedTemporaryFile
from threading import BoundedSemaphore

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import history_reader as protocol
from scripts import history_mirror as mirror
from scripts.backup_project import identity, manager, private_file


def open_reader():
    user = os.environ.get("HN_MIRROR_READ_USER")
    mirror.guard(user and user != os.environ.get("HN_MIRROR_USER"), "需要单独的只读账号")
    return mirror.connect(read_only=True)


def check_target(source, streams):
    """Reject a wrong instance or grants before publishing a local endpoint."""
    with closing(open_reader()) as conn, closing(conn.cursor(buffered=True)) as cur:
        conn.start_transaction(consistent_snapshot=True, isolation_level="REPEATABLE READ", readonly=True)
        cur.execute("SELECT DATABASE(),@@server_uuid,scope,epoch FROM hn_live_meta WHERE id=1")
        row = cur.fetchone()
        mirror.guard(row and mirror.digest(row[:2]) == source["destination"]
                     and row[2:] == (source["scope"], source["epoch"]), "只读目标与已登记副本不一致")
        cur.execute("SELECT stream_id,gateway_id,source_mode FROM hn_live_stream ORDER BY stream_id")
        mirror.guard(cur.fetchall() == streams, "只读目标采集通道不符")
        cur.execute("SELECT 1 FROM hn_live_bucket LIMIT 1")
        cur.fetchall()


def read_rows(source, request, connect=open_reader):
    with closing(connect()) as conn, closing(conn.cursor(buffered=True)) as cur:
        conn.start_transaction(consistent_snapshot=True, isolation_level="REPEATABLE READ", readonly=True)
        cur.execute("SELECT DATABASE(),@@server_uuid,scope,epoch,head FROM hn_live_meta WHERE id=1")
        row = cur.fetchone()
        if not row or mirror.digest(row[:2]) != source["destination"] or row[2:4] != (source["scope"], source["epoch"]):
            return dict(reason="identity")
        if row[4] != request["head"]:
            return dict(reason="lag")
        cur.execute("SELECT gateway_id,source_mode FROM hn_live_stream WHERE stream_id=%s", (request["stream"],))
        if cur.fetchone() != (request["gateway"], request["mode"]):
            return dict(reason="identity")
        cur.execute("""SELECT bucket_at,sample_count,replay_count,value_total,value_low,value_high,
                       low_at,high_at,first_at,last_at FROM hn_live_bucket
                       WHERE stream_id=%s AND point_id=%s AND step_ms=%s AND bucket_at>=%s AND bucket_at<%s
                       ORDER BY bucket_at LIMIT 8761""", (request["stream"], request["point"].encode("utf-8"),
                                                        request["width"], request["start"], request["end"]))
        return dict(rows=cur.fetchall())


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        try:
            if self.path != protocol.RESOURCE or "Transfer-Encoding" in self.headers:
                raise ValueError
            length = int(self.headers["Content-Length"])
            if not 0 < length <= 2048:
                raise ValueError
            raw = self.rfile.read(length)
            key = self.server.key
            if not hmac.compare_digest(protocol.signature(key, raw), self.headers.get(protocol.AUTH, "")):
                raise ValueError
            q = json.loads(raw)
            if (type(q["at"]) is not int or abs(mirror.clock() - q["at"]) > 5000
                    or any(q[k] != self.server.source[k] for k in ("scope", "epoch"))
                    or not isinstance(q["point"], str) or not 0 < len(q["point"].encode()) <= 512
                    or any(type(q[k]) is not int for k in ("start", "end", "width", "stream"))
                    or q["width"] not in (60000, 3600000) or q["start"] % q["width"]
                    or not 0 < q["end"] - q["start"] <= (1440 if q["width"] == 60000 else 8760) * q["width"]
                    or (q["stream"], q["gateway"], q["mode"]) not in self.server.streams):
                raise ValueError
        except (KeyError, ValueError, TypeError, RecursionError, OSError):
            self.send_error(403)
            return
        if self.server.slots.acquire(blocking=False):
            try:
                body = protocol.encode(read_rows(self.server.source, q))
                if len(body) > protocol.LIMIT:
                    raise ValueError
            except Exception:
                body = protocol.encode(dict(reason="unavailable"))
            finally:
                self.server.slots.release()
        else:
            body = protocol.encode(dict(reason="busy"))
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header(protocol.AUTH, protocol.signature(key, raw, body))
        self.end_headers()
        self.wfile.write(body)


class LocalReader(ThreadingHTTPServer):
    allow_reuse_address = False

    def get_request(self):
        sock, address = super().get_request()
        sock.settimeout(2)
        return sock, address

    def handle_error(self, request, client_address):
        # Abandoned/invalid local requests must not cause logging of request data.
        pass


@contextmanager
def registered(database, owner, mode, *, preflight=check_target):
    """Only the worker receives MySQL credentials. Its short-lived file never enters a backup."""
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("BEGIN")
        source = mirror.state(db)
        scope, streams = mirror.binding(db, owner)
        mirror.guard(source["scope"] == scope, "站点或采集通道与副本不符")
        mirror.guard(source["verified"] and source["seeded"], "请先完成副本逐行核对")
    preflight(source, streams)
    with LocalReader(("127.0.0.1", 0), Handler) as service:
        service.source = source
        service.streams = streams
        service.key = secrets.token_hex(32)
        service.slots = BoundedSemaphore(3)
        service.timeout = .3
        path = protocol.endpoint(database)
        data = protocol.encode(dict(instance=owner["instanceId"], mode=mode, port=service.server_port,
                                    key=service.key, epoch=source["epoch"], scope=scope))
        with NamedTemporaryFile(dir=database.parent, suffix=".local.json", delete=False) as file:
            file.write(data)
        try:
            Path(file.name).replace(path)
            yield service
        finally:
            Path(file.name).unlink(missing_ok=True)
            if path.exists() and private_file(path).read_bytes() == data:
                path.unlink()


def main():
    parser = argparse.ArgumentParser(description="按项目启动历史查询核对或恢复本机查询")
    parser.add_argument("mode", choices=("local", "compare", "prefer"))
    parser.add_argument("project")
    parser.add_argument("--config", type=Path, default=manager.DEFAULT_CONFIG)
    args = parser.parse_args()
    config = args.config.resolve(strict=True)
    with ExitStack() as worker:
        # Serialize publication and withdrawal per station. Never report a successful
        # rollback while an earlier startup can still publish its endpoint.
        with ExitStack() as changing:
            with manager.exclusive(manager.runtime(config) / "manager.lock"):
                plan = manager.Deployment(config)
                target = next((t for t in plan.customers if plan.projects.get(t.id) == args.project), None)
                mirror.guard(target, "部署清单未绑定该项目")
                plan.validate_database(target)
                database = private_file(plan.databases[target.id])
                path = protocol.endpoint(database)
                try:
                    changing.enter_context(manager.exclusive(database.with_suffix(".reader-mode.lock")))
                except ValueError:
                    raise mirror.Review("历史查询策略正在切换，请稍后重试") from None
                if args.mode == "local":
                    if path.exists():
                        private_file(path).unlink()
                    print("已恢复本机查询")
                    return
                release = plan.release_for(target)
                mirror.guard((release.runtime / "history_reader.py").is_file(), "当前站点版本不支持副本查询")
                owner = identity(plan, target)
                record = manager.records(config, target.id).get(target.id)
                mirror.guard(not record or record.get("signature") == plan.instance_signature(target),
                             "当前版本与清单不一致")
                files = (config, manager.ROOT / "projects" / args.project / "active.json",
                         database.parent / ".huineng-instance.json")

                def fingerprint():
                    return ([p.read_bytes() if p.exists() else None for p in files], database.stat().st_ino)

                original = fingerprint()
                worker.enter_context(manager.exclusive(database.with_suffix(".reader.lock")))
            service = worker.enter_context(registered(database, owner, args.mode))
        print(protocol.MODES[args.mode], flush=True)
        while path.exists() and fingerprint() == original:
            service.handle_request()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except mirror.Review as error:
        sys.exit(str(error))
    except Exception:
        sys.exit("历史查询服务启动或运行失败，请核对项目版本、只读账号和进程状态")
