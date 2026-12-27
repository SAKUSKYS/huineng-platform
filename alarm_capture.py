"""Freeze the triggering point as observed online, independently of decimated trends."""
from gateway.model import MEASURES
from gateway.protocol import FRESH_MS
from operations import STATION_ALARM_PREFIX


PATH = "/api/alarm-capture"
INDEX = "/api/alarm-captures"
ROUTES = (PATH, INDEX)
BEFORE, AFTER = 120_000, 300_000
RETENTION = 30 * 86_400_000
LIMIT = 5000  # A seven-minute window at the gateway's 100 ms interval has 4,201 readings.
PAGE = 30


def ensure_schema(db):
    db.execute("""CREATE TABLE IF NOT EXISTS alarm_capture (
        alarm_id INTEGER PRIMARY KEY, stream INTEGER NOT NULL, point TEXT NOT NULL,
        trigger_at INTEGER NOT NULL, since INTEGER NOT NULL, until_at INTEGER NOT NULL,
        version INTEGER, partial INTEGER NOT NULL, pending_gap INTEGER NOT NULL DEFAULT 0
    )""")
    db.execute("CREATE INDEX IF NOT EXISTS capture_active ON alarm_capture(stream, until_at)")
    db.execute("CREATE INDEX IF NOT EXISTS capture_point ON alarm_capture(point, alarm_id)")
    # Flapping rules and simultaneous thresholds share one copy of a reading.
    db.execute("""CREATE TABLE IF NOT EXISTS alarm_capture_sample (
        stream INTEGER NOT NULL, point TEXT NOT NULL, at INTEGER NOT NULL,
        value REAL NOT NULL, interrupted INTEGER NOT NULL,
        PRIMARY KEY(stream, point, at)
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS capture_age ON alarm_capture_sample(stream, at)")


_INSERT = "INSERT OR IGNORE INTO alarm_capture_sample VALUES (?,?,?,?,?)"


def _preceding(db, store, point, start, sent):
    # received_recent also holds late deliveries. Only received_frame proves
    # that the station saw this heartbeat live. The trigger is already in it.
    path = f'$."{point}"'
    rows = db.execute("""
        SELECT r.sent, json_extract(r.samples, ?), json_extract(r.samples, ?)
        FROM received_recent r CROSS JOIN received_frame f USING(stream, sent)
        WHERE r.stream=? AND r.sent BETWEEN ? AND ? ORDER BY r.sent
    """, (path + "[0]", path + "[1]" if store.mode == "ingest" else path,
          store.stream, start, sent))
    last = prior_sent = None
    missing = False
    for heartbeat, at, value in rows:
        if prior_sent is not None and heartbeat - prior_sent >= store.stale_ms:
            missing = True
        prior_sent = heartbeat
        if value is None:
            missing = True
            continue
        if store.mode == "simulation":
            at = heartbeat
        if at < start or at == last:
            continue
        yield store.stream, point, at, value, missing or (last is not None and at - last > store.stale_ms)
        last, missing = at, False


def record(db, store, frame, previous, watermark):
    """In the same live transaction as the event. Replays never call this."""
    stream, sent = store.stream, frame["sentAt"]
    previous = previous or {}
    version = frame.get("pointTableVersion", 0) if store.mode == "simulation" else None
    if version is not None and version != previous.get("pointTableVersion", 0):
        # Do not splice measurements with different scaling into a capture.
        db.execute("UPDATE alarm_capture SET until_at=? WHERE stream=? AND until_at>=?",
                   (sent - 1, stream, sent))
    # A new device reading may arrive behind its enclosing heartbeat.
    floor = sent - FRESH_MS if store.mode == "ingest" else sent
    active = {}
    for point, end, pending in db.execute("""SELECT point, max(until_at), max(pending_gap)
                        FROM alarm_capture WHERE stream=? AND until_at>=? GROUP BY point""", (stream, floor)):
        active[point] = end
        pair = frame["samples"].get(point)
        prior = previous.get("samples", {}).get(point)
        lost = sent - previous.get("sentAt", sent) >= store.stale_ms
        if pair and pair[0] <= end and (not prior or pair[0] > prior[0]):
            broken = bool(pending or lost or not prior or pair[0] - prior[0] > store.stale_ms)
            db.execute(_INSERT, (stream, point, *pair, broken))
            if pending:
                db.execute("""UPDATE alarm_capture SET pending_gap=0
                              WHERE stream=? AND point=? AND until_at>=?""", (stream, point, floor))
        elif pair and prior and pair[0] == prior[0] and lost and not pending:
            # A reconnect can carry the old measurement. Break at the next new one.
            db.execute("""UPDATE alarm_capture SET pending_gap=1
                          WHERE stream=? AND point=? AND until_at>=?""", (stream, point, floor))

    events = db.execute("""
        SELECT id, point_id, start FROM simulation_alarm a JOIN received_alarm r ON r.alarm_id=a.id
        WHERE a.id>? AND r.stream=? AND a.point_id IS NOT NULL
    """, (watermark, stream))
    for alarm, point, trigger in events:
        if point not in store._review_points():
            continue
        start = trigger - BEFORE
        # The first device measurement may predate the first enclosing frame.
        # Its timestamp is eligible even when the ring lacks the full prelude.
        earlier = db.execute("""SELECT 1 FROM received_recent CROSS JOIN received_frame USING(stream,sent)
                                WHERE stream=? AND sent<=? LIMIT 1""", (stream, start)).fetchone()
        if version is not None:
            cut = db.execute("""SELECT max(sent) FROM received_table_version
                                WHERE stream=? AND sent BETWEEN ? AND ?""", (stream, start, trigger)).fetchone()[0]
            if cut is not None:
                start = cut
        db.execute("""INSERT INTO alarm_capture
                      (alarm_id, stream, point, trigger_at, since, until_at, version, partial)
                      VALUES (?,?,?,?,?,?,?,?)""",
                   (alarm, stream, point, trigger, start, trigger + AFTER, version, not earlier))
        if active.get(point, -1) < trigger:
            db.executemany(_INSERT, _preceding(db, store, point, start, sent))
        active[point] = trigger + AFTER

    # Bound catch-up work after a long shutdown. Samples are shared, so keep
    # the leading two minutes until the last possible event using them expires.
    cutoff = sent - RETENTION
    db.execute("""DELETE FROM alarm_capture WHERE alarm_id IN (
                    SELECT alarm_id FROM alarm_capture WHERE stream=? AND until_at<? LIMIT 128
                )""", (stream, cutoff))
    db.execute("""DELETE FROM alarm_capture_sample WHERE (stream, point, at) IN (
                    SELECT stream, point, at FROM alarm_capture_sample
                    WHERE stream=? AND at<? LIMIT 1024
                )""", (stream, cutoff - BEFORE - AFTER))


def read(db, store, alarm_id, point, trigger, unit, now):
    stream = store.stream
    gateway, received = db.execute("SELECT gateway, received_at FROM received_stream WHERE id=?",
                                   (stream,)).fetchone()
    latest = store.latest_frame(db)
    reading = latest and latest["samples"].get(point)
    fresh = bool(reading and 0 <= now - latest["sentAt"] < store.stale_ms
                 and 0 <= now - reading[0] < FRESH_MS)
    start, end = trigger - BEFORE, trigger + AFTER
    result = dict(alarmId=STATION_ALARM_PREFIX + str(alarm_id), point=point, unit=unit,
                  gatewayId=gateway, source=store.mode, triggerAt=trigger, start=start, end=end,
                  generatedAt=now, lastReceivedAt=received, stale=not fresh, samples=[],
                  state="unavailable", pointTableVersion=None, truncated=False)
    bounds = db.execute("""SELECT since, until_at, version, partial FROM alarm_capture
                           WHERE alarm_id=? AND stream=? AND point=? AND trigger_at=?""",
                        (alarm_id, stream, point, trigger)).fetchone()
    if not bounds or now > trigger + RETENTION:
        return result
    since, until, version, partial = bounds
    before = db.execute("""SELECT at, value, interrupted FROM alarm_capture_sample
                           WHERE stream=? AND point=? AND at>=? AND at<?
                           ORDER BY at DESC LIMIT ?""", (stream, point, since, trigger, LIMIT + 1)).fetchall()
    after = db.execute("""SELECT at, value, interrupted FROM alarm_capture_sample
                          WHERE stream=? AND point=? AND at BETWEEN ? AND ?
                          ORDER BY at LIMIT ?""", (stream, point, trigger, until, LIMIT + 1)).fetchall()
    if not after or after[0][0] != trigger:
        return result
    # If traffic exceeds the supported rate, retain the neighbourhood of the
    # trigger on both sides. Never silently downsample or infer missing values.
    keep = min(len(before), max(LIMIT * BEFORE // (BEFORE + AFTER), LIMIT - len(after)))
    rows = list(reversed(before[:keep])) + after[:LIMIT - keep]
    grace = FRESH_MS if store.mode == "ingest" else 0
    result.update(state="recording" if until == end and now <= end + grace else "closed",
                  pointTableVersion=version,
                  truncated=bool(partial or since > start or until < end or len(before) + len(after) > LIMIT),
                  samples=[dict(time=t, value=v, breakBefore=bool(index and gap))
                           for index, (t, v, gap) in enumerate(rows)])
    return result


def directory(db, stores, allowed, names, days, before, point, now):
    """Use the trigger sample, never a current value, for each entry in the index."""
    visible = {store.stream: store._review_points() & allowed for store in stores}
    cutoff = now - days * 86_400_000
    args = [cutoff, before, *visible]
    match = ""
    if point:
        match = " AND c.point=?"
        args.append(point)
    # Walk newest events first and seek the matching sample by its primary
    # key. Starting with the much larger sample table would sort the month
    # before yielding even the first event in a page.
    index = "INDEXED BY capture_point" if point else "NOT INDEXED"
    rows = db.execute(f"""
        SELECT c.alarm_id, c.stream, c.point, c.trigger_at, a.level, a.device, a.message, s.gateway, p.value
        FROM alarm_capture c {index}
        CROSS JOIN received_stream s ON s.id=c.stream
        CROSS JOIN received_alarm r ON r.alarm_id=c.alarm_id AND r.stream=c.stream
        CROSS JOIN simulation_alarm a ON a.id=c.alarm_id AND a.point_id=c.point AND a.start=c.trigger_at
        CROSS JOIN alarm_capture_sample p ON p.stream=c.stream AND p.point=c.point AND p.at=c.trigger_at
        WHERE c.trigger_at>=? AND c.alarm_id<? AND c.stream IN ({','.join('?' for _ in visible)}){match}
        ORDER BY c.alarm_id DESC
    """, args)
    items = []
    cursor = None
    for alarm, stream, key, trigger, level, device, message, gateway, value in rows:
        if key not in visible[stream]:
            continue
        if len(items) == PAGE:
            cursor = items[-1]["id"]
            break
        dev, measure = key.split(".")
        items.append(dict(id=STATION_ALARM_PREFIX + str(alarm), pointId=key, start=trigger,
                          device=names.get(dev, device), message=message, level=level,
                          gatewayId=gateway, unit=MEASURES[measure][1], value=value))
    return dict(generatedAt=now, days=days, items=items, nextBefore=cursor)
