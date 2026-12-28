"""Read-only route discovery. Endpoints keep their own request and access checks."""

from collections import deque
from threading import Lock
import time

CATALOG = "/api/api-catalog"
PLATFORM = "平台业务"
SERVICE = "后端服务"
DATA = "采集数据"

# The routing table determines existence. This table only supplies metadata.
# A newly registered endpoint defaults to documentation-only until reviewed.
NAMES = {
    "fire-monitoring": "消防监测", "equipment-monitoring": "设备实时监控", "vision-monitoring": "智能设备与目标识别",
    "internal/watch-source": "巡检网关数据", "internal/watch-feed": "现场消防与图像签收",
    "health": "接口存活", "service-health": "服务健康", "service-inventory": "服务与站点清单",
    "service-status": "节点状态与事件", "service-status/check": "立即检查节点",
    "architecture": "平台部署关系", "topology": "项目实时拓扑", "management/v1/manifest": "运行版本",
    "mobile-access": "移动端接入", "api-catalog": "接口目录", "project-runtime": "项目运行状态", "project-directory": "项目目录",
    "enterprise-operations": "企业运行汇总", "enterprise-notifications": "企业告警策略",
    "station-notifications": "本站告警策略", "notifications/preferences": "通知订阅",
    "edge-collection": "现场采集", "internal/edge-link": "网关上报链路",
    "internal/telemetry-backfill": "离线补传签收", "internal/telemetry-probe": "网关连接校验",
    "point-window": "近五分钟测点统计", "telemetry": "实时测点", "history": "测点历史", "energy-history": "微网能量历史",
    "analysis/plan": "个人负荷计划", "analysis/responses": "个人需求响应方案",
    "analysis/report-templates": "个人报表模板", "analysis/tariffs": "个人分时电价与对照方案",
    "analysis/electricity-bill": "月度电费底稿",
    "analysis/electricity-year": "年度电费台账",
    "analysis/solar-options": "个人光伏测算参数", "analysis/storage-options": "个人储能测算参数",
    "analysis/dashboards": "我的看板布局",
    "analysis/benchmark": "工序与产品单耗台账",
    "analysis/efficiency": "回路用能预算与节能项目",
    "workorders/costs": "工单费用台账",
    "device-care": "设备维保与技术档案",
    "metering": "用能计量台账", "metering/meters": "表计建档",
    "metering/readings": "登记抄表与换表", "metering/bills": "用能账单归档",
    "history-statistics": "测点历史统计", "history-quality": "分钟采集质量",
    "point-signal": "测点时标与连续性诊断",
    "station-rules": "站端值守规则与事件",
    "station-control": "出线分合闸", "operation-security": "操作验证与模板同步",
    "notification-templates": "通知模板库", "notification-templates/published": "已发布通知模板",
    "notification-templates/draft": "保存通知模板草稿", "notification-templates/publish": "发布通知模板",
    "notification-templates/history": "通知模板发布历史", "notification-templates/restore": "恢复通知模板草稿",
    "point-table": "采集模型与点表版本",
    "alarms": "告警事件", "alarm": "告警详情", "alarms/acknowledge": "确认告警",
    "alarm-capture": "告警现场留档",
    "feeder-review": "供电回路与停复电分析",
    "circuit-diagnostics": "回路设备运行诊断",
    "alarm-scene": "事故多设备同步回放",
    "alarm-captures": "告警留档目录",
    "calculated-points": "虚拟测点与公式试算",
    "alarms/notes": "告警备注", "scenario": "切换网关工况", "report-archive": "运行日报",
    "handovers": "交接班与接班确认", "field-events": "移动值班事件订阅",
    "workorders/photos": "工单现场照片", "inspection-records/photos": "巡检现场照片",
    "workorders": "工单", "workorders/assignment": "工单指派", "workorders/status": "工单流转",
    "workorders/notes": "工单备注", "inspections": "巡检计划", "inspections/status": "巡检启停",
    "inspections/execute": "登记巡检结果", "inspection-records": "巡检记录", "assets": "资产档案",
    "asset-site-positions": "站点位置", "spare-parts": "备品备件", "spare-movements": "备件出入库",
    "map-config": "地图访问配置", "site-weather": "站点天气", "site-solar": "太阳辐射预报",
    "session/devices": "登录设备", "session": "当前会话", "session/setup": "认领管理员", "session/login": "账号登录",
    "session/exchange": "单点登录交换", "session/logout": "退出登录", "session/password": "修改密码",
    "accounts": "客户账号", "accounts/reset-password": "重置密码", "permission-groups": "权限组",
    "organization": "组织架构", "departments": "部门", "positions": "岗位", "audit": "审计日志",
    "draft": "组态草稿", "publish": "发布组态", "live": "运行组态", "example": "组态示例",
    "internal/simulation-switch": "网关端 · 网关模型开关指令",
    "internal/operation-receipts": "网关模型分合闸打印回执",
    "internal/point-table": "网关端 · 点表版本",
    "internal/demo-history": "网关端 · 接入前网关历史", "ingest": "网关端 · 设备采集上报",
    "internal/telemetry": "网关测点推送", "internal/station-summary": "子站运行摘要",
    "internal/station-notifications": "子站告警策略同步", "internal/site-heartbeat/v1": "项目心跳上报",
}
# Keys are the only GET requests the console may issue. Avoid sessions, credentials,
# personal directories, outbound weather requests and writes through internal channels.
READS = {
    "fire-monitoring": "mode generatedAt channels sensors events trend",
    "equipment-monitoring": "mode generatedAt channels cameras events frame frameTimes",
    "vision-monitoring": "mode generatedAt channels cameras events track frame frameTimes",
    "health": "ok", "service-health": "role instanceId status checkedAt uptimeSeconds components summary",
    "service-inventory": "role instanceId port generatedAt access sites",
    "management/v1/manifest": "instanceId projectId release frontendVersion backendVersion schemaVersion capabilities role mode managementApi digest",
    "service-status": "generatedAt intervalSeconds staleAfterSeconds services events",
    "topology": "generatedAt refreshSeconds infrastructure sites",
    "architecture": "generatedAt intervalSeconds monitorAvailable services",
    "mobile-access": "name origin revision configured canManage qr mobile capabilities",
    "api-catalog": "scope name version items",
    "station-rules": "rules events canManage",
    "station-control": "canControl points records",
    "point-table": "gatewayId version models entries history conflict",
    "edge-collection": "gatewayId mode canSimulate intervalMs serverTime connected outbox backfill",
    "project-runtime": "project startedAt checkedAt serverTime intervalMs storageOk components timeline events",
    "point-window": "start end stepMs points", "telemetry": "timestamp source scenario points", "history": "point unit source samples",
    "history-quality": "start end generatedAt channels",
    "point-signal": ("point source gatewayId lastReceivedAt generatedAt start frames truncated stale samples missing "
                     "repeated backwards gaps changeCount longestFlat largestStep maxLag latest"),
    "alarm-captures": "generatedAt days items nextBefore",
    "feeder-review": "generatedAt start end days template truncated partial devices events",
    "circuit-diagnostics": ("device name gatewayId source start end generatedAt days lastReceivedAt stale "
                            "partial metrics switching transformerPoint template"),
    "alarm-scene": ("alarmId point triggerAt triggerFrame source gatewayId generatedAt lastReceivedAt "
                    "state truncated template frames points events"),
    "calculated-points": "generatedAt canManage canHistory items",
    "alarm-capture": ("alarmId point unit source gatewayId triggerAt start end generatedAt lastReceivedAt "
                      "stale state samples pointTableVersion truncated"),
    "history-statistics": "point unit source gatewayId days stepMs start end generatedAt lastReceivedAt stale summary buckets storage",
    "energy-history": "samples", "alarms": "source events", "alarm": "id device pointId message level start end acknowledgedAt workOrderId records",
    "report-archive": "stationName source today minDate maxDate canManage items points schedule", "project-directory": "sites",
    "enterprise-operations": "timestamp sites", "live": "version doc", "example": "name items wires",
    "draft": "revision doc version publishedRevision", "workorders": "orders devices",
    "inspections": "plans devices supportsSignature", "inspection-records": "records devices",
}
OPTIONAL_FIELDS = {
    "management/v1/manifest": "routes",
    "equipment-monitoring": "track",
    "inspection-records": "signed signature",
    "telemetry": "site delivery energy",
    "history": "transport recent stepMs backfillRanges gatewayId today yesterday",
    "edge-collection": "channels devices",
    "station-control": "security",
    "alarms": "transport",
    "alarm": "stationRule closedManually",
    "energy-history": "source backfillRanges",
}
DETAIL_FIELDS = {
    "calculated-points": "generatedAt item samples",
    "report-archive": "report",
    "workorders": ("id alarmId alarmLevel inspectionRecordId device title description assignee priority status "
                   "createdAt updatedAt completedAt completion revision records"),
    "inspections": "id device name checklist intervalDays nextDue active lastRun revision",
    "inspection-records": "id planId planName device checklist dueAt executedAt result note actor workOrderId",
}
DATA_ROUTES = {"feeder-review", "circuit-diagnostics", "calculated-points", "alarm-scene", "alarm-capture",
               "alarm-captures", "fire-monitoring", "equipment-monitoring", "vision-monitoring", "internal/watch-source", "internal/watch-feed",
               "internal/simulation-switch", "internal/operation-receipts", "internal/point-table", "point-window",
               "internal/telemetry-probe", "edge-collection", "internal/edge-link", "internal/telemetry-backfill",
               "internal/demo-history", "ingest", "telemetry", "history", "history-statistics", "history-quality", "energy-history", "alarms", "alarm", "scenario", "internal/telemetry",
               "site-weather", "site-solar", "report-archive", "enterprise-operations", "internal/station-summary"}
