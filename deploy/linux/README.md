# 在一台 Linux 服务器上运行

适用于有 systemd 和 `/usr/bin/python3.12` 的服务器。服务只监听 `127.0.0.1`。示例站未启用登录，仅供可信用户通过 SSH 访问。请勿开放业务端口或配置公网反向代理。各进程共用系统账号，整机故障会影响所有站点。

## 选择部署方式

在开发机项目根目录选择一条命令导出新包。每台新主机只解压对应的一个包。三种配置都使用本机回环地址。

| 部署方式 | 导出命令 |
| --- | --- |
| 独立客户站和网关 | `python -B -X utf8 scripts/export_server.py field.zip --config deploy/standalone.example.json` |
| 仅服务方中心和节点监测 | `python -B -X utf8 scripts/export_server.py center.zip --config deploy/center.example.json` |
| 同机四站演示（标准清单共 12 个进程） | `python -B -X utf8 scripts/export_server.py huineng-server.zip` |

导出前先在开发机完成所选客户项目的构建、发布和版本选择。标准同机演示从 `deploy/local.json` 取出四个客户站、五个仿真网关、服务方主平台和内嵌官网，启动器另加一个节点监测进程。自定义清单的实际进程数以解压后的 `deploy/linux/check.py` 输出为准。

- 独立客户示例（`standalone`）仅运行 `field-room` 和绑定的仿真网关 `field-gateway`。站点使用 `power-room` 的已选版本，客户编号为 `FIELD-ROOM`，数据目录为 `data/instances/field-room/`。请按实际项目确认租户、端口和数据目录。
- 仅中心示例（`center`）运行服务方主平台和节点监测，不带本地客户。可按需增加 `website`。中心和独立客户站都能在对方离线时运行。
- 同机模式（`local`）需要一个服务方主平台和至少一个客户站。四站演示各自使用独立的业务库、账号、发布版和网关。综合站按项目清单读取三个仿真子站的运行摘要，进入子站后由该站校验权限。

独立客户模式关闭本机演示工单，并通过浏览器安全策略禁止页面加载内嵌框架，避免旧版综合站连接本机演示主平台。访问独立站时建议沿用示例的本地端口 19041。将站点转发到旧演示端口 18731 时，旧版前端可能读取同一浏览器中缓存的演示菜单或显示同步暂不可用。

### 可选控制中心

上述三个示例均未启用 `control`。需要统一登录和租户管理时，仅可在 `local` 清单中额外配置一个 `control` 服务，分配独立的实例编号、端口和数据库目录。导出前确认 `control/site/` 含有 `index.html`、`app.js`、`style.css`，每个客户发布版的 `web/` 都含有 `sso.html`。缺少资源时请先补齐并重新导出。服务方主平台的演示档案无法签发统一登录凭证。

部署时按检查结果启动控制中心实例，通过 SSH 同时转发控制中心及目标客户站端口，保持两端端口号一致。配置后用有权访问该站的租户账号从控制中心进入，核对站点身份和权限。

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
| 同机四站演示 | `sudo systemctl enable --now huineng@provider huineng@customer huineng@room huineng@solar huineng@storage huineng@gateway huineng@room-gateway huineng@pv-east huineng@pv-west huineng@storage-gateway huineng@website huineng@monitor` |

每个实例由 systemd 单独管理。使用旧版单网关清单或自定义清单时，按检查脚本列出的实例名调整命令。使用 `systemctl` 管理进程，避免与 `platform_stack.py start` 混用。`platform_stack.py status` 只查询本地后台启动器记录。每个客户的业务库在 `data/` 下，通道凭据在 `deploy/.runtime/` 下，服务重启时保留这两个目录。

## 移动端接入

在客户站的「设置 → 移动端」填写手机可达的 HTTPS 站点根地址。核对域名和端口后保存并下载站点码。站点码仅包含站名和连接信息，员工仍需使用本站的账号登录。撤下站点码不影响已绑定设备，撤销账号权限请使用账号管理。

