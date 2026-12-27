"""Rehearse one backup_project snapshot. No production connection or schema switch.

python scripts/history_rehearsal.py --ddl
python scripts/history_rehearsal.py --snapshot DIR --sqlite DIR2/run.rehearsal.sqlite3
python scripts/history_rehearsal.py --snapshot DIR --mysql-schema hn_rehearsal_a --mysql-port PORT --mysql-user USER

For MySQL 8 supply mysql-connector-python, a dedicated non-root test user, an empty
local test schema and HN_REHEARSAL_PASSWORD. Repeat with the same arguments after
interruption. --verify-only checks the completed result without changing it.
"""
import argparse
from contextlib import closing, contextmanager
from dataclasses import dataclass
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import sys


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(json.dumps(data, separators=(",", ":"), sort_keys=True, allow_nan=False).encode()).hexdigest()


def identifier(code):
    return isinstance(code, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", code)


@dataclass(frozen=True)
class Table:
    name: str
    query: str
    columns: str
    keys: str
    types: str


STREAMS = Table("hn_history_stream",
                "SELECT id, gateway, mode FROM received_stream ORDER BY id",
                "stream_id, gateway_id, source_mode", "stream_id",
                "stream_id BIGINT NOT NULL, gateway_id VARCHAR(64) NOT NULL, source_mode VARCHAR(16) NOT NULL")
BUCKETS = Table("hn_history_bucket",
                """SELECT stream, step, bucket, point, n, replayed, total, low, high,
                          low_at, high_at, first_at, last_at FROM history_bucket
                   ORDER BY stream, step, bucket, point""",
                """stream_id, step_ms, bucket_at, point_id, sample_count, replay_count,
                   value_total, value_low, value_high, low_at, high_at, first_at, last_at""",
                "stream_id, step_ms, bucket_at, point_id",
                """stream_id BIGINT NOT NULL, step_ms BIGINT NOT NULL, bucket_at BIGINT NOT NULL,
                   point_id VARCHAR(128) NOT NULL, sample_count BIGINT NOT NULL, replay_count BIGINT NOT NULL,
                   value_total DOUBLE NOT NULL, value_low DOUBLE NOT NULL, value_high DOUBLE NOT NULL,
                   low_at BIGINT NOT NULL, high_at BIGINT NOT NULL, first_at BIGINT NOT NULL, last_at BIGINT NOT NULL,
                   CHECK (step_ms IN (60000,3600000) AND sample_count>0 AND replay_count BETWEEN 0 AND sample_count),
                   CHECK (value_low<=value_high AND first_at<=last_at),
                   FOREIGN KEY (site_key, stream_id) REFERENCES hn_history_stream(site_key, stream_id)""")
TABLES = (STREAMS, BUCKETS)
CHECK = "hn_history_checkpoint"
# Metadata uses (0,0) for the immutable import identity and (0,1) for the
# completion seal. Positive table numbers are one-based batch receipts.
NAMES = {CHECK, *(t.name for t in TABLES)}


def ddl(mysql=True):
    engine = " ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin" if mysql else ""
    yield f"""CREATE TABLE IF NOT EXISTS {CHECK} (
        table_no INT NOT NULL, batch_no BIGINT NOT NULL, row_count BIGINT NOT NULL,
        sha256 CHAR(64) NOT NULL, PRIMARY KEY (table_no, batch_no)
    ){engine}"""
    for table in TABLES:
        index = ", KEY batch_lookup (batch_no)" if mysql else ""
        yield f"""CREATE TABLE IF NOT EXISTS {table.name} (
            site_key CHAR(64) NOT NULL, batch_no BIGINT NOT NULL, {table.types},
            PRIMARY KEY (site_key, {table.keys}){index}
        ){engine}"""
        if not mysql:
            yield f"CREATE INDEX IF NOT EXISTS {table.name}_batch ON {table.name}(batch_no)"


def file_record(path):
    stat = path.stat()
    require(path.is_file() and not path.is_symlink() and stat.st_nlink == 1, "需要独立的备份文件")
    return stat.st_ino, stat.st_size, stat.st_mtime_ns


@contextmanager
def snapshot(folder):
    root = Path(folder).resolve(strict=True)
    db = root / "business.sqlite3"
    manifest = root / "snapshot.json"
    require(file_record(manifest)[1] <= 262144, "备份清单过大")
    meta = json.loads(manifest.read_text("utf-8"))
    require(isinstance(meta, dict) and meta.get("format") == 1, "需要 backup_project 生成的离线备份")
    owner = meta.get("station")
    require(isinstance(owner, dict) and all(identifier(owner.get(k)) for k in ("tenantId", "instanceId", "projectId")),
            "备份缺少租户、实例或项目归属")
    original = file_record(db)

    def unchanged():
        require(file_record(db) == original and not any(os.path.lexists(str(db) + ext)
                for ext in ("-wal", "-shm", "-journal")), "副本正在变化或仍有 SQLite 临时文件")

    unchanged()
    with db.open("rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    require(original[1] == meta.get("bytes") and sha == meta.get("sha256"), "备份长度或 SHA-256 不符")
    unchanged()
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro&immutable=1", uri=True)) as src:
        src.execute("PRAGMA query_only=ON")
        src.execute("PRAGMA trusted_schema=OFF")
        src.execute("BEGIN")
        tables = {row[0] for row in src.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        require({"received_stream", "history_bucket"} <= tables, "备份缺少采集流或历史统计表")
        if "received_channel" in tables:
            require(not src.execute("SELECT 1 FROM received_channel WHERE customer IS NOT ? LIMIT 1",
                                    (owner["instanceId"],)).fetchone(), "采集流不属于该站点")
        site = digest([owner[k] for k in ("tenantId", "instanceId", "projectId")])
        yield src, site, digest([owner, sha]), unchanged


def validate(table, rows):
    for row in rows:
        require(type(row[0]) is int and row[0] > 0, "流编号无效")
        if table is STREAMS:
            require(identifier(row[1]) and row[2] in ("ingest", "simulation"), "网关编号或采集模式无效")
            continue
        _, step, at, point, n, replayed, total, low, high, low_at, high_at, first, last = row
        require(all(type(x) is int for x in (step, at, n, replayed, low_at, high_at, first, last))
                and step in (60000, 3600000) and at >= 0 and at % step == 0
                and at <= first <= low_at <= last < at + step and first <= high_at <= last
                and n > 0 and 0 <= replayed <= n
                and isinstance(point, str) and re.fullmatch(r"[a-zA-Z0-9_.-]{1,128}", point)
                and all(type(x) is float and math.isfinite(x) for x in (total, low, high)) and low <= high,
                "无效统计区间、计数、测点或读数")


class Target:
    def __init__(self, connection, mysql):
        self.db = connection
        self.mysql = mysql
        self.cur = connection.cursor()

    def run(self, sql, params=(), *, many=False):
        query = sql.replace("?", "%s") if self.mysql else sql
        if many:
            self.cur.executemany(query, params)
        else:
            self.cur.execute(query, params)

    def read(self, query, params=()):
        self.run(query, params)
        return self.cur.fetchall()

    def prepare(self, identity, batch_size, verify):
        if self.mysql:
            version = self.read("SELECT VERSION()")[0][0]
            require(version.startswith("8.") and "mariadb" not in version.lower(), "目标必须是 MySQL 8")
            objects = self.read("""SELECT table_name, engine FROM information_schema.tables
                                   WHERE table_schema=DATABASE()""")
            require(all(engine == "InnoDB" for _, engine in objects), "仅支持独立的 InnoDB 演练库")
            require(not self.read("SELECT 1 FROM information_schema.triggers WHERE trigger_schema=DATABASE()"),
                    "目标存在触发器")
        else:
            self.run("PRAGMA trusted_schema=OFF")
            self.run("PRAGMA foreign_keys=ON")
            objects = self.read("SELECT name, type FROM sqlite_schema WHERE type!='index'")
            require(all(kind == "table" for _, kind in objects), "目标含视图或触发器")
        names = {name for name, _ in objects}
        require(names <= NAMES and (not names or CHECK in names), "目标并非空库或同一演练的续传库")
        require(not verify or names == NAMES, "目标尚未初始化")
        statements = iter(ddl(self.mysql))
        metadata = next(statements)
        if CHECK not in names:
            self.run(metadata)
        marker = self.read(f"SELECT row_count,sha256 FROM {CHECK} WHERE table_no=0 AND batch_no=0")
        if not marker:
            require(not verify and names <= {CHECK} and not self.read(f"SELECT 1 FROM {CHECK} LIMIT 1"),
                    "目标缺少演练标识")
            self.run(f"INSERT INTO {CHECK} VALUES (0,0,?,?)", (batch_size, identity))
            # MySQL DDL can commit independently. Persist ownership first.
            self.db.commit()
        else:
            require(marker == [(batch_size, identity)], "目标已有其他站点、备份或批次规格，拒绝覆盖")
        if names != NAMES:
            require(not self.read(f"SELECT 1 FROM {CHECK} WHERE table_no<>0 OR batch_no<>0 LIMIT 1"),
                    "已有批次的目标表缺失，拒绝重建")
            for sql in statements:
                self.run(sql)
            self.db.commit()

    def progress(self):
        groups = self.read(f"""SELECT table_no,COUNT(*),MIN(batch_no),MAX(batch_no),SUM(row_count)
                               FROM {CHECK} GROUP BY table_no ORDER BY table_no""")
        require(all(0 <= t <= len(TABLES) and low == int(t != 0) and high == low + count - 1
                    and (t or count <= 2) for t, count, low, high, _ in groups), "批次记录存在断点")
        counts = {t: (count, int(rows)) for t, count, _, _, rows in groups if t}
        for i, table in enumerate(TABLES, 1):
            require(self.read(f"SELECT COUNT(*) FROM {table.name}")[0][0] == counts.get(i, (0, 0))[1],
                    f"{table.name} 行数与批次记录不符")
        return counts

    def check(self, i, batch, count, checksum, existing):
        if existing:
            saved = self.read(f"SELECT row_count,sha256 FROM {CHECK} WHERE table_no=? AND batch_no=?",
                              (i, batch))
            require(saved == [(count, checksum)], "历史批次核对失败")
        else:
            self.run(f"INSERT INTO {CHECK} VALUES (?,?,?,?)", (i, batch, count, checksum))
            self.db.commit()


def transfer(folder, target, *, batch_size=1000, verify=False, stop_after=None):
    require(1 <= batch_size <= 5000 and (stop_after is None or not verify and stop_after > 0), "批次参数无效")
    with snapshot(folder) as (src, site, version, unchanged):
        target.prepare(digest(["hn-history-v1", version]), batch_size, verify)
        counts = target.progress()
        sealed = bool(target.read(f"SELECT 1 FROM {CHECK} WHERE table_no=0 AND batch_no=1"))
        require(not verify or sealed, "目标尚未完成迁移")
        tables, copied, checked = {}, 0, 0
        for i, table in enumerate(TABLES, 1):
            previous, _ = counts.get(i, (0, 0))
            cursor = src.execute(table.query)
            total, parts = 0, 0
            checksum = hashlib.sha256()
            while rows := cursor.fetchmany(batch_size):
                unchanged()
                validate(table, rows)
                parts += 1
                total += len(rows)
                already = parts <= previous
                values = [(site, parts, *row) for row in rows]
                # Commit only a whole verified batch. Failed inserts, checks
                # or process interruption leave no independently advanced cursor.
                if not already:
                    require(not sealed and not any(key > i for key in counts), "目标批次与源顺序不符")
                    slots = ",".join("?" for _ in values[0])
                    target.run(f"INSERT INTO {table.name} (site_key,batch_no,{table.columns}) VALUES ({slots})",
                               values, many=True)
                result = target.read(f"""SELECT site_key,batch_no,{table.columns} FROM {table.name}
                                         WHERE batch_no=? ORDER BY {table.keys} LIMIT {batch_size+1}""", (parts,))
                token = digest(values)
                require(digest(result) == token, f"{table.name} 第 {parts} 批内容不一致")
                target.check(i, parts, len(rows), token, already)
                checksum.update(bytes.fromhex(token))
                if already:
                    checked += 1
                else:
                    copied += 1
                    if copied == stop_after:
                        return dict(status="paused", newBatches=copied, checkedBatches=checked)
            require(parts >= previous, "目标包含额外批次")
            tables[table.name] = dict(rows=total, batches=parts, sha256=checksum.hexdigest())
        unchanged()
        target.progress()
        target.check(0, 1, sum(t["rows"] for t in tables.values()), digest(tables), sealed)
        return dict(status="verified", siteKey=site, tables=tables, newBatches=copied, checkedBatches=checked)


@contextmanager
def destination(sqlite=None, *, schema=None, port=None, user=None, verify=False):
    if sqlite is not None:
        require(schema is None and port is None and user is None, "仅可指定一个目标")
        path = Path(sqlite).absolute()
        require(path.name.endswith(".rehearsal.sqlite3") and not path.is_symlink(), "目标后缀须为 .rehearsal.sqlite3")
        if path.exists():
            file_record(path)
        elif not verify:
            path.touch(mode=0o600, exist_ok=False)
        mode = "ro" if verify else "rw"
        db = sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True)
    else:
        require(schema and re.fullmatch(r"hn_rehearsal_[a-z0-9_]{1,40}", schema)
                and port and 1024 <= port <= 65535 and port != 3306
                and user and user.casefold() != "root" and re.fullmatch(r"[a-zA-Z0-9_]{1,32}", user),
                "仅限本机独立的 hn_rehearsal_* 库、非默认端口及专用非 root 账号")
        password = os.environ.get("HN_REHEARSAL_PASSWORD")
        require(password, "请在当前进程设置 HN_REHEARSAL_PASSWORD")
        try:
            import mysql.connector
        except ImportError:
            raise ValueError("MySQL 目标需要 mysql-connector-python") from None
        db = mysql.connector.connect(host="127.0.0.1", port=port, database=schema, user=user, password=password,
                                     allow_local_infile=False, autocommit=False, connection_timeout=5,
                                     use_pure=True, charset="utf8mb4")
    with closing(db):
        try:
            yield Target(db, sqlite is None)
        finally:
            db.rollback()


def main(args=None):
    parser = argparse.ArgumentParser(description="从备份副本演练单站历史统计迁移，仅连接专用测试库。")
    parser.add_argument("--snapshot", type=Path, help="backup_project 生成的备份目录")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--ddl", action="store_true", help="只打印 MySQL 8 表结构")
    mode.add_argument("--sqlite", type=Path, help="独立演练目标文件，以 .rehearsal.sqlite3 结尾")
    mode.add_argument("--mysql-schema", help="本机空演练库 hn_rehearsal_*")
    parser.add_argument("--mysql-port", type=int)
    parser.add_argument("--mysql-user")
    parser.add_argument("--batch-size", type=int, default=1000)
    parser.add_argument("--stop-after", type=int, help="完成指定数量的新批次后暂停")
    parser.add_argument("--verify-only", action="store_true", help="仅复核已完成的演练结果")
    cfg = parser.parse_args(args)
    if cfg.ddl:
        print(";\n".join(ddl()) + ";")
        return 0
    if not cfg.snapshot:
        parser.error("需要指定 --snapshot，禁止直接使用运行库")
    try:
        with destination(cfg.sqlite, schema=cfg.mysql_schema, port=cfg.mysql_port, user=cfg.mysql_user,
                         verify=cfg.verify_only) as target:
            report = transfer(cfg.snapshot, target, batch_size=cfg.batch_size,
                              stop_after=cfg.stop_after, verify=cfg.verify_only)
    except ValueError as error:
        parser.error(str(error))
    except Exception as error:
        # Connector messages can contain account details and query values.
        parser.error(f"迁移中断 ({type(error).__name__})，请核对副本、目标及权限后用原参数重试。")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["status"] == "verified" else 3


if __name__ == "__main__":
    sys.exit(main())
