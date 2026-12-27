"""Prepare customer project sources in an isolated batch, never activate services."""
import argparse
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from project_release import ROOT, read, write, validate_project_id
from scripts.site_template import create_site

FIELDS = {"template", "project", "name", "tenant", "port", "gatewayPort"}


def prepare(entries, destination=None, *, root=ROOT):
    if not isinstance(entries, list) or not 1 <= len(entries) <= 32:
        raise ValueError("每批须为 1 至 32 个项目的数组")
    output = None if destination is None else Path(destination).absolute()
    if output is not None and (not output.parent.is_dir() or output.is_symlink() or output.exists()):
        raise ValueError("请指定现有目录下尚未使用的输出目录")
    ids, ports, services, manifest = set(), set(), set(), []
    with TemporaryDirectory(dir=output.parent if output else None, prefix=".customer-batch-") as temp:
        stage = Path(temp) / "batch"
        stage.mkdir()
        for number, row in enumerate(entries, 1):
            if (not isinstance(row, dict) or not FIELDS <= row.keys()
                    or row.keys() - FIELDS - {"scenes", "bindings", "sourceDigest"}
                    or any(not isinstance(row[k], str) for k in ("project", "name", "tenant", "template"))
                    or any(type(row[k]) is not int for k in ("port", "gatewayPort"))
                    or ("scenes" in row and (not isinstance(row["scenes"], list)
                        or not all(isinstance(s, str) for s in row["scenes"])))):
                raise ValueError(f"第 {number} 项字段无效")
            key = validate_project_id(row["project"])
            if key in ids:
                raise ValueError(f"项目编号重复 {key}")
            ids.add(key)
            path = create_site(row["template"], key, row["name"], mode="customer", root=root,
                               tenant=row["tenant"], port=row["port"], gateway_port=row["gatewayPort"],
                               scenes=row.get("scenes"), bindings=row.get("bindings"), output_root=stage)
            project = read(path / "project.json")
            if project.get("setupStatus") != "pending":
                raise ValueError(f"{key} 未启用交付配置锁")
            if row.get("sourceDigest", project["sourceDigest"]) != project["sourceDigest"]:
                raise ValueError(f"{key} 来源版本摘要已变化")
            deployment = read(path / "deployment.example.json")
            for service in deployment["services"]:
                for item in [service, *service.get("fieldChannels", [])]:
                    ident = item.get("id")
                    if ident and ident in services:
                        raise ValueError(f"{key} 服务编号重复 {ident}")
                    if ident:
                        services.add(ident)
                    port = item.get("port")
                    if port is not None:
                        if port in ports:
                            raise ValueError(f"{key} 端口重复 {port}")
                        ports.add(port)
            manifest.append({k: project[k] for k in ("projectId", "templateId", "sourceProject",
                                                       "sourceRelease", "sourceDigest", "setupStatus", "modules")})
        if output:
            write(stage / "batch.json", {"projects":manifest})
            if output.is_symlink() or output.exists():
                raise ValueError("输出目录已存在")
            stage.rename(output)
    return manifest


def unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("清单包含同名字段")
    return obj


def main():
    parser = argparse.ArgumentParser(description="批量核验客户站清单，指定输出目录后生成待配置项目")
    parser.add_argument("plan", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        if args.plan.stat().st_size > 512 * 1024:
            raise ValueError("清单上限 512 KiB")
        entries = json.loads(args.plan.read_text("utf-8-sig"), object_pairs_hook=unique)
        for item in prepare(entries, args.output):
            print(item["projectId"], item["sourceProject"], item["sourceRelease"], item["sourceDigest"])
    except (ValueError, OSError, KeyError, TypeError, RecursionError) as exc:
        parser.error(str(exc))
    print("已生成待配置项目" if args.output else "清单核验通过，未写出项目")


if __name__ == "__main__":
    main()