SERVICE_ROUTES = {"health", "service-health", "service-inventory", "management/v1/manifest", "project-runtime",
                  "api-catalog", "service-status", "service-status/check", "architecture", "topology", "map-config",
                  "internal/site-heartbeat/v1"}


def param(key, label, default="", options=None, required=False):
    item = dict(key=key, label=label, default=default, required=required)
    if options:
        item["options"] = options
    return item


def params_for(key, points):
    if key == "calculated-points":
        return [param("id", "虚拟测点编号（留空查目录）")]
    if key == "feeder-review":
        return [param("days", "最近天数", "1", ["1", "7"])]
    if key == "circuit-diagnostics":
        from feeder_review import CIRCUITS
        devices = [d for d, (_, voltage) in CIRCUITS.items() if voltage in points or f"{d}.s" in points]
        return [param("device", "回路", devices[0] if devices else "", devices, required=True),
                param("days", "最近天数", "1", ["1", "7"])]
    if key == "alarm-captures":
        return [param("days", "最近天数", "30", ["1", "7", "30"]),
                param("point", "测点编码"), param("before", "上一页的 nextBefore")]
    if key in ("alarm-capture", "alarm-scene"):
        return [param("id", "测点告警编号", required=True)]
    if key == "fire-monitoring":
        return [param("point", "消防测点编码"), param("minutes", "趋势分钟数", "30", ["30", "360", "1440"])]
    if key in ("equipment-monitoring", "vision-monitoring"):
        return [param("camera", "通道编码"), param("at", "回看采样时间（毫秒）")]
    if key == "history-quality":
        return [param("date", "查询日期 YYYY-MM-DD（北京时间）")]
    if key in ("history", "history-statistics", "point-signal"):
        first = next((key for key in ("in1.p", "pv1.p", "ess1.p") if key in points), points[0] if points else "")
        point = param("point", "测点编码", first, points, True)
        if key == "point-signal":
            return [point]
        if key == "history-statistics":
            return [point, param("days", "统计天数", "30", ["1", "7", "30", "90", "365"]),
                    param("date", "结束日期 YYYY-MM-DD（北京时间）"),
                    param("hour", "仅查单小时（0–23，须选 1 天）")]
        return [point,
                param("hours", "范围（小时）", "1", ["1", "6", "24", "168"]),
                param("resolution", "分辨率", options=["5m"]), param("end", "结束时间（毫秒时间戳）"),
                param("recent", "最近 5 分钟逐帧（仅 1 小时）", options=["1"])]
    if key == "energy-history":
        return [param("hours", "范围（小时）", "24", ["24", "168"])]
    if key in ("alarm", "inspections", "workorders", "inspection-records"):
        return [param("id", "记录编号", required=key == "alarm")]
    if key == "report-archive":
        return [param("from", "起始日期 YYYY-MM-DD"), param("to", "截止日期 YYYY-MM-DD"),
                param("pointId", "测点编码"), param("id", "归档编号（单独查询）"),
                param("preview", "预览日期 YYYY-MM-DD（搭配测点）")]
    if key in ("site-weather", "site-solar"):
        return [param("siteId", "站点编号", required=True)]
    return []


