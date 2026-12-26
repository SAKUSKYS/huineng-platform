"""Build immutable customer releases and select a version without changing another project."""

import argparse
from html import escape
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from uuid import uuid4

ROOT = Path(__file__).resolve().parent

# Explicit customer-side dependencies only. Never copy a live database, workstation,
# .runtime channels, provider service or gateway publisher into a release.
BASE_RUNTIME_FILES = (
    "server.py", "service_health.py", "seed.json", "amap_service.py", "assets.py",
    "customer_accounts.py", "customer_identity.py", "gateway_receiver.py", "inspections.py",
    "monitoring.py", "notification_preferences.py", "operations.py", "qweather.py",
    "received_samples.py", "spare_parts.py", "gateway/__init__.py", "gateway/client.py",
    "gateway/energy.py", "gateway/model.py", "gateway/protocol.py",
)
PROBE_RUNTIME_FILES = BASE_RUNTIME_FILES + ("project_probes.py", "project_runtime.py", "api_catalog.py")
FIELD_RUNTIME_FILES = PROBE_RUNTIME_FILES + ("gateway/binding.py",)
RULE_RUNTIME_FILES = FIELD_RUNTIME_FILES + ("station_rules.py", "station_dispatch.py")
RUNTIME_FILES = RULE_RUNTIME_FILES + ("station_control.py", "station_models.py",
                                       "gateway/local_controls.py", "gateway/point_table.py")


def runtime_files(root):
    # Old frozen releases have no independent field receiver. Do not add
    # requirements to their manifests or include commissioning credentials.
    if (root == ROOT or (root / "station_control.py").is_file() or (root / "station_models.py").is_file()
            or ((root / "server.py").is_file() and b"from station_control import" in (root / "server.py").read_bytes())):
        return RUNTIME_FILES
    if ((root / "station_rules.py").is_file() or (root / "station_dispatch.py").is_file()
            or ((root / "server.py").is_file() and b"from station_rules import" in (root / "server.py").read_bytes())):
        return RULE_RUNTIME_FILES
    if (root / "gateway/binding.py").is_file():
        return FIELD_RUNTIME_FILES
    # Immutable packages predating project monitoring must still verify and export.
    if (root / "project_runtime.py").exists() or (root / "project_probes.py").exists():
        return PROBE_RUNTIME_FILES
    server = root / "server.py"
    if server.is_file() and b"from project_runtime import" in server.read_bytes():
        return PROBE_RUNTIME_FILES
    return BASE_RUNTIME_FILES


WEB_TYPES = {".html", ".css", ".js", ".mjs", ".json", ".wasm", ".svg", ".png", ".webp",
             ".avif", ".jpg", ".jpeg", ".ico", ".ttf", ".woff", ".woff2", ".glb", ".gltf",
             ".bin", ".gif", ".mp3", ".wav"}


@dataclass(frozen=True)
class Release:
    runtime: Path
    web: Path
    manifest: dict


def validate_project_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", value):
        raise ValueError("项目编号应为小写字母开头的字母、数字或短横线，最多 48 位")
    return value


def version(value):
    if not isinstance(value, str) or len(value) > 32 or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value):
        raise ValueError("版本应采用三段数字，例如 1.0.0")
    return value


def read(path):
    obj = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(obj, dict):
        raise ValueError(f"{path.name} 应为 JSON 对象")
    return obj


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def inside(root, relative):
    path = root / relative
    if not path.resolve().is_relative_to(root.resolve()) or path.is_symlink():
        raise ValueError(f"路径超出项目范围 {relative}")
    return path


def folders(root, project_id):
    root = Path(root).resolve()
    validate_project_id(project_id)
    return inside(root, f"projects/{project_id}"), inside(root, f"releases/{project_id}")


