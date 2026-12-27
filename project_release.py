"""Build immutable customer releases and select a version without changing another project."""

import argparse
from html import escape
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import sqlite3
import time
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
CONTROL_RUNTIME_FILES = RULE_RUNTIME_FILES + ("station_control.py", "station_models.py",
                                               "gateway/local_controls.py", "gateway/point_table.py")
MULTI_RUNTIME_FILES = CONTROL_RUNTIME_FILES + ("gateway/catalog.py", "multi_gateway.py")
SECURITY_RUNTIME_FILES = MULTI_RUNTIME_FILES + ("operation_security.py",)
RECORD_RUNTIME_FILES = SECURITY_RUNTIME_FILES + ("field_records.py",)
MOBILE_RUNTIME_FILES = RECORD_RUNTIME_FILES + ("mobile_access.py",)
HISTORY_RUNTIME_FILES = MOBILE_RUNTIME_FILES + ("history_statistics.py",)
WATCH_RUNTIME_FILES = HISTORY_RUNTIME_FILES + ("station_watch.py", "gateway/watch_payload.py")
METER_RUNTIME_FILES = WATCH_RUNTIME_FILES + ("metering.py",)
ANALYSIS_RUNTIME_FILES = METER_RUNTIME_FILES + ("analysis_records.py",)
READER_RUNTIME_FILES = ANALYSIS_RUNTIME_FILES + ("history_reader.py",)
CAPTURE_RUNTIME_FILES = READER_RUNTIME_FILES + ("alarm_capture.py",)
CALC_RUNTIME_FILES = CAPTURE_RUNTIME_FILES + ("calculated_points.py",)
FEEDER_RUNTIME_FILES = CALC_RUNTIME_FILES + ("feeder_review.py",)
DIAGNOSTIC_RUNTIME_FILES = FEEDER_RUNTIME_FILES + ("circuit_diagnostics.py",)
COST_RUNTIME_FILES = DIAGNOSTIC_RUNTIME_FILES + ("workorder_costs.py",)
RUNTIME_FILES = COST_RUNTIME_FILES + ("device_care.py",)


def require_distribution_bindings(runtime):
    """Old frozen station bundles only know converter bindings."""
    receiver = runtime / "multi_gateway.py"
    catalog = runtime / "gateway/catalog.py"
    if (not receiver.is_file() or b"supports_distribution_bindings = True" not in receiver.read_bytes()
            or not catalog.is_file() or b"distribution-meter" not in catalog.read_bytes()):
        raise ValueError("当前基线未支持配电设备分通道采集，请先选用新版配电站。")


def runtime_files(root):
    # Old frozen releases have no independent field receiver. Do not add
    # requirements to their manifests or include commissioning credentials.
    server = root / "server.py"
    imports = server.read_bytes() if server.is_file() else b""
    if root == ROOT or (root / "device_care.py").is_file() or b"import device_care" in imports:
        return RUNTIME_FILES
    if (root / "workorder_costs.py").is_file() or b"import workorder_costs" in imports:
        return COST_RUNTIME_FILES
    if (root / "circuit_diagnostics.py").is_file() or b"import circuit_diagnostics" in imports:
        return DIAGNOSTIC_RUNTIME_FILES
    if (root / "feeder_review.py").is_file() or b"import feeder_review" in imports:
        return FEEDER_RUNTIME_FILES
    if (root / "calculated_points.py").is_file() or b"import calculated_points" in imports:
        return CALC_RUNTIME_FILES
    if (root / "alarm_capture.py").is_file() or b"import alarm_capture" in imports:
        return CAPTURE_RUNTIME_FILES
    if (root / "history_reader.py").is_file() or b"import history_reader" in imports:
        return READER_RUNTIME_FILES
    if (root / "analysis_records.py").is_file() or b"import analysis_records" in imports:
        return ANALYSIS_RUNTIME_FILES
    if (root / "metering.py").is_file() or b"import metering" in imports:
        return METER_RUNTIME_FILES
    if (root / "station_watch.py").is_file() or b"import station_watch" in imports:
        return WATCH_RUNTIME_FILES
    if (root / "history_statistics.py").is_file() or b"history_statistics" in imports:
        return HISTORY_RUNTIME_FILES
    if (root / "mobile_access.py").is_file() or b"import mobile_access" in imports:
        return MOBILE_RUNTIME_FILES
    if (root / "field_records.py").is_file() or b"import field_records" in imports:
        return RECORD_RUNTIME_FILES
    if (root / "operation_security.py").is_file() or b"from operation_security import" in imports:
        return SECURITY_RUNTIME_FILES
    if ((root / "gateway/catalog.py").is_file() or (root / "multi_gateway.py").is_file()
            or b"from multi_gateway import" in imports or b"from gateway.catalog import" in imports):
        return MULTI_RUNTIME_FILES
    if ((root / "station_control.py").is_file() or (root / "station_models.py").is_file()
            or b"from station_control import" in imports):
        return CONTROL_RUNTIME_FILES
    if ((root / "station_rules.py").is_file() or (root / "station_dispatch.py").is_file()
            or b"from station_rules import" in imports):
        return RULE_RUNTIME_FILES
    if (root / "gateway/binding.py").is_file():
        return FIELD_RUNTIME_FILES
    # Immutable packages predating project monitoring must still verify and export.
    if (root / "project_runtime.py").exists() or (root / "project_probes.py").exists():
        return PROBE_RUNTIME_FILES
    if b"from project_runtime import" in imports:
        return PROBE_RUNTIME_FILES
    return BASE_RUNTIME_FILES


