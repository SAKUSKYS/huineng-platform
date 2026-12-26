# 汇能智能 · 综合能源监测平台

**© 2026 SAKUSKY · 非商业许可**　[许可范围](LICENSE) · [非商业条款](LICENSES/HSL-NC-1.0.md) · [商业条款](LICENSES/HSL-Commercial-1.0.md) · [第三方声明](THIRD_PARTY_NOTICES.md)

自有代码及资料按 HSL-NC 1.0 授权个人学习、非商业研究和本地修改。商业使用、对外分发及生产部署须另行取得授权。第三方内容适用原许可。

[平台架构与运行核验](https://github.com/SAKUSKYS/huineng-docs/blob/dev-20261226.4/docs/平台架构与运行核验-20261226.md) · [可选控制中心部署清单](deploy/control.example.json)

[Android 手机与平板客户端](https://github.com/SAKUSKYS/huineng-app) · [客户端与站点码](https://github.com/SAKUSKYS/huineng-app/blob/dev/mobile/README.md) · [开发日志](https://github.com/SAKUSKYS/huineng-docs/blob/dev/docs/开发日志.md)

## 从分仓源码还原

**公开开发快照 `dev-20261226.4`**　[下载及还原步骤](https://github.com/SAKUSKYS/huineng-platform/blob/dev-20261226.4/workspace/README.md) · [组装脚本](https://github.com/SAKUSKYS/huineng-platform/blob/dev-20261226.4/workspace/restore.py)

原有六仓快照仍按相同标签还原。联调新版客户端时，另取移动端仓库并按[独立安卓仓组装说明](workspace/README.md#使用独立安卓仓)执行。综合平台保留客户站前后端、四个示例项目、部署工具、自动化测试与内嵌官网。请先组装再运行下方的开发命令。

| 仓库 | 内容 |
| --- | --- |
| [huineng-platform](https://github.com/SAKUSKYS/huineng-platform) | 本仓库，平台主项目与还原入口 |
| [huineng-app](https://github.com/SAKUSKYS/huineng-app) | Android 手机及平板客户端，使用独立构建和版本管理 |
| [huineng-ops](https://github.com/SAKUSKYS/huineng-ops) | 服务方主平台、可选控制中心、节点监测 |
| [huineng-edge](https://github.com/SAKUSKYS/huineng-edge) | 现场采集、仿真网关、离线存储与恢复补传 |
| [huineng-models](https://github.com/SAKUSKYS/huineng-models) | 三维看板、模型预览和 Blender 源文件 |
| [huineng-docs](https://github.com/SAKUSKYS/huineng-docs) | 开发文档和内部档案，正文相对链接在组装后可用 |
| [huineng-site](https://github.com/SAKUSKYS/huineng-site) | 独立 Node.js 企业官网，可单独部署 |

下方[本机开发](#本机开发)命令使用 [12 进程演示模板](deploy/demo.example.json)，仅在缺少本地清单时创建 `deploy/local.json`。该模板使用仿真网关，不含现场配置或运行数据。

[开发进度与架构 · 2026-12-21](docs/开发进度与架构-20261221.md) · [汇能智能档案](http://127.0.0.1:18732/archives.html#archive) · [交互式系统架构手册](http://127.0.0.1:18732/archives.html#system)

服务方主平台默认进入[平台监测](http://127.0.0.1:18732/)。点击「进入客户平台」或「值守屏」打开所选客户站。点击平台名称查看运行详情。客户页面随项目源码构建发布。用顶栏「切换」更换客户，按 `Ctrl + K` 搜索客户、编号或功能。[实时拓扑](http://127.0.0.1:18732/#/topology)保留在运行监测中。客户站可与中心同机运行，也可单独部署。异地站可选用[远程节点联络](docs/远程节点联络.md)上报状态摘要。部署示例见[独立站与管理中心](deploy/linux/README.md)。

默认部署有 **12 个独立进程**，包括官网、服务方主平台、节点监测、4 个客户站和 5 台仿真网关。首次使用请看[本机开发](#本机开发)。新建站点、单站升级和导出服务器包见[汇能项目架构与部署](docs/汇能项目架构与部署.md)。

[综合站](http://127.0.0.1:18731/)默认打开[企业总览](http://127.0.0.1:18731/#/project-hub)，保留个人启动页。总览按子站显示功率、今日电量、昨日同期、异常和采样覆盖。右上角的[项目中心](http://127.0.0.1:18731/#/project-hub?view=projects)可进入[配电房](http://127.0.0.1:18741/)、[光伏电站](http://127.0.0.1:18751/)和[储能电站](http://127.0.0.1:18761/)。各站有独立的发布包、业务库、账号、工单和网关，可以单独使用。进入专站后沿用该站的权限。参见[综合站演示与验收](docs/综合站演示与验收.md)、[快控内页实测](docs/快控二次核对.md)和[离线功能对照表](docs/快控与汇能逐项对照.html)。

每台仿真网关每 2 秒向绑定实例推送一帧。综合站展示 11 台设备、196 个测点和园区光储微网汇总值。配电房保留 9 面柜、148 个电气测点，光伏站有 `pv1.*` 和 `pv2.*` 两组测点，每组 18 个，储能站保留 22 个 `ess1.*` 测点。后端校验、入库并判断告警，关闭浏览器后仍会采集。可按[采集网关与上报验收](docs/采集网关与上报验收.md)核对帧数、停机断联和恢复。

双击 `现场网关联调.bat` 可以单独运行采集端与测试接收站。配对、现场配置、HTTPS 上行与断网验收见[现场网关配对与联调](docs/现场网关配对与联调.md)。

双击 `启动汇能智能.bat` 后，打开[东区屋顶光伏电站](http://127.0.0.1:18751/#/solar-monitoring)。原站 `solar` 已改用 `pv-east` 和 `pv-west` 两台仿真网关。单路断网、恢复补传与独立部署见[双网关光伏验收](docs/多网关光伏联调.md)。

在[设置 → 外观](http://127.0.0.1:18731/#/settings)的「界面风格」里选择「工业风」即可保存。也可以先[临时预览](http://127.0.0.1:18731/?ui=industrial#/points)，再到外观设置选择「使用工业风」。[配电监控大屏](http://127.0.0.1:18731/#/screen)可点选回路联动曲线和电参。

## 预览组合与创建项目

在综合站的「项目中心 → 业务组合」勾选配电、光伏、储能或微电网与能碳，点「应用组合」或「复制组合地址」。[光伏与储能组合示例](http://127.0.0.1:18731/?scenes=solar,storage#/project-hub)过滤总览、子站策略列表和菜单。专业分析页继续使用综合站账号与本地数据，选择组合不会迁移数据或修改平台授权。「恢复全部业务」可返回完整目录。

要交付一个独立项目，可在项目根目录从已冻结的模板创建副本。例如下列命令创建光储项目文件，保留公共功能并移除项目中心。建站后还需单独发布和配置部署。

~~~powershell
python -B -X utf8 scripts/site_template.py create enterprise park-b --name 园区光储演示 --scenes solar,storage
~~~

单选 `distribution`、`solar` 或 `storage` 会使用对应专业站的设备范围。多场景组合和单选 `microgrid` 使用综合站数据模型。双网关光伏模板仅供仿真。支持正式接入的模板加 `--mode customer`，默认待配置，需先核对客户归属、点表、上报网关与权限。详见[建站与版本说明](docs/汇能项目架构与部署.md)。

## 综合站功能

顶栏显示站点和采集状态。配电、光伏、储能和微电网共用左侧目录，业务按实时监测、数据分析、告警运维、设备管理、系统管理和图形配置组织。顶栏按钮可收起桌面侧栏或打开手机抽屉。图纸在组态工作台中编辑和发布。

本机演示可从[园区光伏分析](http://127.0.0.1:18731/#/solar-analysis?site=LOCAL-PARK-01)开始。示例站无需填写服务密钥即可预览仿真辐照。正式服务配置见[和风天气](docs/和风天气配置.md)与[高德地图](docs/高德地图配置.md)。演示曲线和估算值仅用于验证界面与计算流程。

- [发电绩效](http://127.0.0.1:18731/#/solar-analysis?site=LOCAL-PARK-01&view=performance)可按日、月、年查看单位装机发电量、容量因子、就地利用率和峰值时刻，并按已过时长对比上期。示例站按交流额定容量分配逆变器功率，性能比和逆变器对比均基于仿真数据。
- [方案测算](http://127.0.0.1:18731/#/solar-analysis?site=LOCAL-PARK-01&view=scheme)按整站计算。调整直流装机、交流额定功率、系统损耗、倾角和方位角，点击「计算方案」，可比较相同时段的发电量、峰值功率和逆变器限幅损失。结果可导出 CSV，测算不会修改设备参数。
- 「太阳辐射预报」可选未来 24 或 72 小时。展开图下的分日明细，可按北京时间查看查询范围内每天的预计出力、发电量占比和数据覆盖率。有效时段采用辐照度达到 100 W/m² 的采样区间，缺失点不计入累计值。缺少装机参数时只展示辐照数据。

- 单击侧栏分组标题可以展开和收起。打开设备详情时，设备台账仍在侧栏中标记为当前入口。复制页面链接、刷新或使用浏览器前进和后退时，筛选及详情页的状态随地址恢复。无法识别的地址会显示页面提示。
- 从左栏底部进入[设置](http://127.0.0.1:18731/#/settings)。在[菜单](http://127.0.0.1:18731/#/settings?tab=menu)中可搜索页面，套用全部、配电或光储预设，再按需勾选。应用后只改变当前浏览器内该账号的菜单，隐藏条目不会关闭当前页面、取消书签访问或修改权限。
- 总览顶部的进线指标对应配电测点。光储运行区按微网并网点计算购电和上网，两处计量范围不同。光储小图取滚动 24 小时，今日累计按北京时间零点以来已收到的样本估算。
- 顶栏铃铛汇总当前账号有权查看的近期站内消息。读态按账号和站点保存在浏览器。标记已读不会代替告警确认、工单处理或巡检验收。
- 实时测点可定位到一次接线图，点击图上的返回按钮可回到原筛选。监控大屏从侧栏进入时会记住来源页面，直接打开大屏链接时可返回运行总览。
- [设置 → 外观](http://127.0.0.1:18731/#/settings) 可独立选择界面风格（直角、圆角、无框直角、毛玻璃、毛玻璃 V2、毛玻璃 V3）、显示模式（深色、浅色、跟随系统）和主题色（经典蓝、青碧、翠绿、紫罗兰、琥珀、玫瑰）。新浏览器及恢复默认使用无框直角、深色和经典蓝。已有浏览器保留已保存的风格、显示模式和主题色，早期仅保存显示模式和主题色的设置继续使用原直角。
- 三套毛玻璃风格分别记忆模糊强度（低、中、高）和底色不透明度（清透、均衡、近实底）。选择「清透」能看到更多背景，长时间查表可选「近实底」。浏览器不支持背景模糊或启用减少透明度时，面板使用实色底。
- **毛玻璃 V3** 统一了卡片标题、指标栏和表头的底色层次。在「毛玻璃 V3 材质」里可切换圆角和直角，背景、模糊强度和底色不透明度保持不变。**毛玻璃 V2** 保留原有外观。原先选择 V2 的浏览器仍使用 V2。
- V2 和 V3 的背景均可选「风场」「素色」或「本机图片」。默认「风场」使用随站点提供的风电场插图。点击「选择图片」可使用 12 MB 以内的 JPG、PNG 或 WebP，单边最长 8192 像素，总计不超过 2400 万像素。图片处理后保存在本机浏览器中，不上传到服务端。共用电脑时，可用「清除本机图片」移除已保存的背景。
- **设置 → 外观** 还可以减少界面动效、指定启动首页。启动首页按账号保存在本机，候选项受权限和菜单限制。带具体页面地址的书签和分享链接仍打开指定页面。
- [三维看板](http://127.0.0.1:18731/#/twin)位于「实时监测」。点选厂房、配电房、光伏阵列或储能区查看相应读数，底栏可直接选择 11 台设备。点选设备标注或在右侧搜索测点可切换趋势。模型按示例站构建，厂房布局和设备外观为示意。[查看模型与测点的对应关系](docs/三维看板.md)。
- [三维模型库](http://127.0.0.1:18731/#/model-library)位于「设备管理」，综合站默认打开[厂区全景](http://127.0.0.1:18731/#/model-library?model=campus)。完整目录共有 145 个模型，包括 3 个监测场景、16 个组合场景、11 个已绑定设备单体和 115 个未绑定设备单体。可按名称、部件或绑定状态检索，在场景和单体中定位 765 处区域、设备和部件，支持收藏和导出 GLB。示例站网关仍上报 11 台设备的 196 个测点。[查看场景目录和预览图更新方法](docs/三维看板.md#三维模型库)。
- 运行总览顶部显示总进线负荷、今日用电量、今日峰值、在线设备和未恢复告警。负荷趋势、支路负荷占比、近期告警和进线电参在下方，详细回路表可在 **实时进出线运行** 中展开。
- [告警提醒](http://127.0.0.1:18731/#/settings?tab=alerts)可设置弹窗停留时间、位置、提醒等级、恢复提醒和提示音量。自动模式下普通告警停留 10 秒，严重、紧急告警停留 15 秒。也可统一选择 5、10、15、30 秒或手动关闭。位置默认随窗口自动调整，也可指定右上角或右下角。试弹和试听使用当前选择，保存后在本浏览器生效。
- 首次同步时，未恢复告警按级别逐条弹出。新告警、恢复和连续试弹各占一张卡片。空间不足时按顺序等待，补位后才计时。悬停或键盘聚焦仅暂停当前卡片，关闭不改变告警状态。普通、严重、紧急对应蓝、黄、红。同一标签页已观察的事件不会因刷新再次弹出。提示音默认关闭。[站外通知](http://127.0.0.1:18731/#/settings?tab=delivery)保留原订阅权限，邮件、短信、企业微信和钉钉投递仍需主平台开通。
- 演示站可直接进入，也能通过右上角打开[登录页](http://127.0.0.1:18731/#/login)。独立客户包默认要求登录，首个管理员须在服务所在电脑直连本站创建。管理员可创建子账号、分配权限组、单独增减权限、重置密码或停用账号。子账号首次使用临时密码登录后须修改密码。见[客户定制交付演练](docs/客户定制交付演练.md)。
- [模型库](http://127.0.0.1:18731/#/model-library?model=axial-fan)可播放与暂停叶轮演示。三维看板中的冷水机组根据有效的开关、负荷与水流量联动。[监控大屏](http://127.0.0.1:18731/#/screen)复用三维模型预渲染的设备图，按回路功率、开关及已有流量测点变化。两处运动均为运行示意，不能据此判断实际叶轮转速。
- **工单中心 → 向汇能提单** 打开本机服务工单表单，可通过 **汇能服务工单** 回看处理进度。需要本机 18732 的服务方演示台同时运行，工单保存在本机浏览器的演示租户中。查看和提单分别使用已有工单查看和处理权限。
- **我的看板** 提供实时数值、带刻度的历史趋势、量程仪表和同单位测点排行。组件支持改标题、宽度和顺序，可从设备分组选点。值班模板另建看板，保留个人已有配置。组件组织参考 [ThingsCloud 可视化文档](https://www.thingscloud.io/docs/guide/overview/features-devices-visualization.html)。
- **设备分组** 可按区域或用途管理个人分组、查看运行状态和下游支路负荷，并将组内测点带入看板及联动规则。**联动规则** 可用实时遥测测试阈值、通断状态或数据质量，浏览器值班时查看模拟的执行记录。
- **站点总览** 按项目、站点和配电区域查看设备档案。**产品模型** 从内置 YQ 说明书目录查询型号、接口、测点、事件与章节。主平台本机演示档案可跨标签同步到客户演示站点页。
- **电能质量** 提供 YQK-9200 和 YQK-9200B 样例回放，查看三相数据、趋势、谐波与事件。从匹配的设备档案进入站点数据时，按已绑定的采集范围展示。

## 本机开发

在含有 `platform_stack.py` 的项目根目录打开 PowerShell。已验证环境为 Python 3.12、Node.js 26、npm 11 和 Edge。后端仅使用 Python 标准库。首次从源码部署时依次执行以下命令。

~~~powershell
if (-not (Test-Path -LiteralPath deploy/local.json)) {
    Copy-Item -LiteralPath deploy/demo.example.json -Destination deploy/local.json
}
npm.cmd ci
npm.cmd run build:enterprise
python -B -X utf8 scripts/init_projects.py
python -B -X utf8 platform_stack.py start
python -B -X utf8 platform_stack.py status
~~~

`build:enterprise` 生成 `projects/enterprise-demo/build/`。初始化脚本按 `deploy/local.json` 为新项目构建各自的 `initialRelease`。三个专业站分别从指定的综合站版本生成独立发布包。已选版本以 `projects/<项目编号>/active.json` 为准，初始化脚本只校验，不自动升级。实际运行版本通过 `platform_stack.py status` 核对。

下次启动可双击开发工作目录里的 **启动汇能智能.bat** 查看各服务状态和地址。项目目录里的同名脚本还会自动打开综合站。配置和所选版本未变时，重复启动会复用现有进程。关闭窗口后服务继续运行。双击项目目录里的 **停止汇能智能.bat** 关闭默认部署。

**升级已有部署**　切换到新部署清单前先备份数据，完成上述构建和初始化后运行 `python -B -X utf8 platform_stack.py check`。若旧进程仍在运行且提示清单已变更，检查通过后执行 `python -B -X utf8 platform_stack.py restart`，整组服务会短暂中断。仅切换已绑定项目的发布版本时，单独重启对应实例即可。

**开发预览**　`npm.cmd run dev` 打开综合站热更新服务，开发代理使用本机 18731 的接口。重新构建前端不会替换已冻结的版本。旧版工作区演练和依赖 `dist/` 的回归测试另用 `npm.cmd run build`。

### 默认 12 个进程

| 进程编号 | 本机入口 | 用途 |
| --- | --- | --- |
| `website` | [汇能智能官网](http://127.0.0.1:18730/) | 本机官网预览，导航中的「综合站演示」指向综合站 |
| `customer` | [综合企业演示站](http://127.0.0.1:18731/) · [值守大屏](http://127.0.0.1:18731/#/display) | 研发、功能演示、账号、图纸及本站数据 |
| `provider` | [服务方平台](http://127.0.0.1:18732/) | 监测平台和网关，直达客户站或值守屏，核对[站点版本](http://127.0.0.1:18732/#/releases) |
| `monitor` | [汇能节点状态](http://127.0.0.1:18733/) | 主平台失联时仍能查看采样、故障和恢复记录 |
| `gateway` | [综合站网关](http://127.0.0.1:18735/api/delivery) | 综合站上报尝试、确认及失败记录 |
| `room` | [配电房精细管理站](http://127.0.0.1:18741/) · [值守大屏](http://127.0.0.1:18741/#/display) | 按独立发布的配电房目录查看柜体和测点 |
| `room-gateway` | [配电房网关](http://127.0.0.1:18745/api/delivery) | 配电房上报尝试、确认及失败记录 |
| `solar` | [光伏电站](http://127.0.0.1:18751/) · [值守大屏](http://127.0.0.1:18751/#/display) | [逆变器、辐照与发电趋势](projects/solar-station/README.md) |
| `pv-east` | [东区光伏网关](http://127.0.0.1:18755/api/delivery) | 东区 1 号逆变器 `pv1` 上报回执 |
| `pv-west` | [西区光伏网关](http://127.0.0.1:18756/api/delivery) | 西区 2 号逆变器 `pv2` 上报回执 |
| `storage` | [储能电站](http://127.0.0.1:18761/) · [值守大屏](http://127.0.0.1:18761/#/display) | [充放电、荷电状态与电池健康](projects/storage-station/README.md) |
| `storage-gateway` | [储能网关](http://127.0.0.1:18765/api/delivery) | 储能站上报回执 |

主平台的[服务依赖](http://127.0.0.1:18732/#/architecture?view=flow)显示请求方向和停机影响，[服务状态](http://127.0.0.1:18732/#/service-status)支持按客户筛选。[网关与点表](http://127.0.0.1:18732/#/gateway-points)可保存和导出本地工程草稿，不会下发到网关。[客户与平台](http://127.0.0.1:18732/#/customers)将本机站点和演示档案分开展示。新建演示客户只建立档案。演示授权和工单仍使用浏览器数据，操作本机联动时请在同一浏览器中统一使用 127.0.0.1 地址。远程节点保留只读。执行 `python -B -X utf8 scripts/deployment_tree.py` 离线查看客户项目、版本与数据目录。单独重启和旧版故障演练见[多层服务与本机部署](docs/多层服务与本机部署.md)。

### 查看官网留言

[官网联系表单](http://127.0.0.1:18730/contact.html)通过 `POST /api/inquiries` 保存到 `data/website/inquiries.sqlite3`。提交成功会返回留言编号，**不会发送邮件**。双击项目上一级目录的 `查看官网留言.bat`，或在项目根目录执行 `python -B -X utf8 -m website.inbox`，可在本机搜索、筛选待跟进记录和标记跟进状态。官网不提供读取留言的公开接口。

### 综合站页面

| 入口 | 使用场景 |
| --- | --- |
| [运行总览](http://127.0.0.1:18731/#/overview) | 查看站点指标、负荷曲线与回路占比、进线电参和近期告警 |
| [可视化大屏](http://127.0.0.1:18731/#/screen) · [值守地址](http://127.0.0.1:18731/#/display) | 普通大屏保留导航。值守模式隐藏站内顶栏和侧栏，刷新后保留，并沿用账号访问权限 |
| [一次接线图](http://127.0.0.1:18731/#/live) | 查看已发布画面与测点状态 |
| [实时测点](http://127.0.0.1:18731/#/points) | 按设备、质量和关键词筛选，定位图元 |
| [我的看板](http://127.0.0.1:18731/#/my-dashboard) | 组合实时值、历史趋势、量程和测点排行 |
| [电能质量](http://127.0.0.1:18731/#/power-quality) | 回放两种型号的样例，或从对应设备档案查看站点现有采集 |
| [谐波报表](http://127.0.0.1:18731/#/power-quality?tab=harmonics) · [三相不平衡](http://127.0.0.1:18731/#/power-quality?tab=imbalance) · [周期评估](http://127.0.0.1:18731/#/power-quality?tab=assessment) | 查看样本分布、有效覆盖与分次趋势，评估结果仅用于数据统计 |
| [站房监测](http://127.0.0.1:18731/#/station-monitoring) · [异常示例](http://127.0.0.1:18731/#/station-monitoring?tab=events&scenario=inspection) | 选择站房、场景和时间，查设备趋势、电气安全、环境与事件 |
| [光伏监控](http://127.0.0.1:18731/#/solar-monitoring) · [光伏分析](http://127.0.0.1:18731/#/solar-analysis) | 逆变器、辐照与出力预报、功率、电量、发电绩效、方案测算与收益 |
| [储能监控](http://127.0.0.1:18731/#/storage) · [储能分析](http://127.0.0.1:18731/#/storage-analysis) | 荷电状态、充放电、循环与策略预演 |
| [微电网](http://127.0.0.1:18731/#/microgrid) · [微网分析](http://127.0.0.1:18731/#/microgrid-analysis) | 园区负荷、能流方向、并网交换与收益测算 |
| [历史趋势](http://127.0.0.1:18731/#/history) | 按点位和时段查看客户平台已接收的样本 |
| [曲线对比](http://127.0.0.1:18731/#/compare) | 在同一时间轴比较 2–5 个同单位测点，切换图例并查读数 |
| [用能分析](http://127.0.0.1:18731/#/energy) | 查看主进线与各支路的仿真估算值、负荷峰值和数据覆盖 |
| [能效对标](http://127.0.0.1:18731/#/energy?view=benchmark) | 将工序关联到回路，录入产量和产值，比较单位产品及万元产值电耗 |
| [负荷分析](http://127.0.0.1:18731/#/load-analysis) | 选择回路和日期，比较前一天同一时段的负荷、峰谷值和数据覆盖 |
| [需量分析](http://127.0.0.1:18731/#/load-analysis?tab=demand) | 查询 15 分钟需量、峰值时段和支路贡献 |
| [数据查询](http://127.0.0.1:18731/#/data-query) | 查看样本、极值、区间、同期对比及开关变位 |
| [能碳分析](http://127.0.0.1:18731/#/carbon-analysis) | 查看碳排放趋势、来源、因子、报表和预算 |
| [用能计量](http://127.0.0.1:18731/#/metering) · [损耗分析](http://127.0.0.1:18731/#/metering?tab=loss) | 演示水、电、气表录入、换表、总分表核对和账单归档 |
| [用电日报](http://127.0.0.1:18731/#/daily) | 按站点日期查看回路逐小时用能、查趋势、导出 CSV |
| [分时电费](http://127.0.0.1:18731/#/tariffs) | 编辑示例峰平谷规则，按有效样本与规则估算分时费用 |
| [运行报表](http://127.0.0.1:18731/#/reports) | 检查时段报表、下载 CSV 或打印 |
| [自定义报表](http://127.0.0.1:18731/#/reports?view=custom) | 自选回路、字段、时段与粒度，另存为个人模板，导出或打印 |
| [告警中心](http://127.0.0.1:18731/#/alarms) | 筛选事件、人工确认、记录备注并发起工单 |
| [告警统计](http://127.0.0.1:18731/#/alarms?view=statistics) · [事故追忆](http://127.0.0.1:18731/#/alarms?view=replay) · [故障分析](http://127.0.0.1:18731/#/alarms?view=faults) | 从分布下钻到事件，核对前后读数、恢复时间和重复事件 |
| [联动规则](http://127.0.0.1:18731/#/automation) | 配置规则、立即测试并查看浏览器模拟执行记录 |
| [设置](http://127.0.0.1:18731/#/settings) | 外观、菜单、告警提醒、站外通知及登录后的账号与安全 |
| [工单中心](http://127.0.0.1:18731/#/workorders) | 创建、分派、跟踪并完工，查看关联告警 |
| [汇能服务工单](http://127.0.0.1:18731/#/workorders?tab=service) | 页内打开本机汇能服务工单，查看回复和解决进度 |
| [巡检计划](http://127.0.0.1:18731/#/inspections) | 按设备创建周期计划，启停或执行巡检 |
| [巡检记录](http://127.0.0.1:18731/#/inspection-records) | 查询执行结果，异常记录可创建关联工单 |
| [缺陷管理](http://127.0.0.1:18731/#/defects) · [交接班](http://127.0.0.1:18731/#/shift-handover) | 演示登记缺陷、关联工单、验收、交接和确认，保存在浏览器 |
| [工作量统计](http://127.0.0.1:18731/#/workload) | 统计工单和巡检完成量，查看明细并导出 |
| [设备台账](http://127.0.0.1:18731/#/devices) | 查看设备列表，按名称进入单台设备 |
| [设备拓扑](http://127.0.0.1:18731/#/device-topology) | 核对设备所属站点、区域、资产与已发布图纸上的连接 |
| [备品备件](http://127.0.0.1:18731/#/spare-parts) | 查看低库存和出入库流水，演示库存与正式库存分开保存 |
| [设备分组](http://127.0.0.1:18731/#/device-groups) | 按区域或用途维护个人分组，查看组内设备状态和支路负荷 |
| [站点总览](http://127.0.0.1:18731/#/sites) | 查看项目、站点、配电区域与设备的接入状态 |
| [资产管理](http://127.0.0.1:18731/#/asset-management) · [资产地图](http://127.0.0.1:18731/#/asset-management?tab=map) | 查资产归属、站点位置、天气和辐照预报 |
| [产品模型](http://127.0.0.1:18731/#/product-models) | 按型号、测点或协议查找说明书资料 |
| [设备详情示例](http://127.0.0.1:18731/#/device?device=out1) | 查看动力回路的实时测点、关键参数趋势、近期告警和工单 |
| [组态工作台](http://127.0.0.1:18731/#/editor) | 维护草稿、预览、发布 |
| [示例图](http://127.0.0.1:18731/#/example) | 查看参考图或载入编辑区，载入后可撤销 |
| [启用账号管理](http://127.0.0.1:18731/#/account-setup) | 尚未启用账户的站点可从本机创建首个管理员 |
| [账号管理](http://127.0.0.1:18731/#/accounts) · [权限组](http://127.0.0.1:18731/#/permission-groups) | 客户管理员管理本站点的子账号和权限 |

## 数据与边界

- 综合站的 `seed.json` 提供首次启动的示例图。已有图纸的项目分别读取最新草稿与最新发布版本。保存不会同步到运行图，发布会先保存当前修改。
- 综合站默认使用 `data/huineng.sqlite3`，三个专业站使用 `data/instances/<实例编号>/huineng.sqlite3`，监测历史使用 `data/supervision.sqlite3`。升级时沿用已绑定的客户库，推送历史从该网关首次上报开始，旧仿真记录不会补入。备份时请停止服务再复制 data 目录，或使用 SQLite 在线备份。运行数据、日志和构建产物不进入源码管理。
- 双网关光伏站按各路实际收到的仿真帧积累历史，不支持真实接入或旧版单路自动化。原单路历史保留在旧通道，查阅时需使用对应旧版和原网关配置。
- 储能专站的 `simulation` 模式收到首帧后，历史查询会按每 5 分钟一个样本展示首帧前的冷启动示例，查询范围最多为最近 7 天。示例只在读取时生成，不写入实收记录，不补运行中断网的缺口，`ingest` 模式不生成示例。
- 进线负荷取 `in1.p`，按 kW 显示。用能分析按有效相邻功率样本和时间间隔估算 kWh，显示覆盖比例。零值是有效采样，失效为缺测。修改网关仿真场景会影响该实例的其他窗口。连续 8 秒未收到新帧，实时值置空，历史保留缺口。
- 如需复现旧版单站演示，先用 `npm.cmd run build` 生成 `dist/`，停止占用同一端口或数据库的实例，再运行 `python -B -X utf8 server.py --open`。该路径和未绑定网关的旧清单保留按需仿真，不能用于验证主动上报。
- 日报和费用按站点时区 UTC+8 划分时段。峰平谷示例规则保存在当前浏览器。报表展示仿真估算和有效采样覆盖。
- 告警处置、工单、巡检、账号、权限组及站外通知偏好存入本地 SQLite。异常巡检记录与其工单可以相互打开。账号管理未启用时沿用本机演示角色，启用后服务端按会话权限校验各项业务操作。
- 看板配置按当前账号保存在浏览器，设备分组与联动规则按账号和站点存储。看板实时波动缓存随工作台会话清除，长期图表使用既有历史接口。看板、历史图表、设备分组分别检查运行监测、历史分析和设备查看权限。联动规则用告警查看权限开放，编辑和执行需要告警处置权限。规则在当前浏览器前台模拟运行。工单动作生成草稿，拥有工单处置权限时可以将草稿带入内部工单表单，提交由值班人员确认。

## 毛玻璃样式维护

V2 与 V3 共用 `src/glass-v2-appearance.css` 的材质变量、`src/glass-v2-controls.css` 的控件样式和 `src/glass-v2-business.css` 的业务布局。V3 独有的边角与外观规则集中在 `src/glass-v3-appearance.css`。调整业务层时，用 `[data-shape="glass-v3"]` 限定版本差异，保留 V2 的原有效果。

- 卡片和独立指标组由外层绘制底色和边框。内嵌标题、指标单元沿用外层底色，分隔线使用 `--business-rule`。
- 表头只在一层绘制背景。固定表头和固定首列要遮住下方滚动的文字，保留行选中、悬停和键盘焦点状态。
- 面板和交互控件分别跟随 `--business-card-radius` 与 `--business-control-radius`。状态点、刻度、图例和电气符号保留各自的图形。

## 回归测试

旧版浏览器回归使用根目录的 `dist/`，请先构建。值守入口测试使用本机临时开发服务。

~~~powershell
npm.cmd run build
python -m unittest supervision.test_supervision -v
node provider/tests/service-status-browser.mjs
python -m unittest discover -s tests -v
node tests/enterprise-display.mjs
node --test tests/device-groups.test.mjs tests/energy.test.mjs tests/energy-calendar.test.mjs tests/event-notices.test.mjs tests/load-analysis.test.mjs
node tests/studio.mjs
node tests/studio.mjs --event-notices
node tests/studio.mjs --accounts
node tests/studio.mjs --my-dashboard
node tests/studio.mjs --motion
node tests/studio.mjs --search-selects
node tests/studio.mjs --svg-layout
node tests/studio.mjs --value-motion
node tests/studio.mjs --title-layout
node tests/studio.mjs --site-inventory
node --test tests/power-quality.test.mjs
node tests/pq-charts.mjs
node tests/studio.mjs --power-quality
node tests/business-controls.mjs
node tests/appearance-glass.mjs
node tests/glass-business.mjs
node tests/appearance-glass-v2.mjs
node tests/glass-v2-business.mjs
node --test tests/solar-performance.test.mjs
node tests/solar-energy.mjs
node tests/solar-forecast-outlook.mjs
node tests/automation-review.mjs
node tests/studio.mjs --service-tickets
node tests/studio.mjs --device-topology-spares
node tests/studio.mjs --menu-visibility
node tests/studio.mjs --message-inbox
node tests/studio.mjs --customer-routes
node --test tests/custom-report.test.mjs tests/energy-benchmark.test.mjs tests/metering.test.mjs
node tests/custom-report.mjs
node tests/energy-benchmark.mjs
node tests/metering.mjs
~~~

测试使用临时库和临时端口。Edge 全量回归覆盖总览指标和图表、侧栏、页面返回、刷新和前进后退、直角与圆角切换及外观持久化、桌面与手机布局、业务页面及图纸编辑发布。`--event-notices` 验证告警提示、跨页面去重、组态草稿保留、全屏和通知设置。`--accounts` 验证启用、会话、子账号、权限组、改密和停用。截图保存在 .qa。

`--my-dashboard` 验证旧看板兼容、混合组件、标题与宽度、模板、分组选点、离线和账号隔离。`tests/automation-review.mjs` 验证联动运行、权限、跳转记录和工单草稿预填。`--service-tickets` 需要 18732 演示台，使用独立 Edge 浏览器上下文，验证双方处理、登录 Cookie 的路径隔离、界面主题及只读工单权限。

`--svg-layout` 逐帧检查慢请求、空态与出错时的图标尺寸，并在独立浏览器上下文中读取 18732 演示台。`--value-motion` 使用隔离遥测检查环形、占比条、排行和仪表的真实过渡中间值。`--title-layout` 检查桌面和手机切页、切换标签时的标题位置和字号。`tests/business-controls.mjs` 检查开关、复选框、按压反馈和减少动态设置。

`--power-quality` 需要本机 18732 演示台，覆盖回放与事件 CSV、站点绑定、总有功和线电压趋势、待接入、权限及移动端。`tests/pq-charts.mjs` 单独验证图表读点、事件、频谱和键盘交互。

## 项目资料

- [客户平台配置与版本管理](docs/客户平台配置与版本管理.md)说明源码定制、版本核对、单站发布和回退。

- [快控功能对照](docs/快控功能对照-20261217.md)按原目录列出汇能入口、演示范围和待补项。旧版页面范围见[功能基线](docs/汇能功能基线.md)。

- [监测接口与路由](docs/V0.4-监测接口.md)
- [监测平台开发路线与商业产品参考](docs/监测平台开发路线.md)
- [服务方主平台产品规划](docs/服务方主平台产品规划.md)
- [多站点与产品模型](docs/多站点与产品模型.md)
- [电能质量与样例回放](docs/电能质量与样例回放.md)
- [用能分析与报表](docs/用能分析与报表.md)
- [告警处置与工单](docs/告警处置与工单.md)
- [巡检计划与记录](docs/巡检计划与记录.md)
- [一次图与监控界面设计](docs/一次图与监控界面设计.md)
- [图元素材、许可及修改记录](docs/符号来源.md)
- [第一阶段组态功能试用清单](docs/V0.3-试用验收.md)
