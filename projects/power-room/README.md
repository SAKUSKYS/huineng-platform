# 配电房精细管理站

[三维首页](http://127.0.0.1:18741/) · [运行总览](http://127.0.0.1:18741/#/overview) · [一次接线图](http://127.0.0.1:18741/#/live) · [值守屏](http://127.0.0.1:18741/#/display) · [账号管理](http://127.0.0.1:18741/#/accounts)

## 项目范围

配电房项目继承经过校验的综合站前后端，独立启动、存储、升级与回退。所选版本以 `projects/power-room/active.json` 为准。配电站首页按 AH01 至 AH04、AA01 至 AA05 展示九面柜，保留 148 个电气测点。网关仿真帧仍含 196 个测点，本站验收后只将项目范围内的测点写入新记录。旧历史按原有保留策略处理。

配电站启用 38 个模块。项目中心、光伏、储能、微网各自的监测和分析，以及能碳分析由其他站点提供。设置、告警通知、账号组织、设备详情和值守屏是关联入口。值守屏默认显示一次图，可用 [负荷曲线地址](http://127.0.0.1:18741/#/display?view=load) 展示曲线。

[综合站项目中心](http://127.0.0.1:18731/#/project-hub)提供本站入口和运行状态。配电房服务 `room` 使用 18741 端口，网关 `room-gateway` 使用 [18745](http://127.0.0.1:18745/api/delivery)，业务库存放于 `data/instances/room/huineng.sqlite3`。站点目录编号为 `ROOM-01`，账号授权范围使用 `@current-station`。

## 发布方式

1. 在项目根目录运行 `npm.cmd run build:enterprise`，按综合站的独立发布流程冻结通过验收的新版本。
2. 在 [project.json](project.json) 选择已验证的 `sourceProject` 和 `sourceRelease`，对齐前后端技术版本、数据库格式和模块清单。配电场景由 `profile` 标识，站名、设备和排除点位由 `inventory` 指定。
3. 对未使用的版本号执行 `python -B -X utf8 project_release.py build power-room <版本号>`。构建会校验并复制指定版本的前后端，记录来源摘要。单站运行无需接入综合站。备份业务库后单独激活配电站并重启 `room`。
4. 通过验收后才更新 [配电模板](../../templates/power-room.json) 的来源版本。已开通项目继续运行各自的锁定版。完整步骤见[项目架构与部署](../../docs/汇能项目架构与部署.md)。

## 从演示开新项目

在项目根目录执行 `python -B -X utf8 scripts/site_template.py create power-room east-room --name 东区配电室 --mode customer --tenant EAST --port 19051 --gateway-port 19055`，会创建单独的项目文件夹，复制稳定软件并更换站点标识，保留配电目录和同样的模块。应用数据库、账号、登录会话和密钥均不复制。正式客户项目默认待配置，网关使用实际接入模式。交付前需完成设备映射、数据接入、初始账号、权限、服务方对接和独立验收。

也可用 `python -B -X utf8 scripts/site_template.py create enterprise east-room --name 东区配电室 --scenes distribution --mode customer` 选择同一模板。两个命令任选一个，第二种写法未指定端口和租户，不生成部署片段。未绑定网关前不要启动。

本机 HN-ROOM 与 LOCAL-PARK 的授权、菜单和服务工单在同一浏览器中分别演示。独立部署不加载这些本机演示连接。部分演示业务仍使用浏览器样例，远程配置投递与外发通知需另行对接。

## 验证

- `python -B -X utf8 tests/distribution-preview.py` 从当前构建创建临时配电房客户副本，验证独立启动、三维展示、测点范围及 44 个页面入口。
- `node tests/distribution-browser.mjs` 只读检查本机配电房站。
- `node tests/project-sites-browser.mjs` 核对客户站采集与主平台运行版本。

原有 `web/`、`legacy-project.json` 和 [1.x 说明](README-1.x.md) 留作旧版回归，2.0 起不再作为构建输入。