WEB_TYPES = {".html", ".css", ".js", ".mjs", ".json", ".wasm", ".svg", ".png", ".webp",
             ".avif", ".jpg", ".jpeg", ".ico", ".ttf", ".woff", ".woff2", ".glb", ".gltf",
             ".bin", ".gif", ".mp3", ".wav", ".mp4"}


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


def write(path, value, *, newline=None):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline=newline)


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


FACILITY_TEMPLATES = {"central-cooling":"cooling", "ev-charging":"charging", "compressed-air":"air",
                      "water-supply":"water", "data-center":"data"}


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


def release_lock(info):
    """Only public, content-bound metadata belongs in the portable lock."""
    keys = ("projectId", "release", "digest", "schemaVersion", "managementApi", "frontendVersion",
            "backendVersion", "sourceProject", "sourceRelease", "sourceDigest")
    return {key: info[key] for key in keys if key in info}


def lock_path(project, release):
    return inside(project, f"locks/{version(release)}.json")


def check_lock(project, info, *, required=False):
    path = lock_path(project, info["release"])
    if not path.exists() and not required:
        return
    if not path.is_file() or read(path) != release_lock(info):
        raise ValueError(f"{info['projectId']} {info['release']} 版本锁缺失或内容不符，请核对原包或使用新版本号")


def record_lock(project, info):
    """Publish a complete lock exactly once, even with concurrent builders."""
    path = lock_path(project, info["release"])
    if not path.exists():
        path.parent.mkdir(exist_ok=True, parents=True)
        temp = path.with_name(f".lock-{uuid4().hex}.tmp")
        try:
            write(temp, release_lock(info), newline="\n")
            path.hardlink_to(temp)
        except FileExistsError:
            pass
        finally:
            temp.unlink(missing_ok=True)
    check_lock(project, info, required=True)


def _verify_package(folder, project_id, release):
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


def verify(folder, project_id, release):
    package = _verify_package(folder, project_id, release)
    if folder.parent.name == project_id and folder.parent.parent.name == "releases":
        project, _ = folders(folder.resolve().parents[2], project_id)
        check_lock(project, package.manifest, required="lockVersion" in package.manifest)
    elif "lockVersion" in package.manifest:
        raise ValueError("请将发布包和项目版本锁一同放入目标工作区后校验")
    return package


