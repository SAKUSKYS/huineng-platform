# 还原汇能智能开发目录

请准备 Git 和 Python 3.12 或更高版本。已有同一批次的六仓源码时，可直接跳到[已有源码时](#已有源码时)。

复现已发布的六仓快照时，按下方标签步骤操作。开发联调可另选[独立安卓仓](#使用独立安卓仓)，默认组装不会读取它。

## 按标签取回六仓

在现有开发目录之外选一个位置，确保 `sources` 和 `restored` 两个目录都不存在。根据提示输入六仓已发布的同一标签。标签用于标识一批源码，各软件版本仍以自己的清单为准。

公开非商业许可自 `dev-20261226.4` 起适用于带有对应声明的版本。建议使用该标签复现本次公开的完整工程。

首次开发快照 `dev-20261226.1` 早于 HSL 许可文件的加入。需要复现首次快照时可输入该标签。首个包含许可文件的六仓共同标签为 `dev-20261226.2`。需要一并还原 HSL 文件时，请选择该标签、后续含许可的共同标签或已更新的六仓源码。

在 PowerShell 中执行以下命令。

```powershell
$tag = Read-Host '六仓共同标签'
if ([string]::IsNullOrWhiteSpace($tag)) { throw "请输入标签" }
New-Item -ItemType Directory -Path sources -ErrorAction Stop
foreach ($part in 'platform','ops','edge','models','docs','site') {
    git clone --branch $tag --single-branch --depth 1 "https://github.com/SAKUSKYS/huineng-$part.git" "sources/huineng-$part"
    if ($LASTEXITCODE -ne 0) { throw "克隆 huineng-$part 失败" }
}
python -B -X utf8 sources/huineng-platform/workspace/restore.py restored
```

macOS 和 Linux 可在终端执行以下命令，确保 `python3` 指向所需版本。

```sh
printf '六仓共同标签：'
IFS= read -r tag && [ -n "$tag" ] || exit 1
mkdir sources || exit 1
for part in platform ops edge models docs site; do
    git clone --branch "$tag" --single-branch --depth 1 \
        "https://github.com/SAKUSKYS/huineng-$part.git" "sources/huineng-$part" || exit 1
done
python3 -B -X utf8 sources/huineng-platform/workspace/restore.py restored
```

## 使用独立安卓仓

在六仓开发源码旁检出 [huineng-app](https://github.com/SAKUSKYS/huineng-app)，使用支持 `--with-app` 的平台开发分支脚本。例如，已有 `sources/huineng-platform` 等六个兼容的开发分支目录时，在 `sources` 的上一级运行以下命令。macOS 和 Linux 可将 `python` 换成 `python3`。

```sh
git clone --branch dev --single-branch https://github.com/SAKUSKYS/huineng-app.git sources/huineng-app
python -B -X utf8 sources/huineng-platform/workspace/restore.py --with-app restored-app
```

已有同级 `huineng-app` 时只需运行第二条命令。请为每次组装选择新目录。上例中安卓仓提供以下内容。

- `restored-app/汇能智能/mobile/` 下的全部安卓源码，以及 `汇能智能/` 下的 `打开安卓客户端.bat`、`连接安卓平板.bat`。脚本会跳过平台仓的整份安卓目录和这两个脚本。
- `restored-app/汇能智能/许可文件/huineng-app/` 下的随附许可和声明。平台根目录仍使用平台的许可及依赖清单。

如果指定了 `--with-app`，但缺少独立仓、`mobile/www/index.html` 或任一安卓启动脚本，组装会在创建目标目录前停止。省略该选项时，安卓内容完全按平台仓当前版本还原。复现旧六仓标签无需另取安卓仓。

## 还原结果

- `restored/汇能智能/` 包含平台、服务方、监测、网关、三维代码和 `docs/`。脚本从 `deploy/demo.example.json` 创建仿真用的 `deploy/local.json`。
- `restored/内部资料/` 合并架构资料和三维源文件。`restored/huineng-website/` 保存独立官网。
- Windows 下的 `启动汇能智能.bat` 和 `查看官网留言.bat` 位于 `restored/` 根目录。

### 核对许可文件

`restored/汇能智能/许可文件/` 按来源仓库分为 `huineng-platform`、`huineng-ops`、`huineng-edge`、`huineng-models`、`huineng-docs`、`huineng-site`。请查阅对应仓库的 `LICENSE` 确认适用范围，并在同目录的 `LICENSES/` 中查看 `HSL-NC-1.0.md`、`HSL-Commercial-1.0.md` 及其他随附文件。仓库根目录如有 `THIRD_PARTY_NOTICES.md`，也会一并保留。

平台和独立官网各自的许可文件还会保留在 `restored/汇能智能/` 和 `restored/huineng-website/` 根目录，供各自的 README 引用。`src/`、`public/` 等组件目录内的声明保留原路径。旧快照缺少的许可文件不会由脚本补写。

各仓库根目录如有 `CONTRIBUTING.md`，脚本会将它与该仓库的 `LICENSE` 和 `LICENSES/` 放在一起。平台和独立官网的根目录也各保留一份。还原开发目录会保留源码随附的许可草稿，适用条款仍以对应版本的正式授权声明为准。

### 首次启动

首次启动请按还原后的 `汇能智能/README.md` 中「本机开发」安装依赖、构建并初始化各站。独立官网的启动步骤见 `huineng-website/README.md`。

## 已有源码时

脚本默认从自身位置找到六仓共同父目录，也可通过 `--source-dir` 指定。目标目录须位于六仓父目录和已有开发目录之外，脚本拒绝覆盖已有路径。还原前请确认六仓版本一致。

例如在六仓共同父目录打开 PowerShell，运行以下命令将结果写到当前用户主目录下的 `restored`。如果该路径已存在，请换用新目录。

```powershell
python -B -X utf8 huineng-platform/workspace/restore.py "$HOME/restored"
```

脚本通过 `git ls-files` 选择跟踪文件，并读取工作树当前内容，包括本地修改。新增许可文件须先纳入 Git 跟踪。仅对已检查、没有 `.git` 的纯源码副本使用 `--allow-plain`，此时额外的本地文件也可能被复制。脚本会排除常见的运行数据、凭据、依赖、构建产物和缓存。整个还原过程不联网，也不启动服务。
