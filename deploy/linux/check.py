#!/usr/bin/python3.12
"""Read-only preflight for the single-host systemd template."""
import os
from pathlib import Path
import sqlite3
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from platform_stack import DEFAULT_CONFIG, ROOT, Deployment, service_url


def require_writable(path):
    if not path.is_dir() or not os.access(path, os.W_OK | os.X_OK):
        raise ValueError(f"请为服务账号准备可写目录 {path}")


def main():
    plan = Deployment(DEFAULT_CONFIG)
    data = ROOT / "data"
    for path in (data, ROOT / "deploy/.runtime"):
        if path.resolve() != path:
            raise ValueError(f"服务可写目录不能使用链接 {path}")
        require_writable(path)
    if plan.runtime.exists():
        require_writable(plan.runtime)
    plan.validate_resources(plan.targets)
    for db in (plan.monitor_db, plan.control_db, *plan.databases.values()):
        if db is None:
            continue
        if not db.is_relative_to(data):
            raise ValueError(f"systemd 模板要求数据库位于 data 目录内 {db}")
        require_writable(next(parent for parent in db.parents if parent.exists()))
        if db.exists() and not os.access(db, os.R_OK | os.W_OK):
            raise ValueError(f"服务账号无法读写数据库 {db}")
    for target in plan.targets:
        plan.validate_database(target)
        print(f"huineng@{target.id}.service   {plan.version_label(target)}{service_url(target)}")
    print("离线检查通过。未启动服务，未检查端口是否被占用。")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error) as error:
        sys.exit(f"部署检查失败。{error}")