def build_release(project_id, release, root=ROOT):
    project, base = folders(root, project_id)
    dest = inside(base, version(release))
    if dest.exists():
        raise ValueError(f"{project_id} {release} 已存在，请使用新版本号")
    spec = read(project / "project.json")
    info = metadata(spec, project_id, release)
    info["lockVersion"] = 1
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
        if "sourceDigest" in spec and spec["sourceDigest"] != frozen.manifest["digest"]:
            raise ValueError("来源版本与指定的基线摘要不一致")
        if any(info[key] != frozen.manifest[key] for key in
               ("schemaVersion", "frontendVersion", "backendVersion", "managementApi")):
            raise ValueError("项目技术版本与指定基线不一致")
        if not check_modules(frozen.manifest):
            raise ValueError("基线没有模块清单")
        check_modules(spec | {"availableModules": frozen.manifest["modules"]})
        info["sourceDigest"] = frozen.manifest["digest"]
        runtime, source = frozen.runtime, frozen.web
    else:
        if "sourceDigest" in spec:
            if not isinstance(spec["sourceDigest"], str) or not re.fullmatch("[a-f0-9]{64}", spec["sourceDigest"]):
                raise ValueError("来源基线摘要无效")
            validate_project_id(spec.get("sourceProject"))
            version(spec.get("sourceRelease"))
            info["sourceDigest"] = spec["sourceDigest"]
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
        from gateway.catalog import validate_inventory
        inv = spec["inventory"]
        if not modules:
            raise ValueError("请指定监测站点、设备和测点范围")
        validate_inventory(inv, spec.get("profile"))
        if spec.get("profile") == "distribution" and "bindings" in inv:
            require_distribution_bindings(runtime)
        if not (runtime / "gateway/catalog.py").is_file():
            from gateway.model import DEVICE_NAMES
            if "bindings" in inv or not set(inv["devices"]) <= DEVICE_NAMES.keys():
                raise ValueError("指定的旧后端不支持扩展设备或多网关绑定，请选择新版基线")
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
            facility = FACILITY_TEMPLATES.get(spec.get("templateId"))
            if facility and {"overview","history","devices"} <= set(modules["modules"]):
                payload["facility"] = facility
            if project_id != "enterprise-demo":
                name = info.get("inventory", {}).get("name", spec.get("name", project_id))
                if not isinstance(name, str) or not name.isprintable() or not 0 < len(name.strip()) <= 80:
                    raise ValueError("项目显示名称无效")
                payload["name"] = name
            write(config, payload, newline="\n")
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
                    updated = re.sub(r'(<meta name="description" content=")[^"]*(")',
                                     lambda m: f"{m[1]}{label} · {product}{m[2]}", updated, count=1)
                entry.write_text(updated, encoding="utf-8", newline="\n")
            elif project_id == "enterprise-demo" or "profile" in payload or spec.get("inheritRelease"):
                raise ValueError("共享前端的入口缺少模块清单")
        info["digest"] = checksum(stage, info)
        write(stage / "release.json", info)
        _verify_package(stage, project_id, release)
        if project != ROOT / "projects" / project_id:
            check_lock(ROOT / "projects" / project_id, info)
        active = inside(project, "active.json")
        if active.exists():
            pointer = read(active)
            if pointer.get("release") == release and pointer.get("digest") != info["digest"]:
                raise ValueError("该版本已由当前发布指针锁定，请恢复原包或使用新版本号")
        record_lock(project, info)
        stage.rename(dest)
    return Release(dest / "runtime", dest / "web", info)


def resolve_release(project_id, root=ROOT):
    project, base = folders(root, project_id)
    pointer = read(inside(project, "active.json"))
    if pointer.get("projectId") != project_id:
        raise ValueError("发布指针不属于该项目")
    release = version(pointer.get("release"))
    result = verify(inside(base, release), project_id, release)
    if (("digest" in pointer or "lockVersion" in result.manifest)
            and pointer.get("digest") != result.manifest["digest"]):
        raise ValueError("所选发布包与锁定摘要不符")
    if "schemaVersion" in pointer and pointer["schemaVersion"] != result.manifest["schemaVersion"]:
        raise ValueError("所选发布包与指针的数据库格式不符")
    return result


def preflight_release(project_id, release, root=ROOT, *, config=None, rollback=False):
    """Read-only. A supplied deployment must bind exactly this project."""
    project, base = folders(root, project_id)
    package = verify(inside(base, version(release)), project_id, release)
    active = inside(project, "active.json")
    if active.exists():
        previous = read(active)
        current = lock_path(project, previous.get("release"))
        if rollback and current.is_file():
            # A broken *current* package must not prevent recovery. Trust its
            # schema only when the original pointer agrees with the stored lock.
            pin = read(current)
            if previous.get("projectId") != project_id or any(
                    key not in pin or previous.get(key) != pin[key]
                    for key in ("projectId", "release", "schemaVersion", "digest")):
                raise ValueError("当前发布指针与版本锁不一致，无法确认回滚所需的数据库格式")
        else:
            previous = resolve_release(project_id, root).manifest
        if previous["schemaVersion"] != package.manifest["schemaVersion"]:
            raise ValueError("数据库格式不同，需要单独的迁移与恢复方案")
        if rollback and tuple(map(int, release.split("."))) >= tuple(map(int, previous["release"].split("."))):
            raise ValueError("回滚时请指定低于当前版本的已验证旧版")
    elif rollback:
        raise ValueError("当前没有已选版本，无法回滚")
    if config is not None:
        import platform_stack
        if Path(root).resolve() != platform_stack.ROOT:
            raise ValueError("请在目标部署根目录执行带部署清单的预检")
        platform_stack.Deployment(Path(root) / config).preflight_release(package)
    return package


