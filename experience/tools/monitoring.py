"""Add read-only gateway observations to the public replays produced by replay.py."""

import argparse
import json
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from experience.tools.replay import PROJECTS
from gateway.local_controls import SWITCH_POINTS
from gateway.watch_source import PROFILES, _fire, _video


def record_events(history, timestamp, events):
    events.sort(key=lambda row: row["time"], reverse=True)
    if not history or history[-1]["events"] != events:
        history.append(dict(timestamp=timestamp, events=events))


def observations(site, sample):
    project_id, profile = PROJECTS[site]
    base = sample["telemetry"]
    if (base["source"] != "simulation" or base["delivery"]["mode"] != "simulation"
            or base["site"]["projectId"] != project_id):
        raise ValueError("仅支持公开示例项目的仿真网关回放")
    devices = {point["id"].partition(".")[0] for point in base["points"]}
    channels = base["delivery"].get("channels") or [base["delivery"]]
    zones = PROFILES[profile or "enterprise"]
    sources = []
    # Match StationWatch's distribution of cameras across the project's gateways.
    for index, channel in enumerate(channels):
        gateway = channel["gatewayId"]
        bindings = [b for b in base["site"].get("bindings", []) if b["gatewayId"] == gateway]
        sources.append((gateway, zones[index::len(channels)], bindings))

    sensors, cameras, frames = [], [], []
    trends, tracks = {}, {}
    fire_events, vision_events = [], []
    for snapshot in [base, *sample["frames"]]:
        timestamp = snapshot["timestamp"]
        values, alarms, visits = [], [], []
        for gateway, group, bindings in sources:
            fire = _fire(group, timestamp, "", 30)
            video = _video(group, timestamp, "", vision=True, bindings=bindings)
            alarms.extend(fire["events"])
            visits.extend(video["events"])
            values.extend([p["value"], p["state"]] for p in fire["sensors"])
            if frames:
                continue
            # Metadata, historical samples and detection tracks are immutable for this loop.
            for point in fire["sensors"]:
                sensors.append(dict(point, gatewayId=gateway))
                key = point["id"]
                trends[key] = {minutes: _fire(group, timestamp, key, minutes)["trend"]["samples"]
                               for minutes in (30, 360, 1440)}
            for camera in video["cameras"]:
                key = camera["id"]
                cameras.append(dict(camera, gatewayId=gateway,
                                    devices=[d for d in camera["devices"] if d in devices]))
                tracks[key] = _video(group, timestamp, key, vision=True, bindings=bindings)["track"]
        if len(values) != len(sensors):
            raise ValueError("消防采样与测点目录不一致")
        frames.append(dict(timestamp=timestamp, values=values))
        record_events(fire_events, timestamp, alarms)
        record_events(vision_events, timestamp, visits)
    return dict(sensors=sensors, cameras=cameras, frames=frames, trends=trends, tracks=tracks,
                fireEvents=fire_events, visionEvents=vision_events, switches=sorted(SWITCH_POINTS))


def export_monitoring(output):
    for site in PROJECTS:
        sample = json.loads((output / f"{site}.json").read_bytes())
        data = observations(site, sample)
        (output / f"monitoring-{site}.json").write_text(
            json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="从公开示例的仿真网关导出消防和巡检回放")
    parser.add_argument("outdir", type=Path)
    export_monitoring(parser.parse_args().outdir)
