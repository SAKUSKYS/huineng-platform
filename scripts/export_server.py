"""Export a first-install ZIP containing only selected releases and server files."""
import argparse
from os.path import lexists
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(ROOT))

from project_release import record_lock, runtime_files, WEB_TYPES, files, read, resolve_release, validate_project_id, write
from supervision.config import configuration


COMMON = """
platform_stack.py project_release.py service_health.py site_link.py
scripts/deployment_tree.py scripts/upgrade_project.py scripts/backup_project.py scripts/history_mirror.py
history_reader.py scripts/history_read_service.py
deploy/linux/check.py deploy/linux/huineng@.service deploy/linux/huineng-heartbeat.service deploy/linux/README.md
supervision/__init__.py supervision/config.py
""".split()
SERVER = COMMON + """
supervision/history.py supervision/monitor.py supervision/server.py
api_catalog.py provider/__init__.py provider/architecture.py provider/server.py provider/topology.py provider/notification_templates.py
""".split()
PROVIDER_SITE = """
notification-templates.js notification-templates.css mobile.js mobile.css
api-console.js api-console.css app.js desk.js desk.css architecture-flow.css architecture-flow.js architecture.css architecture.js
authorization-bridge.html authorization-bridge.js authorization-page.css authorization-page.js authorization-state.js
customer-page-catalog.json customer-provisioning.css customer-provisioning.js customer.css customer.html customer.js
fixtures.js gateway-points.js gateway-points.css help.html help.js index.html inventory-bridge.html inventory-bridge.js inventory-defaults.js
inventory-page.css inventory-page.js inventory-state.js platform-config-bridge.html platform-config-bridge.js platform-config-state.js
reference-articles.js reference-library.js reference.css select-enhancer.css select-enhancer.js service-sla.js
service-workorders.css service-workorders.js site-controls.css site-controls.js state.js status.css status.html status.js
style.css ticket-sla.js tickets.css tickets.html tickets.js topology.css topology.js yq-catalog.json
""".split()
FIELD_GATEWAY = "gateway/__init__.py gateway/client.py gateway/energy.py gateway/model.py gateway/catalog.py gateway/protocol.py gateway/local_controls.py gateway/point_table.py gateway/publisher.py gateway/server.py gateway/outbox.py gateway/transport.py gateway/field.py gateway/field.html".split()
FIELD_GATEWAY += ["gateway/operation_log.py", "gateway/operation_printer.py"]
FIELD_GATEWAY += ["gateway/watch_payload.py", "gateway/watch_upload.py", "gateway/watch_camera.py",
                  "gateway/watch_inference.py", "gateway/vision-requirements.txt"]
GATEWAY = [*FIELD_GATEWAY, "gateway/watch_source.py"]
GATEWAY += [f"gateway/patrol/{camera}.json" for camera in
            "aisle low supply pump drive cooler inverter solar storage rack bay".split()]
CONTROL = "customer_accounts.py control/__init__.py control/server.py control/store.py control/site/index.html control/site/style.css control/site/app.js".split()
HSL_FILES = ("LICENSE", "LICENSES/HSL-NC-1.0.md", "LICENSES/HSL-Commercial-1.0.md")
NOTICE = "THIRD_PARTY_NOTICES.md"
CUSTOMER_NOTICES = (
    "public/noto-sans-sc-license.html",
    "src/symbols/powsybl/LICENSE-MPL-2.0.txt",
    "src/symbols/qelectrotech/NOTICE.md",
    "src/symbols/qelectrotech/ELEMENTS.LICENSE",
)
SYMBOL_SOURCES = (
    "src/symbols/artwork.ts",
    "src/symbols/qelectrotech/vt.svg",
    "src/symbols/powsybl/2-windings-transformer-winding1.svg",
    "src/symbols/powsybl/2-windings-transformer-winding2.svg",
    "src/symbols/powsybl/arrow-down.svg",
    "src/symbols/powsybl/breaker-closed.svg",
    "src/symbols/powsybl/breaker-open.svg",
    "src/symbols/powsybl/ground.svg",
    "src/symbols/powsybl/load-break-switch-closed.svg",
    "src/symbols/powsybl/load-break-switch-open.svg",
)


def license_files(root, roles):
    # Pre-HSL snapshots may have only the original third-party notices.
    licensed = any(lexists(root / name) for name in ("LICENSE", "LICENSES", "许可文件"))
    if licensed:
        yield from HSL_FILES
        yield NOTICE
        components = ["ops"]  # Even standalone installs include supervision/config.py.
        if "customer" in roles:
            components.append("models")
            yield from SYMBOL_SOURCES
        if "gateway" in roles or "customer" in roles:
            # Frozen customer runtimes also ship gateway/client.py and its dependencies.
            components.append("edge")
        for component in components:
            base = Path("许可文件") / f"huineng-{component}"
            for name in HSL_FILES:
                yield base / name
            if component != "edge":
                yield base / NOTICE
    if "customer" in roles:
        for name in CUSTOMER_NOTICES:
            if licensed or lexists(root / name):
                yield name