def describe(path, method, points, provider=False):
    key = path.removeprefix("/api/") if path.startswith("/api/") else path.lstrip("/")
    internal = path.startswith("/internal/")
    action = method == "GET" and key in READS and not internal
    local = provider or key in {"service-health", "service-inventory", "management/v1/manifest",
                                "enterprise-operations", "enterprise-notifications", "station-notifications"}
    access = "内部签名" if internal else "本机同源" if local else "本站权限"
    if not provider and key in {"project-runtime", "edge-collection", "api-catalog", "project-directory", "enterprise-operations",
                                 "accounts", "permission-groups", "audit", "organization", "departments", "positions"}:
        access = "客户管理员 / 本机运维" if action else "客户管理员"
    item = dict(group=DATA if key in DATA_ROUTES else SERVICE if key in SERVICE_ROUTES else PLATFORM,
                name=NAMES.get(key, key), method=method, path=path, access=access, callable=action,
                params=params_for(key, points) if method == "GET" else [],
                fields=READS[key].split() if action else [])
    if action and key in OPTIONAL_FIELDS:
        item["optionalFields"] = OPTIONAL_FIELDS[key].split()
    if key == "service-health" and not provider:
        item["optionalFields"] = ["mobile"]
    if action and key in DETAIL_FIELDS:
        item["detailFields"] = DETAIL_FIELDS[key].split()
    if key == "analysis/dashboards":
        item.update(access="监测查看 / 本站账号" if method == "POST" else "监测查看",
                    fields=["siteId", "revision", "value"],
                    note=("仅返回本站个人布局 selected、boards，首次读取 value 为 null，不含采样数据。"
                          if method == "GET" else "提交 siteId、revision、value（selected、boards），恢复默认传 null。"
                          "最多 20 个看板，每板 60 个组件，共 240 个。统一登录只读，版本冲突返回 409。"))
    elif key == "analysis/electricity-year":
        item.update(access="分析查看", fields=["siteId", "revision", "value"],
                    note="按回路 point 和年度 year（2000 至 2099）查询本站本人底稿。只读，外层 revision 为 0。"
                         "value 按月升序返回 date、revision 和 value，缺失月份不补零，全年无记录返回空数组。")
    elif key in {"analysis/plan", "analysis/responses", "analysis/report-templates", "analysis/tariffs", "analysis/electricity-bill",
               "analysis/solar-options", "analysis/storage-options", "analysis/benchmark", "analysis/efficiency"}:
        scope, value = {"analysis/plan": ("point、date（北京时间）", "当日负荷计划"),
                        "analysis/responses": ("point", "单条响应方案，返回按保存时间倒序排列的方案列表"),
                        "analysis/benchmark": ("", "version 为 1，含工序 processes、产品 products 和产量 production"),
                        "analysis/efficiency": ("point", "日预算 daily、周预算 weekly 及节能项目 projects。项目按基准日与评估日对照"),
                        "analysis/report-templates": ("", "完整模板列表，最多 30 条"),
                        "analysis/tariffs": ("", "基础价 plan 与对照规则 book，未设置部分传 null"),
                        "analysis/electricity-bill": ("point、date（YYYY-MM，2000-01 至 2099-12）",
                                                      "bands 按尖峰、峰、平、谷、深谷、单一提交六组 kwh 与 price，单一与分时互斥。"
                                                      "mode 取 none、capacity、actual 或 contract。另传 capacity、capacityPrice、"
                                                      "peak、demandPrice、contract、allowance、multiplier、transmission、loss、"
                                                      "system、fund、adjustBase、adjustPercent、other、invoice。"
                                                      "数值传十进制字符串，未填项传空字符串，统一登录只读"),
                        "analysis/solar-options": ("source", "installed、hours、pr、price，留空传空字符串"),
                        "analysis/storage-options": ("source", "capacity、efficiency、low、high、customPrice、rates，沿用基础单价时 rates 为 null")}[key]
        args = scope + "、" if scope else ""
        note = (("查询参数为 " + scope + "。" if scope else "无需查询参数。") + "仅返回本站本人记录。"
                if method == "GET" else "提交 siteId、" + args + "revision、value（" + value + "）。版本冲突返回 409。")
        if key in {"analysis/solar-options", "analysis/storage-options"}:
            note += "source 须与本站采集方式一致，取 simulation 或 ingest。"
        if key in {"analysis/tariffs", "analysis/solar-options", "analysis/storage-options"} and method == "POST":
            note += "恢复默认时 value 传 null。统一登录只读。"
        if key == "analysis/report-templates" and method == "POST":
            note += "knownIds 传入上次读取的可见模板编号列表。"
        item.update(access="分析查看 / 本站账号" if method == "POST" else "分析查看",
                    note=note, fields=["siteId", "revision", "value"])
    elif key == "metering":
        item.update(access="用能分析查看", note="返回本站表计、读数、历史账单和当前修订号。")
    elif key == "metering/meters":
        item.update(access="客户管理员", note="提交 siteId、revision、medium、name、serial、multiplier、dailyLimit。每种介质首表为总表。")
    elif key == "metering/readings":
        item.update(access="抄表与换表", note="提交 siteId、revision、meterId、at、bottom、note、confirmed。表底和倍率为千分单位，换表补充 replacement。")
    elif key == "metering/bills":
        item.update(access="归档用能账单", note="提交 siteId、revision、meterId、period 和 rate（万分元）。服务器复算账期用量与金额。")
    elif key == "internal/watch-source":
        item.update(target="gateway", access="网关签名", note="专用巡检采集源，按各网关最近确认的采样时标读取。")
    elif key == "internal/watch-feed":
        item["note"] = "现场签名上报。消防点带状态，图像带同一时刻的 YOLO 检测结果。仅接受本站已绑定的现场采集通道。"
    elif key == "internal/edge-link":
        item.update(target="gateway", access="网关签名", note="采集网关管理通道，可查询队列、暂停或恢复上报。")
    elif key == "internal/simulation-switch":
        item.update(target="gateway", access="网关签名", note="仅本站配对的本机采集网关。签名应答标记受理结果，位置由实时采样确认。")
    elif key == "internal/operation-receipts":
        item.update(access="打印专用签名", note="只读本站网关模型的分合闸终态。首次 after 传 null 仅返回最新序号。"
                    "以后传上次的 next，按审计序号升序返回最多 20 条，不含未下发的操作。")
    elif key == "internal/point-table":
        item.update(target="gateway", access="网关签名", note="本机点表查询、发布与回退。每次变更核对预期版本并冻结调整设备的模型结构指纹。")
    elif key == "internal/telemetry":
        item["note"] = ("接收本站签名采集帧。多网关站按通道独立验签，校验该网关的设备和测点范围。"
                        "设备上报模式可随帧附带现场队列快照 fieldStatus。")
    elif key == "internal/telemetry-probe":
        item["note"] = "核对网关、项目、模式、时间和签名。返回本次随机码，不写入测点或刷新在线时间。"
    elif key == "internal/telemetry-backfill":
        item["note"] = ("单批最多 12 帧。accepted 仅确认帧时间，pointReview 按读数统计写入、重复、过期和站外跳过。"
                        "补传只更新历史，不改变实时值和当前告警。")
    elif key == "edge-collection" and method == "POST":
        item.update(access="本机运维", note="action 为 pause 或 resume。多网关站须同时指定 gatewayId。现场采样持续运行。")
    elif key == "internal/demo-history":
        item.update(target="gateway", access="网关签名", note="目标为本站采集网关。只取首帧前的网关历史，投运后缺测保留空档。")
    elif key == "ingest":
        item.update(target="gateway", access="采集端凭证", note="仅设备上报网关接收。请求包含客户标识、采样时间与测点值。")
    elif internal:
        item["note"] = "由受信服务发起，签名与密钥不向浏览器开放。"
    elif method != "GET":
        item["note"] = "在对应业务页面提交，沿用权限校验和操作记录。"
    elif not action:
        item["note"] = "请在对应业务页面访问。"
    elif key in ("project-runtime", "edge-collection", "api-catalog", "report-archive") and not provider:
        item["role"] = "operator"
    elif key == "draft":
        item.update(role="editor", access="组态编辑")
    elif key == "health" and provider:
        item["fields"] = ["ok", "role", "port"]
    if key == "project-runtime" and action and not provider:
        item["note"] = ("数据库明细包含最近 8 份本机备份的登记时间、版本、文件状态和完整校验时间。"
                        "运行巡检仅读取登记和文件属性，不执行整库校验。")
    if key == "device-care":
        item.update(access="设备查看" if method == "GET" else "本站管理员",
                    fields="device revision today canManage items".split(),
                    note=("按 device 查计划、试验、合同与文档，附 file 序号时仅返回 base64 编码的 pdf。"
                          if method == "GET" else "按 device 登记，提交 revision 与 kind。service 保养，test 试验，contract 合同，"
                          "document 资料，reading 计数，complete 复核，retire 归档。可附 1 MiB 以内的 PDF。"))
    if key == "workorders/costs":
        item.update(access="工单查看" if method == "GET" else "工单处理及查看",
                    fields="id revision status canPost canMove entries totals".split(),
                    note=("按工单 id 查询领退料、工时及其他费用，金额单位为分。库存明细受设备权限限制。"
                          if method == "GET" else "提交 id、revision、唯一流水 entryId、kind、note 与费用明细。"
                          "领料 issue，退料 return，人工 labor，其他 other，冲销 reverse。库存操作限有权管理员。"))
    if key == "inspections" and action:
        item["note"] = "列表中的 supportsSignature 表示本站支持巡检登记附现场签名。"
    if key == "inspections/execute":
        item["note"] = ("可选 signature 为 1 至 48 笔手写轨迹，每笔按 x、y 交替传整数，至少两个不同位置。"
                        "x 取 0 至 767，y 取 0 至 255，合计最多 1024 个点。登记成功后随详情返回。")
    if key == "inspection-records" and action:
        item["note"] = "已签记录带 signed 标记。仅按 id 查询单条记录时返回 signature 笔迹。"
    if key == "alarm" and action:
        item["note"] = ("站端告警的 stationRule 保留触发版本、回差、读数与结束依据。closedManually 为真表示人工结束。"
                        "虚拟条件的 stationRule.derived 为当时的版本编号、名称和单位，需设备查看权限及全部来源点范围。")
    if key == "feeder-review" and action:
        item.update(access="告警与历史分析", note="按可观测电压时段计算供电率，断线缺测不计为停电。开关动作单独统计。template 仅标识预设接线关系。")
    if key == "circuit-diagnostics" and action:
        item.update(access="告警与历史分析", note="返回回路实测统计、有效时段、补传数量与开关动作。缺测前后的动作不拼接为完整循环。")
    if key == "alarm-scene" and action:
        item.update(access="告警与历史分析", note="同一网关的历史帧。readings 按 points 顺序返回设备时标与值，缺测为 null。triggerFrame 为触发帧发送时间。")
    if key == "alarm-capture" and action:
        item.update(access="告警查看及分析查看", note=(
            "按告警编号查触发测点前 2 分钟至后 5 分钟的在线读数。samples 含 time、value、breakBefore（与前值间断）。"
            "state 为 recording、closed 或 unavailable。truncated 表示留档范围受限。补传另查测点历史。"))
    if key == "alarm-captures" and action:
        item.update(access="告警查看及分析查看", note=(
            "按告警编号倒序返回最近 1、7 或 30 天已留档的触发读数，每页最多 30 条。"
            "nextBefore 非空时可作为下一页的 before，items[].id 用于查询现场留档。"))
    if key == "alarms" and action:
        item["note"] = "events[].end 为结束时刻。closedManually 为真时按人工结束统计，排除在自然恢复时长之外。"
    if key == "session/devices" and not provider:
        item.update(access="本站个人账号", note=(
            "查询本人有效登录。sessions 包括登录类型、App 版本、登录和最近访问时间、到期时间及当前标记。"
            if method == "GET" else "按会话 id 退出一次登录，或提交 others 为 true 退出其余登录。保留当前会话。"))
    if key == "mobile-access" and not provider:
        if action:
            item.update(note="查询站点码与现场功能。仅管理员和本机运维可查看本次服务启动后的安卓访问记录。")
        else:
            item.update(access="客户管理员 / 本机运维", note="提交站点名称 name、HTTPS 地址 origin 和当前 revision。清空地址将撤下绑定码。")
    if key == "operation-security" and not provider:
        item.update(access="本站开关操作员 / 管理员", note="操作密码、手机绑定与单次验证码仅在本站校验。"
                    "模板同步仅限本站管理员。先提交 syncPreview 核对发布内容，再提交 sync、confirmation 和 confirmControl。"
                    "操作验证码模板有变更时须单独确认，版本冲突后重新预览。")
    if key == "station-control" and not provider:
        item.update(access="查看设备" if action else "查看设备及出线分合闸")
        if action:
            item.update(role="operator", note="仅作用于本机网关模型。points 给出位置、采样时间和闭锁原因，security 为本站验证要求。"
                        "records 的 verified 表示已由后续实时帧确认，awaiting 仅表示已受理。")
        else:
            item["note"] = "从三维设备或一次图核对后提交。请求包含操作号、开关测点、原位置、目标位置、采样时刻、原因及本次验证凭据 verification。"
    if key == "point-table" and not provider:
        item.update(access="本站管理员")
        if action:
            item.update(role="operator", note="仅作用于本机网关模型。models 按设备列出结构指纹和点位。"
                        "version 为网关版本，history 为最近十次变更快照。conflict 非空时停用换算。" )
        else:
            item["note"] = "发布或回退均须核对原版本并填写原因。仅开放本站可调模拟量，版本冲突返回 409。"
    if key == "calculated-points" and not provider:
        item.update(access="设备查看" if action else "设备查看与组态编辑",
                    note=("目录含计算值、来源、失效状态和公式。带 id 时需历史分析权限，返回最近 5 分钟试算序列。"
                          if action else "提交 action、id、version。preview 试算、save 保存均须附 name 和 formula，"
                          "如 [in1.p]-[out1.p]。新建 id 传 null、version 传 0。delete 删除，版本冲突返回 409。"))
    if key == "station-rules" and not provider:
        item.update(access="查看告警" if action else "配置站端值守规则")
        if action:
            item.update(role="operator", note="rules 为本站规则，events 为最近 100 条变更和告警。"
                        "dispatch 记录订阅分配结果，不代表送达。canManage 表示可修改。"
                        "可选 derived 为同网关、按版本引用的虚拟测点，只能用作附加条件。"
                        "events[].derived 保留事件当时的版本编号、名称和单位，需设备查看权限及全部来源点范围。")
        else:
            item["note"] = ("save 新建或更新规则，delete 删除，disable 人工结束活动告警并停用。"
                            "修改需带版本号，版本冲突返回 409。主测点可另配最多 3 条 conditions，"
                            "每条含 pointId、operator、threshold、recovery。logic 取 all 或 any，保持时长适用于整组。")
    if key == "fire-monitoring" and action:
        item["note"] = "各通道独立判断时效。传入 point 时返回趋势，采样数组为毫秒时标、点值与设备上报状态。现场事件 imageAt 只指向同通道前后 1.5 秒内最近的一帧，无画面时为空。"
    if key in ("equipment-monitoring", "vision-monitoring") and action:
        item["note"] = ("仅返回授权站点的通道。source 区分三维巡检与现场图像。指定 camera 读取当前帧，at 精确定位回看帧。现场回看另附该通道可选的毫秒时标 frameTimes。"
                        "智能设备的现场图像包含类别、归一化中心坐标、宽高与置信度，模型轨迹以万分之一画幅为单位。")
    if key == "telemetry" and action:
        item["note"] = ("推送站以 delivery.mode 标识来源，staleMs 为网关超时，freshMs 为读数有效期，单位毫秒。"
                        "points[].value 与 quality 表示当前读数。失效原因见 staleReason，上次实测见 lastValid，"
                        "其 time 为原采样时间。补传不会刷新当前值。采样帧的 delivery.pointTableVersion 为采样版本，初始版省略。"
                        "多网关站的 site.bindings 为设备绑定，delivery.channels 按网关列出时效，points[].gatewayId 标识来源。")
    if key == "point-window" and action:
        item["note"] = "按测点返回最近五分钟实测最小值、最大值、均值、有效样本数、开关变位和十秒趋势。空档不补值。"
    if key == "point-signal" and action:
        item.update(access="历史分析", note="最近五分钟在线帧。时标差含采集延迟。新时标恒值与重复心跳分别统计，配置变更或通信间断时断开比较。")
    if key == "history-quality" and action:
        item["note"] = ("近 31 天内的单个北京时间自然日，默认今天。start 为零点，end 为已结束分钟的右边界（不含），单位毫秒。"
                        "channels 按网关返回来源、当前连接状态及最近收帧时间。observedFrom 为该日观察起点，"
                        "无可用记录时为空。points[].minutes 从观察起点起每分钟一位，0 无样本、1 有样本、2 含补传。"
                        "count 为有效样本数，backfillCount 为其中的补传数，stale 表示当前测点失效。"
                        "近 7 个自然日可查 intervals，按后一次采样所在日归属，早于此范围为 null。"
                        "byPoint 按点号列出相邻实测间隔达到 thresholdMs 的次数 count、最长一组 longest 及最近 8 组 latest，"
                        "每组为前后两个采样时间戳。补传按原时间去重。incomplete 列出的点缺少完整明细，间隔未统计。")
    if key == "history-statistics" and action:
        item["note"] = ("北京时间，含结束日期，默认截至今天。1 天按分钟返回（近 31 天），7 或 30 天按小时、"
                        "90 或 365 天按日返回（近 400 天）。可指定 days=1 和 hour 单独汇总该小时。start 含、end 不含，时间戳单位为毫秒。"
                        "summary 和 buckets 含有效样本数 count、其中补传数 backfillCount、样本均值 avg、"
                        "极值 min/max 及其时刻 minAt/maxAt、首末采样 firstAt/lastAt。缺测时样本数为 0，数值为空。"
                        "stale 表示当前测点失效，lastReceivedAt 为网关最近实时接收时刻。"
                        "storage.mode 为 local、compare 或 prefer，servedBy 为本次实际查询结果来源 sqlite 或 mysql，"
                        "state 为 local、matched 或 fallback。回退时 reason 记录原因，source 仍表示采集方式。")
    if key == "edge-collection" and action:
        item["note"] = ("backfill 下的 frames 为签收帧数，ranges[].counts 为每批读数统计。pointReview 和 lastGapReview "
                        "分别记录最近核对和最近过期批次，缺省表示无记录。details 最多 20 条，时间为毫秒。"
                        "多网关站的 channels 分别列出队列和签收记录，devices 为设备清单。")
    if key in ("history", "energy-history") and action:
        item["note"] = "backfillRanges 标记补传时段。补传采样带 backfilled 和 receivedAt（接收时间）。"
        if key == "history":
            item["note"] += ("多网关站按设备测点查询，gatewayId 标识来源。功率测点查询 24 或 168 小时另返回 "
                             "today 和 yesterday，分别含北京时间当日和昨日同期的积分电量 energyKwh 和覆盖率 coverage。")
    if key == "report-archive" and action:
        item["note"] = "按归档编号查详情，或仅填预览日期和测点。列表最多查询 92 天。"
    return item


