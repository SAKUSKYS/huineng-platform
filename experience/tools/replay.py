"""Build the static experience from the public demo projects and the gateway model.

Run from the assembled platform with
    python -B -X utf8 experience/tools/replay.py <outdir>

All times are Unix milliseconds on a fixed simulation clock. The first full
snapshot defines the point order for both arrays. The compact format is only
for complete, synchronous, good-quality samples from that same simulation.
"""

import argparse
from datetime import datetime
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

from gateway.catalog import instance_bindings, point_ids, validate_inventory
from gateway.energy import power_balance
from gateway.model import DEVICE_NAMES, POINT_IDS, bound_values, sampled_values
from gateway.protocol import FRESH_MS, valid_reading
from gateway_receiver import STALE_MS, format_snapshot
from monitoring import BEIJING, DAY, DEMAND_HISTORY_STEP, HOUR, beijing_day, report_metrics
from received_samples import ENERGY_BUCKET, RETENTION, power_summary


PROJECTS = {
    "enterprise": ("enterprise-demo", None),
    "power": ("power-room", "distribution"),
    "solar": ("solar-station", "solar"),
    "storage": ("storage-station", "storage"),
}
START_MS = int(datetime(2026, 6, 16, 11, tzinfo=BEIJING).timestamp() * 1000)
INTERVAL_MS = 2_000
FRAME_COUNT = 120
# The detailed 24 h history includes every point. Keep older readings in
# columns so a seven-day query only needs to expand its own meter or array.
WEEKLY = (".p", ".pdc", ".irr", ".soc", ".soh", ".vmin", ".vmax", ".tmin", ".tmax", ".insulation")


def _project(profile):
    # Only these checked-in public manifests, never a release, deployment or
    # station database. Do not accept paths or copy a whole manifest to JSON.
    project_id, expected = PROJECTS[profile]
    path = ROOT / "projects" / project_id / "project.json"
    project = json.loads(path.read_text(encoding="utf-8"))
    if project["projectId"] != project_id or project.get("profile") != expected:
        raise ValueError(f"示例项目不匹配 {project_id}")
    if expected:
        validate_inventory(project["inventory"], expected)
    elif "inventory" in project:
        raise ValueError("综合示例应使用完整仿真网关目录")
    return project


def _energy(profile, timestamp, values):
    # Export only the measurements visible in this profile. In particular,
    # the two bound inverters differ from the enterprise gateway's PV array.
    if profile == "enterprise":
        data = power_balance(values["in1.p"], values["pv1.p"], values["ess1.p"], values["ess1.soc"])
    elif profile == "power":
        data = {"loadKw": values["in1.p"]}
    elif profile == "solar":
        data = {"solarKw": round(sum(v for p, v in values.items() if p.endswith(".p")), 3)}
    else:
        data = {"batteryKw": values["ess1.p"], "soc": values["ess1.soc"]}
    return {"timestamp": timestamp, **data}


def _delivery(gateway_id, start_ms):
    # History is a separate simulation query, not a count of received frames.
    return dict(gatewayId=gateway_id, mode="simulation", intervalMs=INTERVAL_MS,
                staleMs=STALE_MS, freshMs=FRESH_MS, connected=True, frames=1,
                sentAt=start_ms, firstSampleAt=start_ms, lastReceivedAt=start_ms)


def _rollup(point, archive, history, current):
    """Use the platform's day-to-date integration and time-weighted kW means.

    Only the current quarter and later ones can change during replay. Store
    the closed prefix once, including nulls where the platform found gaps.
    """
    pairs = list(zip(archive["times"], archive["points"][point]))
    pairs.extend(history)
    first = current[0][0] // ENERGY_BUCKET
    states = []
    for timestamp, value in current:
        pairs.append((timestamp, value))
        result = power_summary(pairs, timestamp, DEMAND_HISTORY_STEP, storage=point.startswith("ess"))
        trend = result.pop("trend")
        if not states:
            closed = trend[:-1]
        changed = timestamp // ENERGY_BUCKET - first + 1
        states.append(dict(result, tail=trend[-changed:]))
    return dict(closed=closed, states=states)


