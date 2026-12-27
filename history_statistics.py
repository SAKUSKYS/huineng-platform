"""Transactional point statistics over accepted samples, independent of plot decimation."""

from bisect import bisect_left
from datetime import date
from functools import lru_cache
from itertools import groupby, pairwise
import json
from math import fsum
from struct import Struct

from gateway.protocol import FRESH_MS
from monitoring import MINUTE, HOUR, DAY


RECEIPT_RETENTION = 168 * HOUR
MINUTE_DAYS = 31
HOUR_DAYS = 400
STEPS = {1: MINUTE, 7: HOUR, 30: HOUR, 90: DAY, 365: DAY}

# For device input the same timestamp may be carried by several heartbeats.
# Keep one compact receipt per new reading for the replay horizon, even when a
# subsequent sample replaces it in the ten-second chart. Offsets are in ms:
# 0..59999 within this minute and 0..29999 before its original live heartbeat.
_RECEIPT = Struct("<HHd")
_OFFSET = Struct("<H")


def ensure_schema(db):
    # The hot pages contain the whole minute/hour, not scattered pages for each
    # point. Single-point reads seek by the full primary key for each time slot.
    db.execute("""
        CREATE TABLE IF NOT EXISTS history_bucket (
            stream INTEGER NOT NULL, step INTEGER NOT NULL, bucket INTEGER NOT NULL,
            point TEXT NOT NULL, n INTEGER NOT NULL CHECK(n>0),
            replayed INTEGER NOT NULL CHECK(replayed BETWEEN 0 AND n),
            total REAL NOT NULL, low REAL NOT NULL, high REAL NOT NULL,
            low_at INTEGER NOT NULL, high_at INTEGER NOT NULL,
            first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
            PRIMARY KEY(stream, step, bucket, point)
        ) WITHOUT ROWID
    """)
    db.execute("""
        CREATE TABLE IF NOT EXISTS history_device_receipt (
            stream INTEGER NOT NULL, minute INTEGER NOT NULL, point TEXT NOT NULL,
            entries BLOB NOT NULL, PRIMARY KEY(stream, minute, point)
        ) WITHOUT ROWID
    """)


def remember_live(db, stream, sent, readings):
    db.executemany("""
        INSERT INTO history_device_receipt VALUES (?, ?, ?, ?)
        ON CONFLICT(stream, minute, point) DO UPDATE SET
            entries=CAST(entries || excluded.entries AS BLOB)
    """, ((stream, at - at % MINUTE, point, _RECEIPT.pack(at % MINUTE, sent - at, value))
          for point, at, value in readings))


def live_receipt(db, stream, point, at):
    row = db.execute("""SELECT entries FROM history_device_receipt
                        WHERE stream=? AND minute=? AND point=?""",
                     (stream, at - at % MINUTE, point)).fetchone()
    if row:
        for offset, delay, value in _RECEIPT.iter_unpack(row[0]):
            if offset == at % MINUTE:
                return value, at + delay
    return None


def accumulate(db, stream, readings, *, replay=False):
    """Caller owns the receipt transaction. Missing readings never enter a bucket."""
    db.executemany("""
        INSERT INTO history_bucket VALUES (?,?,?,?,1,?,?,?,?,?,?,?,?)
        ON CONFLICT(stream, step, bucket, point) DO UPDATE SET
            n=n+1, replayed=replayed+excluded.replayed, total=total+excluded.total,
            low=min(low, excluded.low), high=max(high, excluded.high),
            low_at=CASE WHEN excluded.low < low OR (excluded.low=low AND excluded.low_at < low_at)
                        THEN excluded.low_at ELSE low_at END,
            high_at=CASE WHEN excluded.high > high OR (excluded.high=high AND excluded.high_at < high_at)
                         THEN excluded.high_at ELSE high_at END,
            first_at=min(first_at, excluded.first_at), last_at=max(last_at, excluded.last_at)
    """, ((stream, step, at - at % step, point, replay, value, value, value, at, at, at, at)
          for point, at, value in readings for step in (MINUTE, HOUR)))


def reclassify(db, stream, samples):
    """A recovered, earlier heartbeat proves an existing live value originated offline."""
    db.executemany("""
        UPDATE history_bucket SET replayed=replayed+1
        WHERE stream=? AND step=? AND bucket=? AND point=?
    """, ((stream, step, at - at % step, point)
          for point, at in samples for step in (MINUTE, HOUR)))


def midnight(timestamp):
    return (timestamp + 8 * HOUR) // DAY * DAY - 8 * HOUR


