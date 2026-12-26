"""Check a saved simulation draft against the selected local release, without contacting services."""
import argparse
import json
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from gateway.model import POINT_IDS
from gateway.catalog import point_ids
from platform_stack import DEFAULT_CONFIG, Deployment


FIELDS = {"schemaVersion", "kind", "tenantId", "instanceId", "gatewayId", "intervalMs", "points"}
POINT_FIELDS = {"siteId", "deviceId", "pointId", "displayName", "scale", "lower", "upper"}
MAX_BYTES = 256 * 1024
NOTICE = "仅核对本机仿真配置，未检查现场设备，未下发。"


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("JSON 中有重复字段")
    return result


def load_draft(path):
    with Path(path).open("rb") as file:
        raw = file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("草稿大小超过 256 KiB")
    data = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_fields)
    if not isinstance(data, dict) or data.keys() != FIELDS:
        raise ValueError("草稿缺少必填字段或含未知字段")
    if (data["kind"] != "gateway-point-draft" or type(data["schemaVersion"]) is not int
            or data["schemaVersion"] != 1):
        raise ValueError("草稿类型或版本不支持")
    interval, points = data["intervalMs"], data["points"]
    if interval is not None and (type(interval) is not int or not 100 <= interval <= 7500):
        raise ValueError("采集间隔须为空或 100 至 7500 的整数毫秒")
    if not isinstance(points, list) or len(points) > 1024:
        raise ValueError("测点列表格式错误或数量超过仿真目录")
    if interval is None and not points:
        raise ValueError("草稿没有保存任何变更")
    return data


def check_point(row, site, allowed, seen):
    if not isinstance(row, dict) or row.keys() != POINT_FIELDS:
        raise ValueError("缺少必填字段或含未知字段")
    point, name = row["pointId"], row["displayName"]
    if row["siteId"] != site:
        raise ValueError("站点与项目不符")
    if not isinstance(point, str) or point not in allowed or row["deviceId"] != point.partition(".")[0]:
        raise ValueError("设备或测点不在项目允许范围内")
    if point in seen:
        raise ValueError("测点重复")
    seen.add(point)
    if (not isinstance(name, str) or not name.strip() or len(name) > 40 or not name.isprintable()
            or "/" in name or "\\" in name):
        raise ValueError("点名须为 1 至 40 个可打印字符，不能包含斜杠或反斜杠")
    scale, lower, upper = row["scale"], row["lower"], row["upper"]
    if point.endswith(".s"):
        if any(value is not None for value in (scale, lower, upper)):
            raise ValueError("状态点倍率和上下限必须为空")
        return
    if type(scale) not in (int, float) or not 0.000001 <= scale <= 1_000_000:
        raise ValueError("倍率应为 0.000001 至 1000000 的有限数")
    for value in (lower, upper):
        if value is not None and (type(value) not in (int, float) or not -1_000_000_000 <= value <= 1_000_000_000):
            raise ValueError("上下限须为空或 ±10 亿以内的有限数")
    if lower is not None and upper is not None and lower >= upper:
        raise ValueError("下限须小于上限")


def validate_draft(path, config=DEFAULT_CONFIG):
    data = load_draft(path)
    plan = Deployment(config)
    target = next((item for item in plan.customers if item.id == data["instanceId"]), None)
    if not target or target.tenant_id != data["tenantId"]:
        raise ValueError("租户或客户实例与部署清单不符")
    gateway = next((g for g in plan.gateway_groups.get(target.id, []) if g.id == data["gatewayId"]), None)
    if not gateway:
        raise ValueError("网关未绑定此客户实例")
    if gateway.mode != "simulation":
        raise ValueError("仅支持仿真模式，不能校验外部接入网关")
    release = plan.release_for(target)
    allowed = set(POINT_IDS)
    site = "LOCAL-PARK-01"
    if release and "inventory" in release.manifest:
        inventory = release.manifest["inventory"]
        site = inventory["siteId"]
        bindings = plan.channel_bindings(target).get(gateway.id)
        devices = [b["deviceId"] for b in bindings] if bindings else inventory["devices"]
        allowed = set(point_ids(devices)).difference(inventory["excludePoints"])
    seen = set()
    for index, row in enumerate(data["points"], 1):
        try:
            check_point(row, site, allowed, seen)
        except ValueError as error:
            raise ValueError(f"第 {index} 个测点校验失败，{error}") from error
    interval = "不变" if data["intervalMs"] is None else f"{data['intervalMs']} 毫秒"
    return (f"离线校验通过。{plan.version_label(target)}租户 {target.tenant_id}，实例 {target.id}，"
            f"网关 {gateway.id}，站点 {site}，变更 {len(seen)} 个测点，采集间隔{interval}。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=NOTICE)
    parser.add_argument("draft", type=Path, help="服务方导出的 UTF-8 网关测点草稿")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="部署清单")
    args = parser.parse_args()
    try:
        print(validate_draft(args.draft, args.config), NOTICE)
    except (OSError, ValueError, RecursionError) as error:
        parser.error(f"离线校验失败。{error}。{NOTICE}")