def build_replay(profile, *, start_ms=START_MS):
    """Return one JSON-ready replay. No network, server or database required."""
    project = _project(profile)
    inventory = project.get("inventory", {})
    devices = inventory.get("devices", DEVICE_NAMES)
    bindings = inventory.get("bindings", [])
    excluded = set(inventory.get("excludePoints", []))
    channels = {}
    if bindings:
        gateways = list(dict.fromkeys(b["gatewayId"] for b in bindings))
        channels = instance_bindings(inventory, gateways)
        names = {b["deviceId"]: b["name"] for b in bindings}
        catalog = point_ids(devices)
    else:
        names = DEVICE_NAMES
        catalog = POINT_IDS
    ids = tuple(p for p in catalog if p.partition(".")[0] in devices and p not in excluded)

    def acquire(timestamp, selected=ids):
        if channels:
            raw = {}
            for group in channels.values():
                raw.update(bound_values(timestamp, group))
        else:
            raw = sampled_values(timestamp, "normal")
        samples = {p: (timestamp, raw[p]) for p in selected}
        snapshot = format_snapshot(timestamp, "normal", samples, 0, "simulation",
                                   point_ids=selected, device_names=names)
        for point in snapshot["points"]:
            if point["quality"] != "good" or not valid_reading(point["id"], point["value"], devices=devices):
                raise ValueError(f"无法压缩无效或告警测点 {point['id']} @ {timestamp}")
        snapshot["energy"] = _energy(profile, timestamp, {p: raw[p] for p in selected})
        return snapshot

    def compact(timestamp):
        snapshot = acquire(timestamp)
        return dict(timestamp=timestamp, values=[p["value"] for p in snapshot["points"]],
                    energy=snapshot["energy"])

    telemetry = acquire(start_ms)
    telemetry["site"] = dict(id=inventory.get("siteId"), name=inventory.get("name", project["name"]),
                             instanceId=f"replay-{profile}", projectId=project["projectId"],
                             release=project["initialRelease"])
    owners = {b["deviceId"]: b["gatewayId"] for b in bindings}
    for point in telemetry["points"]:
        point["lastValid"] = dict(time=start_ms, value=point["value"])
        point["staleReason"] = None
        if channels:
            point["gatewayId"] = owners[point["id"].partition(".")[0]]
    if channels:
        telemetry["site"]["bindings"] = bindings
        deliveries = [dict(_delivery(key, start_ms), devices=[b["deviceId"] for b in group])
                      for key, group in channels.items()]
        telemetry["delivery"] = dict(_delivery(gateways[0], start_ms), channels=deliveries, frames=len(channels))
    else:
        telemetry["delivery"] = _delivery(f"replay-{profile}", start_ms)
    frames = [compact(start_ms + i * INTERVAL_MS) for i in range(1, FRAME_COUNT + 1)]
    history = [compact(t) for t in range(start_ms - DAY, start_ms, DEMAND_HISTORY_STEP)]
    weekly = tuple(p for p in ids if p.endswith(WEEKLY))
    archive = dict(times=list(range(start_ms - RETENTION, start_ms - DAY, DEMAND_HISTORY_STEP)),
                   points={p: [] for p in weekly}, energy={})
    for timestamp in archive["times"]:
        row = acquire(timestamp, weekly)
        for point in row["points"]:
            archive["points"][point["id"]].append(point["value"])
        for key, value in row["energy"].items():
            if key != "timestamp":
                archive["energy"].setdefault(key, []).append(value)

    # The distribution incomer already includes its downstream loads.
    # Solar totals are summed from individually rounded inverter results.
    summaries = {}
    for i, point in enumerate(ids):
        if point != "in1.p" and not (point.startswith(("pv", "ess")) and point.endswith(".p")):
            continue
        past = [(r["timestamp"], r["values"][i]) for r in history]
        current = [(start_ms, telemetry["points"][i]["value"])]
        current.extend((r["timestamp"], r["values"][i]) for r in frames)
        summaries[point] = _rollup(point, archive, past, current)
    return dict(telemetry=telemetry, frames=frames, history=history, archive=archive, summaries=summaries)


