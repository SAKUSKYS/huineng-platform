"""Upgrade one running, locally managed customer. Never restore a live database."""
import argparse
from contextlib import closing
from http.client import HTTPException
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import time
from uuid import uuid4

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import platform_stack as manager
from project_release import activate_release, folders, inside, preflight_release, read, verify
from scripts.backup_project import create as backup_database
from service_health import local_response


def confirm_running(plan, target, *, wait=0):
    expected = plan.release_for(target).manifest
    worker = manager.records(plan.config, target.id).get(target.id)
    if (not worker or worker["port"] != target.port or worker.get("lock") != str(plan.lock(target))
            or worker.get("signature") != plan.instance_signature(target)
            or worker.get("release") != expected["release"]):
        raise ValueError(f"{target.id} 未由本机管理进程按所选版本运行")
    deadline = time.monotonic() + wait
    while manager.probe(target.port, worker["run"], target) != "healthy":
        if time.monotonic() >= deadline:
            raise ValueError(f"{target.id} 服务身份或健康检查未通过")
        time.sleep(0.3)
    with local_response(target.port, "GET", "/api/management/v1/manifest", 2) as response:
        # Older workers without a management route still have the launcher's
        # full manifest signature, release number and generation-bound health.
        if response.status == 404 and "lockVersion" not in expected:
            return worker
        info = json.loads(response.read(65536))
        if (response.status != 200 or not isinstance(info, dict) or info.get("role") != "customer"
                or info.get("instanceId") != target.id or info.get("mode") != "release"
                or any(info.get(k) != expected[k] for k in ("projectId", "release", "digest", "schemaVersion"))):
            raise ValueError(f"{target.id} 实际运行版本或摘要不匹配")
    return worker