服务平台「运行监测 → 移动端」显示站点最近一次带版本标识的成功访问。安卓 0.11.2 起，前台读取测点、告警及在岗订阅均可能产生记录。该值来自客户端请求头，只用于接入排查，项目进程重启后重新统计。旧版客户端仍可使用原有接口。

## 独立客户站的可选心跳

同机部署自动读取移动端摘要。异地部署默认保留原有心跳格式。中心和现场联络服务均升级且客户同意上报后，可在现场的 `field.link.local.json` 顶层增加 `"includeMobile": true`，再重启现场心跳服务。移动端摘要只包括接口版本、是否配置绑定地址、最近访问时间和客户端版本。关闭该选项不影响 App 直连本站。

网关诊断摘要独立启用。先升级中心接收端和现场联络服务，经客户同意在现场的 `field.link.local.json` 顶层增加 `"includeGatewayDiagnostics": true`，重启现场心跳服务。摘要包括上报间隔、尝试和确认计数、失败次数、队列状态、积压与补传统计。支持版本化点表的网关还会报告配置版本、冲突标记和最近获确认实时帧的点表版本。不会转发现场地址、原始错误、账号、点表内容和测点值。关闭该选项后下一次成功心跳将替换中心缓存。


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

同机四站演示的五个网关在服务器内部通信。其余七个页面可通过 SSH 查看。在自己的电脑执行以下命令，将 `admin@server` 换为可登录的 SSH 账号和主机。保持连接，使用与服务器相同的本地端口。

```sh
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:18730:127.0.0.1:18730 -L 127.0.0.1:18731:127.0.0.1:18731 \
  -L 127.0.0.1:18732:127.0.0.1:18732 -L 127.0.0.1:18733:127.0.0.1:18733 \
  -L 127.0.0.1:18741:127.0.0.1:18741 -L 127.0.0.1:18751:127.0.0.1:18751 \
  -L 127.0.0.1:18761:127.0.0.1:18761 admin@server
```

| 独立进程 | 本机入口或端口 |
| --- | --- |
| `website` | [官网预览](http://127.0.0.1:18730/) |
| `customer` | [综合站](http://127.0.0.1:18731/) · [值守大屏](http://127.0.0.1:18731/#/display) |
| `provider` | [服务方主平台](http://127.0.0.1:18732/#/architecture) |
| `monitor` | [汇能节点状态](http://127.0.0.1:18733/) |
| `room` | [配电房专站](http://127.0.0.1:18741/) |
| `solar` | [光伏电站](http://127.0.0.1:18751/) |
| `storage` | [储能电站](http://127.0.0.1:18761/) |
| `gateway` | 综合站网关 18735 |
| `room-gateway` | 配电房网关 18745 |
| `pv-east` | 东区光伏网关 18755 |
| `pv-west` | 西区光伏网关 18756 |
| `storage-gateway` | 储能网关 18765 |

### 验证运行状态

在服务器上核对 `systemctl` 中的运行实例与离线检查清单。独立客户站可分别请求 `http://127.0.0.1:19041/api/service-health` 和 `http://127.0.0.1:19045/api/service-health`，核对实例编号及组件状态。中心和同机部署可在节点状态页检查各实例的最近采样。监测进程独立运行，服务方主平台退出后仍可直接访问状态页。该页面包含内部服务、客户和采样信息，仅限授权运维人员访问。

### 官网留言

`website` 是随平台部署的 Python 内嵌官网，仅在本机部署了综合演示项目时显示演示入口。联系表单通过 `POST /api/inquiries` 将有效留言保存到服务器的 `data/website/inquiries.sqlite3` 并返回编号，不发送邮件。授权人员可在有图形桌面和 Tk 的环境中，从项目根目录运行 `python3.12 -B -X utf8 -m website.inbox` 查看本地留言。无桌面服务器可在受控环境中查看该库的一致性备份。独立 Node.js 官网单独部署，使用自己的留言库。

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
