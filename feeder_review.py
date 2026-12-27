"""Read-only voltage and switch evidence in device time."""

from collections import deque
import math

from gateway.model import DEVICE_NAMES
from gateway.protocol import FRESH_MS
from received_samples import BUCKET


DAY = 86_400_000
EVENT_LIMIT = 300
VERSION_LIMIT = 1024
# One voltage instrument per feeder, matching the edges retained in ReceivedSamples.
# Only the original distribution diagram has a known inferred upstream path.
CIRCUITS = {
    "hv-in": (None, None),
    "hv-pt": ("hv-in", "hv-pt.uab"),
    "hv-t1": ("hv-in", None),
    "hv-spare": ("hv-in", None),
    "in1": ("hv-t1", "in1.u"),
    **{f"out{i}": ("in1", f"out{i}.vab") for i in range(1, 5)},
}


def _history(db, store, point, start, end, live, limit):
    """Merge one bounded series. Replay can replace a synthetic missing marker."""
    params = (store.stream, point, start, end, limit + 1)
    rows = dict(db.execute("""
        SELECT time,value FROM received_sample WHERE stream=? AND point=?
        AND time BETWEEN ? AND ? ORDER BY time DESC LIMIT ?
    """, params))
    cutoff = start
    if len(rows) > limit:
        cutoff = rows.popitem()[0] + 1
    if live and start <= live[0] <= end:
        # The current bucket need not have been flushed yet.
        rows[live[0]] = live[1]
    if store.mode == "ingest":
        replay = db.execute("""
            SELECT time,0,value FROM received_ingest_replay WHERE stream=? AND point=?
            AND time BETWEEN ? AND ? ORDER BY time DESC LIMIT ?
        """, params)
    else:
        replay = db.execute("""
            SELECT d.sent,d.slot,json_extract(s.readings, '$[' || d.slot || ']')
            FROM received_delivery d INDEXED BY received_replays LEFT JOIN received_series s
            ON s.stream=d.stream AND s.batch=d.batch AND s.point=?
            WHERE d.stream=? AND d.batch IS NOT NULL AND d.sent BETWEEN ? AND ?
            ORDER BY d.sent DESC LIMIT ?
        """, (point, store.stream, start, end, limit + 1))
    recovered = set()
    for index, (at, slot, value) in enumerate(replay):
        if index == limit:
            cutoff = max(cutoff, at + 1)
            break
        if slot is not None:
            rows[at] = value
        # Legacy batches only tagged readings already in the sample table.
        if rows.get(at) is not None:
            recovered.add(at)
    return rows, recovered, cutoff


def _valid(value, switch):
    if type(value) not in (float, int) or not math.isfinite(value):
        return False
    return value in (0, 1) if switch else value >= 0


def _statistics(device, point, rows, recovered, cutoff, versions, stale_ms):
    """Count only intervals with unbroken evidence, without extrapolating endpoints."""
    switch = point.endswith(".s")
    recent = deque(maxlen=EVENT_LIMIT + 1)
    opens = closes = outages = outage_ms = up_ms = backfills = 0
    previous = zero = None
    before = None
    interrupted = False
    changes = iter(versions)
    changed = next(changes, None)

    def finish(restored=None, replay=False, gap=False):
        nonlocal zero, outages, outage_ms
        first, last, preceded, broken, includes_replay = zero
        confirmed = preceded and first != last and restored is not None
        duration = (restored if restored is not None else last) - first
        if confirmed:
            outages += 1
            outage_ms += duration
        recent.append(dict(device=device, point=point, start=first, end=restored, durationMs=duration,
                           kind="outage" if confirmed else "uncertain", value=0,
                           reason="voltage" if confirmed else "gap" if broken or gap else "boundary",
                           backfill=includes_replay or replay))
        zero = None

    for at in sorted(rows):
        if at < cutoff:
            continue
        value = rows[at]
        valid = _valid(value, switch)
        replay = at in recovered
        # Live data is compacted by BUCKET; replay samples retain device time.
        # An explicit gap or a changed point table always breaks continuity.
        elapsed = stale_ms if replay or before in recovered else stale_ms + BUCKET
        if not valid or (before is not None and (
                at - before > elapsed or (changed is not None and changed <= at))):
            if zero:
                finish(gap=True)
            interrupted = True
            before = previous = None
        while changed is not None and changed <= at:
            changed = next(changes, None)
        if not valid:
            continue
        backfills += replay
        if switch:
            if before is not None and previous != value:
                opens += value == 0
                closes += value == 1
                recent.append(dict(device=device, point=point, start=at, end=at, durationMs=0,
                                   kind="close" if value else "open", reason="switch",
                                   backfill=replay or before in recovered, value=int(value)))
        else:
            if before is not None and previous > 0:
                up_ms += at - before
            if value == 0:
                if zero:
                    first, _, preceded, broken, includes_replay = zero
                    zero = (first, at, preceded, broken, includes_replay or replay)
                else:
                    zero = (at, at, before is not None, interrupted, replay or before in recovered)
            elif zero:
                finish(at, replay)
        before, previous, interrupted = at, value, False
    if zero:
        finish()
    stats = (dict(opens=opens, closes=closes) if switch else
             dict(outages=outages, outageMs=outage_ms, observedMs=up_ms + outage_ms))
    return stats, recent, backfills


