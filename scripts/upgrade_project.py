"""Upgrade one running, locally managed customer. Never restore a live database."""
import argparse
from contextlib import closing
from http.client import HTTPException
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory, mkdtemp
import time
from uuid import uuid4

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import platform_stack as manager
from project_release import activate_release, folders, inside, preflight_release, read, verify, write
from service_health import local_response


def backup_database(database, old, new):
    if not database.is_file() or database.stat().st_nlink != 1:
        raise ValueError("当前实例缺少独立业务数据库，未切换")
    directory = Path(mkdtemp(prefix=f".upgrade-{old['projectId']}-", dir=database.parent))
    destination = directory / "business.sqlite3"
    deadline = time.monotonic() + 120

    def check_time(*_):
        if time.monotonic() > deadline:
            raise TimeoutError("业务库备份超时")

    with TemporaryDirectory(dir=directory) as temp:
        pending = Path(temp) / "business.sqlite3"
        pending.touch(mode=0o600, exist_ok=False)
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=2)) as db, \
                closing(sqlite3.connect(pending)) as copy:
            db.backup(copy, pages=256, progress=check_time, sleep=0.1)
            if copy.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                raise ValueError("备份完整性检查未通过，未切换")
        pending.rename(destination)
    write(directory / "upgrade.json", dict(projectId=old["projectId"], schemaVersion=old["schemaVersion"],
          previous=old["release"], previousDigest=old["digest"], target=new["release"], targetDigest=new["digest"]))
    return destination


def confirm_running(plan, target, *, wait=0):
    expected = plan.release_for(target).manifest
    worker = manager.records(plan.config, target.id).get(target.id)
    if (not worker or worker["port"] != target.port or worker.get("lock") != str(plan.lock(target))
            or worker.get("signature") != plan.instance_signature(target)
            or worker.get("release") != expected["release"]):
        raise ValueError(f"{target.id} 未由本机管理进程按所选版本运行")
    deadline = time.monotonic() + wait
    while manager.probe(target.port, worker["run"], target) != "healthy":
        if time.monotonic() >= deadline:
            raise ValueError(f"{target.id} 服务身份或健康检查未通过")
        time.sleep(0.3)
    with local_response(target.port, "GET", "/api/management/v1/manifest", 2) as response:
        # Older workers without a management route still have the launcher's
        # full manifest signature, release number and generation-bound health.
        if response.status == 404 and "lockVersion" not in expected:
            return worker
        info = json.loads(response.read(65536))
        if (response.status != 200 or not isinstance(info, dict) or info.get("role") != "customer"
                or info.get("instanceId") != target.id or info.get("mode") != "release"
                or any(info.get(k) != expected[k] for k in ("projectId", "release", "digest", "schemaVersion"))):
            raise ValueError(f"{target.id} 实际运行版本或摘要不匹配")
    return worker


def restore(plan, trial, target, pointer, original):
    old = plan.release_for(target)
    new = trial.release_for(target).manifest
    selected = read(pointer)
    if any(selected.get(k) != new[k] for k in ("projectId", "release", "digest")):
        raise ValueError("启动指针已被其他操作修改，未覆盖")
    verify(old.runtime.parent, old.manifest["projectId"], old.manifest["release"])
    pending = pointer.with_name(f".active-{uuid4().hex}.tmp")
    try:
        pending.write_bytes(original)
        pending.replace(pointer)
    finally:
        pending.unlink(missing_ok=True)

    worker = manager.records(plan.config, target.id).get(target.id)
    if worker and worker.get("signature") == trial.instance_signature(target):
        manager.stop(plan.config, target.id)
        worker = None
    if not worker:
        plan.validate_database(target)
        plan.start(target)
    confirm_running(plan, target, wait=12)


def upgrade(project_id, version, config):
    config = Path(config).resolve()
    project, _ = folders(manager.ROOT, project_id)
    pointer = inside(project, "active.json")
    if not manager.runtime(config).is_dir():
        raise ValueError("没有本机管理进程运行记录，请先核对部署清单")
    with manager.exclusive(manager.runtime(config) / "manager.lock"):
        plan = manager.Deployment(config)
        target = next((s for s in plan.customers if plan.projects.get(s.id) == project_id), None)
        if not target:
            raise ValueError("部署清单未绑定该项目")
        original = pointer.read_bytes()
        old = plan.release_for(target).manifest
        if old["release"] == version:
            raise ValueError("目标版本已选定，无需切换")
        package = preflight_release(project_id, version, manager.ROOT)
        new = package.manifest
        if any(old.get("inventory", {}).get(k) != new.get("inventory", {}).get(k) for k in ("devices", "bindings")):
            raise ValueError("设备清单或网关绑定已变化，请安排本站网关联调，未切换")
        trial = plan.preflight_release(package)
        if (plan.channel_bindings(target) != trial.channel_bindings(target)
                or plan.simulator_tools(target) != trial.simulator_tools(target)):
            raise ValueError("采集设备、网关绑定或协议已变化，请安排本站网关联调，未切换")
        running = confirm_running(plan, target, wait=3)
        peers = {item["port"]: item for item in manager.records(config).values()}
        trial.paired_targets(target, peers, restart=False)
        backup = backup_database(plan.databases[target.id], old, new)
        print(f"业务库已备份到 {backup}", flush=True)
        if (manager.Deployment(config).signature != plan.signature or pointer.read_bytes() != original
                or confirm_running(plan, target)["run"] != running["run"]):
            raise ValueError("备份期间配置、指针或实例发生变化，未切换")
        activate_release(project_id, version, manager.ROOT, config=config)
        try:
            manager.stop(config, target.id)
            trial.start(target)
            confirm_running(trial, target, wait=12)
        except (Exception, KeyboardInterrupt) as failure:
            try:
                restore(plan, trial, target, pointer, original)
            except Exception as recovery:
                raise ValueError(f"切换失败（{failure}），自动回退未确认（{recovery}）。请人工核对，业务库未覆盖。") from recovery
            raise ValueError(f"切换失败（{failure}），已恢复 {target.id} 原版本 {old['release']} 并确认健康。") from failure
        print(f"{target.id} 已确认健康  {project_id}@{version}  {new['digest']}")
        return backup


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="备份并切换一个已运行的本机客户项目，保留网关和其他实例。")
    parser.add_argument("project")
    parser.add_argument("version")
    parser.add_argument("--config", type=Path, default=manager.DEFAULT_CONFIG)
    args = parser.parse_args()
    try:
        upgrade(args.project, args.version, args.config)
    except (OSError, ValueError, sqlite3.Error, HTTPException) as exc:
        parser.error(str(exc))
