"""只读组装六仓源码，可选用独立安卓仓，创建新的汇能智能开发目录。"""

import argparse
from fnmatch import fnmatchcase
import os
from pathlib import Path
import shutil
import subprocess


REPOS = ("platform", "ops", "edge", "models", "docs", "site")
DEFAULT_SOURCE = Path(__file__).resolve().parents[2]
PLATFORM = Path("汇能智能")
LAUNCHERS = ("启动汇能智能.bat", "查看官网留言.bat")
APP_LAUNCHERS = (Path("打开安卓客户端.bat"), Path("连接安卓平板.bat"))
SKIP_DIRS = {
    ".git", ".github", ".runtime", ".qa", ".cache", ".vite", ".venv", "venv",
    ".pytest_cache", ".mypy_cache", ".ruff_cache", "__pycache__", "node_modules",
    "data", "dist", "build", "release", "releases", "output", "tmp", "coverage",
    "playwright-report", "test-results", "secrets", ".idea", ".vscode", ".gradle",
}
SKIP_FILES = (
    ".git", ".gitattributes", ".gitmodules", ".ds_store", "thumbs.db", ".env", ".env.*",
    "local.json", "active.json", "*.local.*", "*.key", "*.pem", "*.pfx", "*.p12",
    "*.sqlite*", "*.db", "*.db-*", "*.log", "*.log.*", "*.py[cod]", "*.tsbuildinfo",
    "*.bak", "*.tmp", "*.pid", "*.blend[0-9]*", "*.zip", "*.7z", "*.tar*", ".coverage*",
    "credentials*.json", "*secret*.json", ".huineng-instance.*",
    "local.properties", "*.apk", "*.aab", "*.jks", "*.keystore", "*.dpapi",
)


def linked(path):
    return path.is_symlink() or path.is_junction()


def plain_files(repo, folder):
    for entry in folder.iterdir():
        if entry.name.casefold() in SKIP_DIRS:
            continue
        if linked(entry):
            raise ValueError(f"不接受符号链接或目录联接：{entry}")
        if entry.is_dir():
            yield from plain_files(repo, entry)
        else:
            yield entry.relative_to(repo)


def sources(repo, allow_plain):
    if not repo.is_dir() or linked(repo):
        raise ValueError(f"仓库缺失或路径为链接：{repo}")
    if not os.path.lexists(repo / ".git"):
        if not allow_plain:
            raise ValueError(f"{repo} 缺少 .git。仅对干净的源码副本使用 --allow-plain")
        yield from plain_files(repo, repo)
        return

    # 保留 Git 的 NUL 分隔，以兼容中文和带空格的路径。读取本地文件，不改动索引。
    result = subprocess.run(
        ["git", "--no-optional-locks", "-C", str(repo), "ls-files", "-z"],
        check=True, stdout=subprocess.PIPE,
    )
    for raw in result.stdout.split(b"\0"):
        if raw:
            rel = Path(raw.decode("utf-8"))
            if rel.anchor or ".." in rel.parts:
                raise ValueError(f"无效的 Git 路径：{rel}")
            yield rel


def destinations(name, rel, with_app=False):
    if any(part.casefold() in SKIP_DIRS for part in rel.parts[:-1]):
        return
    leaf = rel.name.casefold()
    if leaf != ".env.example" and any(fnmatchcase(leaf, pat) for pat in SKIP_FILES):
        return
    if rel == Path("REPO.md") or (rel == Path("README.md") and name not in ("platform", "site")):
        return
    if leaf == ".gitignore" and (name not in ("platform", "site") or len(rel.parts) > 1):
        return

    # 根级贡献指南按仓库归档，以保留各自的许可链接并避免同名文件互相覆盖。
    if (rel in (Path("LICENSE"), Path("THIRD_PARTY_NOTICES.md"), Path("CONTRIBUTING.md"))
            or rel.parts[0] == "LICENSES"):
        yield PLATFORM / "许可文件" / f"huineng-{name}" / rel
        # 平台和独立官网还需保留 README 及许可正文使用的相对路径。
        if name not in ("platform", "site"):
            return

    # 安卓目录整体切换来源。独立仓的根级依赖清单等不能覆盖平台文件。
    app_file = rel.parts[0] == "mobile" or rel in APP_LAUNCHERS
    if name == "app" and not app_file:
        return
    if with_app and name == "platform" and app_file:
        return

    if name == "platform" and rel.parts[0] == "workspace":
        if rel.parent == Path("workspace") and rel.name in LAUNCHERS:
            yield Path(rel.name)
    elif name == "site":
        yield Path("huineng-website") / rel
    elif name in ("docs", "models") and rel.parts[0] == "内部资料":
        yield rel
    elif name != "docs" or rel.parts[0] == "docs":
        yield PLATFORM / rel


def plan_copy(root, allow_plain, with_app=False):
    plan = {}
    repos = (*REPOS, "app") if with_app else REPOS
    for name in repos:
        repo = root / f"huineng-{name}"
        before = len(plan)
        for rel in sources(repo, allow_plain):
            targets = tuple(destinations(name, rel, with_app))
            if not targets:
                continue
            src = repo / rel
            if not src.is_file() or linked(src) or src.resolve() != src:
                raise ValueError(f"源文件缺失或路径包含链接：{src}")
            for dest in targets:
                if dest in plan:
                    raise ValueError(f"路径冲突：{plan[dest]} 与 {src} 都会写入 {dest}")
                plan[dest] = src
        if len(plan) == before:
            raise ValueError(f"没有可还原的文件：{repo}")
    template = PLATFORM / "deploy/demo.example.json"
    required_files = [template, *map(Path, LAUNCHERS)]
    if with_app:
        required_files.extend(PLATFORM / rel for rel in (Path("mobile/www/index.html"), *APP_LAUNCHERS))
    for required in required_files:
        if required not in plan:
            raise ValueError(f"缺少还原所需文件：{required}")
    plan[PLATFORM / "deploy/local.json"] = plan[template]
    return plan


def restore(root, output, allow_plain, with_app=False):
    root = root.expanduser().resolve(strict=True)
    output = output.expanduser()
    if os.path.lexists(output):
        raise ValueError(f"目标已存在，请指定新目录：{output}")
    output = output.resolve()
    if output.is_relative_to(root) or root.is_relative_to(output):
        raise ValueError("目标目录与源码目录不能互相嵌套")
    if any((parent / PLATFORM / "platform_stack.py").is_file() for parent in output.parents):
        raise ValueError("请在已有开发工作目录之外选择新目录")
    plan = plan_copy(root, allow_plain, with_app)
    output.mkdir(parents=True, exist_ok=False)
    for rel, src in plan.items():
        dest = output / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        with src.open("rb") as source, dest.open("xb") as target:
            shutil.copyfileobj(source, target)
        shutil.copymode(src, dest)
    print(f"已还原 {len(plan)} 个文件到 {output}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="尚不存在的目标目录")
    parser.add_argument("--source-dir", type=Path, default=DEFAULT_SOURCE, help="源码仓库的共同父目录")
    parser.add_argument("--with-app", action="store_true", help="从同级 huineng-app 取安卓源码和启动脚本")
    parser.add_argument("--allow-plain", action="store_true", help="允许无 .git 的干净源码目录")
    args = parser.parse_args()
    try:
        restore(args.source_dir, args.output, args.allow_plain, with_app=args.with_app)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"还原失败：{exc}\n")


if __name__ == "__main__":
    main()
