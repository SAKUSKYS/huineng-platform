# 东区屋顶光伏电站

[光伏监控](http://127.0.0.1:18751/#/solar-monitoring) · [光伏分析](http://127.0.0.1:18751/#/solar-analysis) · [东区历史](http://127.0.0.1:18751/#/history?point=pv1.p) · [西区历史](http://127.0.0.1:18751/#/history?point=pv2.p) · [值守屏](http://127.0.0.1:18751/#/display) · [账号管理](http://127.0.0.1:18751/#/accounts)

## 核对双网关采集

双击 `启动汇能智能.bat` 后打开 18751 端口的光伏站。原项目 `solar-station` 沿用租户 `HN-PV`、实例 `solar`、站点 `PV-01` 和业务库 `data/instances/solar/huineng.sqlite3`。账号授权范围为 `@current-station`。[项目清单](project.json) 的 `inventory.bindings` 指定两台逆变器的归属，全站共 36 个测点。

| 网关与回执 | 设备 | 地址 | 交流额定功率 | 组件容量 | 测点 |
| --- | --- | --- | ---: | ---: | --- |
| [pv-east · 18755](http://127.0.0.1:18755/api/delivery) | 东区 1 号逆变器 | 1 | 120 kW | 140 kWp | `pv1.*` 18 个 |
| [pv-west · 18756](http://127.0.0.1:18756/api/delivery) | 西区 2 号逆变器 | 1 | 100 kW | 116 kWp | `pv2.*` 18 个 |

夜间交流输出功率可能为零，请用采样时间与质量判断是否在线。可分别查看两台设备的交流功率（`.p`）、组件面辐照度（`.irr`）和直流功率（`.pdc`）。单路失联时，全站瞬时总功率缺测，另一台仍独立采集。断网与补传操作见[双网关验收](../../docs/多网关光伏联调.md)。

双网关仅用于本机仿真，不支持真实接入或旧版单路自动化。各路历史从首次上报开始积累。原单路历史保留在旧通道，查阅时需使用对应旧版及原网关配置。

## 独立运行与复制

[综合站项目中心](http://127.0.0.1:18731/#/project-hub)可查看本站运行状态和版本，打开后由光伏站独立鉴权。综合站停止时仍能直连本站。所选版本以 `projects/solar-station/active.json` 为准，运行版本用 `python -B -X utf8 platform_stack.py status --only solar` 核对。

单独启动本站可用 [deploy/solar.example.json](../../deploy/solar.example.json)，与默认清单共用端口和数据目录，切换前请先停止原部署。

在项目根目录使用下列命令从[光伏模板](../../templates/solar.json)复制冻结的前后端。也可将 `create solar` 换成 `create enterprise` 并添加 `--scenes solar`。

```powershell
python -B -X utf8 scripts/site_template.py create solar east-pv --name 东区光伏站 --mode demo --tenant EAST --port 19241 --gateway-port 19245
```

请先确认 19241、19245、19246 端口可用。命令只生成项目和部署示例，客户资料、账号和密钥不随模板复制。可追加 `--bindings bindings.json` 指定自定义设备数组，格式见[项目清单](project.json) 的 `inventory.bindings`。网关按首次出现顺序分配连续端口。步骤见[项目架构与部署](../../docs/汇能项目架构与部署.md)。
