"""Consistent customer SQLite snapshots and recovery into a new standalone install."""
import argparse
import json
from contextlib import closing
from copy import copy
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import shutil
import sqlite3
import sys
from tempfile import TemporaryDirectory, mkdtemp
import time

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import platform_stack as manager
from project_release import read, write

DATABASE = "business.sqlite3"
RECEIPT = "snapshot.json"
BINDING = ".huineng-instance.json"
INDEX = ".huineng-backups.json"
COUNTS = (("customer_account", "账号"), ("ops_work_order", "工单"), ("ops_alarm_record", "告警记录"),
          ("alarm_capture", "测点告警留档"), ("alarm_capture_sample", "留档读数"),
          ("received_stream", "采集通道"), ("received_frame", "实时帧"),
          ("meter_registry", "表计"), ("meter_reading", "抄表记录"), ("meter_bill", "用能账单"),
          ("analysis_response", "需求响应方案"))


def require(ok, message):
    if not ok:
        raise ValueError(message)


def private_file(path):
    require(path.is_file() and path.resolve() == path.absolute() and path.stat().st_nlink == 1,
            f"{path.name} 应为独立的普通文件")
    return path


def checksum(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def identity(plan, target):
    manifest = plan.release_for(target).manifest
    channels = sorted((g.id, g.mode) for g in plan.gateway_groups.get(target.id, ()))
    if external := getattr(plan, "field_channels", {}).get(target.id):
        channels = sorted((row["id"], "ingest") for row in external)
    return dict(projectId=manifest["projectId"], instanceId=target.id, tenantId=target.tenant_id,
                release=manifest["release"], digest=manifest["digest"], schemaVersion=manifest["schemaVersion"],
                channels=[dict(id=name, mode=mode) for name, mode in channels],
                bindingDigest=plan.binding_digest(plan.channel_bindings(target)))


def record_snapshot(database, data, info, *, verified=False):
    """Keep a bounded local index for the station probe. Never update a saved copy."""
    parent = database.parent
    ref = data.parent.name
    owner = info["station"]
    kind = "upgrade" if ref.startswith(".upgrade-") else "backup"
    require(data.parent.parent == parent and ref.startswith(f".{kind}-{owner['projectId']}-"),
            "仅可登记本站目录内的原始备份")
    path = parent / INDEX
    bound = {k: owner[k] for k in ("instanceId", "projectId", "tenantId")}
    rows = []
    if os.path.lexists(path):
        private_file(path)
        require(path.stat().st_size <= 32768, "备份索引过大")
        old = read(path)
        require(old.get("owner") == bound and isinstance(old.get("copies"), list), "备份索引与实例不匹配")
        rows = [r for r in old["copies"] if isinstance(r, dict) and r.get("folder") != ref
                and isinstance(r.get("createdAt"), str)]
    stat = data.stat()
    require(stat.st_size == info["bytes"], "备份记录与文件长度不一致")
    rows.append(dict(folder=ref, createdAt=info["createdAt"], release=owner["release"],
                     modifiedNs=stat.st_mtime_ns, bytes=stat.st_size,
                     receiptNs=(data.parent / RECEIPT).stat().st_mtime_ns,
                     verifiedAt=datetime.now(timezone.utc).isoformat(timespec="seconds") if verified else None))
    rows.sort(key=lambda r: r["createdAt"], reverse=True)
    with TemporaryDirectory(dir=parent) as temp:
        pending = Path(temp) / INDEX
        write(pending, dict(owner=bound, copies=rows[:8]))
        pending.replace(path)


def create(plan, target, *, upgrade=None):
    """The caller holds the manager lock. Read through SQLite, including committed WAL pages."""
    database = private_file(plan.databases[target.id])
    plan.validate_database(target)
    owner = identity(plan, target)
    kind = "upgrade" if upgrade else "backup"
    directory = Path(mkdtemp(prefix=f".{kind}-{owner['projectId']}-", dir=database.parent))
    destination = directory / DATABASE
    deadline = time.monotonic() + 120

    def check_time(*_):
        if time.monotonic() > deadline:
            raise TimeoutError("业务库备份超时")

    # A snapshot is complete only when its final receipt is present.
    with TemporaryDirectory(dir=directory) as temp:
        pending = Path(temp) / DATABASE
        pending.touch(mode=0o600, exist_ok=False)
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=2)) as db, \
                closing(sqlite3.connect(pending)) as snapshot:
            # Pin a WAL read snapshot. Otherwise each concurrently committed frame can
            # restart the page copy. Do not pin rollback journals and block their writers.
            if db.execute("PRAGMA journal_mode").fetchone()[0] == "wal":
                db.execute("BEGIN")
                db.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchone()
            db.backup(snapshot, pages=256, progress=check_time, sleep=0.1)
            db.rollback()
            require(snapshot.execute("PRAGMA quick_check").fetchall() == [("ok",)], "业务库备份完整性检查失败")
        info = dict(format=1, createdAt=datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
                    station=owner, bytes=pending.stat().st_size, sha256=checksum(pending))
        receipt = Path(temp) / RECEIPT
        write(receipt, info)
        pending.rename(destination)
        if upgrade:
            write(directory / "upgrade.json", dict(projectId=owner["projectId"], schemaVersion=owner["schemaVersion"],
                  previous=owner["release"], previousDigest=owner["digest"],
                  target=upgrade["release"], targetDigest=upgrade["digest"]))
        receipt.rename(directory / RECEIPT)
    try:
        record_snapshot(database, destination, info)
    except (OSError, ValueError):
        print("备份已完成，未更新本机索引。可用 verify --record 重新登记。", file=sys.stderr)
    return destination