class ApiUsage:
    """Fixed route keys only. Keep counts and response timings, never request content."""

    def __init__(self, routes):
        self.allowed = frozenset((path, method) for path, methods in routes.items() for method in methods)
        self.since = time.time_ns() // 1_000_000
        self.lock = Lock()
        self.rows = {}

    def response(self, path, method, status, start):
        key = path, method
        if key not in self.allowed or start is None:
            return
        duration = max(0, (time.perf_counter() - start) * 1000)
        sample = dict(at=time.time_ns() // 1_000_000, status=int(status), elapsedMs=round(duration, 2))
        with self.lock:
            if key not in self.rows:
                self.rows[key] = dict(requests=0, failures=0, elapsed=0, recent=deque(maxlen=5))
            row = self.rows[key]
            row["requests"] += 1
            row["failures"] += int(status >= 400)
            row["elapsed"] += duration
            row["recent"].appendleft(sample)

    def attach(self, items):
        with self.lock:
            now = time.time_ns() // 1_000_000
            for item in items:
                key = item["path"], item["method"]
                if key not in self.allowed:
                    continue
                row = self.rows.get(key)
                item["usage"] = dict(since=self.since, asOf=now, requests=row["requests"] if row else 0,
                                     failures=row["failures"] if row else 0,
                                     meanMs=round(row["elapsed"] / row["requests"], 2) if row else None,
                                     recent=list(row["recent"]) if row else [])


def catalog(scope, name, version, routes, points=(), *, usage=None):
    items = [describe(path, method, points, scope == "provider")
             for path in sorted(routes) for method in routes[path]]
    if usage:
        usage.attach(items)
    return dict(scope=scope, name=name, version=version, items=items)
