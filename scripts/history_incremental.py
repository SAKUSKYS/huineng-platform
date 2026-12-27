"""Offline history cutover rehearsal in a dedicated, disposable database.

python scripts/history_incremental.py sync --snapshot A --snapshot B --sqlite run.rehearsal.sqlite3
python scripts/history_incremental.py activate --snapshot B --sqlite run.rehearsal.sqlite3
python scripts/history_incremental.py rollback --snapshot A --sqlite run.rehearsal.sqlite3
python scripts/history_incremental.py verify --snapshot B --sqlite run.rehearsal.sqlite3

Only the rehearsal reader's pointer changes. No live database or application
configuration is opened. Use a separate target from history_rehearsal.py.
"""
import argparse
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
import hashlib
import json
from pathlib import Path
import sys

if __package__:
    from . import history_rehearsal as base
else:
    import history_rehearsal as base

destination, require, digest = base.destination, base.require, base.digest
STATE, VERSIONS = "hn_inc_state", "hn_inc_version"
TABLES = {base.STREAMS: "hn_inc_stream", base.BUCKETS: "hn_inc_bucket"}
NAMES = {STATE, VERSIONS, *TABLES.values()}


@dataclass(frozen=True)
class Copy:
    db: object
    owner: str
    stamp: str
    identity: str
    unchanged: object


@contextmanager
def _source(directory):
    path = Path(directory).resolve(strict=True) / "snapshot.json"
    before = base.file_record(path)
    with base.snapshot(path.parent) as (db, site, version, check):
        def unchanged():
            check()
            require(base.file_record(path) == before, "备份清单已变化")

        unchanged()
        meta = json.loads(path.read_text("utf-8"))
        owner = meta["station"]
        require(digest([owner, meta["sha256"]]) == version, "备份清单与副本不符")
        stamp = meta.get("createdAt")
        require(isinstance(stamp, str), "缺少备份时间")
        when = datetime.fromisoformat(stamp)
        require(when.utcoffset() == timedelta(0) and when.isoformat(timespec="milliseconds") == stamp,
                "需要 UTC 毫秒备份时间")
        # Releases may differ. A new channel map or data schema needs its own baseline.
        routes = []
        if any(r[1] == "route" for r in db.execute("PRAGMA table_info(received_channel)")):
            routes = db.execute("SELECT stream,route FROM received_channel ORDER BY stream").fetchall()
        scope = digest([site, owner["schemaVersion"], owner["channels"], owner["bindingDigest"], routes])
        yield Copy(db, scope, stamp, digest([version, stamp]), unchanged)


def _ddl(mysql):
    engine = " ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin" if mysql else ""
    yield f"""CREATE TABLE {STATE} (
        singleton INT PRIMARY KEY CHECK (singleton=1), owner_sha CHAR(64) NOT NULL,
        active_rev BIGINT NOT NULL, ledger_sha CHAR(64) NOT NULL
    ){engine}"""
    yield f"""CREATE TABLE IF NOT EXISTS {VERSIONS} (
        rev BIGINT PRIMARY KEY, source_sha CHAR(64) NOT NULL UNIQUE,
        created_utc CHAR(29) NOT NULL, summary TEXT NOT NULL
    ){engine}"""
    for table, name in TABLES.items():
        # A static FK to a stream ID cannot distinguish stream versions.
        # Verify stream membership against this snapshot before writing buckets.
        types = table.types.partition("FOREIGN KEY")[0].rstrip().rstrip(",")
        yield f"""CREATE TABLE IF NOT EXISTS {name} (
            from_rev BIGINT NOT NULL, until_rev BIGINT NOT NULL,
            {types}, PRIMARY KEY ({table.keys}, from_rev),
            CHECK (from_rev>0 AND (until_rev=0 OR until_rev>from_rev))
        ){engine}"""


def _prepare(target, owner, create):
    if target.mysql:
        version = target.read("SELECT VERSION()")[0][0]
        require(version.startswith("8.") and "mariadb" not in version.lower(), "目标必须是 MySQL 8")
        objects = target.read("SELECT table_name,engine FROM information_schema.tables WHERE table_schema=DATABASE()")
        require(all(engine == "InnoDB" for _, engine in objects), "目标只能包含 InnoDB 表")
        require(not target.read("SELECT 1 FROM information_schema.triggers WHERE trigger_schema=DATABASE()"),
                "目标存在触发器")
    else:
        target.run("PRAGMA trusted_schema=OFF")
        objects = target.read("SELECT name,type FROM sqlite_schema WHERE type!='index'")
        require(all(kind == "table" for _, kind in objects), "目标含视图或触发器")
    names = {name for name, _ in objects}
    require(names <= NAMES and (create or names == NAMES), "请使用独立增量演练库")
    if names == NAMES:
        return
    schema = iter(_ddl(target.mysql))
    marker = next(schema)
    if not names:
        target.run(marker)
        target.run(f"INSERT INTO {STATE} VALUES (1,?,0,?)", (owner, digest([owner, 0, []])))
        target.db.commit()
    else:
        require(STATE in names and target.read(f"SELECT * FROM {STATE}") == [(1, owner, 0, digest([owner, 0, []]))],
                "缺失目标表，拒绝重建")
    # MySQL DDL commits separately. No DDL is allowed once a version is sealed.
    for sql in schema:
        target.run(sql)
    target.db.commit()