def metadata(spec, project_id, release):
    if spec.get("projectId") != project_id:
        raise ValueError("项目编号与目录不匹配")
    if spec.get("managementApi") != "v1" or not re.fullmatch(r"[1-9][0-9]{0,7}", str(spec.get("schemaVersion", ""))):
        raise ValueError("管理接口或数据库格式版本无效")
    return dict(projectId=project_id, release=version(release), managementApi="v1",
                schemaVersion=str(spec["schemaVersion"]), frontendVersion=version(spec.get("frontendVersion")),
                backendVersion=version(spec.get("backendVersion")))


def check_modules(spec):
    if "modules" not in spec and "home" not in spec:
        return None
    modules = spec.get("modules")
    if not isinstance(modules, list) or not modules or spec.get("home") not in modules:
        raise ValueError("项目首页必须在已启用模块中")
    for name in modules:
        validate_project_id(name)
    if len(modules) != len(set(modules)):
        raise ValueError("模块编号不得重复")
    allowed = spec.get("availableModules")
    if allowed is not None and (not isinstance(allowed, list) or not all(item in allowed for item in modules)):
        raise ValueError("项目启用了当前前端不支持的模块")
    config = {"modules": modules, "home": spec["home"]}
    if "profile" in spec:
        if spec["profile"] not in ("distribution", "solar", "storage"):
            raise ValueError("未知的项目场景")
        config["profile"] = spec["profile"]
    return config


def files(directory):
    # A ZIP built on Windows must hash identically after extraction on Linux.
    for item in sorted(directory.rglob("*"), key=lambda p: p.relative_to(directory).as_posix()):
        if item.is_symlink() or getattr(item, "is_junction", lambda: False)():
            raise ValueError(f"发布包不接受链接 {item.name}")
        if item.is_file():
            rel = item.relative_to(directory)
            if rel.name.endswith(".pyc") and "__pycache__" in rel.parts:
                raise ValueError("发布包内不能包含 Python 字节码缓存")
            yield item, rel


