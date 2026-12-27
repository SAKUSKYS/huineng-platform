"""Show the local deployment plan without starting or probing any service."""

import argparse
import json
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from platform_stack import DEFAULT_CONFIG, HOST, ROOT, Deployment


def location(path):
    return path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else str(path)


def instance(target):
    return f"{target.name} [{target.id}]  http://{HOST}:{target.port}/"


def show(plan):
    tenants = {}
    for target in plan.customers:
        tenants.setdefault((target.tenant_id, target.tenant_name), []).append(target)

    print(f"本机部署清单（仅显示配置，未检查在线状态）  {location(plan.config)}")
    if plan.website:
        print(f"官网  {instance(plan.website)}")
        print("  前端目录  website/site")
    if plan.provider:
        print(f"服务方  {instance(plan.provider)}")
        print("  前端目录  provider/site")
    else:
        print("独立客户部署  standalone")
    for (identifier, name), targets in tenants.items():
        print(f"  客户  {name} [{identifier}]")
        for target in targets:
            print(f"    平台实例  {instance(target)}")
            if target.id in plan.projects:
                try:
                    package = plan.release_for(target)
                    print(f"      项目版本  {plan.projects[target.id]} @ {package.manifest['release']}")
                    print(f"      前端目录  {location(package.web)}")
                    print(f"      后端目录  {location(package.runtime)}")
                    if {"screen", "display"}.intersection(package.manifest.get("modules", [])):
                        print(f"      值守屏    http://{HOST}:{target.port}/#/display")
                except (OSError, ValueError) as error:
                    print(f"      发布包无效  {plan.projects[target.id]}  {error}")
            else:
                print(f"      前端目录  {location(plan.frontends[target.id])}")
            print(f"      业务库    {location(plan.databases[target.id])}")
            for gateway in plan.field_channels.get(target.id, []):
                print(f"      现场上报  {gateway['id']} → {target.id}，现场端口 {gateway['port']}")
            for gateway in plan.gateway_groups.get(target.id, []):
                source = "仿真" if gateway.mode == "simulation" else "外部上报"
                print(f"      采集网关  {instance(gateway)}  {source} → {target.id}，每 2 秒推送")
    if plan.monitor:
        print(f"独立监测  {instance(plan.monitor)}")
        print(f"  检查间隔  {plan.interval} 秒，超时 {plan.timeout} 秒")
        print("  监测页面  provider/site/status.html")
        print(f"  监测库    {location(plan.monitor_db)}")


def main(argv=None):
    parser = argparse.ArgumentParser(description="只读查看本机部署清单，项目内路径相对于项目根目录。")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="部署配置文件，默认 deploy/local.json")
    config = parser.parse_args(argv).config
    try:
        show(Deployment(config))
    except json.JSONDecodeError as error:
        parser.error(f"部署配置 JSON 格式错误，第 {error.lineno} 行第 {error.colno} 列。")
    except OSError:
        parser.error(f"无法读取部署配置或访问相关路径，请检查文件和权限。配置文件为 {config}")
    except ValueError as error:
        parser.error(f"部署配置无效。{error}")


if __name__ == "__main__":
    main()
