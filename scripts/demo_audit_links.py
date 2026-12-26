"""Link menu entries to observed page paths, never to words in the notes."""
import re


_LINK = re.compile(r"\[([^\]]+)\]\(https?://[^)]+\)")


def _label(text):
    # The first row includes a Markdown link. The notes also use spaces in
    # MQTT 插件, AI 大模型分析 and V2 names that are absent from the menu.
    return "".join(_LINK.sub(r"\1", text).replace("`", "").split())


_SHORT_NAMES = {
    ("数据分析", "—", "能源同比分析"): "能源同比",
    ("数据分析", "—", "能源环比分析"): "能源环比",
    ("智慧能源", "能耗分析", "同比分析"): "同比",
    ("智慧能源", "能耗分析", "环比分析"): "环比",
    ("智慧能源", "能耗分析", "排名分析"): "排名",
}

# The 站点管理 subheading is not part of the parsed page names.
_STATION_PAGES = {"基本信息", "变量列表", "模拟量详情", "关键变量", "费率配置", "电能质量评分配置"}

# Headings in the drill-down notes sometimes omit the enclosing menu. Keep
# these exceptions scoped to the observed paths, not generic words like 查看.
_DRILL_DOWNS = {
    ("需求侧", "需求响应", "事件监控"): {"事件监控→详情"},
    ("平台中心", "—", "站点大屏V2"): {
        "事件详情→告警信息、研判建议、设备信息",
        "事件详情→实时数据、历史趋势",
    },
    ("资产管理", "—", "设备档案"): {
        "层级结构→断路器→设备信息",
        "断路器→概览、实时数据",
        "断路器→开断记录、事件记录",
        "断路器→运维历史、缺陷记录",
        "断路器→历史趋势、数据报表、电子资料",
    },
    # Of the five robot submenus the field note explicitly reports opening
    # only the last three. It does not verify the first two.
    ("运维管理", "机器人巡检", "巡检计划"): {"机器人巡检"},
    ("运维管理", "机器人巡检", "巡检记录"): {"机器人巡检"},
    ("运维管理", "机器人巡检", "事件告警"): {"机器人巡检"},
}

# Two groups have 对标配置. 实时监测 is itself a different group in 安全运行.
_NEED_GROUP = {("智慧能源", "对标配置"), ("安全运行", "实时监测")}


def find_refs(part, group, title, observations) -> list[int]:
    """Return zero-based observation indices in source order, including repeat visits."""
    key = _label(part), _label(group), _label(title)
    part, group, title = key
    names = {title, _SHORT_NAMES.get(key, title)}
    extra = _DRILL_DOWNS.get(key, ())
    result = []
    for index, (module, heading, *_) in enumerate(observations):
        if _label(module) != part:
            continue
        path = _label(heading)
        root, arrow, rest = path.partition("→")
        if path in extra or (key == ("系统设置", "—", "站点管理") and root in _STATION_PAGES):
            result.append(index)
            continue
        if group != "—" and root == group and arrow:
            # Match the immediate page, never the titles of its deeper tabs.
            titles = rest.partition("→")[0]
        elif (part, title) not in _NEED_GROUP:
            titles = root
        else:
            continue
        if names.intersection(titles.split("、")):
            result.append(index)
    return result
