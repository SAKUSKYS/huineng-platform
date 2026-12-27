"""Opt-in per-project SQLite -> MySQL 8 history rollup mirror. Never serves live reads."""
import argparse
from contextlib import closing, contextmanager, nullcontext
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
from uuid import uuid4

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.backup_project import identity, manager, private_file

KEY = "stream,step,bucket"
COLUMNS = KEY + ",point,n,replayed,total,low,high,low_at,high_at,first_at,last_at"
TABLES = {"hn_live_meta", "hn_live_stream", "hn_live_bucket"}
START = "0" * 32


class Review(Exception):
    """Fail closed. Messages are fixed and must never contain connector details."""


def guard(ok, message):
    if not ok:
        raise Review(message)


def clock():
    return time.time_ns() // 1_000_000


def digest(value):
    return sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def binding(db, owner):
    channels = [(c["id"], c["mode"]) for c in owner["channels"]]
    streams = [row for row in db.execute("SELECT id,gateway,mode FROM received_stream ORDER BY id")
               if row[1:] in channels]
    guard(channels and sorted(s[1:] for s in streams) == sorted(channels)
          and all(type(s[0]) is int and s[0] > 0 for s in streams), "采集通道尚未建立或与配置不符")
    routes = []
    if db.execute("SELECT 1 FROM sqlite_schema WHERE name='received_channel'").fetchone():
        for stream, customer, route in db.execute("SELECT stream,customer,route FROM received_channel ORDER BY stream"):
            guard(customer == owner["instanceId"], "通道归属变化")
            routes.append((stream, route))
    scope = [owner[k] for k in ("tenantId", "instanceId", "projectId", "schemaVersion", "bindingDigest")]
    return digest([scope, streams, routes]), streams


def triggers(streams):
    active = ",".join(str(s[0]) for s in streams)
    for action, ref in (("insert", "NEW"), ("update", "NEW"), ("delete", "OLD")):
        name = "hn_mirror_" + action
        values = ",".join(ref + "." + k for k in KEY.split(","))
        # A whole gateway batch usually changes just one minute and one hour.
        # Re-dirty a claimed slot even if only its replay count changed.
        yield name, f"""CREATE TRIGGER {name} AFTER {action} ON history_bucket
            WHEN {ref}.stream IN ({active}) AND NOT EXISTS (
                SELECT 1 FROM hn_mirror_queue WHERE ({KEY})=({values}) AND ticket IS NULL)
            BEGIN
                INSERT INTO hn_mirror_queue({KEY}) VALUES ({values})
                ON CONFLICT({KEY}) DO UPDATE SET ticket=NULL;
            END"""


@contextmanager
def write(db):
    with db:
        db.execute("BEGIN IMMEDIATE")
        yield


