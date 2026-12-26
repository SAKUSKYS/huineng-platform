# 还原汇能智能开发目录

本次开发快照的六个私有仓库使用同一标签 `dev-20261226.1`。标签标识这批源码，各软件版本仍以自己的清单为准。请使用已获六仓读取权限的 GitHub 账号，并准备 Git 和 Python 3.12 或更高版本。

## 按标签取回六仓

在现有开发目录之外选一个位置。下面的 PowerShell 命令创建同级的 `sources` 和 `restored`，两者都应为新目录。

```powershell
$tag = 'dev-20261226.1'
New-Item -ItemType Directory -Path sources -ErrorAction Stop
foreach ($part in 'platform','ops','edge','models','docs','site') {
    git clone --branch $tag --single-branch --depth 1 "https://github.com/SAKUSKYS/huineng-$part.git" "sources/huineng-$part"
    if ($LASTEXITCODE -ne 0) { throw "克隆 huineng-$part 失败" }
}
python -B -X utf8 sources/huineng-platform/workspace/restore.py restored
```

macOS 和 Linux 可在终端执行以下命令，确保 `python3` 指向所需版本。

```sh
mkdir sources || exit 1
for part in platform ops edge models docs site; do
    git clone --branch dev-20261226.1 --single-branch --depth 1 \
        "https://github.com/SAKUSKYS/huineng-$part.git" "sources/huineng-$part" || exit 1
done
python3 -B -X utf8 sources/huineng-platform/workspace/restore.py restored
```

## 还原结果

- `restored/汇能智能/` 包含平台、服务方、监测、网关、三维代码和 `docs/`。脚本从 `deploy/demo.example.json` 创建仿真用的 `deploy/local.json`。
- `restored/内部资料/` 合并架构资料和三维源文件。`restored/huineng-website/` 保存独立官网。
- Windows 下的 `启动汇能智能.bat` 和 `查看官网留言.bat` 位于 `restored/` 根目录。

首次启动请按还原后的 `汇能智能/README.md` 中「本机开发」安装依赖、构建并初始化各站。独立官网的启动步骤见 `huineng-website/README.md`。

## 已有源码时

脚本默认从自身位置找到六仓共同父目录，也可通过 `--source-dir` 指定。目标目录须位于六仓父目录和已有开发目录之外，脚本拒绝覆盖已有路径。还原前请确认六仓版本一致。

脚本通过 `git ls-files` 选择跟踪文件，并读取工作树当前内容，包括本地修改。仅对已检查、没有 `.git` 的纯源码副本使用 `--allow-plain`，此时额外的本地文件也可能被复制。脚本会排除常见的运行数据、凭据、依赖、构建产物和缓存。整个还原过程不联网，也不启动服务。