def prune(db, stream, sent, replay_window):
    # Bounded work on the live path, including after a long stop or a large clock jump.
    today = midnight(sent)
    for step, days in ((MINUTE, MINUTE_DAYS), (HOUR, HOUR_DAYS)):
        cutoff = today - (days - 1) * DAY
        db.execute("""
            DELETE FROM history_bucket WHERE (stream, step, bucket, point) IN (
              SELECT stream, step, bucket, point FROM history_bucket
              WHERE stream=? AND step=? AND bucket<? LIMIT 2048
            )
        """, (stream, step, cutoff))
    db.execute("""
        DELETE FROM history_device_receipt WHERE (stream, minute, point) IN (
          SELECT stream, minute, point FROM history_device_receipt
          WHERE stream=? AND minute<=? LIMIT 2048
        )
    """, (stream, sent - replay_window - MINUTE))


def _range(days, until, now):
    if type(days) is not int or days not in STEPS:
        raise ValueError("统计时段无效。")
    today = midnight(now)
    last = today
    if until is not None:
        try:
            chosen = date.fromisoformat(until)
            if chosen.isoformat() != until:
                raise ValueError
            last = (chosen - date(1970, 1, 1)).days * DAY - 8 * HOUR
        except (TypeError, ValueError):
            raise ValueError("结束日期须为 YYYY-MM-DD。") from None
    start = last - (days - 1) * DAY
    retention = MINUTE_DAYS if days == 1 else HOUR_DAYS
    if last > today or start < today - (retention - 1) * DAY:
        raise ValueError(f"完整统计区间须在最近 {retention} 个自然日内。")
    return start, min(last + DAY, now + 1), STEPS[days]


def _summary(rows):
    # Each row is bucket, n, replayed, total, low, high, low_at, high_at, first_at, last_at.
    if not rows:
        return dict(count=0, backfillCount=0, min=None, max=None, minAt=None, maxAt=None,
                    avg=None, firstAt=None, lastAt=None)
    count = sum(r[1] for r in rows)
    low = min(rows, key=lambda r: (r[4], r[6]))
    high = max(rows, key=lambda r: (r[5], -r[7]))
    return dict(count=count, backfillCount=sum(r[2] for r in rows),
                min=low[4], max=high[5], minAt=low[6], maxAt=high[7],
                avg=fsum(r[3] for r in rows) / count,
                firstAt=min(r[8] for r in rows), lastAt=max(r[9] for r in rows))


def query(store, point, unit, days, until, now, *, hour=None):
    if point not in store.catalog or (store.point_scope is not None and point not in store.point_scope):
        raise ValueError("请选择本站测点。")
    start, end, step = _range(days, until, now)
    if hour is not None:
        if days != 1 or type(hour) is not int or not 0 <= hour < 24:
            raise ValueError("单小时查询仅支持单日内的 0 至 23 时。")
        start += hour * HOUR
        if start >= end:
            raise ValueError("所选时段尚未开始。")
        end = min(end, start + HOUR)
    width = min(step, HOUR)
    reader = getattr(store, "history_reader", None)
    route = reader.route() if reader else None
    with store.read() as db:
        db.execute("BEGIN")
        gateway, received = db.execute("SELECT gateway, received_at FROM received_stream WHERE id=?",
                                       (store.stream,)).fetchone()
        frame = store.latest_frame(db)
        # At most 8,760 hourly index probes for a year. Never scan all other
        # station points, or infer observations from pre-launch demo history.
        rows = db.execute("""
            WITH RECURSIVE slots(t) AS (
                SELECT ? UNION ALL SELECT t+? FROM slots WHERE t+?<?
            )
            SELECT b.bucket,b.n,b.replayed,b.total,b.low,b.high,b.low_at,b.high_at,b.first_at,b.last_at
            FROM slots CROSS JOIN history_bucket b
            WHERE b.stream=? AND b.step=? AND b.bucket=slots.t AND b.point=?
        """, (start, width, width, end, store.stream, width, point)).fetchall()
        if reader:
            request = reader.snapshot(db, route, store.stream, gateway, store.mode, point, start, end, width)
    metadata = {}
    if reader:
        rows, metadata["storage"] = reader.select(route, request, rows)
    reading = frame and frame["samples"].get(point)
    fresh = bool(reading and 0 <= now - frame["sentAt"] < store.stale_ms and 0 <= now - reading[0] < FRESH_MS)
    groups = {}
    for row in rows:
        bucket = start + (row[0] - start) // step * step
        groups.setdefault(bucket, []).append(row)
    buckets = [dict(time=t, **_summary(groups.get(t))) for t in range(start, end, step)]
    return dict(point=point, unit=unit, source=store.mode, gatewayId=gateway, days=days, stepMs=step,
                start=start, end=end, generatedAt=now, lastReceivedAt=received, stale=not fresh,
                summary=_summary(rows), buckets=buckets, **metadata)