def inspect_copy(path):
    """Query a standalone snapshot only. Never treat a running WAL database as immutable."""
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "数据库完整性检查失败")
        require(db.execute("PRAGMA foreign_key_check").fetchone() is None, "存在无法关联的业务记录")
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        require({"draft", "published", "customer_account", "customer_session"} <= tables
                and "service_samples" not in tables, "副本不是可恢复的客户业务库")
        counts = {label: db.execute(f"SELECT count(*) FROM {name}").fetchone()[0]
                  for name, label in COUNTS if name in tables}
        if "alarm_capture" in tables:
            # Report gaps separately. Older snapshots and unaffected records remain recoverable.
            counts["缺少触发读数"] = db.execute("""
                SELECT count(*) FROM alarm_capture c WHERE NOT EXISTS (
                    SELECT 1 FROM alarm_capture_sample s
                    WHERE s.stream=c.stream AND s.point=c.point AND s.at=c.trigger_at
                )""").fetchone()[0] if "alarm_capture_sample" in tables else counts["测点告警留档"]
        if "analysis_document" in tables:
            counts["负荷计划"] = db.execute(
                "SELECT count(*) FROM analysis_document WHERE kind='/api/analysis/plan'").fetchone()[0]
            # Count the templates, not the number of owners or empty workbooks.
            for kind, label in (("tariffs", "分时电价"), ("solar-options", "光伏参数"),
                                ("storage-options", "储能参数"), ("electricity-bill", "月度电费底稿")):
                # Reset documents preserve their revision for stale writers.
                counts[label] = db.execute(
                    "SELECT count(*) FROM analysis_document WHERE kind=? AND document!='null'",
                    ("/api/analysis/" + kind,)).fetchone()[0]
            counts["报表模板"] = 0
            counts["个人看板"] = 0
            for (raw,) in db.execute("SELECT document FROM analysis_document "
                                     "WHERE kind='/api/analysis/dashboards' AND document!='null'"):
                data = json.loads(raw)
                require(isinstance(data, dict) and isinstance(data.get("boards"), list), "看板清单损坏")
                counts["个人看板"] += len(data["boards"])
            for (raw,) in db.execute(
                    "SELECT document FROM analysis_document WHERE kind='/api/analysis/report-templates'"):
                templates = json.loads(raw)
                require(isinstance(templates, list), "报表模板清单损坏")
                counts["报表模板"] += len(templates)
        if "history_bucket" in tables:
            # Each granularity covers some of the same samples. Do not add them.
            for step, label in ((60000, "分钟"), (3600000, "小时")):
                n, replay = db.execute("SELECT coalesce(sum(n),0), coalesce(sum(replayed),0) "
                                       "FROM history_bucket WHERE step=?", (step,)).fetchone()
                counts[label + "样本"] = n
                counts[label + "补传"] = replay
        return counts


def source(folder, owner, *, restore):
    receipt = private_file(folder / RECEIPT)
    require(receipt.stat().st_size <= 65536, "备份清单过大")
    info = read(receipt)
    saved = info.get("station")
    require(info.get("format") == 1 and isinstance(saved, dict) and
            isinstance(info.get("createdAt"), str) and
            all(isinstance(saved.get(k), str) and saved[k] for k in ("release", "digest")),
            "备份清单格式不受支持")
    require(all(key in saved for key in owner) and
            all(saved[key] == value for key, value in owner.items() if key not in ("release", "digest")),
            "备份与本项目、租户、实例、采集通道或数据版本不匹配")
    if restore:
        require(saved == owner, "恢复须使用备份时相同的项目版本及发布摘要")
    data = private_file(folder / DATABASE)
    require(not any(os.path.lexists(str(data) + s) for s in ("-wal", "-shm", "-journal")),
            "副本旁存在 SQLite 临时文件，请核对原始备份")
    before = data.stat()
    require(info.get("bytes") == before.st_size and info.get("sha256") == checksum(data),
            "数据库长度或摘要与备份清单不符")
    require(data.stat().st_mtime_ns == before.st_mtime_ns, "备份内容在校验期间已变化")
    return data, info