def checksum(folder, info):
    # Bind metadata to the complete file list and contents, including new files.
    digest = sha256(json.dumps(info, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode())
    for item, rel in files(folder):
        if rel.as_posix() != "release.json":
            digest.update(b"\0" + rel.as_posix().encode() + b"\0" + sha256(item.read_bytes()).digest())
    return digest.hexdigest()


def verify(folder, project_id, release):
    info = read(folder / "release.json")
    expected = metadata(info, project_id, release)
    if any(info.get(k) != v for k, v in expected.items()):
        raise ValueError("发布项目或版本不匹配")
    digest = info.pop("digest", None)
    if not (folder / "web/index.html").is_file() or any(not (folder / "runtime" / f).is_file() for f in runtime_files(folder / "runtime")):
        raise ValueError("发布包缺少入口")
    if digest != checksum(folder, info):
        raise ValueError(f"{project_id} {release} 文件完整性校验失败")
    return Release(folder / "runtime", folder / "web", dict(info, digest=digest))


def build_release(project_id, release, root=ROOT):
    project, base = folders(root, project_id)
    dest = inside(base, version(release))
    if dest.exists():
        raise ValueError(f"{project_id} {release} 已存在，请使用新版本号")
    spec = read(project / "project.json")
    info = metadata(spec, project_id, release)
    if spec.get("mode", "demo") not in ("demo", "customer"):
        raise ValueError("未知的项目模式")
    if spec.get("mode") == "customer" and spec.get("setupStatus") != "ready":
        raise ValueError("客户项目待配置，尚未确认账号、采集接口和站点映射")
    modules = check_modules(spec)
    runtime = ROOT
    if spec.get("inheritRelease"):
        # Both halves come from ONE verified version, never a mutable build or a running customer's files.
        if any(key in spec for key in ("runtimeSource", "webSource")) or not modules:
            raise ValueError("继承基线时请统一使用来源版本的前后端")
        parent = validate_project_id(spec.get("sourceProject"))
        parent_version = version(spec.get("sourceRelease"))
        if parent == project_id:
            raise ValueError("基线不能是项目自身")
        _, releases = folders(root, parent)
        frozen = verify(inside(releases, parent_version), parent, parent_version)
        if any(info[key] != frozen.manifest[key] for key in
               ("schemaVersion", "frontendVersion", "backendVersion", "managementApi")):
            raise ValueError("项目技术版本与指定基线不一致")
        if not check_modules(frozen.manifest):
            raise ValueError("基线没有模块清单")
        check_modules(spec | {"availableModules": frozen.manifest["modules"]})
        info["sourceDigest"] = frozen.manifest["digest"]
        runtime, source = frozen.runtime, frozen.web
    else:
        source = inside(Path(root).resolve(), spec.get("webSource", f"projects/{project_id}/web"))
        if not source.resolve().is_relative_to(project.resolve()) or source.resolve() == project.resolve():
            raise ValueError("前端产物须放在对应项目的独立子目录内")
    if "subprojects" in spec:
        children = spec["subprojects"]
        if not modules or "project-hub" not in modules["modules"] or not isinstance(children, list) or len(children) > 24:
            raise ValueError("企业项目清单无效")
        for child in children:
            if (not isinstance(child, dict) or set(child) != {"instance", "project", "profile"}
                    or child["profile"] not in ("distribution", "solar", "storage")
                    or validate_project_id(child["project"]) == project_id):
                raise ValueError("子项目引用无效")
            validate_project_id(child["instance"])
        if len({item["instance"] for item in children}) != len(children):
            raise ValueError("子项目不可重复绑定")
        info["subprojects"] = children
    if "runtimeSource" in spec:
        runtime = inside(Path(root).resolve(), spec["runtimeSource"])
        if runtime.resolve() != (project / "runtime").resolve() or not runtime.resolve().is_relative_to(project.resolve()):
            raise ValueError("客户后端必须位于本项目 runtime 目录")
    for key in ("templateId", "sourceProject", "sourceRelease", "mode"):
        if key in spec:
            info[key] = spec[key]
    if not (source / "index.html").is_file() or base.resolve().is_relative_to(source.resolve()):
        raise ValueError(f"缺少独立前端构建目录 {source}")
    if spec.get("profile") and ("inventory" not in spec or not modules):
        raise ValueError("专业站项目必须指定设备范围和模块清单")
    if "inventory" in spec:
        from gateway.model import DEVICE_NAMES, LEGACY_DEVICE_NAMES, POINT_IDS
        allowed_devices = LEGACY_DEVICE_NAMES if spec.get("profile") == "distribution" else DEVICE_NAMES
        inv = spec["inventory"]
        if not modules or not isinstance(inv, dict) or set(inv) != {"siteId", "name", "devices", "excludePoints"}:
            raise ValueError("请指定监测站点、设备和测点范围")
        for key in ("siteId", "name"):
            if not isinstance(inv[key], str) or not inv[key].isprintable() or not 0 < len(inv[key].strip()) <= 80:
                raise ValueError("站点标识或名称无效")
        for key, choices in (("devices", allowed_devices), ("excludePoints", POINT_IDS)):
            values = inv[key]
            if (not isinstance(values, list) or any(not isinstance(v, str) or v not in choices for v in values)
                    or len(set(values)) != len(values)):
                raise ValueError(f"项目范围 {key} 中有未知或重复项")
        device = {"solar": "pv1", "storage": "ess1"}.get(spec.get("profile"))
        if device and inv["devices"] != [device]:
            raise ValueError("专业站设备范围与所属业务不匹配")
        if not inv["devices"] or any(not any(p.startswith(code + ".") and p not in inv["excludePoints"]
                                              for p in POINT_IDS) for code in inv["devices"]):
            raise ValueError("每台设备至少需要一个已启用的测点")
        info["inventory"] = inv
    if modules:
        info.update(modules)
    base.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=base, prefix=".pack-") as temporary:
        stage = Path(temporary) / "package"
        for rel in runtime_files(runtime):
            target = stage / "runtime" / rel
            target.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(inside(runtime, rel), target)
        for item, rel in files(source):
            if item.suffix.lower() not in WEB_TYPES or any(part.startswith(".") for part in rel.parts):
                raise ValueError(f"不支持的前端文件 {rel}")
            target = stage / "web" / rel
            target.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(item, target)
        if modules:
            config = stage / "web/project-modules.json"
            if project_id == "enterprise-demo" and (not config.is_file() or read(config) != modules):
                raise ValueError("综合站需要先按最新的项目清单执行 npm.cmd run build:enterprise")
            payload = dict(modules)
            if project_id != "enterprise-demo":
                name = info.get("inventory", {}).get("name", spec.get("name", project_id))
                if not isinstance(name, str) or not name.isprintable() or not 0 < len(name.strip()) <= 80:
                    raise ValueError("项目显示名称无效")
                payload["name"] = name
            write(config, payload)
            entry = stage / "web/index.html"
            html = entry.read_text(encoding="utf-8")
            inline = json.dumps(payload, ensure_ascii=False).replace("<", "\\u003c")
            updated, count = re.subn(r'(<script id="project-modules" type="application/json">).*?(</script>)',
                                      lambda match: match[1] + inline + match[2], html, flags=re.DOTALL)
            if count:
                if "name" in payload:
                    label = escape(payload["name"], quote=True)
                    product = {"distribution": "配电房监测平台", "solar": "光伏运营平台",
                               "storage": "储能运营平台"}.get(payload.get("profile"), "综合能源监测平台")
                    updated = re.sub(r"<title>[^<]*</title>", lambda _: f"<title>{label} · {product}</title>", updated, count=1)
                    updated = updated.replace('content="汇能智能综合企业演示站 · 综合能源监测平台"',
                                              f'content="{label} · {product}"')
                entry.write_text(updated, encoding="utf-8")
            elif project_id == "enterprise-demo" or "profile" in payload or spec.get("inheritRelease"):
                raise ValueError("共享前端的入口缺少模块清单")
        info["digest"] = checksum(stage, info)
        write(stage / "release.json", info)
        verify(stage, project_id, release)
        stage.rename(dest)
    return Release(dest / "runtime", dest / "web", info)