def _minute_counts(db, store, points, start, end):
    """Read a bounded day. Each per-hour query sorts at most 60 rows per point."""
    # Earliest evidence is limited to the allowed points. A gateway that has
    # never sent an in-scope sample has no defensible observation window.
    previous = db.execute(f"""
        SELECT 1 FROM history_bucket WHERE stream=? AND step=? AND bucket<?
        AND point IN ({','.join('?' for _ in points)}) LIMIT 1
    """, (store.stream, HOUR, start, *points)).fetchone()
    observed = start if previous else None
    slots = []
    for hour in range(start, end, HOUR):
        # One unique row per point/minute. Sixty bits fit in a signed SQLite
        # integer. Read the entire station once, without transferring all raw
        # values to Python or opening a connection per monitored point.
        rows = db.execute("""
            SELECT point, SUM(n), SUM(replayed),
                   SUM(1 << ((bucket / 60000) % 60)),
                   SUM((replayed > 0) << ((bucket / 60000) % 60)), MIN(first_at), MAX(last_at)
            FROM history_bucket
            WHERE stream=? AND step=? AND bucket>=? AND bucket<?
            GROUP BY point
        """, (store.stream, MINUTE, hour, min(end, hour + HOUR)))
        for point, count, replayed, mask, replay_mask, first, last in rows:
            if point not in points:
                continue
            if observed is None or observed >= hour:
                earliest = hour + ((mask & -mask).bit_length() - 1) * MINUTE
                observed = min(observed, earliest) if observed is not None else earliest
            slots.append((point, hour, count, replayed, mask, replay_mask, first, last))
    return observed, slots


