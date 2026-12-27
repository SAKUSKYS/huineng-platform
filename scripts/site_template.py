"""Create an unconnected project from a template's exact frozen software release."""
import argparse
import json
from pathlib import Path
import re
import shutil
import sys
from tempfile import TemporaryDirectory

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from project_release import (ROOT, RUNTIME_FILES, WEB_TYPES, FACILITY_TEMPLATES, check_modules, checksum, files, read,
                             require_distribution_bindings, validate_project_id, verify, version, write)
from service_health import validate_instance_id
from supervision.config import configuration, label


SPECIALIST_TEMPLATES = {"distribution": "power-room", "solar": "solar", "storage": "storage"}
SCENES = (*SPECIALIST_TEMPLATES, "microgrid")


def local_path(root, *parts):
    path = root.joinpath(*parts)
    if not path.is_relative_to(root) or path.resolve() != path or path.is_symlink():
        raise ValueError("模板、发布包和新项目必须在项目根目录内，不能使用链接")
    return path


def template_spec(root, template_id):
    path = local_path(root, "templates", validate_project_id(template_id) + ".json")
    if not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError(f"模板 {template_id} 不存在或不是独立文件")
    spec = read(path)
    expected = {"id", "name", "sourceProject", "sourceRelease", "home", "modules"}
    if spec.keys() - {"legacyRelease"} != expected or spec["id"] != template_id:
        raise ValueError("模板编号或字段不正确")
    project = validate_project_id(spec["sourceProject"])
    release = version(spec["sourceRelease"])
    if "legacyRelease" in spec:
        # Existing installations may only have the last pre-lock release. Never
        # downgrade around a missing or damaged package once the new pin exists.
        previous = version(spec.pop("legacyRelease"))
        locks = local_path(root, "projects", project, "locks")
        if (not local_path(root, "releases", project, release).exists()
                and not (locks / f"{release}.json").exists()
                and (locks / f"{previous}.json").is_file()
                and local_path(root, "releases", project, previous).is_dir()):
            spec["sourceRelease"] = previous
    label(spec["name"])
    check_modules(spec)
    return spec


def compose_template(root, template, scenes):
    """Use the same scene membership as the browser, preserving the frozen template's module order."""
    if template["id"] != "enterprise":
        raise ValueError("--scenes 仅适用于 enterprise 模板")
    if isinstance(scenes, str):
        scenes = [part.strip() for part in scenes.split(",")]
    if (not isinstance(scenes, (tuple, list)) or not scenes or any(item not in SCENES for item in scenes)
            or len(set(scenes)) != len(scenes)):
        raise ValueError("场景不能为空或重复，可选 " + ", ".join(SCENES))
    path = local_path(root, "projects", "scene-modules.json")
    if not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError("缺少独立的场景模块清单")
    catalog = read(path)
    if set(catalog) != set(SCENES):
        raise ValueError("场景模块清单不完整")
    owners = {}
    for scene, pages in catalog.items():
        if not isinstance(pages, list) or not pages:
            raise ValueError("场景模块列表不能为空")
        for page in pages:
            validate_project_id(page)
            if page in owners or page == "project-hub":
                raise ValueError("场景模块不可重复或包含企业项目入口")
            owners[page] = scene
    # Single-site editions also narrow the backend inventory and gateway scope.
    specialist = len(scenes) == 1 and scenes[0] in SPECIALIST_TEMPLATES
    if specialist:
        template = template_spec(root, SPECIALIST_TEMPLATES[scenes[0]])
    modules = [page for page in template["modules"]
               if page != "project-hub" and (page not in owners or owners[page] in scenes)]
    for scene in scenes:
        if not any(page in modules for page in catalog[scene]):
            raise ValueError(f"模板不包含 {scene} 场景模块")
    home = template["home"] if specialist else next(page for page in catalog[scenes[0]] if page in modules)
    return dict(template, modules=modules, home=home, scenes=list(scenes))