@contextmanager
def _ledger(target, owner, *, create=False, read_only=False):
    try:
        _prepare(target, owner, create)
        if not target.mysql:
            target.run("BEGIN" if read_only else "BEGIN IMMEDIATE")
        else:
            target.db.rollback()  # Release the metadata read view before taking the lock.
            if read_only:
                # The active revision and all subsequent history reads must
                # belong to the same snapshot even under READ COMMITTED.
                target.run("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
                target.run("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
        lock = " FOR UPDATE" if target.mysql and not read_only else ""
        state = target.read(f"SELECT owner_sha,active_rev,ledger_sha FROM {STATE} WHERE singleton=1{lock}")
        require(len(state) == 1 and state[0][0] == owner, "站点、数据版本或通道配置不匹配")
        _, active, seal = state[0]
        rows = target.read(f"SELECT rev,source_sha,created_utc,summary FROM {VERSIONS} ORDER BY rev")
        require(seal == digest([owner, active, rows]) and (1 <= active <= len(rows) if rows else active == 0),
                "版本记录或活动指针损坏")
        result = dict(active=active, latest=len(rows))
        yield rows, result
        new_seal = digest([owner, result["active"], rows])
        if not read_only and seal != new_seal:
            target.run(f"UPDATE {STATE} SET active_rev=?,ledger_sha=? WHERE singleton=1 AND ledger_sha=?",
                       (result["active"], new_seal, seal))
            require(target.cur.rowcount == 1, "活动版本已变化，请重试")
            target.db.commit()
    finally:
        target.db.rollback()


def _rows(target, table, revision, size):
    if not revision:
        return
    # Keyset pagination lets writes use the same connection without buffering
    # the entire previous revision or holding an unconsumed MySQL cursor.
    width = len(table.keys.split(","))
    tail = ()
    while True:
        after = ""
        if tail:
            placeholders = ",".join("?" for _ in tail)
            after = f"AND ({table.keys},from_rev)>({placeholders})"
        page = target.read(f"""SELECT {table.columns},from_rev FROM {TABLES[table]}
                               WHERE from_rev<=? AND (until_rev=0 OR until_rev>?) {after}
                               ORDER BY {table.keys},from_rev LIMIT {size}""", (revision, revision, *tail))
        if not page:
            return
        for row in page:
            require(not tail or tail[:-1] < row[:width], "目标存在重叠版本")
            tail = (*row[:width], row[-1])
            yield row[:-1]
        if len(page) < size:
            return


def _source_rows(copy, table, size, streams):
    cursor = copy.db.execute(table.query)
    while page := cursor.fetchmany(size):
        copy.unchanged()
        base.validate(table, page)
        for row in page:
            if table == base.STREAMS:
                streams.add(row[0])
            else:
                require(row[0] in streams, "统计桶缺少对应采集流")
            yield row


def _fingerprint(rows, stats):
    checksum = hashlib.sha256()
    stats["rows"] = 0
    for row in rows:
        checksum.update(bytes.fromhex(digest(row)))
        stats["rows"] += 1
        yield row
    stats["sha256"] = checksum.hexdigest()


def _check(rows, stats):
    actual = {}
    for _ in _fingerprint(rows, actual):
        pass
    require(actual["rows"] == stats["rows"] and actual["sha256"] == stats["sha256"], "历史版本读回核验失败")


def _flush(target, table, rev, close, add):
    name = TABLES[table]
    if close:
        slots = "(" + ",".join("?" for _ in close[0]) + ")"
        params = tuple(key for row in close for key in row)
        target.run(f"""UPDATE {name} SET until_rev=? WHERE until_rev=0
                       AND ({table.keys}) IN ({','.join([slots] * len(close))})""", (rev, *params))
        require(target.cur.rowcount == len(close), "待关闭的历史行与基线不一致")
        close.clear()
    if add:
        slots = ",".join("?" for _ in add[0])
        target.run(f"INSERT INTO {name} (from_rev,until_rev,{table.columns}) VALUES ({rev},0,{slots})",
                   add, many=True)
        add.clear()


def _merge(target, table, rev, incoming, size):
    """Merge all keys, including corrections and removals before the latest timestamp."""
    stats = dict(inserted=0, updated=0, deleted=0, unchanged=0)
    previous = _rows(target, table, rev - 1, size)
    incoming = _fingerprint(incoming, stats)
    width = len(table.keys.split(","))
    old, new = next(previous, None), next(incoming, None)
    close, add = [], []
    while old is not None or new is not None:
        if new is None or old is not None and old[:width] < new[:width]:
            close.append(old[:width])
            stats["deleted"] += 1
            old = next(previous, None)
        elif old is None or new[:width] < old[:width]:
            add.append(new)
            stats["inserted"] += 1
            new = next(incoming, None)
        else:
            if old == new:
                stats["unchanged"] += 1
            else:
                require(table != base.STREAMS, "采集流编号被不同来源复用")
                close.append(old[:width])
                add.append(new)
                stats["updated"] += 1
            old, new = next(previous, None), next(incoming, None)
        if max(len(close), len(add)) >= size:
            _flush(target, table, rev, close, add)
    _flush(target, table, rev, close, add)
    _check(_rows(target, table, rev, size), stats)
    return stats


def _verify(copy, target, record, size):
    rev, identity, stamp, summary = record
    require((identity, stamp) == (copy.identity, copy.stamp), "目标与备份不一致")
    tables, streams = json.loads(summary), set()
    for table in TABLES:
        _check(_source_rows(copy, table, size, streams), tables[table.name])
        _check(_rows(target, table, rev, size), tables[table.name])
    copy.unchanged()
    return tables


def _guard_streams(copy, target):
    # Retired streams can be absent from the adjacent snapshot. Never bind
    # an earlier stream number to another gateway after such a gap.
    prior = dict()
    for number, gateway, mode in target.read("SELECT stream_id,gateway_id,source_mode FROM hn_inc_stream"):
        require(prior.setdefault(number, (gateway, mode)) == (gateway, mode), "历史采集流来源冲突")
    for number, gateway, mode in copy.db.execute(base.STREAMS.query):
        require(prior.get(number, (gateway, mode)) == (gateway, mode), "采集流编号被不同来源复用")


def sync(directories, target, *, batch_size=1000):
    """Stage one ordered chain atomically, leaving the initial active revision unchanged."""
    require(1 <= batch_size <= 5000, "批次参数无效")
    with ExitStack() as stack:
        copies = [stack.enter_context(_source(folder)) for folder in directories]
        require(len(copies) >= 2, "至少需要两个相邻备份")
        owner = copies[0].owner
        require(all(c.owner == owner for c in copies), "站点、数据版本或通道配置不匹配")
        require(all(a.stamp < b.stamp for a, b in zip(copies, copies[1:])), "需要按时间升序提交备份")
        with _ledger(target, owner, create=True) as (records, result):
            offset = next((i for i, r in enumerate(records) if r[1] == copies[0].identity), None)
            require(not records or offset is not None, "首个备份须为已核验的相邻基线")
            result.update(versions=[], status="staged")
            for rev, copy in enumerate(copies, (offset or 0) + 1):
                existing = rev <= len(records)
                if existing:
                    tables = _verify(copy, target, records[rev - 1], batch_size)
                else:
                    _guard_streams(copy, target)
                    streams = set()
                    tables = {t.name: _merge(target, t, rev, _source_rows(copy, t, batch_size, streams), batch_size)
                              for t in TABLES}
                    record = (rev, copy.identity, copy.stamp, json.dumps(tables, sort_keys=True))
                    target.run(f"INSERT INTO {VERSIONS} VALUES (?,?,?,?)", record)
                    records.append(record)
                result["versions"].append(dict(revision=rev, existing=existing, tables=tables))
            for copy in copies:
                copy.unchanged()
            result.update(active=result["active"] or 1, latest=len(records))
            return result


def _select(directory, target, action, batch_size):
    require(1 <= batch_size <= 5000, "批次参数无效")
    with _source(directory) as copy, _ledger(target, copy.owner, read_only=action == "verify") as (records, result):
        record = next((r for r in records if r[1] == copy.identity), None)
        require(record is not None, "备份尚未同步")
        selected = record[0]
        tables = _verify(copy, target, record, batch_size)
        if action != "verify":
            require(selected <= result["active"] if action == "rollback" else selected >= result["active"],
                    "切换方向错误")
            result["active"] = selected
        result.update(status=action, selected=selected, tables=tables)
        return result


def verify(directory, target, *, batch_size=1000):
    return _select(directory, target, "verify", batch_size)


def activate(directory, target, *, rollback=False, batch_size=1000):
    return _select(directory, target, "rollback" if rollback else "activate", batch_size)


def main(args=None):
    parser = argparse.ArgumentParser(description="单站离线增量同步与切换演练，仅更新隔离库内的活动版本。")
    parser.add_argument("action", choices=("sync", "activate", "rollback", "verify"))
    parser.add_argument("--snapshot", type=Path, action="append", required=True, help="按时间升序指定备份目录")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--sqlite", type=Path)
    mode.add_argument("--mysql-schema")
    parser.add_argument("--mysql-port", type=int)
    parser.add_argument("--mysql-user")
    parser.add_argument("--batch-size", type=int, default=1000)
    cfg = parser.parse_args(args)
    try:
        with destination(cfg.sqlite, schema=cfg.mysql_schema, port=cfg.mysql_port, user=cfg.mysql_user,
                         verify=cfg.action == "verify") as target:
            if cfg.action == "sync":
                result = sync(cfg.snapshot, target, batch_size=cfg.batch_size)
            else:
                require(len(cfg.snapshot) == 1, "请指定单个已同步备份")
                result = _select(cfg.snapshot[0], target, cfg.action, cfg.batch_size)
    except ValueError as error:
        parser.error(str(error))
    except Exception as error:
        parser.error(f"演练中断 ({type(error).__name__})，请核对目标、权限和备份。")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