def _snapshot(db, store, start, now):
    gateway, received, deadline = db.execute("""
        SELECT gateway,received_at,deadline FROM received_stream WHERE id=?
    """, (store.stream,)).fetchone()
    frame = store.latest_frame(db)
    versions = [row[0] for row in db.execute("""
        SELECT sent FROM received_table_version WHERE stream=?
        AND sent BETWEEN ? AND ? ORDER BY sent DESC LIMIT ?
    """, (store.stream, start, now, VERSION_LIMIT + 1))]
    versions.reverse()
    online = bool(frame and deadline and now < deadline and 0 <= now - frame["sentAt"] < store.stale_ms)
    return gateway, received, online, (frame or {}).get("samples", {}), store.last_valid(db, frame), versions


def review(db, stores, permitted, names, now, days, template):
    """Read all series in the caller's snapshot. Never infer a fault from switch position."""
    if type(days) is not int or days not in (1, 7):
        raise ValueError("供电分析仅支持 1 天或 7 天")
    start = now - days * DAY
    # Normal retention is 8,640 compacted readings/day plus exact edges.
    limit = 10_000 * days + 1024
    owners = {}
    for store in stores:
        scope = store._review_points() & permitted
        for device, (_, voltage) in CIRCUITS.items():
            if voltage in scope or f"{device}.s" in scope:
                # Duplicate ownership is ambiguous. Do not mix clocks or streams.
                owners[device] = (store, scope) if device not in owners else None
    devices, events, streams = [], [], {}
    partial = False
    for device, (parent, voltage) in CIRCUITS.items():
        if not owners.get(device):
            continue
        store, scope = owners[device]
        if store.stream not in streams:
            streams[store.stream] = _snapshot(db, store, start, now)
        gateway, received, online, samples, last, versions = streams[store.stream]
        partial |= len(versions) > VERSION_LIMIT
        switch = f"{device}.s"
        switch = switch if switch in scope else None
        voltage = voltage if voltage in scope else None
        row = dict(id=device, name=names.get(device) or DEVICE_NAMES[device],
                   parent=parent if template and owners.get(parent) else None,
                   gatewayId=gateway, source=store.mode, lastReceivedAt=received, stale=True,
                   voltagePoint=voltage, unit="kV" if voltage == "hv-pt.uab" else "V" if voltage else "",
                   voltage=None, voltageTime=None, switchPoint=switch, switchState=None, switchTime=None,
                   opens=0, closes=0, outages=0, outageMs=0, observedMs=0, coverage=None,
                   reliability=None, backfillCount=0)
        fields = ((voltage, "voltage", "voltageTime"), (switch, "switchState", "switchTime"))
        for point, field, stamp in fields:
            if not point:
                continue
            live = samples.get(point)
            if online and live and 0 <= now - live[0] < FRESH_MS and _valid(live[1], point == switch):
                row[field], row[stamp], row["stale"] = live[1], live[0], False
            rows, recovered, cutoff = _history(db, store, point, start, now, live, limit)
            partial |= cutoff > start
            if len(versions) > VERSION_LIMIT:
                cutoff = max(cutoff, versions[0])
            stats, recent, replay = _statistics(device, point, rows, recovered, cutoff,
                                                versions, store.stale_ms)
            row.update(stats)
            row["backfillCount"] += replay
            events.extend(recent)
        if row["stale"]:
            for point, field, stamp in fields:
                if point in last and last[point][0] <= now and _valid(last[point][1], point == switch):
                    row[stamp], row[field] = last[point]
        if voltage:
            observed = row["observedMs"]
            row["coverage"] = 100 * observed / (now - start)
            if observed:
                row["reliability"] = 100 * (observed - row["outageMs"]) / observed
        devices.append(row)
    events.sort(key=lambda event: event["start"], reverse=True)
    return dict(generatedAt=now, start=start, end=now, days=days, template=bool(template),
                truncated=partial or len(events) > EVENT_LIMIT, partial=partial, devices=devices,
                events=events[:EVENT_LIMIT])