def frozen_release(root, template):
    project, release = template["sourceProject"], template["sourceRelease"]
    folder = local_path(root, "releases", project, release)
    # Inspect names and links before verify reads files to compute the digest.
    for item, rel in files(folder):
        kind, *parts = rel.parts
        allowed = (rel.as_posix() == "release.json" or
                   kind == "runtime" and "/".join(parts) in RUNTIME_FILES or
                   kind == "web" and item.suffix.lower() in WEB_TYPES
                   and not any(p.startswith(".") or p.lower() == "data" for p in parts)
                   and not item.name.lower().endswith(".local.json"))
        if not allowed or item.stat().st_nlink != 1:
            raise ValueError(f"发布包中有非模板文件 {rel}")
    source = verify(folder, project, release)
    if not check_modules(source.manifest):
        raise ValueError("来源版本缺少模块清单")
    check_modules(template | {"availableModules": source.manifest["modules"]})
    return source


def deployment_example(project_id, name, mode, port, gateway_port, tenant):
    if tenant is not None:
        validate_instance_id(tenant)
    for value in (port, gateway_port):
        if value is not None and (type(value) is not int or not 1 <= value <= 65535):
            raise ValueError("端口须为 1 至 65535 的整数")
    if port is not None and port == gateway_port:
        raise ValueError("网关和客户站需使用不同端口")
    if None in (tenant, port, gateway_port):
        return None
    if project_id == "monitor":
        raise ValueError("monitor 是监测服务的保留编号")
    example = {"services": [
        dict(role="customer", id=project_id, name=name, tenantId=tenant, tenantName=name, projectId=project_id,
             port=port, db=f"data/instances/{project_id}/huineng.sqlite3"),
        dict(role="gateway", id=project_id + "-gateway", name=name[:76] + "采集网关", customerId=project_id,
             port=gateway_port, mode="simulation" if mode == "demo" else "ingest"),
    ]}
    if mode == "customer":
        example["deploymentMode"] = "standalone"
        configuration(config=example)
    return example


def update_preview(web, modules):
    write(web / "project-modules.json", modules)
    index = web / "index.html"
    original = index.read_text(encoding="utf-8")
    config = json.dumps(modules, ensure_ascii=False).replace("<", "\\u003c")
    html, count = re.subn(r'(<script id="project-modules" type="application/json">).*?(</script>)',
                          lambda m: m[1] + config + m[2], original, flags=re.DOTALL)
    if count:
        index.write_text(html, encoding="utf-8")