def destination(plan, target):
    """Only an untouched, standalone delivery tree may receive a recovered database."""
    require(plan.mode == "standalone" and len(plan.customers) == 1 and plan.config == manager.DEFAULT_CONFIG,
            "仅允许向单站独立安装包恢复，请在新解压的安装目录运行")
    db = plan.databases[target.id]
    expected = manager.ROOT / "data/instances" / target.id / "huineng.sqlite3"
    require(db == expected and db.resolve() == db, "恢复目标必须是独立安装包内的标准业务库路径")
    require(not os.path.lexists(db.parent) and not manager.records(plan.config)
            and not os.path.lexists(plan.runtime / "channels"), "目标已初始化或存在运行状态，禁止覆盖")
    return db


def recover(plan, target, data, info):
    db = destination(plan, target)
    db.parent.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with TemporaryDirectory(dir=db.parent.parent) as stage:
        pending = Path(stage) / db.name
        pending.touch(mode=0o600, exist_ok=False)
        shutil.copyfile(data, pending)
        require(checksum(pending) == info["sha256"], "复制期间备份内容已变化")
        counts = inspect_copy(pending)
        # A session that was valid at the time of backup must not be resurrected.
        with closing(sqlite3.connect(pending)) as con, con:
            con.execute("PRAGMA trusted_schema=OFF")
            require(con.execute("PRAGMA journal_mode=DELETE").fetchone() == ("delete",), "无法独立保存业务库")
            con.execute("DELETE FROM customer_session")
            require(not con.execute("SELECT 1 FROM customer_session LIMIT 1").fetchone(), "仍有旧会话")
        binding = pending.parent / BINDING
        write(binding, dict(instanceId=target.id, tenantId=target.tenant_id))
        trial = copy(plan)
        trial.databases = {**plan.databases, target.id: pending}
        trial.validate_database(target)
        require(inspect_copy(pending) == counts, "恢复后业务记录与副本不一致")

        # Claim a new directory exclusively. The database is made visible last.
        # Hard links are on the same volume and never replace existing files.
        destination(plan, target)
        db.parent.mkdir(mode=0o700, exist_ok=False)
        with manager.exclusive(plan.lock(target)):
            os.link(binding, db.parent / BINDING)
            os.link(pending, db)
    return counts


def run(action, project, config, folder=None, *, record=False):
    config = config.resolve(strict=True)
    with manager.exclusive(manager.runtime(config) / "manager.lock"):
        plan = manager.Deployment(config)
        target = next((t for t in plan.customers if plan.projects.get(t.id) == project), None)
        require(target is not None, "部署清单未绑定该项目")
        if action == "create":
            worker = manager.records(config, target.id).get(target.id)
            if worker:
                require(worker.get("signature") == plan.instance_signature(target),
                        "运行版本或配置与当前清单不一致，请先核对实例")
            result = create(plan, target)
            print("业务库备份完成", result.parent)
            return
        require(action in ("verify", "restore") and folder, "请选择备份目录及操作")
        owner = identity(plan, target)
        data, info = source(Path(os.path.abspath(folder)), owner, restore=action == "restore")
        if action == "verify":
            before = data.stat()
            counts = inspect_copy(data)
            after = data.stat()
            require((before.st_size, before.st_mtime_ns) == (after.st_size, after.st_mtime_ns),
                    "文件在检查期间变化，请重新核对备份")
            if record:
                record_snapshot(plan.databases[target.id], data, info, verified=True)
            print("业务库校验通过", info["createdAt"], "版本", info["station"]["release"])
            if info["station"] != owner:
                print("当前版本与备份不同。恢复时须使用与备份匹配的原安装包。")
        else:
            plan.validate_resources([target])
            counts = recover(plan, target, data, info)
            print("已在新目录恢复业务库，旧会话已清除，服务未启动。")
        print("  ".join(f"{key} {value:,}" for key, value in counts.items()))


def main():
    parser = argparse.ArgumentParser(description="客户站业务库备份与校验。仅向新解压的单站安装包恢复。")
    commands = parser.add_subparsers(dest="action", required=True)
    for key, label in (("create", "生成在线一致性备份"), ("verify", "只读核对备份与项目"),
                       ("restore", "在新独立安装包中恢复业务库并清除旧登录会话")):
        command = commands.add_parser(key, help=label)
        command.add_argument("project", help="清单中的项目编号")
        if key != "create":
            command.add_argument("folder", type=Path, help="包含 snapshot.json 与 business.sqlite3 的备份目录")
        if key == "verify":
            command.add_argument("--record", action="store_true", help="登记本站原始备份的校验时间，供运行状态页查看")
        if key != "restore":
            command.add_argument("--config", type=Path, default=manager.DEFAULT_CONFIG)
    args = parser.parse_args()
    try:
        run(args.action, args.project, getattr(args, "config", manager.DEFAULT_CONFIG),
            getattr(args, "folder", None), record=getattr(args, "record", False))
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
