# 在一台 Linux 服务器上运行

适用于有 systemd 和 `/usr/bin/python3.12` 的服务器。服务只监听 `127.0.0.1`。示例站未启用登录，仅供可信用户通过 SSH 访问。请勿开放业务端口或配置公网反向代理。各进程共用系统账号，整机故障会影响所有站点。

## 选择部署方式

在开发机项目根目录选择一条命令导出新包。每台新主机只解压对应的一个包。三种配置都使用本机回环地址。

| 部署方式 | 导出命令 |
| --- | --- |
| 独立客户站和网关 | `python -B -X utf8 scripts/export_server.py field.zip --config deploy/standalone.example.json` |
| 仅服务方中心和节点监测 | `python -B -X utf8 scripts/export_server.py center.zip --config deploy/center.example.json` |
| 同机七进程演示 | `python -B -X utf8 scripts/export_server.py huineng-server.zip` |

独立客户示例使用 `power-room` 的已选版本，客户编号为 `FIELD-ROOM`，数据目录为 `data/instances/field-room/`。请按实际项目修改清单并确认租户、端口与数据目录。独立包只包含所选站点及其运行依赖。中心示例不带本地客户，可按需增加 `website`。两种模式均可单独使用，不需要对方在线。

独立客户模式关闭本机演示工单，并通过浏览器安全策略禁止页面加载内嵌框架，避免旧版综合站连接本机演示主平台。访问独立站时建议沿用示例的本地端口 19041。将站点转发到旧演示端口 18731 时，旧版前端可能读取同一浏览器中缓存的演示菜单或显示同步暂不可用。

## 首次部署

脚本只创建新 ZIP 文件，默认按 `deploy/local.json` 打包。使用其他清单时加 `--config deploy/文件名.json`，所有客户都须绑定独立项目。解压后清单统一为 `deploy/local.json`。仅用于初次部署，请勿覆盖现有服务器目录。业务数据和密钥另行迁移。

管理员将导出包解压到 `/opt/huineng`，确认 `platform_stack.py` 位于该目录内。保留目录结构，让服务账号可读，程序和发布包由管理员维护。不要复制开发机的 `data/`、`deploy/.runtime/` 和私密配置。迁移已有业务数据需另行备份和恢复。

以下命令适用于新主机。已有 `huineng` 系统用户和同名组时跳过第一条。检查脚本按实际清单列出服务，校验资源、数据库归属和可写目录。

```sh
sudo useradd --system --user-group --no-create-home --home-dir /opt/huineng --shell /usr/sbin/nologin huineng
cd /opt/huineng
sudo install -d -m 0700 -o huineng -g huineng data deploy/.runtime
sudo -u huineng /usr/bin/python3.12 -B -X utf8 deploy/linux/check.py
sudo install -m 0644 deploy/linux/huineng@.service /etc/systemd/system/huineng@.service
sudo systemctl daemon-reload
```

检查通过后，只执行当前部署对应的一行。使用 `sudo systemctl status 'huineng@*.service' --no-pager` 查看运行情况。

| 部署方式 | 开机自启及立即启动命令 |
| --- | --- |
| 独立客户站 | `sudo systemctl enable --now huineng@field-room huineng@field-gateway` |
| 仅中心 | `sudo systemctl enable --now huineng@provider huineng@monitor` |
| 同机演示 | `sudo systemctl enable --now huineng@provider huineng@customer huineng@room huineng@gateway huineng@room-gateway huineng@website huineng@monitor` |

每个实例由 systemd 单独管理。自定义清单时按检查脚本列出的实例名调整命令。使用 `systemctl` 管理进程，避免与 `platform_stack.py start` 混用。`platform_stack.py status` 只查询本地后台启动器记录。每个客户的业务库在 `data/` 下，通道凭据在 `deploy/.runtime/` 下，服务重启时保留这两个目录。

## 独立客户站的可选心跳

现场客户站和网关都能独立启动。只在已完成远程联络配置且确有上报需求时安装心跳服务。现场管理员在本机准备 `/opt/huineng/deploy/field.link.local.json`，仅允许管理员与服务账号读取。导出包不包含这份私密配置。中心不可用或心跳服务停机时，站点和网关保持运行。

```sh
cd /opt/huineng
sudo install -m 0644 deploy/linux/huineng-heartbeat.service /etc/systemd/system/huineng-heartbeat.service
sudo systemctl daemon-reload
sudo systemctl enable --now huineng-heartbeat.service
sudo systemctl status huineng-heartbeat.service --no-pager
```

## 本机访问

独立客户示例只需转发站点端口。执行 `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:19041:127.0.0.1:19041 admin@field` 后访问[独立配电房](http://127.0.0.1:19041/)。网关 19045 保持服务器内部使用。

仅中心示例可执行 `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:19032:127.0.0.1:19032 -L 127.0.0.1:19033:127.0.0.1:19033 admin@center` 后访问[主平台](http://127.0.0.1:19032/)或[节点状态](http://127.0.0.1:19033/)。请把示例中的 SSH 账号和主机换成实际值。

默认清单有七个进程。两个网关仅在服务器内部通信。其余五个页面可通过 SSH 查看。在自己的电脑执行以下命令，将 `admin@server` 换为可登录的 SSH 账号和主机。保持连接，使用与服务器相同的本地端口。

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18730:127.0.0.1:18730 -L 127.0.0.1:18731:127.0.0.1:18731 -L 127.0.0.1:18732:127.0.0.1:18732 -L 127.0.0.1:18733:127.0.0.1:18733 -L 127.0.0.1:18741:127.0.0.1:18741 admin@server
```

| 独立进程 | 本机入口或端口 |
| --- | --- |
| `website` | [官网预览](http://127.0.0.1:18730/) |
| `customer` | [综合站](http://127.0.0.1:18731/) · [值守大屏](http://127.0.0.1:18731/#/display) |
| `provider` | [服务方主平台](http://127.0.0.1:18732/#/architecture) |
| `monitor` | [汇能节点状态](http://127.0.0.1:18733/) |
| `room` | [配电房专站](http://127.0.0.1:18741/) |
| `gateway` | 综合站网关 18735 |
| `room-gateway` | 配电房网关 18745 |

官网预览仅在本机部署了综合演示项目时显示演示入口。联系表单不会发送信息。节点状态页包含内部服务、客户和采样信息，仅限授权运维人员访问。此部署不提供公网访问。

## 只切换配电房版本

先备份业务库并放好已验证的新发布包。以下示例假定同机演示的 `power-room` 已有兼容版本 `1.0.2`。请替换为实际目标版本，独立客户示例的实例编号需将 `room` 换为 `field-room`。由有权维护项目文件的管理员选择版本，检查通过后仅重启对应实例。

```sh
cd /opt/huineng
/usr/bin/python3.12 -B -X utf8 project_release.py activate power-room 1.0.2 &&
sudo -u huineng /usr/bin/python3.12 -B -X utf8 platform_stack.py check --config deploy/local.json --only room &&
sudo systemctl restart huineng@room &&
sudo journalctl -u huineng@room -n 30 --no-pager
```

可通过站点本机接口 `/api/management/v1/manifest` 核对实际运行版本。回退时重新选择兼容旧版本并重启同一个实例。若变更实例归属、端口或部署清单，需先停用已移除的服务，再按新清单整组重启并启用新增服务。