ASSET_GRACE_SECONDS = 12 * 3600


def previous_web_assets(package, root=ROOT):
    """Only a verified, previously active bundle can serve open tabs after an upgrade."""
    info = package.manifest
    try:
        project, base = folders(root, info["projectId"])
        pointer = read(inside(project, "active.json"))
        if any(pointer.get(k) != info[k] for k in ("projectId", "release", "digest")):
            return None
        old = pointer.get("previousAssets")
        if not isinstance(old, dict):
            return None
        expires = old.get("expires")
        if type(expires) is not int or not 0 < expires - time.time() <= ASSET_GRACE_SECONDS:
            return None
        release = version(old["release"])
        if tuple(map(int, release.split("."))) >= tuple(map(int, info["release"].split("."))):
            return None
        previous = verify(inside(base, release), info["projectId"], release)
        if (previous.manifest["digest"] != old["digest"] or not previous.manifest.get("lockVersion")
                or previous.manifest["schemaVersion"] != info["schemaVersion"]
                or previous.manifest.get("mode", "demo") != info.get("mode", "demo")):
            return None
        return previous.web.resolve(), expires
    except (OSError, ValueError, KeyError, TypeError, RuntimeError):
        # A pruned or damaged old release must never block a verified current release.
        return None


def activate_release(project_id, release, root=ROOT, *, config=None, rollback=False):
    project, _ = folders(root, project_id)
    package = preflight_release(project_id, release, root, config=config, rollback=rollback)
    active = project / "active.json"
    temp = project / f".active-{uuid4().hex}.tmp"
    try:
        pointer = {k: package.manifest[k] for k in ("projectId", "release", "schemaVersion", "digest")}
        if not rollback and active.exists():
            previous = read(active)
            old = version(previous["release"])
            if old == release and isinstance(previous.get("previousAssets"), dict):
                # A repeat activation is idempotent and cannot extend the grace period.
                pointer["previousAssets"] = previous["previousAssets"]
            elif previous.get("digest") and tuple(map(int, old.split("."))) < tuple(map(int, release.split("."))):
                pointer["previousAssets"] = dict(release=old, digest=previous["digest"],
                                                 expires=int(time.time()) + ASSET_GRACE_SECONDS)
        write(temp, pointer)
        temp.replace(active)
    finally:
        temp.unlink(missing_ok=True)
    return package


def main():
    parser = argparse.ArgumentParser(description="汇能智能 · 独立站点发布包")
    parser.add_argument("action", choices=["build", "preflight", "activate", "rollback", "verify", "lock"])
    parser.add_argument("project")
    parser.add_argument("version", nargs="?")
    parser.add_argument("--config", type=Path, help="切换或预检前只读核验目标实例的部署资源和数据库")
    args = parser.parse_args()
    try:
        if args.config and args.action not in ("preflight", "activate", "rollback"):
            parser.error("--config 仅适用于 preflight、activate 和 rollback")
        if args.action in ("verify", "lock"):
            if args.version:
                parser.error("此操作只针对当前已选版本，无须传版本号")
            item = resolve_release(args.project)
            if args.action == "lock":
                record_lock(folders(ROOT, args.project)[0], item.manifest)
        else:
            if not args.version:
                parser.error("请指定独立项目的三段版本号")
            if args.action == "build":
                item = build_release(args.project, args.version)
            elif args.action == "preflight":
                item = preflight_release(args.project, args.version, config=args.config)
            else:
                item = activate_release(args.project, args.version, config=args.config, rollback=args.action == "rollback")
        print(f"{args.project}  {item.manifest['release']}  {item.manifest['digest']}")
        if args.action in ("activate", "rollback"):
            print("已更新此项目的启动版本，正在运行的实例需单独重启才会切换。")
    except (OSError, ValueError, sqlite3.Error) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