def installed(db):
    return bool(db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hn_mirror_state'").fetchone())


def install(db, owner, destination):
    with write(db):
        scope, streams = binding(db, owner)
        guard(not installed(db), "已有副本登记")
        db.execute("""CREATE TABLE hn_mirror_state (
            id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT, destination TEXT, epoch TEXT, head TEXT,
            flight TEXT, cursor_stream INTEGER DEFAULT 0, cursor_step INTEGER DEFAULT 0,
            cursor_bucket INTEGER DEFAULT 0, seeded INTEGER DEFAULT 0, phase TEXT,
            heartbeat INTEGER, synced INTEGER, verified INTEGER)""")
        db.execute("""INSERT INTO hn_mirror_state(id,scope,destination,epoch,head,phase,heartbeat)
                      VALUES(1,?,?,?,?, 'init',?)""", (scope, destination, uuid4().hex, START, clock()))
        db.execute("""CREATE TABLE hn_mirror_queue (
            stream INTEGER, step INTEGER, bucket INTEGER, ticket TEXT,
            PRIMARY KEY(stream,step,bucket)) WITHOUT ROWID""")
        db.execute("CREATE INDEX hn_mirror_claimed ON hn_mirror_queue(ticket) WHERE ticket IS NOT NULL")
        for _, sql in triggers(streams):
            db.execute(sql)


def disable(db):
    # Explicit local retirement only. No MySQL DDL and no changes to original samples.
    with write(db):
        guard(installed(db), "未启用副本")
        for name, _ in triggers([]):
            db.execute("DROP TRIGGER IF EXISTS " + name)
        db.execute("DROP TABLE hn_mirror_queue")
        db.execute("DROP TABLE hn_mirror_state")


def state(db):
    guard(installed(db), "请先初始化副本")
    row = db.execute("SELECT * FROM hn_mirror_state WHERE id=1")
    values = row.fetchone()
    guard(values, "副本登记缺失")
    return dict(zip([c[0] for c in row.description], values))


def beat(db, phase):
    try:
        if installed(db):
            with write(db):
                db.execute("UPDATE hn_mirror_state SET phase=?,heartbeat=? WHERE id=1", (phase, clock()))
    except sqlite3.OperationalError as exc:
        if exc.sqlite_errorcode not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            raise


def status(db):
    if not installed(db):
        return {"enabled": False}
    s = state(db)
    return dict(enabled=True, seeded=bool(s["seeded"]), heartbeat=s["heartbeat"], synced=s["synced"],
                verified=s["verified"], phase=s["phase"], pending=db.execute(
                    "SELECT count(*) FROM hn_mirror_queue").fetchone()[0])


def seed(db, s, streams, limit):
    # Seek past the last page. Register triggers before this scan, so concurrent
    # updates/deletions and late inserts behind the cursor cannot be lost.
    if s["seeded"]:
        return
    after = tuple(s["cursor_" + k] for k in KEY.split(","))
    keys = []
    for number, _, _ in streams:
        if number < after[0]:
            continue
        tail = after[1:] if number == after[0] else (0, 0)
        keys.extend(db.execute(f"""SELECT DISTINCT {KEY} FROM history_bucket
                                  WHERE stream=? AND (step,bucket)>(?,?)
                                  ORDER BY step,bucket LIMIT ?""", (number, *tail, limit - len(keys))))
        if len(keys) == limit:
            break
    with write(db):
        db.executemany("INSERT OR IGNORE INTO hn_mirror_queue VALUES(?,?,?,NULL)", keys)
        db.execute("""UPDATE hn_mirror_state SET cursor_stream=?,cursor_step=?,cursor_bucket=?,
                      seeded=? WHERE id=1""", (*(keys[-1] if keys else after), int(len(keys) < limit)))


def claim(db, limit):
    ticket = uuid4().hex
    with write(db):
        keys = db.execute("SELECT stream,step,bucket FROM hn_mirror_queue ORDER BY stream,step,bucket LIMIT ?",
                          (limit,)).fetchall()
        if not keys:
            return None, []
        db.execute("UPDATE hn_mirror_state SET flight=? WHERE id=1", (ticket,))
        db.executemany("UPDATE hn_mirror_queue SET ticket=? WHERE (stream,step,bucket)=(?,?,?)",
                       [(ticket, *key) for key in keys])
    return ticket, keys


def settle(db, s, remote, *, just_committed=False):
    # Remote commit might have succeeded even when its reply was lost.
    guard(remote == s["head"] or (s["flight"] and remote == s["flight"]), "两端检查点不符，请核对恢复记录")
    if not s["flight"]:
        return
    with write(db):
        if remote == s["flight"]:
            # A snapshot restored between claim and reading the rows may be older
            # than a remote commit with the same ticket. Re-send its full slots.
            if just_committed:
                db.execute("DELETE FROM hn_mirror_queue WHERE ticket=?", (remote,))
            else:
                db.execute("UPDATE hn_mirror_queue SET ticket=NULL WHERE ticket=?", (remote,))
            db.execute("UPDATE hn_mirror_state SET head=?,synced=?,flight=NULL WHERE id=1", (remote, clock()))
        else:
            db.execute("UPDATE hn_mirror_queue SET ticket=NULL WHERE ticket=?", (s["flight"],))
            db.execute("UPDATE hn_mirror_state SET flight=NULL WHERE id=1")

# The target belongs to exactly one project, one stream mapping and one lineage.
DDL = (
    """CREATE TABLE hn_live_meta (id INT PRIMARY KEY CHECK(id=1), scope CHAR(64) NOT NULL,
       epoch CHAR(32) NOT NULL, head CHAR(32) NOT NULL)""",
    """CREATE TABLE hn_live_stream (stream_id BIGINT PRIMARY KEY, gateway_id VARCHAR(128) NOT NULL,
       source_mode VARCHAR(32) NOT NULL)""",
    """CREATE TABLE hn_live_bucket (stream_id BIGINT NOT NULL, step_ms BIGINT NOT NULL, bucket_at BIGINT NOT NULL,
       point_id VARBINARY(512) NOT NULL, sample_count BIGINT NOT NULL, replay_count BIGINT NOT NULL,
       value_total DOUBLE NOT NULL, value_low DOUBLE NOT NULL, value_high DOUBLE NOT NULL,
       low_at BIGINT NOT NULL, high_at BIGINT NOT NULL, first_at BIGINT NOT NULL, last_at BIGINT NOT NULL,
       PRIMARY KEY(stream_id,step_ms,bucket_at,point_id), KEY by_point(stream_id,point_id,step_ms,bucket_at),
       CHECK (step_ms IN (60000,3600000) AND sample_count>0 AND replay_count BETWEEN 0 AND sample_count),
       FOREIGN KEY (stream_id) REFERENCES hn_live_stream(stream_id))""",
)


def attach(db, owner, conn, *, init=False):
    with closing(conn.cursor(buffered=True)) as cur:
        cur.execute("SELECT DATABASE(),@@server_uuid,@@version,GET_LOCK(CONCAT('hn:',DATABASE()),0)")
        name, server, version, locked = cur.fetchone()
        guard(locked == 1 and version.startswith("8."), "目标已被占用或版本不兼容")
        destination = digest([name, server])
        cur.execute("SELECT table_name,engine FROM information_schema.tables WHERE table_schema=DATABASE()")
        tables = dict(cur.fetchall())
        fresh = not installed(db)
        if fresh:
            guard(init and not tables, "首次登记需要独立空库")
            install(db, owner, destination)
        s = state(db)
        scope, streams = binding(db, owner)
        guard((s["scope"], s["destination"]) == (scope, destination), "站点、通道或目标库与登记不符")
        actual = dict(db.execute("SELECT name,sql FROM sqlite_schema WHERE type='trigger'"))
        guard(all(actual.get(k) == sql for k, sql in triggers(streams)), "本地变更跟踪不完整")
        if not tables:
            guard(init and s["head"] == START and not s["flight"], "缺少副本基线")
            for ddl in DDL:
                cur.execute(ddl + " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin")
            cur.execute("INSERT INTO hn_live_meta VALUES(1,%s,%s,%s)", (scope, s["epoch"], START))
            cur.executemany("INSERT INTO hn_live_stream VALUES(%s,%s,%s)", streams)
        else:
            guard(set(tables) == TABLES and set(tables.values()) == {"InnoDB"}, "目标表结构不符")
            cur.execute("SELECT stream_id,gateway_id,source_mode FROM hn_live_stream ORDER BY stream_id")
            guard(cur.fetchall() == streams, "目标采集流不符")
        conn.commit()
    return streams


def checkpoint(cur, s):
    cur.execute("SELECT scope,epoch,head FROM hn_live_meta WHERE id=1 FOR UPDATE")
    row = cur.fetchone()
    guard(row and row[:2] == (s["scope"], s["epoch"]), "副本归属或代次不一致")
    return row[2]


def pack(row):
    return (*row[:3], row[3].encode("utf-8"), *row[4:])


def transfer(db, conn, streams, limit=16):
    s = state(db)
    with closing(conn.cursor(buffered=True)) as cur:
        settle(db, s, checkpoint(cur, s))
        s = state(db)
        seed(db, s, streams, limit)
        ticket, keys = claim(db, limit)
        if keys:
            active = {r[0] for r in streams}
            for key in keys:
                guard(key[0] in active, "存在未绑定通道")
                # Materialize a single slot, close its SQLite read before network I/O.
                rows = db.execute(f"SELECT {COLUMNS} FROM history_bucket WHERE ({KEY})=(?,?,?)", key).fetchall()
                cur.execute("DELETE FROM hn_live_bucket WHERE stream_id=%s AND step_ms=%s AND bucket_at=%s", key)
                for start in range(0, len(rows), 500):
                    cur.executemany("INSERT INTO hn_live_bucket VALUES (" + ",".join(["%s"] * 13) + ")",
                                    [pack(row) for row in rows[start:start + 500]])
            cur.execute("UPDATE hn_live_meta SET head=%s WHERE id=1 AND head=%s", (ticket, s["head"]))
            guard(cur.rowcount == 1, "副本检查点发生变化")
        conn.commit()
        if ticket:
            settle(db, state(db), ticket, just_committed=True)
    with write(db):
        db.execute("""UPDATE hn_mirror_state SET heartbeat=?,phase='ok',
                      synced=CASE WHEN seeded=1 AND synced IS NULL THEN ? ELSE synced END WHERE id=1""",
                   (clock(), clock()))
    return len(keys)


def verify(db, conn, streams):
    # No source lock spans a network call. Any concurrent source change
    # invalidates the comparison and prompts another attempt, not a false alarm.
    s = state(db)
    def quiet():
        if not s["seeded"] or s["flight"] or db.execute("SELECT 1 FROM hn_mirror_queue LIMIT 1").fetchone():
            raise BlockingIOError("pending")

    quiet()
    with closing(conn.cursor(buffered=True)) as cur:
        guard(checkpoint(cur, s) == s["head"], "核对检查点不一致")
    count = 0
    # Iterate MySQL once. Local pages use the full key after an equality
    # on the stream prefix; stream IN (...) can force a prefix rescan.
    reader = conn.cursor(buffered=False)
    try:
        reader.execute("SELECT * FROM hn_live_bucket ORDER BY stream_id,step_ms,bucket_at,point_id")
        for number, _, _ in streams:
            tail = (0, 0, "")
            while True:
                rows = db.execute(f"""SELECT {COLUMNS} FROM history_bucket WHERE stream=?
                                      AND (step,bucket,point)>(?,?,?)
                                      ORDER BY step,bucket,point LIMIT 1000""", (number, *tail)).fetchall()
                if not rows:
                    break
                other = reader.fetchmany(len(rows))
                quiet()
                guard(list(map(pack, rows)) == other, "历史统计逐行核对不符")
                count += len(rows)
                tail = rows[-1][1:4]
        guard(reader.fetchone() is None, "副本中存在多余记录")
    except Exception:
        # Closing a partially consumed reader would mask the actual mismatch.
        conn.close()
        raise
    reader.close()
    conn.commit()
    with write(db):
        quiet()
        db.execute("UPDATE hn_mirror_state SET verified=?,heartbeat=?,phase='ok' WHERE id=1", (clock(), clock()))
    return count


def connect(*, read_only=False):
    name = os.environ.get("HN_MIRROR_SCHEMA", "")
    prefix = "HN_MIRROR_READ_" if read_only else "HN_MIRROR_"
    user, password = [os.environ.get(prefix + k, "") for k in ("USER", "PASSWORD")]
    port = os.environ.get("HN_MIRROR_PORT", "3306")
    guard(re.fullmatch(r"hn_replica_[a-z0-9_]{1,40}", name)
          and re.fullmatch(r"[a-zA-Z0-9_]{1,32}", user) and user.lower() != "root"
          and password and port.isdecimal() and 1024 <= int(port) <= 65535, "请核对副本专用库、端口和账号配置")
    try:
        import mysql.connector
    except ImportError:
        raise Review("请在独立环境安装 mysql-connector-python 9.2 或更高版本") from None
    return mysql.connector.connect(host="127.0.0.1", port=int(port), user=user, password=password, database=name,
                                   connection_timeout=1 if read_only else 4, read_timeout=1 if read_only else 8,
                                   write_timeout=1 if read_only else 8, allow_local_infile=False,
                                   autocommit=False, use_pure=True)


def run(db, owner, action, limit, check_files=lambda: True):
    if action == "disable":
        disable(db)
        return
    if action == "status":
        return
    delay = 1
    while True:
        try:
            with closing(connect()) as conn:
                streams = attach(db, owner, conn, init=action == "init")
                schema = db.execute("PRAGMA schema_version").fetchone()[0]
                while True:
                    guard(check_files() and db.execute("PRAGMA schema_version").fetchone()[0] == schema
                          and binding(db, owner)[0] == state(db)["scope"], "项目、库结构或通道已变化，请重新核对")
                    count = transfer(db, conn, streams, limit)
                    if action == "verify":
                        print("已逐行核对", verify(db, conn, streams))
                    if action != "run":
                        return
                    delay = 1
                    time.sleep(0.05 if count == limit else 2)
        except Review:
            beat(db, "review")
            raise
        except BlockingIOError:
            raise Review("仍有变更，请追平后在采集间歇核对") from None
        except sqlite3.Error:
            if action != "run":
                raise
        except Exception:
            beat(db, "offline")
            if action != "run":
                raise Review("副本连接或写入异常，待同步记录已保留") from None
        print("副本暂不可用，等待重试", flush=True)
        time.sleep(delay)
        delay = min(10, delay * 2)


def main():
    parser = argparse.ArgumentParser(description="独立同步本项目分钟与小时统计至本机 MySQL 8")
    parser.add_argument("action", choices=("init", "sync", "run", "verify", "status", "disable"))
    parser.add_argument("project")
    parser.add_argument("--config", type=Path, default=manager.DEFAULT_CONFIG)
    parser.add_argument("--batch", type=int, default=16, help="每批时段数，1 至 128")
    args = parser.parse_args()
    guard(1 <= args.batch <= 128, "时段数超出范围")
    config = args.config.resolve(strict=True)
    lock = manager.exclusive(manager.runtime(config) / "manager.lock")
    with (nullcontext() if args.action == "status" else lock):
        plan = manager.Deployment(config)
        target = next((t for t in plan.customers if plan.projects.get(t.id) == args.project), None)
        guard(target, "部署清单未绑定该项目")
        worker = manager.records(config, target.id).get(target.id)
        guard(not worker or worker.get("signature") == plan.instance_signature(target), "运行版本与清单不一致")
        plan.validate_database(target)
        path = private_file(plan.databases[target.id])
        owner = identity(plan, target)
        files = (config, manager.ROOT / "projects" / args.project / "active.json", path.parent / ".huineng-instance.json")
        def fingerprint():
            return tuple(sha256(p.read_bytes()).digest() if p.exists() else None for p in files), path.stat().st_ino
        original = fingerprint()
    mode = "ro" if args.action == "status" else "rw"
    with closing(sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        if mode == "rw":
            with manager.exclusive(path.with_suffix(".mirror.lock")):
                run(db, owner, args.action, args.batch, lambda: original == fingerprint())
        db.execute("BEGIN")
        print(json.dumps(status(db)))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Review as error:
        sys.exit(str(error))
    except Exception:
        sys.exit("副本操作未完成，请核对部署清单、独占锁和本地库")