def _write(path, payload):
    path.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
                    encoding="utf-8")


def _reports(name, replay, history):
    """Build the small report index separately. Hourly details are read on demand."""
    base, archive = replay["telemetry"], replay["archive"]
    segment = history["segments"][-1]
    start = segment["start"]
    step = segment["stepMs"]
    size = DAY // step
    items = []
    for i, point in enumerate(base["points"]):
        point_id = point["id"]
        if not point_id.endswith(".p"):
            continue
        values = segment["points"][point_id] + archive["points"][point_id]
        values.extend(row["values"][i] for row in replay["history"])
        values.append(point["value"])
        for offset in range(90):
            at = start + offset * DAY
            window = values[offset * size:(offset + 1) * size + 1]
            rows = [dict(time=at + j * step, value=value) for j, value in enumerate(window)]
            metrics = report_metrics(rows, at, storage=point_id.startswith("ess"))
            del metrics["hours"]
            # This ID is local to the demo index. The generation time is the
            # replay anchor, not a claim that scheduled jobs ran in the past.
            number = (list(PROJECTS).index(name) + 1) * 100000 + offset * 1000 + i
            items.append(dict(id=number, date=beijing_day(at).isoformat(), pointId=point_id,
                              pointName=point["device"]+" 有功功率", stationName=base["site"]["name"],
                              source=base["source"], trigger="replay", generatedAt=base["timestamp"],
                              stepMs=step, status="ready" if metrics["coveredMs"] else "empty",
                              message="依据仿真网关回放自动生成", **metrics))
    return dict(projectId=base["site"]["projectId"], source=base["source"],
                items=sorted(items, key=lambda r: r["id"], reverse=True))


def _export_history(output, replays):
    """Separate lazy assets. Every column index denotes one actual model run.

    One shared unbound gateway produces the enterprise, power-room and storage
    readings. The solar station has its own two rated inverter bindings.
    The final seven days already live in each site's replay.
    """
    midnight = START_MS - (START_MS + 8 * HOUR) % DAY
    fine = midnight - 90 * DAY
    segments = [(midnight - 365 * DAY, fine, HOUR), (fine, START_MS - RETENTION, DEMAND_HISTORY_STEP)]
    histories = {}
    for name, replay in replays.items():
        snapshot = replay["telemetry"]
        ids = [p["id"] for p in snapshot["points"] if p["id"].endswith(WEEKLY)]
        histories[name] = dict(source=snapshot["source"], projectId=snapshot["site"]["projectId"],
                               segments=[dict(start=left, end=right, stepMs=step, points={p: [] for p in ids})
                                         for left, right, step in segments])
    bindings = replays["solar"]["telemetry"]["site"]["bindings"]
    for index, (left, right, step) in enumerate(segments):
        # Do not format or serialize thousands of duplicate point descriptors.
        columns = {name: data["segments"][index]["points"] for name, data in histories.items()}
        for timestamp in range(left, right, step):
            common = sampled_values(timestamp, "normal")
            inverters = bound_values(timestamp, bindings)
            for name, points in columns.items():
                source = inverters if name == "solar" else common
                for point, values in points.items():
                    values.append(source[point])
    for name, data in histories.items():
        _write(output / f"{name}-history.json", data)
        _write(output / f"{name}-reports.json", _reports(name, replays[name], data))


def export_replays(outdir):
    """Write each public replay and its separately loadable longer history."""
    output = Path(outdir)
    output.mkdir(parents=True, exist_ok=True)
    replays = {}
    for profile in PROJECTS:
        replays[profile] = build_replay(profile)
        _write(output / f"{profile}.json", replays[profile])
    _export_history(output, replays)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="从仿真网关离线生成四个公开示例项目的回放样本")
    parser.add_argument("outdir", type=Path)
    export_replays(parser.parse_args().outdir)