def source(root, relative):
    path = root / relative
    if (not path.is_relative_to(root) or path.resolve(strict=True) != path or not path.is_file()
            or path.stat().st_nlink != 1):
        raise ValueError(f"仅可导出项目内的普通文件 {relative}")
    return path


def checked_config(root, config):
    path = root / config
    if path.parent != root / "deploy" or path.suffix != ".json":
        raise ValueError("配置清单必须位于项目 deploy 目录下")
    spec = read(source(root, path))
    configuration(config=spec)
    if spec.keys() - {"deploymentMode", "services", "monitorPort", "monitorDb", "intervalSeconds", "timeoutSeconds"}:
        raise ValueError("清单中存在未允许导出的字段")
    db_paths = [spec["monitorDb"]] if "monitorDb" in spec else []
    for entry in spec["services"]:
        if entry.keys() - {"role", "id", "name", "host", "port", "tenantId", "tenantName",
                           "projectId", "customerId", "mode", "db", "enterpriseAccess", "fieldChannels"}:
            raise ValueError("服务中存在未允许导出的字段")
        if entry["role"] == "customer":
            validate_project_id(entry.get("projectId"))
        if "db" in entry:
            db_paths.append(entry["db"])
    for path in db_paths:
        if (not isinstance(path, str) or not path.startswith("data/") or ".." in path.split("/")
                or "\\" in path or ":" in path):
            raise ValueError("数据库必须使用 data/ 下可迁移的相对路径")
    return spec


def stage_server(root, stage, spec):
    def copy(relative):
        target = stage / relative
        target.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(source(root, relative), target)

    roles = {entry["role"] for entry in spec["services"]}
    for path in license_files(root, roles):
        copy(path)
    for path in (SERVER if "provider" in roles else COMMON):
        copy(path)
    if "provider" in roles:
        for name in PROVIDER_SITE:
            copy("provider/site/" + name)
    if "gateway" in roles:
        for path in GATEWAY:
            copy(path)
    elif any("fieldChannels" in entry for entry in spec["services"]):
        for path in [*FIELD_GATEWAY, "scripts/export_server.py", "scripts/field_pair.py"]:
            copy(path)
    if "control" in roles:
        for path in CONTROL:
            copy(path)
    if "website" in roles:
        from website.server import ASSETS
        for path in ("website/__init__.py", "website/server.py", "website/inquiries.py", "website/inbox.py", *("website/site/" + name for name in ASSETS)):
            copy(path)
    write(stage / "deploy/local.json", spec)
    for entry in spec["services"]:
        if entry["role"] != "customer":
            continue
        project = entry["projectId"]
        pointer = Path("projects") / project / "active.json"
        source(root, pointer)
        release = resolve_release(project, root=root)
        base = release.runtime.parent.relative_to(root)
        copy(base / "release.json")
        for name in runtime_files(release.runtime):
            copy(base / "runtime" / name)
        for item, rel in files(release.web):
            if (item.suffix.lower() not in WEB_TYPES or item.name.lower().endswith(".local.json")
                    or any(p.startswith(".") for p in rel.parts)):
                raise ValueError(f"不允许导出的前端资源 {rel}")
            copy(base / "web" / rel)
        (stage / pointer.parent).mkdir(parents=True, exist_ok=True)
        record_lock(stage / pointer.parent, release.manifest)
        write(stage / pointer, {k: release.manifest[k] for k in ("projectId", "release", "schemaVersion", "digest")})
    # Recheck the exact copies in isolation, with no workspace dependencies or existing databases.
    result = subprocess.run([sys.executable, "-E", "-s", "-B", "-X", "utf8", "platform_stack.py", "check"],
                            cwd=stage, capture_output=True, encoding="utf-8")
    if result.returncode:
        raise ValueError(result.stderr.strip() or "导出的服务清单校验失败")


def export_server(destination, config="deploy/local.json", *, root=ROOT):
    root = Path(root).resolve()
    destination = Path(destination).absolute()
    if destination.suffix.lower() != ".zip" or destination.exists() or destination.is_symlink():
        raise ValueError("请指定尚不存在的 .zip 文件")
    spec = checked_config(root, config)
    with TemporaryDirectory() as folder:
        stage = Path(folder)
        stage_server(root, stage, spec)
        with destination.open("xb") as output:
            try:
                with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
                    for item, rel in files(stage):
                        archive.write(item, rel.as_posix())
            except BaseException:
                output.close()
                destination.unlink(missing_ok=True)
                raise
    return destination


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="仅导出初次部署所需服务器程序与所选客户发布包，业务数据需单独迁移。")
    parser.add_argument("destination", type=Path, help="新的 ZIP 文件路径")
    parser.add_argument("--config", default="deploy/local.json", help="项目 deploy 目录下的清单")
    args = parser.parse_args()
    try:
        print(export_server(args.destination, args.config))
    except (ValueError, OSError) as error:
        parser.error(str(error))
