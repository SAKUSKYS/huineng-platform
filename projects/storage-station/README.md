# 园区储能电站

[储能监控](http://127.0.0.1:18761/#/storage) · [储能分析](http://127.0.0.1:18761/#/storage-analysis) · [荷电状态趋势](http://127.0.0.1:18761/#/history?point=ess1.soc) · [值守屏](http://127.0.0.1:18761/#/display) · [账号管理](http://127.0.0.1:18761/#/accounts)

## 核对充放电和电池状态

默认实例 `storage` 使用 18761 端口，绑定 [`storage-gateway` 网关](http://127.0.0.1:18765/api/delivery)。[项目清单](project.json)指定 `profile=storage`，站点编号为 `ESS-01`。本站仅保留储能系统的 22 个 `ess1.*` 测点。账号授权范围使用 `@current-station`，业务库为 `data/instances/storage/huineng.sqlite3`。

仿真示例按北京时间 10:00–14:00 充电，17:30–21:00 放电。`ess1.p` 负值表示充电，正值表示放电。可结合荷电状态 `ess1.soc`、电池健康度 `ess1.soh` 和单体最高温度 `ess1.tmax` 查看运行情况。仿真模式下，实时与历史能量接口只显示本站的 `batteryKw` 和 `soc`。

仅在 `simulation` 模式收到首帧后，历史查询才会按 5 分钟间隔展示首帧前的冷启动示例，最多覆盖最近 7 天。示例不写入采集记录，网关失联时实时读数为空，恢复后保留中断时段。`ingest` 模式只使用实际设备上报。

## 独立运行与交付

从[综合站项目中心](http://127.0.0.1:18731/#/project-hub)进入本站后由储能站独立鉴权。综合站停止时仍能直连本站。所选版本以 `projects/storage-station/active.json` 为准，运行版本用 `python -B -X utf8 platform_stack.py status --only storage` 核对。

在项目根目录使用下列命令从[储能模板](../../templates/storage.json)复制冻结的前后端。也可将 `create storage` 换成 `create enterprise` 并添加 `--scenes storage`。

```powershell
python -B -X utf8 scripts/site_template.py create storage east-ess --name 东区储能站 --mode customer --tenant EAST --port 19161 --gateway-port 19165
```

请先核对示例端口是否可用。命令只生成项目和部署示例，客户资料、账号和密钥不随模板复制。正式客户站处于待配置状态，完成网关绑定、设备点表、客户归属和权限验收后再发布启动。步骤见[项目架构与部署](../../docs/汇能项目架构与部署.md)。