def _field_receipt(row, owner, name, route, devices, excluded, now, started, previous):
    # The receiver verifies the request before committing. The database stores
    # the scoped frame and a digest of the unfiltered delivery, not the wire MAC.
    from gateway.protocol import FRESH_MS, decode, valid_reading

    if not row or row[:2] != (owner, route):
        raise ValueError("站点或库内设备绑定不符")
    _, _, raw, received, deadline, sent, digest = row
    if raw is None or sent is None:
        raise ValueError("尚未收到实时帧")
    try:
        frame = decode(raw.encode("utf-8"))
    except (AttributeError, ValueError, RecursionError):
        raise ValueError("实时帧格式无效") from None
    if (set(frame) != {"customerId", "gatewayId", "mode", "scenario", "bindingDigest", "sentAt", "samples"}
            or (frame["customerId"], frame["gatewayId"], frame["mode"], frame["scenario"]) !=
               (owner, name, "ingest", None) or frame["bindingDigest"] != route):
        raise ValueError("实时帧与当前站点、网关或设备绑定不符")
    if (type(frame["sentAt"]) is not int or frame["sentAt"] != sent
            or type(received) is not int or type(deadline) is not int
            or not 0 < sent <= received <= now < deadline <= sent + 8000):
        raise ValueError("未取得有效期内的实时帧")
    if started is not None and sent <= started:
        raise ValueError("等待核验开始后的新实时帧")
    if previous and (sent < previous["sentAt"] or received < previous["receivedAt"]
                     or started is not None and sent == previous["sentAt"]):
        raise ValueError("实时帧未更新或接收时间回退")
    samples = frame["samples"]
    if not isinstance(samples, dict) or not samples:
        raise ValueError("没有实时测点")
    for key, pair in samples.items():
        if (key in excluded or not isinstance(pair, list) or len(pair) != 2
                or type(pair[0]) is not int or not 0 < pair[0] <= sent or sent - pair[0] >= FRESH_MS
                or not valid_reading(key, pair[1], devices=devices)):
            raise ValueError("实时测点与当前通道不符")
    if max(pair[0] for pair in samples.values()) <= now - FRESH_MS:
        raise ValueError("实时测点已过期")
    # With exclusions, some authenticated points were intentionally removed
    # before storage. The original digest cannot be reconstructed in that case.
    # Standalone managers do not import private modules of a customer release.
    canonical = json.dumps(frame, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    if (not isinstance(digest, bytes) or len(digest) != 32 or
            (not any(p.partition(".")[0] in devices for p in excluded) and digest != hashlib.sha256(canonical).digest())):
        raise ValueError("实时帧缺少对应的接收记录或摘要不符")
    return dict(binding=route, sentAt=sent, receivedAt=received)


def _confirm_field_channels(plan, target, *, wait, before, fresh):
    """Only inspect the station's committed live receipts. Remote ports are not local health endpoints."""
    from gateway.catalog import queue_route

    owner = target.id
    bindings = plan.channel_bindings(target)
    routes = {name: queue_route(items) for name, items in bindings.items()}
    if not routes or set(routes) != {item["id"] for item in plan.field_channels[owner]}:
        raise ValueError(f"{owner} 现场采集通道与设备清单不一致")
    if before is not None and (routes.keys() != before.keys()
                               or any(before[name].get("binding") != route for name, route in routes.items())):
        raise ValueError(f"{owner} 切换期间现场通道或绑定发生变化")
    try:
        configured = plan.field_options(target, bindings, existing_only=True)["channels"]
    except (OSError, ValueError) as exc:
        raise ValueError(f"{owner} 无法读取本站已配对的现场通道") from exc
    if len({item["secret"] for item in configured}) != len(routes):
        raise ValueError(f"{owner} 现场通道需分别配对")
    excluded = set(plan.release_for(target).manifest["inventory"]["excludePoints"])
    uri = plan.databases[owner].as_uri() + "?mode=ro"
    started = time.time_ns() // 1_000_000 if fresh else None
    limit = time.monotonic() + wait
    while True:
        # Release the snapshot before sleeping so concurrent uploads become visible.
        try:
            with closing(sqlite3.connect(uri, uri=True, timeout=.25)) as db:
                db.execute("BEGIN")
                rows = {name: db.execute("""
                    SELECT c.customer, c.route, s.frame, s.received_at, s.deadline, f.sent, d.digest
                    FROM received_stream s
                    JOIN received_channel c ON c.stream=s.id
                    LEFT JOIN received_frame f ON f.stream=s.id AND f.sent=(
                        SELECT max(sent) FROM received_frame WHERE stream=s.id)
                    LEFT JOIN received_delivery d ON d.stream=s.id AND d.sent=f.sent
                        AND d.batch IS NULL AND d.offline=0
                    WHERE s.gateway=? AND s.mode='ingest'""", (name,)).fetchone() for name in routes}
        except sqlite3.Error as exc:
            raise ValueError(f"{owner} 无法读取现场实时帧，请核对本站业务库") from exc
        now = time.time_ns() // 1_000_000
        reports, issues = {}, []
        for name, route in routes.items():
            devices = tuple(item["deviceId"] for item in bindings[name])
            try:
                reports[name] = _field_receipt(rows[name], owner, name, route, devices, excluded,
                                               now, started, before and before[name])
            except ValueError as exc:
                issues.append(f"{name} {exc}")
        if not issues:
            return reports
        if time.monotonic() >= limit:
            raise ValueError("，".join(issues))
        time.sleep(.35)


def confirm_gateways(plan, target, *, wait=15, before=None, fresh=True):
    """Check every managed channel. Never generate keys or change link/queue state."""
    members = plan.gateway_groups.get(target.id, ())
    if target.id in getattr(plan, "field_channels", {}):
        if members:
            raise ValueError(f"{target.id} 现场通道不能与本机网关混用")
        return _confirm_field_channels(plan, target, wait=wait, before=before, fresh=fresh)
    if not members:
        return {}
    workers = manager.records(plan.config)
    bindings = plan.channel_bindings(target)
    clients = {}
    for member in members:
        name = member.id
        worker = workers.get(name)
        if (not worker or worker["port"] != member.port
                or worker.get("signature") != plan.instance_signature(member)):
            raise ValueError(f"{name} 本机网关身份或配置不一致")
        if before is not None and (name not in before or before[name]["run"] != worker["run"]):
            raise ValueError(f"{name} 网关在切换期间已重启，请复核本站采集")
        if name in plan.field_queues:
            from gateway.client import GatewayClient, GatewayUnavailable
            try:
                options = plan.gateway_options(target, member, bindings.get(name), existing_only=True)
                clients[name] = GatewayClient(target.id, options)
            except (OSError, ValueError) as exc:
                raise ValueError(f"{name} 无法读取本站已配对的网关通道") from exc

    # The project may answer a health request before a gateway has delivered to
    # the new process. Require a *new* acknowledged live frame after startup.
    deadline = time.monotonic() + wait
    started = time.time_ns() // 1_000_000
    while True:
        issues, result = [], {}
        for member in members:
            name = member.id
            run = workers[name]["run"]
            if manager.probe(member.port, run, member) != "healthy":
                issues.append(f"{name} 尚未恢复健康")
                continue
            if name not in clients:
                # External ingest has no local queue to attest.
                result[name] = dict(run=run)
                continue
            try:
                status = clients[name].edge_link("status")
            except GatewayUnavailable:
                issues.append(f"{name} 未取得队列回执")
                continue
            if before is not None:
                if status["expired"] != before[name]["expired"]:
                    raise ValueError(f"{name} 过期帧计数已变化，请核对补传记录")
                if status["replayed"] < before[name]["replayed"]:
                    raise ValueError(f"{name} 补传计数已回退，请核对队列状态")
            last = status.get("lastDeliveredAt")
            if status["paused"] or not status["healthy"]:
                issues.append(f"{name} 上报已暂停或历史补传异常")
            elif status["pending"] or status["bytes"]:
                issues.append(f"{name} 待补传 {status['pending']} 帧，队列 {status['bytes']} 字节")
            elif fresh and (type(last) is not int or not started < last <= time.time_ns() // 1_000_000):
                issues.append(f"{name} 等待新的实时回执")
            else:
                result[name] = dict(run=run, expired=status["expired"], replayed=status["replayed"])
        if not issues:
            return result
        if time.monotonic() >= deadline:
            raise ValueError("，".join(issues))
        time.sleep(.35)


def confirm_detector(media, item, track):
    """Never apply scores from a different edit, camera, or frame count."""
    detector = item.get("detector")
    layer = track.get("recognition")
    if detector is None and layer is None:
        return  # Pre-recognition publishers only have geometric annotations.
    if (not isinstance(detector, dict) or not isinstance(layer, dict)
            or not isinstance(layer.get("frames"), list) or len(layer["frames"]) != item["frames"]
            or layer.get("name") != "YOLOX" or layer.get("kind") != "person"
            or any(layer[key] != detector[key] for key in ("name", "kind", "minScore"))
            or type(layer["minScore"]) is not int or not 0 < layer["minScore"] <= 10000
            or detector["hitFrames"] != sum(map(bool, layer["frames"]))):
        raise ValueError
    with media.open("rb") as clip:
        if hashlib.file_digest(clip, "sha256").hexdigest() != layer["clipSha256"]:
            raise ValueError
    for frame in layer["frames"]:
        if not isinstance(frame, list) or len(frame) > 48:
            raise ValueError
        for row in frame:
            if not isinstance(row, list) or len(row) != 5 or not all(type(v) is int for v in row):
                raise ValueError
            x, y, w, h, score = row
            # Integer rounding in 1/10000ths permits a one-unit edge deviation.
            if not (0 < w <= 10000 and 0 < h <= 10000 and w - 1 <= 2*x <= 20001-w
                    and h - 1 <= 2*y <= 20001-h and layer["minScore"] <= score <= 10000):
                raise ValueError


def confirm_observations(plan, target, package):
    """Read only the enabled feeds from already paired, locally managed publishers."""
    from gateway.client import GatewayClient, GatewayUnavailable
    from gateway.watch_payload import identifier

    features = set(package.manifest.get("modules", ()))
    requested = [spec for spec in (
        ("fire-monitoring", "fire", "sensors", "消防点位"),
        ("equipment-monitoring", "video", "cameras", "监控通道"),
        ("vision-monitoring", "vision", "cameras", "识别通道"),
    ) if spec[0] in features]
    members = plan.gateway_groups.get(target.id, ())
    if not requested or not any(member.id in plan.field_queues for member in members):
        return {}
    checked = {label: set() for _, _, _, label in requested}
    bindings = plan.channel_bindings(target)
    for i, member in enumerate(members):
        name = member.id
        if name not in plan.field_queues:
            continue
        client = GatewayClient(target.id, plan.gateway_options(
            target, member, bindings.get(name), existing_only=True))
        query = dict(profile=package.manifest.get("profile") or "enterprise", index=i,
                     total=len(members), focus="", minutes=30)
        for _, view, field, label in requested:
            try:
                report = client.watch_source(dict(query, view=view))["payload"]
                rows = report[field]
                if not isinstance(rows, list):
                    raise ValueError
                for item in rows:
                    code = item["id"]
                    if (not identifier(code) or code in checked[label] or item.get("state") == "offline"
                            or type(item.get("time")) is not int):
                        raise ValueError
                    checked[label].add(code)
                    if field != "cameras":
                        continue
                    media = package.web / "patrol" / (code + ".mp4")
                    if item["source"] != "model" or not media.is_file() or not media.stat().st_size:
                        raise ValueError
                    if view == "vision":
                        track = client.watch_source(dict(query, view=view, focus=code))["payload"]["track"]
                        if (track["camera"] != code or not track["tracks"] or
                                any(track[key] != item[key] for key in ("frames", "fps", "width", "height")) or
                                any(len(series) not in (1, item["frames"]) for series in track["tracks"].values())):
                            raise ValueError
                        confirm_detector(media, item, track)
            except (GatewayUnavailable, ValueError, KeyError, TypeError, AttributeError) as exc:
                raise ValueError(f"{name} {label}校验未通过，请核对网关版本、巡检素材和上报状态") from exc
    if any(not items for items in checked.values()):
        raise ValueError("本机网关未返回已启用的消防或巡检数据")
    if "监控通道" in checked and "识别通道" in checked and checked["监控通道"] != checked["识别通道"]:
        raise ValueError("本站监控与识别通道不一致")
    return {label: len(rows) for label, rows in checked.items()}


def confirm_delivery(plan, target, *, before=None):
    reports = confirm_gateways(plan, target, before=before)
    confirm_running(plan, target)
    observed = confirm_observations(plan, target, plan.release_for(target))
    if observed:
        print("本机巡检核验通过  " + " · ".join(f"{label} {count}" for label, count in observed.items()))
    for name, current in reports.items():
        if "replayed" in current:
            delta = f"，切换期间补传 {current['replayed'] - before[name]['replayed']} 帧" if before else ""
            print(f"{name} 新实时帧已签收，待补传 0 帧{delta}")
        elif "receivedAt" in current:
            print(f"{name} 已核验现场新实时帧，现场队列需单独核验")
        else:
            print(f"{name} 接收服务正常，外部现场队列需单独核验")
    if not reports:
        print("本站无本机托管网关，未核验现场采集链路。")


def restore(plan, trial, target, pointer, original):
    old = plan.release_for(target)
    new = trial.release_for(target).manifest
    selected = read(pointer)
    if any(selected.get(k) != new[k] for k in ("projectId", "release", "digest")):
        raise ValueError("启动指针已被其他操作修改，未覆盖")
    verify(old.runtime.parent, old.manifest["projectId"], old.manifest["release"])
    pending = pointer.with_name(f".active-{uuid4().hex}.tmp")
    try:
        pending.write_bytes(original)
        pending.replace(pointer)
    finally:
        pending.unlink(missing_ok=True)

    worker = manager.records(plan.config, target.id).get(target.id)
    if worker and worker.get("signature") == trial.instance_signature(target):
        manager.stop(plan.config, target.id)
        worker = None
    if not worker:
        plan.validate_database(target)
        plan.start(target)
    confirm_running(plan, target, wait=12)


def upgrade(project_id, version, config, *, verify_only=False):
    config = Path(config).resolve()
    project, _ = folders(manager.ROOT, project_id)
    pointer = inside(project, "active.json")
    if not manager.runtime(config).is_dir():
        raise ValueError("没有本机管理进程运行记录，请先核对部署清单")
    with manager.exclusive(manager.runtime(config) / "manager.lock"):
        plan = manager.Deployment(config)
        target = next((s for s in plan.customers if plan.projects.get(s.id) == project_id), None)
        if not target:
            raise ValueError("部署清单未绑定该项目")
        original = pointer.read_bytes()
        old = plan.release_for(target).manifest
        if verify_only:
            if old["release"] != version:
                raise ValueError("当前运行版本与核验版本不一致，未切换")
            confirm_running(plan, target, wait=3)
            confirm_delivery(plan, target)
            print(f"{target.id} 运行复核通过  {project_id}@{version}  {old['digest']}")
            return
        if old["release"] == version:
            raise ValueError("目标版本已选定，无需切换")
        package = preflight_release(project_id, version, manager.ROOT)
        new = package.manifest
        if any(old.get("inventory", {}).get(k) != new.get("inventory", {}).get(k) for k in ("devices", "bindings")):
            raise ValueError("设备清单或网关绑定已变化，请安排本站网关联调，未切换")
        trial = plan.preflight_release(package)
        if (plan.channel_bindings(target) != trial.channel_bindings(target)
                or plan.simulator_tools(target) != trial.simulator_tools(target)):
            raise ValueError("采集设备、网关绑定或协议已变化，请安排本站网关联调，未切换")
        running = confirm_running(plan, target, wait=3)
        peers = {item["port"]: item for item in manager.records(config).values()}
        trial.paired_targets(target, peers, restart=False)
        before = confirm_gateways(plan, target, wait=4, fresh=False)
        confirm_observations(trial, target, package)
        backup = backup_database(plan, target, upgrade=new)
        print(f"业务库已备份到 {backup}", flush=True)
        if (manager.Deployment(config).signature != plan.signature or pointer.read_bytes() != original
                or confirm_running(plan, target)["run"] != running["run"]):
            raise ValueError("备份期间配置、指针或实例发生变化，未切换")
        confirm_gateways(plan, target, wait=4, before=before, fresh=False)
        activate_release(project_id, version, manager.ROOT, config=config)
        try:
            manager.stop(config, target.id)
            trial.start(target)
            confirm_running(trial, target, wait=12)
        except (Exception, KeyboardInterrupt) as failure:
            try:
                restore(plan, trial, target, pointer, original)
                confirm_delivery(plan, target, before=before)
            except Exception as recovery:
                raise ValueError(f"切换失败（{failure}），自动回退未确认（{recovery}）。请人工核对，业务库未覆盖。") from recovery
            raise ValueError(f"切换失败（{failure}），已恢复 {target.id} 原版本 {old['release']} 并确认健康。") from failure
        # A slow backlog is not a reason to restart an already healthy project.
        try:
            confirm_delivery(trial, target, before=before)
        except (ValueError, OSError, HTTPException) as exc:
            raise ValueError(f"{project_id}@{version} 已切换，采集验收未通过（{exc}）。保留当前版本，"
                             "请核对本站链路并加 --verify-only 复查。") from exc
        print(f"{target.id} 已确认健康  {project_id}@{version}  {new['digest']}")
        return backup


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="备份并切换一个已运行的本机客户项目，保留网关和其他实例。")
    parser.add_argument("project")
    parser.add_argument("version")
    parser.add_argument("--verify-only", action="store_true", help="只复核运行版本、现场实时帧或本机网关回执、巡检通道与本机队列，不切换版本")
    parser.add_argument("--config", type=Path, default=manager.DEFAULT_CONFIG)
    args = parser.parse_args()
    try:
        upgrade(args.project, args.version, args.config, verify_only=args.verify_only)
    except (OSError, ValueError, sqlite3.Error, HTTPException) as exc:
        parser.error(str(exc))
