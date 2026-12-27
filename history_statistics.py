"""Transactional point statistics over accepted samples, independent of plot decimation."""

from datetime import date
from math import fsum
from struct import Struct

from gateway.protocol import FRESH_MS
from monitoring import MINUTE, HOUR, DAY


MINUTE_DAYS = 31
HOUR_DAYS = 400
STEPS = {1: MINUTE, 7: HOUR, 30: HOUR, 90: DAY, 365: DAY}

# For device input the same timestamp may be carried by several heartbeats.
# Keep one compact receipt per new reading for the replay horizon, even when a
# subsequent sample replaces it in the ten-second chart. Offsets are in ms:
# 0..59999 within this minute and 0..29999 before its original live heartbeat.
_RECEIPT = Struct("<HHd")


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


def query(store, point, unit, days, until, now):
    if point not in store.catalog or (store.point_scope is not None and point not in store.point_scope):
        raise ValueError("请选择本站测点。")
    start, end, step = _range(days, until, now)
    width = min(step, HOUR)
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
    reading = frame and frame["samples"].get(point)
    fresh = bool(reading and 0 <= now - frame["sentAt"] < store.stale_ms and 0 <= now - reading[0] < FRESH_MS)
    groups = {}
    for row in rows:
        bucket = start + (row[0] - start) // step * step
        groups.setdefault(bucket, []).append(row)
    buckets = [dict(time=t, **_summary(groups.get(t))) for t in range(start, end, step)]
    return dict(point=point, unit=unit, source=store.mode, gatewayId=gateway, days=days, stepMs=step,
                start=start, end=end, generatedAt=now, lastReceivedAt=received, stale=not fresh,
                summary=_summary(rows), buckets=buckets)
