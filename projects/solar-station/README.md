# 东区屋顶光伏电站

[光伏监控](http://127.0.0.1:18751/#/solar-monitoring) · [光伏分析](http://127.0.0.1:18751/#/solar-analysis) · [历史趋势](http://127.0.0.1:18751/#/history?point=pv1.p) · [值守屏](http://127.0.0.1:18751/#/display) · [账号管理](http://127.0.0.1:18751/#/accounts)

## 核对现场数据

默认实例 `solar` 使用 18751 端口，绑定 [`solar-gateway` 网关](http://127.0.0.1:18755/api/delivery)。[项目清单](project.json)指定 `profile=solar`，站点编号为 `PV-01`。本站仅保留屋顶光伏逆变器的 18 个 `pv1.*` 测点。账号授权范围使用 `@current-station`，业务库为 `data/instances/solar/huineng.sqlite3`。

夜间交流输出功率可能为零。查看近 24 小时的 `pv1.p`、组件面辐照度 `pv1.irr` 和直流功率 `pv1.pdc`，可核对日照和出力变化。仿真模式下，实时与历史能量接口只显示本站的 `solarKw`。网关失联时实时值为空。

仅在 `simulation` 模式收到首帧后，历史查询才会按 5 分钟间隔展示首帧前的冷启动示例，最多覆盖最近 7 天。示例不写入采集记录，不填补首帧后的断网时段。`ingest` 模式只使用实际设备上报。

## 独立运行与交付

[综合站项目中心](http://127.0.0.1:18731/#/project-hub)可查看本站运行状态和版本，打开后由光伏站独立鉴权。综合站停止时仍能直连本站。所选版本以 `projects/solar-station/active.json` 为准，运行版本用 `python -B -X utf8 platform_stack.py status --only solar` 核对。

在项目根目录使用下列命令从[光伏模板](../../templates/solar.json)复制冻结的前后端。也可将 `create solar` 换成 `create enterprise` 并添加 `--scenes solar`。

```powershell
python -B -X utf8 scripts/site_template.py create solar east-pv --name 东区光伏站 --mode customer --tenant EAST --port 19151 --gateway-port 19155
```

请先核对示例端口是否可用。命令只生成项目和部署示例，客户资料、账号和密钥不随模板复制。正式客户站处于待配置状态，完成网关绑定、设备点表、客户归属和权限验收后再发布启动。步骤见[项目架构与部署](../../docs/汇能项目架构与部署.md)。
