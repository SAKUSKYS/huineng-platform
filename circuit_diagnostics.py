"""Evidence for individual circuits. Site-specific ratings are never inferred."""

import math

from feeder_review import CIRCUITS, DAY, VERSION_LIMIT, _history, _snapshot
from gateway.model import DEVICE_NAMES, MEASURES
from gateway.protocol import FRESH_MS, valid_reading
from received_samples import BUCKET


MEASURES_USED = ("temp", "i", "kva", "unbi", "thdi", "thdu", "f", "s")


def _summarize(point, rows, recovered, cutoff, versions, stale_ms, period):
    """Left-endpoint integration. Never pair transitions across a break."""
    switch = point.endswith(".s")
    count = backfills = observed = loaded = 0
    opens = closes = cycles = 0
    pending_close = False
    area = squared = 0.0
    peak = minimum = maximum = prior = before = None
    changes = iter(versions)
    change = next(changes, None)
    for at in sorted(rows):
        if at < cutoff:
            continue
        value = rows[at]
        contiguous = (before is not None and (change is None or change > at)
                      and at - before <= stale_ms + (0 if at in recovered or before in recovered else BUCKET))
        while change is not None and change <= at:
            change = next(changes, None)
        if not contiguous:
            pending_close = False
        if not valid_reading(point, value):
            before = None
            continue
        count += 1
        backfills += at in recovered
        if contiguous:
            elapsed = at - before
            observed += elapsed
            if switch:
                if value != prior:
                    if value == 1:
                        closes += 1
                        pending_close = True
                    else:
                        opens += 1
                        cycles += pending_close
                        pending_close = False
            else:
                area += prior * elapsed
                squared += prior * prior * elapsed
                if prior > 0:
                    loaded += elapsed
        if maximum is None or value > maximum:
            maximum, peak = value, at
        if minimum is None or value < minimum:
            minimum = value
        before, prior = at, value
    result = dict(point=point, observedMs=observed, coverage=100 * observed / period,
                  samples=count, backfillCount=backfills)
    if switch:
        result.update(opens=opens, closes=closes, cycles=cycles)
    else:
        result.update(minimum=minimum, maximum=maximum, peakAt=peak,
                      mean=area / observed if observed else None,
                      rms=math.sqrt(squared / observed) if observed else None)
        if point.endswith(".kva"):
            result.update(loadedMs=loaded, loadedRms=math.sqrt(squared / loaded) if loaded else None)
    return result


def review(db, stores, permitted, names, now, days, template, device):
    if type(days) is not int or days not in (1, 7):
        raise ValueError("设备诊断仅支持 1 天或 7 天")
    if not isinstance(device, str) or device not in CIRCUITS:
        raise KeyError("未找到回路")
    _, voltage = CIRCUITS[device]
    owners = []
    for store in stores:
        scope = store._review_points() & permitted
        if voltage in scope or f"{device}.s" in scope:
            owners.append((store, scope))
    if len(owners) != 1:
        raise KeyError("未找到回路")
    store, scope = owners[0]
    start = now - days * DAY
    gateway, received, online, live, last, versions = _snapshot(db, store, start, now)
    partial = len(versions) > VERSION_LIMIT
    metrics = []
    switching = transformer = None
    measures = (*MEASURES_USED, voltage.partition(".")[2]) if voltage else MEASURES_USED
    for measure in measures:
        point = f"{device}.{measure}"
        if point not in scope:
            continue
        rows, recovered, cutoff = _history(db, store, point, start, now, live.get(point),
                                          10_000 * days + 1024)
        partial |= cutoff > start
        if len(versions) > VERSION_LIMIT:
            cutoff = max(cutoff, versions[0])
        stat = _summarize(point, rows, recovered, cutoff, versions, store.stale_ms, now - start)
        at, value = last.get(point, (None, None))
        if not at or at > now or not valid_reading(point, value):
            at = value = None
        stat.update(current=value, sampleAt=at,
                    stale=not (online and point in live and at and now - at < FRESH_MS))
        if measure == "s":
            switching = stat
            continue
        if measure == "kva" and device in ("in1", "hv-t1"):
            transformer = point
        label, unit = MEASURES[measure]
        stat.update(label=label, unit=unit)
        metrics.append(stat)
    stale = not any(not m["stale"] for m in metrics) and (not switching or switching["stale"])
    return dict(device=device, name=names.get(device) or DEVICE_NAMES[device], gatewayId=gateway,
                source=store.mode, start=start, end=now, generatedAt=now, days=days,
                lastReceivedAt=received, stale=stale, partial=partial, metrics=metrics,
                switching=switching, transformerPoint=transformer, template=bool(template))