def resolve_release(project_id, root=ROOT):
    project, base = folders(root, project_id)
    pointer = read(project / "active.json")
    if pointer.get("projectId") != project_id:
        raise ValueError("发布指针不属于该项目")
    release = version(pointer.get("release"))
    result = verify(inside(base, release), project_id, release)
    if "digest" in pointer and pointer["digest"] != result.manifest["digest"]:
        raise ValueError("所选发布包与锁定摘要不符")
    return result


def activate_release(project_id, release, root=ROOT):
    project, base = folders(root, project_id)
    package = verify(inside(base, version(release)), project_id, release)
    active = project / "active.json"
    if active.exists():
        previous = read(active)
        if previous.get("projectId") != project_id:
            raise ValueError("当前发布指针不属于该项目")
        if previous.get("schemaVersion", package.manifest["schemaVersion"]) != package.manifest["schemaVersion"]:
            raise ValueError("数据库格式不同，需要单独的迁移与恢复方案")
    temp = project / f".active-{uuid4().hex}.tmp"
    try:
        write(temp, {k: package.manifest[k] for k in ("projectId", "release", "schemaVersion", "digest")})
        temp.replace(active)
    finally:
        temp.unlink(missing_ok=True)
    return package


def main():
    parser = argparse.ArgumentParser(description="汇能智能 · 独立站点发布包")
    parser.add_argument("action", choices=["build", "activate", "verify"])
    parser.add_argument("project")
    parser.add_argument("version", nargs="?")
    args = parser.parse_args()
    try:
        if args.action == "verify":
            if args.version:
                parser.error("verify 校验当前已选版本，无须传版本号")
            item = resolve_release(args.project)
        else:
            if not args.version:
                parser.error("请指定独立项目的三段版本号")
            item = (build_release if args.action == "build" else activate_release)(args.project, args.version)
        print(f"{args.project}  {item.manifest['release']}  {item.manifest['digest']}")
        if args.action == "activate":
            print("已更新此项目的启动版本，正在运行的实例需单独重启才会切换。")
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
