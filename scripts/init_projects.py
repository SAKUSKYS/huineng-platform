"""Initialize a new workspace. Never rebuild or retarget an existing deployment."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from project_release import ROOT, build_release, activate_release, resolve_release, folders, read, version


def initialize(root=ROOT):
    spec = read(root / "deploy" / "local.json")
    for target in spec["services"]:
        if target.get("role") != "customer" or "projectId" not in target:
            continue
        name = target["projectId"]
        project, base = folders(root, name)
        if (project / "active.json").exists():
            item = resolve_release(name, root=root)
            print(f"{name} 已锁定 {item.manifest['release']}，保持原版")
            continue
        initial = version(read(project / "project.json").get("initialRelease"))
        if base.is_dir() and any(base.iterdir()):
            raise ValueError(f"{name} 已有发布记录，请显式选择启动版本")
        build_release(name, initial, root=root)
        activate_release(name, initial, root=root)
        print(f"{name} 已初始化 {initial}")


if __name__ == "__main__":
    try:
        initialize()
    except (ValueError, OSError) as error:
        raise SystemExit(f"无法初始化项目。{error}") from None