def _device_minutes(db, stream, points, start, end):
    # Only the timestamp bytes are needed. Many points share a sample clock.
    # Cache their interval pattern for this query, never readings or identities.
    @lru_cache(maxsize=128)
    def pattern(offsets):
        return _pattern([x for (x,) in _OFFSET.iter_unpack(offsets)])

    live = iter(db.execute("""
        SELECT minute,point,entries FROM history_device_receipt
        WHERE stream=? AND minute>=? AND minute<? ORDER BY minute,point
    """, (stream, start, end)))
    replay = iter(db.execute("""
        SELECT time,point FROM received_ingest_replay
        WHERE stream=? AND time>=? AND time<? ORDER BY time
    """, (stream, start, end)))
    row, recovered = next(live, None), next(replay, None)
    for minute in range(start, end, MINUTE):
        # Merge a reclassified live receipt and its replay only once. Work
        # minute by minute to bound memory even after a whole day of replays.
        late = {}
        while recovered and recovered[0] < minute + MINUTE:
            at, point = recovered
            if point in points:
                late.setdefault(point, []).append(at - minute)
            recovered = next(replay, None)
        while row and row[0] == minute:
            _, point, entries = row
            if point in points:
                offsets = memoryview(entries).cast('H')[::_RECEIPT.size // 2].tobytes()
                if point in late:
                    times = {x for (x,) in _OFFSET.iter_unpack(offsets)}
                    times.update(late.pop(point))
                    yield point, minute, _pattern(sorted(times))
                else:
                    yield point, minute, pattern(offsets)
            row = next(live, None)
        for point, times in late.items():
            yield point, minute, _pattern(times)


def _pattern(times):
    return len(times), times[0], times[-1], [(a, b) for a, b in pairwise(times) if b - a >= FRESH_MS]


def _interval(result, before, after):
    if before is None or after - before < FRESH_MS:
        return
    result["count"] += 1
    pair = [before, after]
    latest = result["latest"]
    latest.insert(0, pair)
    del latest[8:]
    longest = result["longest"]
    if not longest or after - before >= longest[1] - longest[0]:
        result["longest"] = pair


def _empty_intervals():
    return dict(count=0, latest=[], longest=None)


def device_clock(store):
    # Within the receipt horizon new readings are append-only. The complete
    # scoped hour slots (including counts) are the cache key. A late sample
    # invalidates its hour. Never share a cache across streams or installations.
    @lru_cache(maxsize=24)
    def read_hour(slots, end):
        start = slots[0][1]
        points = {r[0] for r in slots}
        first, last, counts = {}, {}, dict.fromkeys(points, 0)
        gaps = {p: _empty_intervals() for p in points}
        with store.read() as db:
            db.execute("BEGIN")
            for p, minute, (n, a, b, pairs) in _device_minutes(db, store.stream, points, start, end):
                counts[p] += n
                first.setdefault(p, minute + a)
                _interval(gaps[p], last.get(p), minute + a)
                for left, right in pairs:
                    _interval(gaps[p], minute + left, minute + right)
                last[p] = minute + b
        return first, last, counts, gaps
    return read_hour


def _combine(row, part):
    if not part["count"]:
        return
    row["count"] += part["count"]
    row["latest"] = (part["latest"] + row["latest"])[:8]
    a, b = part["longest"]
    longest = row["longest"]
    if not longest or b - a >= longest[1] - longest[0]:
        row["longest"] = [a, b]


def _previous_times(db, store, start, now):
    cutoff = now - RECEIPT_RETENTION
    if start < midnight(now) + DAY - RECEIPT_RETENTION:
        return None
    return dict(db.execute("""
        SELECT point, MAX(last_at) FROM history_bucket
        WHERE stream=? AND step=? AND bucket>=? AND bucket<? AND last_at>=?
        GROUP BY point
    """, (store.stream, HOUR, cutoff - cutoff % HOUR, start, cutoff)))


def _sample_intervals(store, slots, start, end, previous):
    """Completed intervals by the day of the next reading, after replay repair."""
    if previous is None:
        return None
    totals = {}
    for point, _, count, *_ in slots:
        totals[point] = totals.get(point, 0) + count
    result = dict(thresholdMs=FRESH_MS, byPoint={}, incomplete=[])
    if not totals:
        return result
    incomplete = set()
    gaps = {p: _empty_intervals() for p in totals}
    if store.mode == "simulation":
        # Simulation frames with data have one validated clock for the entire
        # catalog. Exclude explicit empty frames. Replays retain the same clock.
        with store.read() as db:
            times = [r[0] for r in db.execute("""
                SELECT sent FROM received_delivery WHERE stream=? AND sent>=? AND sent<? AND offline=0
                ORDER BY sent
            """, (store.stream, start, end))]
        # A station may have been upgraded, or a point added, mid-day.
        # Frame records can predate the first observation for this point.
        # Verify both endpoints and the count before sharing a frame clock.
        schedules = {}
        for point, _, n, *_, first, last in slots:
            lo = bisect_left(times, first)
            hi = lo + n
            if hi > len(times) or times[lo] != first or times[hi-1] != last:
                incomplete.add(point)
                continue
            if (lo, hi) not in schedules:
                shared = _empty_intervals()
                for a, b in pairwise(times[lo:hi]):
                    _interval(shared, a, b)
                schedules[lo, hi] = shared
            _interval(gaps[point], previous.get(point), first)
            _combine(gaps[point], schedules[lo, hi])
            previous[point] = last
    else:
        # Keep the writer unblocked between hours. Match each detail read
        # against the authoritative minute snapshot. Concurrent backfill or
        # incomplete older records must never produce an inferred interval.
        for hour, selections in groupby(slots, key=lambda s: s[1]):
            scoped = tuple(selections)
            first, last, counts, found = store.device_clock(scoped, min(hour + HOUR, end))
            for p, _, count, *_, begin, finish in scoped:
                if counts[p] != count or (first[p], last[p]) != (begin, finish):
                    incomplete.add(p)
                    continue
                _interval(gaps[p], previous.get(p), first[p])
                _combine(gaps[p], found[p])
                previous[p] = last[p]
    result["incomplete"] = sorted(incomplete)
    result["byPoint"] = {p: row for p, row in gaps.items() if row["count"] and p not in incomplete}
    return result


def _quality_rows(points, observed, end, slots, fresh):
    size = (end - observed) // MINUTE if observed is not None else 0
    rows = {p: dict(point=p, count=0, backfillCount=0, stale=p not in fresh, minutes=bytearray(b"0" * size))
            for p in sorted(points)}
    for point, hour, count, replayed, mask, replay_mask, *_ in slots:
        row = rows[point]
        row["count"] += count
        row["backfillCount"] += replayed
        # Minute zero is the lowest bit. Only expose minutes within the
        # observation window, excluding the minute currently in progress.
        offset = (hour - observed) // MINUTE
        markers = bytearray(f"{mask:060b}"[::-1], "ascii")
        while replay_mask:
            bit = replay_mask & -replay_mask
            markers[bit.bit_length() - 1] = ord("2")
            replay_mask -= bit
        row["minutes"][max(0, offset):offset + 60] = markers[max(0, -offset):size - offset]
    for row in rows.values():
        row["minutes"] = row["minutes"].decode("ascii")
    return list(rows.values())


def signal(stores, scope, point, now):
    """Recent live frames only. Device-to-frame lag includes collection delay."""
    owners = [s for s in stores if point in scope and point in s._review_points()]
    if len(owners) != 1:
        raise KeyError(point)
    store = owners[0]
    start = now - 5 * MINUTE
    with store.read() as db:
        db.execute("BEGIN")
        gateway, received = db.execute("SELECT gateway,received_at FROM received_stream WHERE id=?",
                                       (store.stream,)).fetchone()
        path = '$."' + point + '"'
        rows = db.execute("""SELECT sent,json_extract(samples,?) FROM received_recent
            CROSS JOIN received_frame USING(stream,sent)
            WHERE stream=? AND sent BETWEEN ? AND ? ORDER BY sent DESC LIMIT 3001""",
                          (path, store.stream, start, now)).fetchall()
        versions = [r[0] for r in db.execute("""SELECT sent FROM received_table_version
            WHERE stream=? AND sent BETWEEN ? AND ? ORDER BY sent""", (store.stream,start,now))]
    result = dict(point=point, source=store.mode, gatewayId=gateway, lastReceivedAt=received,
                  generatedAt=now, start=start, frames=min(len(rows),3000), truncated=len(rows)>3000,
                  stale=True, samples=0, missing=0, repeated=0, backwards=0, gaps=0, changeCount=0,
                  longestFlat=None, largestStep=None, maxLag=None, latest=None)
    last = sent_before = flat = None
    for sent, raw in reversed(rows[:3000]):
        if sent_before is not None and (sent-sent_before >= store.stale_ms or
                bisect_left(versions,sent+1) != bisect_left(versions,sent_before+1)):
            if sent-sent_before >= store.stale_ms:
                result["gaps"] += 1
            last = flat = None
        sent_before = sent
        result["stale"] = True
        if raw is None:
            result["missing"] += 1
            last = flat = None
            continue
        at, value = (sent, raw) if store.mode == "simulation" else json.loads(raw)
        lag = sent-at
        if result["maxLag"] is None or abs(lag) > abs(result["maxLag"]["ms"]):
            result["maxLag"] = dict(sent=sent, at=at, ms=lag)
        if lag < 0 or lag >= FRESH_MS:
            result["missing"] += 1
            last = flat = None
            continue
        result["latest"] = dict(time=at,value=value)
        result["stale"] = now-sent >= store.stale_ms or now-at >= FRESH_MS
        if last and at == last[0]:
            result["repeated"] += 1
            continue
        if last and at < last[0]:
            result["backwards"] += 1
            last = flat = None
        result["samples"] += 1
        if last and last[1] != value:
            result["changeCount"] += 1
            delta = value - last[1]
            if result["largestStep"] is None or abs(delta) > abs(result["largestStep"]["delta"]):
                result["largestStep"] = dict(start=last[0], end=at, before=last[1], after=value, delta=delta)
            flat = None
        if flat is None:
            flat = at
        elif not result["longestFlat"] or at-flat > result["longestFlat"]["ms"]:
            result["longestFlat"] = dict(start=flat, end=at, value=value, ms=at-flat)
        last = (at,value)
    return result


def quality(stores, scope, day, now):
    """Station-wide minute coverage from a single read snapshot of the project database."""
    start, until, _ = _range(1, day, now)
    end = min(until, now - now % MINUTE)
    pending = []
    with stores[0].read() as db:
        db.execute("BEGIN")
        for store in stores:
            points = store.catalog & scope
            if store.point_scope is not None:
                points = points & store.point_scope
            if not points:
                continue
            gateway, received = db.execute("SELECT gateway,received_at FROM received_stream WHERE id=?",
                                           (store.stream,)).fetchone()
            frame = store.latest_frame(db)
            connected = bool(frame and 0 <= now - frame["sentAt"] < store.stale_ms)
            fresh = {p for p, pair in frame["samples"].items()
                     if 0 <= now - pair[0] < FRESH_MS} if connected else set()
            observed, slots = _minute_counts(db, store, points, start, end)
            info = dict(gatewayId=gateway, source=store.mode, lastReceivedAt=received,
                        connected=connected, observedFrom=observed)
            pending.append((store, info, points, slots, fresh, _previous_times(db, store, start, now)))
    # Release the snapshot before inspecting device receipt clocks.
    channels = [dict(info, points=_quality_rows(points, info["observedFrom"], end, slots, fresh),
                     intervals=_sample_intervals(store, slots, start, end, previous))
                for store, info, points, slots, fresh, previous in pending]
    return dict(start=start, end=end, generatedAt=now, channels=channels)