def create_site(template_id, project_id, name, *, mode="demo", port=None, gateway_port=None, tenant=None,
                scenes=None, root=ROOT, bindings=None, output_root=None):
    root = Path(root).resolve()
    validate_project_id(project_id)
    name = label(name)
    if mode not in ("demo", "customer"):
        raise ValueError("模式仅支持 demo 或 customer")
    target = local_path(root, "projects", project_id)
    if target.exists() or local_path(root, "releases", project_id).exists():
        raise ValueError(f"{project_id} 已有项目或发布记录，不能覆盖")
    if output_root is not None:
        target = local_path(Path(output_root).resolve(), "projects", project_id)
        if target.exists():
            raise ValueError("输出项目已存在，不能覆盖")
    example = deployment_example(project_id, name, mode, port, gateway_port, tenant)
    template = template_spec(root, template_id)
    if scenes is not None:
        template = compose_template(root, template, scenes)
    source = frozen_release(root, template)
    manifest = source.manifest
    modules = dict(home=template["home"], modules=template["modules"], name=name)
    if "profile" in manifest:
        modules["profile"] = manifest["profile"]
    spec = {k: manifest[k] for k in ("frontendVersion", "backendVersion", "managementApi", "schemaVersion")}
    spec.update(modules, projectId=project_id, initialRelease="1.0.0", mode=mode, templateId=template["id"],
                sourceProject=manifest["projectId"], sourceRelease=manifest["release"], sourceDigest=manifest["digest"],
                availableModules=manifest["modules"], webSource=f"projects/{project_id}/web",
                runtimeSource=f"projects/{project_id}/runtime")
    if scenes is not None:
        selected = template["scenes"]
        profile = selected[0] if len(selected) == 1 and selected[0] in SPECIALIST_TEMPLATES else None
        if manifest.get("profile") != profile or bool(manifest.get("inventory")) != bool(profile):
            raise ValueError("来源版本的专业站场景或设备范围不匹配")
        spec["scenes"] = selected
        spec["availableModules"] = [page for page in manifest["modules"] if page != "project-hub"]
    if "inventory" in manifest:
        inv = manifest["inventory"]
        spec["inventory"] = dict(siteId=project_id, name=name, devices=inv["devices"], excludePoints=inv["excludePoints"])
        if mode == "customer" and manifest.get("profile") == "solar" and "bindings" in inv:
            # The demo's simulated routes cannot provision a customer's ingest gateway.
            spec["inventory"].update(devices=["pv1"], excludePoints=[
                p for p in inv["excludePoints"] if p.startswith("pv1.")])
        elif bindings is None and not (mode == "customer" and manifest.get("profile") == "distribution"):
            bindings = inv.get("bindings")
    if bindings is not None:
        from gateway.catalog import validate_inventory
        distribution = manifest.get("profile") == "distribution"
        if distribution:
            require_distribution_bindings(source.runtime)
        if (not (distribution or mode == "demo" and manifest.get("profile") in ("solar", "storage"))
                or not (source.runtime / "multi_gateway.py").is_file() or not isinstance(bindings, list)
                or not bindings or not all(isinstance(item, dict) for item in bindings)):
            raise ValueError("设备绑定需要新版配电模板或光伏、储能仿真模板及有效的设备清单")
        devices = [item.get("deviceId") for item in bindings]
        if distribution and sorted(inv["devices"]) != sorted(d for d in devices if isinstance(d, str)):
            raise ValueError("配电站绑定须覆盖模板内所有设备，不能丢失进线或出线。")
        spec["inventory"] = dict(siteId=project_id, name=name, devices=devices, bindings=bindings,
                                 excludePoints=[p for p in inv["excludePoints"] if p.partition(".")[0] in devices])
        validate_inventory(spec["inventory"], manifest["profile"])
        if "automation" in modules["modules"]:
            modules["modules"] = spec["modules"] = [page for page in modules["modules"] if page != "automation"]
        if example:
            gateways = dict.fromkeys(item["gatewayId"] for item in bindings)
            customer = example["services"][0]
            if mode == "customer":
                channels = [dict(id=key, port=gateway_port + i) for i, key in enumerate(gateways)]
                example = dict(deploymentMode="standalone", services=[dict(customer, fieldChannels=channels)])
            else:
                example = dict(deploymentMode="standalone", services=[
                    customer,
                    *(dict(role="gateway", id=identifier, customerId=project_id, mode="simulation",
                           port=gateway_port + index, name=f"采集网关 {identifier}") for index, identifier in enumerate(gateways))
                ])
            configuration(config=example)
    if mode == "customer":
        spec["setupStatus"] = "pending"
    status = "客户站待配置。接入前请核对客户归属、权限、设备和测点映射。" if mode == "customer" else "演示站使用仿真采集。"
    if not example:
        hint = "未生成接入片段。部署前需另行确定租户、客户站端口和网关端口。"
    elif mode == "customer":
        gateway_hint = ("使用 `fieldChannels` 接收现场网关主动推送，端口为各现场端本机监听端口。"
                        if bindings else "包含本站和一台 `ingest` 网关。")
        ownership_hint = ("分通道现场接入仅限独立部署，请勿合并到其他服务清单。"
                          if bindings else "若并入已有部署，只合并 `services` 条目，保留目标清单的部署模式，"
                          "避免两套清单同时使用相同端口或业务库。")
        hint = ("独立部署示例 `deployment.example.json` 使用 `standalone` 模式，" + gateway_hint +
                "请核对租户、独立数据目录、端口、点表和账号权限方案，确认后再将 `project.json` 中的 "
                "`setupStatus` 从 `pending` 改为 `ready`。构建并激活独立版本后，在根目录执行 "
                f"`python -B -X utf8 platform_stack.py check --config projects/{project_id}/deployment.example.json`。"
                "首次启动后先在本机认领管理员，再接入现场数据。" + ownership_hint)
    else:
        hint = "deployment.example.json 仅供核对。确认租户名称、独立数据目录和端口后再合并服务条目。"
    target.parent.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=target.parent, prefix=".new-site-") as temp:
        stage = Path(temp) / "project"
        shutil.copytree(source.runtime, stage / "runtime")
        shutil.copytree(source.web, stage / "web")
        if checksum(stage, {k: v for k, v in manifest.items() if k != "digest"}) != manifest["digest"]:
            raise ValueError("复制期间来源版本发生变化，请核对发布包")
        write(stage / "project.json", spec)
        if template["id"] in FACILITY_TEMPLATES:
            modules = dict(modules, facility=FACILITY_TEMPLATES[template["id"]])
        update_preview(stage / "web", modules)
        if example:
            write(stage / "deployment.example.json", example)
        instructions = (f"# {project_id}\n\n{status}项目尚未发布或启动，未连接网关，未修改部署清单。\n\n"
                        "项目中的 web/ 是从稳定版本复制的前端构建产物，不能直接用于投产。"
                        "构建并激活新项目的独立版本后，运行该版本的站点才会使用新站名和模块。\n\n"
                        f"{hint}\n\n首次发布前检查项目配置，在根目录执行 "
                        f"`python -B -X utf8 project_release.py build {project_id} 1.0.0` 构建独立版本。\n")
        (stage / "README.md").write_text(instructions, encoding="utf-8")
        stage.rename(target)
    return target


def main():
    parser = argparse.ArgumentParser(description="从固定发布版本创建独立项目，保留现有部署。")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("list", help="列出模板和来源版本")
    create = actions.add_parser("create", help="新建项目，不发布或启动")
    create.add_argument("template")
    create.add_argument("project")
    create.add_argument("--name", required=True)
    create.add_argument("--mode", choices=("demo", "customer"), default="demo")
    create.add_argument("--port", type=int)
    create.add_argument("--gateway-port", type=int)
    create.add_argument("--tenant")
    create.add_argument("--bindings", type=Path, help="设备绑定 JSON 数组，按网关出现顺序从 --gateway-port 起分配端口，配电客户站使用 fieldChannels")
    create.add_argument("--scenes", metavar="SCENE[,SCENE...]",
                        help="从 enterprise 模板选择场景，按首页优先级以逗号分隔。可选 " + ", ".join(SCENES))
    try:
        args = parser.parse_args()
        if args.action == "list":
            for path in sorted(local_path(ROOT, "templates").glob("*.json")):
                spec = template_spec(ROOT, path.stem)
                print(f"{spec['id']}  {spec['name']}  {spec['sourceProject']}@{spec['sourceRelease']}  首页 {spec['home']}")
            return
        bindings = None
        if args.bindings:
            bindings = json.loads(args.bindings.read_text(encoding="utf-8-sig"))
            if not isinstance(bindings, list):
                raise ValueError("设备绑定清单必须是 JSON 数组")
        target = create_site(args.template, args.project, args.name, mode=args.mode, port=args.port,
                             gateway_port=args.gateway_port, tenant=args.tenant, scenes=args.scenes, bindings=bindings)
        status = "客户站待配置" if args.mode == "customer" else "演示站"
        print(f"已创建{status} {target}。未发布、未连接网关、未启动，未修改部署清单。")
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
