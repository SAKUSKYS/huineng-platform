"""Committed gateway telemetry and read-only pre-launch history for station demos."""

from bisect import bisect_left
from contextlib import closing, nullcontext
from hashlib import sha256
from heapq import merge
import json
import sqlite3

from gateway.local_controls import SWITCH_POINTS
from gateway.model import DEVICE_NAMES, POINT_IDS
from gateway.point_table import EDITABLE
from gateway.protocol import FRESH_MS, KNOWN_POINTS, now_ms, valid_reading
from monitoring import CURRENT_RULES, DEMAND_HISTORY_STEP, HISTORY_STEPS, HOUR, STATION, ensure_alarm_schema
from operations import STATION_ALARM_PREFIX
import station_rules
import calculated_points
import alarm_capture
import history_statistics as statistics_store


RETENTION = statistics_store.RECEIPT_RETENTION
BUCKET = min(HISTORY_STEPS.values())
ENERGY_BUCKET = HOUR // 4
RECENT_LOAD_MS = 5 * 60_000
MAX_RECENT_FRAMES = 3001  # Five minutes at 100 ms, including both endpoints.
REVIEW_LIMIT = 20  # Also fits the original gateway's 16 KiB signed reply limit.
BATCH_LIMIT = 20
COUNT_FIELDS = ("total", "written", "duplicate", "expired", "skipped")
LOAD_MEASURES = ("i", "ia", "ib", "ic", "p", "q", "kva", "pf")
LOAD_EDGES = {switch: frozenset(f"{device}.{measure}"
                                for device in (switch.split(".")[0], "in1", "hv-in", "hv-t1")
                                for measure in LOAD_MEASURES)
              for switch in SWITCH_POINTS}
LOAD_POINTS = frozenset().union(*LOAD_EDGES.values())


def _fingerprint(frame):
    # Full signed content, independent of JSON key order or whitespace. Live
    # samples may already have been compacted when a lost ACK is retried.
    payload = json.dumps(frame, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return sha256(payload.encode()).digest()


def _point_review(frames, received, scope, new_frames, outcomes):
    """Count sample occurrences, not frames, inferred gaps or simulation energy totals."""
    counts = dict(written=0, duplicate=0, expired=0, skipped=0)
    by_reason = {key: [] for key in ("expired", "duplicate", "written")}
    for frame in frames:
        sent = frame["sentAt"]
        for point, (at, _) in frame["samples"].items():
            if point not in scope:
                counts["skipped"] += 1
                continue
            # A previously signed frame is a retry, never a fresh insert.
            reason = outcomes.get((sent, point), "written" if sent in new_frames else "duplicate")
            counts[reason] += 1
            if len(by_reason[reason]) < REVIEW_LIMIT:
                by_reason[reason].append(dict(pointId=point, time=at, sentAt=sent, reason=reason))
    details = [item for group in by_reason.values() for item in group][:REVIEW_LIMIT]
    total = sum(counts.values())
    return dict(receivedAt=received, total=total, **counts, details=details,
                truncated=len(details) < total - counts["skipped"])


def _mark_backfill(samples, receipts, key):
    for sample in samples:
        if sample[key] in receipts:
            sample.update(backfilled=True, receivedAt=receipts[sample[key]])


def _energy_chart(samples):
    """Keep real endpoints, extrema and both sides of gaps at chart density."""
    if len(samples) <= 2 * RETENTION // ENERGY_BUCKET:
        return samples
    indices = {0, len(samples) - 1}
    low, high = {}, {}
    for i, sample in enumerate(samples):
        if not sample.get("backfilled"):
            indices.add(i)
        if i:
            prior = samples[i - 1]
            if (prior["timestamp"] // ENERGY_BUCKET != sample["timestamp"] // ENERGY_BUCKET
                    or sample.get("gapBefore") or sample.get("backfilled") != prior.get("backfilled")):
                indices.update((i - 1, i))
                indices.update(low.values())
                indices.update(high.values())
                low.clear()
                high.clear()
        for key in ("solarKw", "batteryKw", "gridKw", "loadKw", "soc"):
            if key in sample:
                if key not in low or sample[key] < samples[low[key]][key]:
                    low[key] = i
                if key not in high or sample[key] > samples[high[key]][key]:
                    high[key] = i
    indices.update(low.values())
    indices.update(high.values())
    return [samples[i] for i in sorted(indices)]


def _demo_times(start, end, first, step=DEMAND_HISTORY_STEP):
    return range((start + step - 1) // step * step, min(end + 1, first), step)


def power_summary(samples, timestamp, max_interval, *, storage=False):
    """Quarter-hour mean kW and Beijing day-to-date kWh from adjacent readings only."""
    day = 24 * HOUR
    midnight = timestamp - (timestamp + 8 * HOUR) % day
    buckets = [[0, 0.0] for _ in range(RETENTION // ENERGY_BUCKET)]
    first = timestamp // ENERGY_BUCKET - len(buckets) + 1
    periods = [[0, 0.0, 0.0] for _ in range(2)]
    for (left, prior), (right, after) in zip(samples, samples[1:]):
        duration = right - left
        if prior is None or after is None or not 0 < duration <= max_interval:
            continue
        # Meter and PV readings use trapezoids. A converter command holds its
        # signed setpoint until the next observation (positive is discharge).
        slope = 0 if storage else (after - prior) / duration
        start = max(first * ENERGY_BUCKET, left)
        while start < min(timestamp, right):
            index = start // ENERGY_BUCKET - first
            end = min(timestamp, right, (first + index + 1) * ENERGY_BUCKET)
            if start < timestamp - day < end:
                end = timestamp - day
            mean = prior + slope * ((start - left) + (end - start) / 2)
            area = mean * (end - start)
            buckets[index][0] += end - start
            buckets[index][1] += area
            period = 0 if start >= midnight else 1 if midnight - day <= start < timestamp - day else None
            if period is not None:
                periods[period][0] += end - start
                periods[period][1] += max(0, -area) / HOUR
                periods[period][2] += max(0, area) / HOUR
            start = end

    def energy(duration, charge, discharge):
        return dict(energyKwh=round(discharge - charge, 3) if duration and not storage else None,
                    chargeKwh=round(charge, 3) if duration and storage else None,
                    dischargeKwh=round(discharge, 3) if duration and storage else None,
                    coverage=duration / (timestamp - midnight) if timestamp > midnight else 0)

    return dict(today=energy(*periods[0]), yesterday=energy(*periods[1]),
                trend=[round(area / duration, 3) if duration else None for duration, area in buckets])


class ReceivedSamples:
    def __init__(self, documents, gateway_id, mode, *, stale_ms=8000, gateway=None, devices=(), point_ids=POINT_IDS,
                 route=None):
        self.documents = documents
        self.gateway = gateway
        self.mode = mode
        if mode == "ingest":
            self.device_clock = statistics_store.device_clock(self)
        self.stale_ms = stale_ms
        self.devices = devices
        self.catalog = frozenset(point_ids)
        self.point_scope = self.catalog if devices else None
        self.review_scope = self.catalog
        self.station_rules_enabled = not devices
        self.energy_points = {}
        self.demo_incomer = False
        with documents.write() as db:
            ensure_alarm_schema(db)
            station_rules.ensure_schema(db)
            calculated_points.ensure_schema(db)
            alarm_capture.ensure_schema(db)
            statistics_store.ensure_schema(db)
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_stream (
                    id INTEGER PRIMARY KEY, gateway TEXT NOT NULL, mode TEXT NOT NULL,
                    frame TEXT, received_at INTEGER, deadline INTEGER,
                    UNIQUE (gateway, mode)
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_frame (
                    stream INTEGER NOT NULL, sent INTEGER NOT NULL, seq INTEGER NOT NULL,
                    PRIMARY KEY (stream, sent)
                ) WITHOUT ROWID
            """)
            # Keep the live sequence and watchdog completely independent of
            # replays. Only replay rows have a batch and a receipt timestamp.
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_delivery (
                    stream INTEGER NOT NULL, sent INTEGER NOT NULL, digest BLOB NOT NULL,
                    batch INTEGER, received_at INTEGER, offline INTEGER NOT NULL, slot INTEGER,
                    PRIMARY KEY (stream, sent)
                ) WITHOUT ROWID
            """)
            if not any(r[1] == "slot" for r in db.execute("PRAGMA table_info(received_delivery)")):
                db.execute("ALTER TABLE received_delivery ADD COLUMN slot INTEGER")
            # Version zero is implicit for legacy simulation frames. Store only
            # transitions, leaving the delivery schema and old hashes unchanged.
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_table_version (
                    stream INTEGER NOT NULL, sent INTEGER NOT NULL, version INTEGER NOT NULL,
                    PRIMARY KEY (stream, sent)
                ) WITHOUT ROWID
            """)
            # Keep just the latest new batch and latest expiry per stream.
            # A separate table preserves older runtimes' positional INSERTs.
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_point_review (
                    stream INTEGER NOT NULL, kind TEXT NOT NULL, received_at INTEGER NOT NULL,
                    scope BLOB NOT NULL, review TEXT NOT NULL, PRIMARY KEY (stream, kind)
                ) WITHOUT ROWID
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_batch_counts (
                    stream INTEGER NOT NULL, batch INTEGER NOT NULL, received_at INTEGER NOT NULL,
                    first_sent INTEGER NOT NULL, frames INTEGER NOT NULL, scope BLOB NOT NULL,
                    total INTEGER NOT NULL, written INTEGER NOT NULL, duplicate INTEGER NOT NULL,
                    expired INTEGER NOT NULL, skipped INTEGER NOT NULL, PRIMARY KEY (stream, batch)
                ) WITHOUT ROWID
            """)
            # One compact array per instrument and signed batch. An indexed
            # point query never has to decode all instruments at the station.
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_series (
                    stream INTEGER NOT NULL, batch INTEGER NOT NULL, point TEXT NOT NULL,
                    readings TEXT NOT NULL, PRIMARY KEY (stream, batch, point)
                ) WITHOUT ROWID
            """)
            db.execute("""CREATE INDEX IF NOT EXISTS received_replays
                          ON received_delivery(stream, sent, batch, received_at)
                          WHERE batch IS NOT NULL""")
            # Earlier builds allowed only one observation per quarter hour.
            # Preserve all streams while enabling exact outage boundaries.
            legacy_energy = any(row[1] == "bucket" for row in db.execute("PRAGMA table_info(received_energy)"))
            if legacy_energy:
                db.execute("ALTER TABLE received_energy RENAME TO received_energy_by_bucket")
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_energy (
                    stream INTEGER NOT NULL, time INTEGER NOT NULL, energy TEXT NOT NULL,
                    PRIMARY KEY (stream, time)
                ) WITHOUT ROWID
            """)
            if legacy_energy:
                db.execute("INSERT INTO received_energy SELECT stream, time, energy FROM received_energy_by_bucket")
                db.execute("DROP TABLE received_energy_by_bucket")
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_load (
                    stream INTEGER NOT NULL, sent INTEGER NOT NULL, value REAL,
                    PRIMARY KEY (stream, sent)
                ) WITHOUT ROWID
            """)
            if devices:
                # Simulation records synchronous power. A field heartbeat only
                # supplies explicit gap markers; actual readings use device time.
                if mode == "ingest":
                    db.execute("""CREATE INDEX IF NOT EXISTS history_power_receipts
                                  ON history_device_receipt(stream, point, minute)
                                  WHERE point GLOB '*.p'""")
                db.execute("""
                    CREATE TABLE IF NOT EXISTS received_power (
                        stream INTEGER NOT NULL, point TEXT NOT NULL, time INTEGER NOT NULL,
                        value REAL, PRIMARY KEY (stream, point, time)
                    ) WITHOUT ROWID
                """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_recent (
                    stream INTEGER NOT NULL, sent INTEGER NOT NULL, samples TEXT NOT NULL,
                    PRIMARY KEY (stream, sent)
                ) WITHOUT ROWID
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_sample (
                    stream INTEGER NOT NULL, point TEXT NOT NULL, time INTEGER NOT NULL,
                    value REAL, edge INTEGER NOT NULL, PRIMARY KEY (stream, point, time)
                ) WITHOUT ROWID
            """)
            # Device time can differ between points in the same heartbeat.
            # Prepare the schema even when a project starts in simulator mode.
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_ingest_replay (
                    stream INTEGER NOT NULL, point TEXT NOT NULL, time INTEGER NOT NULL,
                    value REAL NOT NULL, received_at INTEGER NOT NULL,
                    PRIMARY KEY (stream, point, time)
                ) WITHOUT ROWID
            """)
            # Keep provenance outside received_sample so older, pinned runtimes
            # can still insert their original five-column rows after a rollback.
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_ingest_origin (
                    stream INTEGER NOT NULL, point TEXT NOT NULL, time INTEGER NOT NULL,
                    first_sent INTEGER NOT NULL, PRIMARY KEY (stream, point, time)
                ) WITHOUT ROWID
            """)
            # Current readings already live in received_stream. Only keep the
            # previous live observation when a point drops out of that frame.
            db.execute("""
                CREATE TABLE IF NOT EXISTS received_last_live (
                    stream INTEGER NOT NULL, point TEXT NOT NULL, time INTEGER NOT NULL,
                    value REAL NOT NULL, PRIMARY KEY (stream, point)
                ) WITHOUT ROWID
            """)
            db.execute("""CREATE INDEX IF NOT EXISTS ingest_replay_age
                          ON received_ingest_replay(stream, time)""")
            db.execute("CREATE INDEX IF NOT EXISTS open_alarm ON simulation_alarm(point_id) WHERE end IS NULL")
            db.execute("INSERT OR IGNORE INTO received_stream(gateway, mode) VALUES (?, ?)", (gateway_id, mode))
            self.stream = db.execute("SELECT id FROM received_stream WHERE gateway=? AND mode=?",
                                     (gateway_id, mode)).fetchone()[0]
            latest = self.latest_frame(db)
            # A device with the same ID on a replacement bus must not inherit
            # a previous address's samples, timeout state or alarm history.
            if route is not None or db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='received_channel'").fetchone():
                db.execute("""CREATE TABLE IF NOT EXISTS received_channel (
                    stream INTEGER PRIMARY KEY, customer TEXT NOT NULL, route TEXT NOT NULL
                )""")
                bound = db.execute("SELECT customer, route FROM received_channel WHERE stream=?",
                                   (self.stream,)).fetchone()
                if bound is not None:
                    if not gateway or bound != (gateway.customer_id, route):
                        raise ValueError("网关与库内设备绑定不一致，请核对站点、网关编号和设备地址。")
                elif route is not None:
                    if latest:
                        raise ValueError("此网关已有其他采集记录，请使用独立的网关编号。")
                    db.execute("INSERT INTO received_channel VALUES (?, ?, ?)",
                               (self.stream, gateway.customer_id, route))
            if latest:
                self._restore_last_live(db, latest)
            if (mode == "simulation" and latest and
                    (latest["scenario"] == "offline" or latest["samples"].keys() == KNOWN_POINTS)):
                # A complete pre-upgrade live frame remains verifiable after
                # the first new live push replaces the durable snapshot.
                db.execute("INSERT OR IGNORE INTO received_delivery VALUES (?, ?, ?, NULL, NULL, ?, NULL)",
                           (self.stream, latest["sentAt"], _fingerprint(latest), not latest["samples"]))
            if not db.execute("SELECT 1 FROM received_recent WHERE stream=? LIMIT 1", (self.stream,)).fetchone():
                # An upgraded database has one verifiable live frame. Never
                # interpolate older ten-second samples into the new window.
                if latest:
                    self._save_recent(db, latest)

    def read(self, db=None):
        if db is not None:
            return nullcontext(db)
        return closing(sqlite3.connect(self.documents.path.as_uri() + "?mode=ro", uri=True, timeout=5))

    def latest_frame(self, db=None):
        with self.read(db) as conn:
            raw = conn.execute("SELECT frame FROM received_stream WHERE id=?", (self.stream,)).fetchone()[0]
        return json.loads(raw) if raw else None

    def _remember_live(self, db, readings):
        db.executemany("""
            INSERT INTO received_last_live(stream, point, time, value) VALUES (?, ?, ?, ?)
            ON CONFLICT(stream, point) DO UPDATE SET time=excluded.time, value=excluded.value
            WHERE excluded.time > received_last_live.time
        """, ((self.stream, point, at, value) for point, at, value in readings
              if type(at) is int and at > 0 and valid_reading(point, value, devices=self.devices)))

    def _restore_last_live(self, db, frame):
        # Upgrade older stores using indexed per-point seeks. A history row
        # alone cannot establish a live origin. Never consult replay tables.
        restored = []
        for point in self.catalog - frame["samples"].keys():
            row = db.execute("""
                SELECT time, value FROM received_sample
                WHERE stream=? AND point=? AND time<=? AND value IS NOT NULL
                ORDER BY time DESC LIMIT 1
            """, (self.stream, point, frame["sentAt"])).fetchone()
            if row is None:
                continue
            measured, value = row
            sent = measured
            if self.mode == "ingest":
                origin = db.execute("""
                    SELECT first_sent FROM received_ingest_origin WHERE stream=? AND point=? AND time=?
                """, (self.stream, point, measured)).fetchone()
                if not origin or not 0 <= origin[0] - measured < FRESH_MS:
                    continue
                sent = origin[0]
            if sent <= frame["sentAt"] and db.execute(
                    "SELECT 1 FROM received_frame WHERE stream=? AND sent=?", (self.stream, sent)).fetchone():
                restored.append((point, measured, value))
        if restored:
            self._remember_live(db, restored)

    def last_valid(self, db, frame):
        """Read only entries from this stream in the caller's live-frame transaction."""
        if not frame:
            return {}
        scope = self._review_points()
        samples = frame["samples"]
        last = {p: pair for p, pair in samples.items() if p in scope}
        if len(last) < len(scope):
            for p, at, value in db.execute(
                    "SELECT point, time, value FROM received_last_live WHERE stream=?", (self.stream,)):
                if p in scope and p not in samples and at <= frame["sentAt"]:
                    last[p] = (at, value)
        return last

    def _demo_boundary(self, db, point=None):
        # The original signed batch (seq=1) fixes the cutoff across restarts.
        # A later batch, even after retention, must never reset the cutoff.
        incomer = self.demo_incomer and point == "in1.p"
        # Pre-launch simulation exists only for the incomer and the renewable
        # instruments. A mixed site can also have other distribution meters.
        if self.gateway is None or self.mode != "simulation" or not (self.energy_points or incomer):
            return None
        if self.point_scope is not None and point and point not in self.point_scope:
            return None
        if point and not incomer and not point.startswith(("pv1.", "ess1.")):
            return None
        row = db.execute("SELECT sent, seq FROM received_frame WHERE stream=? ORDER BY sent LIMIT 1",
                         (self.stream,)).fetchone()
        if incomer and row and not db.execute(
                "SELECT 1 FROM received_sample WHERE stream=? AND point='in1.p' AND time=? AND value IS NOT NULL",
                (self.stream, row[0])).fetchone():
            return None
        if not row or row[1] != 1:
            return None
        earlier = db.execute("""SELECT min(sent) FROM received_delivery
                                WHERE stream=? AND batch IS NOT NULL""", (self.stream,)).fetchone()[0]
        return min(row[0], earlier) if earlier is not None else row[0]

    def stats(self, db=None):
        # Sequence endpoints avoid counting a week's worth of frames on every live read.
        with self.read(db) as conn:
            first, last, received, start = conn.execute("""
                SELECT (SELECT seq FROM received_frame WHERE stream=id ORDER BY sent LIMIT 1),
                       (SELECT seq FROM received_frame WHERE stream=id ORDER BY sent DESC LIMIT 1),
                       received_at, (SELECT min(sent) FROM received_frame WHERE stream=id)
                FROM received_stream WHERE id=?
            """, (self.stream,)).fetchone()
        return {"frames": last - first + 1 if first is not None else 0,
                "lastReceivedAt": received, "firstSampleAt": start}

    def _review_points(self):
        return self.review_scope if self.point_scope is None else self.review_scope & self.point_scope

    def backfill_stats(self, db=None):
        with self.read(db) as conn:
            if db is None:
                conn.execute("BEGIN")
            count, received, first, last = conn.execute("""
                SELECT count(*), max(received_at), min(sent), max(sent)
                FROM received_delivery WHERE stream=? AND batch IS NOT NULL
            """, (self.stream,)).fetchone()
            # Never expose a previous release's point identifiers or counts.
            scope_id = _fingerprint(sorted(self._review_points()))
            cutoff = now_ms() - RETENTION
            # Batch ID is the last new frame time. Match the entire original
            # span, because retention can remove only part of a signed batch.
            counts = {(start, batch, size, at): dict(zip(COUNT_FIELDS, values))
                      for start, batch, size, at, *values in conn.execute("""
                          SELECT first_sent, batch, frames, received_at, total, written, duplicate, expired, skipped
                          FROM received_batch_counts WHERE stream=? AND scope=? AND received_at>?
                      """, (self.stream, scope_id, cutoff))}
            ranges = []
            for start, end, n, at in conn.execute("""
                    SELECT min(sent), max(sent), count(*), received_at
                    FROM received_delivery WHERE stream=? AND batch IS NOT NULL
                    GROUP BY batch, received_at ORDER BY received_at DESC, max(sent) DESC LIMIT ?
                    """, (self.stream, BATCH_LIMIT)):
                span = dict(start=start, end=end, count=n, receivedAt=at)
                if (start, end, n, at) in counts:
                    span["counts"] = counts[start, end, n, at]
                ranges.append(span)
            reviews = {key: json.loads(raw) for key, raw in conn.execute("""
                SELECT kind, review FROM received_point_review
                WHERE stream=? AND scope=? AND received_at>? AND kind IN ('pointReview','lastGapReview')
            """, (self.stream, scope_id, cutoff))}
        return dict(frames=count, lastReceivedAt=received, firstSampleAt=first, lastSampleAt=last,
                    ranges=ranges, **reviews)

    def _backfills(self, db, start, end, *, point=None, visible_times=None):
        # Restrict metadata to the point/energy rows actually stored by this
        # project, including after changes to a station's instrument catalog.
        if self.mode == "ingest":
            if point is None or self.point_scope is not None and point not in self.point_scope:
                return {}, [], {}
            rows = db.execute("""
                SELECT time, NULL, received_at, 0, value FROM received_ingest_replay
                WHERE stream=? AND point=? AND time BETWEEN ? AND ? ORDER BY time
            """, (self.stream, point, start, end))
        elif point is not None:
            if self.point_scope is not None and point not in self.point_scope:
                return {}, [], {}
            rows = db.execute("""
                SELECT d.sent, d.batch, d.received_at, d.slot,
                       json_extract(s.readings, '$[' || d.slot || ']')
                FROM received_delivery d LEFT JOIN received_series s
                ON s.stream=d.stream AND s.batch=d.batch AND s.point=?
                WHERE d.stream=? AND d.batch IS NOT NULL AND d.sent BETWEEN ? AND ?
                AND (s.point IS NOT NULL OR (d.slot IS NULL AND EXISTS (
                    SELECT 1 FROM received_sample WHERE stream=d.stream AND point=? AND time=d.sent
                ))) ORDER BY d.sent
            """, (point, self.stream, start, end, point))
        else:
            rows = db.execute("""
                SELECT sent, batch, received_at, NULL, NULL FROM received_delivery
                WHERE stream=? AND batch IS NOT NULL AND sent BETWEEN ? AND ? ORDER BY sent
            """, (self.stream, start, end))
        receipts, ranges, readings = {}, [], {}
        next_live = None
        for sent, _, received, slot, value in rows:
            if visible_times is not None and sent not in visible_times:
                continue
            receipts[sent] = received
            if slot is not None:
                readings[sent] = value
            if not ranges or sent - ranges[-1]["end"] > self.stale_ms or (next_live and sent > next_live):
                next_live = db.execute("SELECT min(sent) FROM received_frame WHERE stream=? AND sent>?",
                                       (self.stream, sent)).fetchone()[0]
                ranges.append(dict(start=sent, count=0, receivedAt=received))
            span = ranges[-1]
            span["count"] += 1
            span["end"] = sent
            span["receivedAt"] = max(received, span["receivedAt"])
        return receipts, ranges, readings

    def _replay_gap(self, db, prior, at):
        # Ordinary live readings inside the same bucket can be absent from
        # the history tables. Don't introduce a timeout across such a bucket.
        return at - prior > self.stale_ms and not db.execute("""
            SELECT 1 FROM received_frame WHERE stream=? AND sent>? AND sent<? LIMIT 1
        """, (self.stream, prior, at)).fetchone()

    def _scoped(self, frame):
        if self.point_scope is not None:
            frame = dict(frame, samples={p: pair for p, pair in frame["samples"].items() if p in self.point_scope})
            energy = frame.pop("energy", None)
            if self.energy_points and energy:
                frame["energy"] = {key: energy[key] for key in self.energy_points}
        return frame

    def accept_backfill(self, frames, received):
        return bool(self.review_backfill(frames, received))

    def review_backfill(self, frames, received):
        """Commit history only. Preflight every conflict before writing any row."""
        if self.mode not in ("simulation", "ingest") or not frames:
            return False
        with self.documents.write() as db:
            live = self.latest_frame(db)
            if not live:
                return False
            latest = live["sentAt"]
            pending = []
            outcomes = {}
            for original in frames:
                sent = original["sentAt"]
                if sent > latest or not 0 <= received - sent < RETENTION:
                    return False
                digest = _fingerprint(original)
                existing = db.execute("SELECT digest, received_at FROM received_delivery WHERE stream=? AND sent=?",
                                      (self.stream, sent)).fetchone()
                if existing:
                    if existing[0] != digest:
                        return False
                    # An ACK lost after commit must not hide an expired point.
                    # Compare against the first receipt, not the retry clock.
                    if self.mode == "ingest" and existing[1] is not None:
                        for point, (at, _) in original["samples"].items():
                            if existing[1] - at >= RETENTION:
                                outcomes[sent, point] = "expired"
                    continue
                frame = self._scoped(original)
                if db.execute("SELECT 1 FROM received_frame WHERE stream=? AND sent=?",
                              (self.stream, sent)).fetchone():
                    # Pre-upgrade live history has no digest. Only its last
                    # complete frame can still be verified safely.
                    if live != frame and live != original:
                        return False
                    continue
                pending.append((sent, frame, digest))

            fresh = {sent for sent, _, _ in pending}
            scope = self._review_points()
            if not pending:
                return _point_review(frames, received, scope, fresh, outcomes)
            # Newest first so that the retention boundary can remove a suffix
            # without changing the slot of any retained frame.
            pending.reverse()
            batch = pending[0][0]
            if self.mode == "ingest":
                if not self._recover_devices(db, pending, latest, batch, received, outcomes):
                    return False
            else:
                self._recover_simulation(db, pending, latest, batch, received)
            # The ACK covers every submitted frame. A station snapshot describes
            # only newly committed frames, so a partial retry cannot inflate it.
            receipt = _point_review(frames, received, scope, fresh, outcomes)
            review = receipt if len(fresh) == len(frames) else _point_review(
                (f for f in frames if f["sentAt"] in fresh), received, scope, fresh, outcomes)
            encoded = json.dumps(review, separators=(",", ":"))
            scope_id = _fingerprint(sorted(scope))
            for key in (("pointReview", "lastGapReview") if review["expired"] else ("pointReview",)):
                db.execute("""INSERT OR REPLACE INTO received_point_review
                              (stream,kind,received_at,scope,review) VALUES (?,?,?,?,?)""",
                           (self.stream, key, received, scope_id, encoded))
            db.execute("""INSERT OR REPLACE INTO received_batch_counts
                          (stream,batch,received_at,first_sent,frames,scope,total,written,duplicate,expired,skipped)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                       (self.stream, batch, received, min(fresh), len(fresh), scope_id,
                        *(review[k] for k in COUNT_FIELDS)))
            db.execute("""DELETE FROM received_batch_counts WHERE stream=? AND batch IN (
                              SELECT batch FROM received_batch_counts WHERE stream=?
                              ORDER BY received_at DESC, batch DESC LIMIT -1 OFFSET ?
                          )""", (self.stream, self.stream, BATCH_LIMIT))
            return receipt

    def _table_version(self, db, sent):
        row = db.execute("""SELECT version FROM received_table_version
                            WHERE stream=? AND sent<=? ORDER BY sent DESC LIMIT 1""",
                         (self.stream, sent)).fetchone()
        return row[0] if row else 0

    def _replay_version(self, db, sent, version):
        # Split the preceding interval at the recovered frame, restoring
        # the original version at its next neighbour. Never re-label live data.
        inherited = self._table_version(db, sent)
        subsequent = db.execute("""SELECT sent FROM received_delivery WHERE stream=? AND sent>?
                                   ORDER BY sent LIMIT 1""", (self.stream, sent)).fetchone()
        if version != inherited:
            db.execute("INSERT INTO received_table_version VALUES (?,?,?)", (self.stream, sent, version))
            if subsequent:
                db.execute("INSERT OR IGNORE INTO received_table_version VALUES (?,?,?)",
                           (self.stream, subsequent[0], inherited))
        if subsequent:
            db.execute("DELETE FROM received_table_version WHERE stream=? AND sent=? AND version=?",
                       (self.stream, subsequent[0], version))

    def _prune_versions(self, db, cutoff):
        expired = db.execute("""SELECT version FROM received_table_version
                                WHERE stream=? AND sent<? ORDER BY sent DESC LIMIT 1""",
                             (self.stream, cutoff)).fetchone()
        if not expired:
            return
        db.execute("DELETE FROM received_table_version WHERE stream=? AND sent<?", (self.stream, cutoff))
        if expired[0]:
            first = db.execute("SELECT min(sent) FROM received_delivery WHERE stream=?", (self.stream,)).fetchone()[0]
            db.execute("INSERT OR IGNORE INTO received_table_version VALUES (?,?,?)",
                       (self.stream, first, expired[0]))

    def _recover_simulation(self, db, pending, latest, batch, received):
        catalog = self.point_scope if self.point_scope is not None else KNOWN_POINTS
        db.executemany("INSERT INTO received_series VALUES (?, ?, ?, ?)", (
            (self.stream, batch, point, json.dumps(
                [f["samples"][point][1] if f["samples"] else None for _, f, _ in pending],
                separators=(",", ":"), allow_nan=False)) for point in catalog
        ))
        statistics_store.accumulate(db, self.stream, (
            (p, at, value) for _, f, _ in pending for p, (at, value) in f["samples"].items()
        ), replay=True)
        for slot, (sent, frame, digest) in enumerate(pending):
            samples = frame["samples"]
            if self.devices:
                self._save_power(db, frame)
            self._replay_version(db, sent, frame.get("pointTableVersion", 0))
            db.execute("INSERT INTO received_delivery VALUES (?, ?, ?, ?, ?, ?, ?)",
                       (self.stream, sent, digest, batch, received, not samples, slot))
            if "energy" in frame:
                self._save_energy(db, frame)
            if sent >= latest - RECENT_LOAD_MS:
                load = samples.get("in1.p")
                db.execute("INSERT OR REPLACE INTO received_load VALUES (?, ?, ?)",
                           (self.stream, sent, load[1] if load else None))
                self._save_recent(db, frame, latest)

    def _recover_devices(self, db, pending, latest, batch, received, outcomes):
        # Preserve device time, not heartbeat time. Validate the entire batch
        # before writing. An earlier live delivery must keep its original source.
        readings = {}
        reclassified = set()
        for sent, frame, _ in reversed(pending):
            for point, (at, value) in frame["samples"].items():
                if received - at >= RETENTION:
                    outcomes[sent, point] = "expired"
                    continue
                if (point, at) in readings:
                    if readings[point, at][0] != value:
                        return False
                    outcomes[sent, point] = "duplicate"
                    continue
                previous = db.execute("""
                    SELECT value, NULL, 1 FROM received_ingest_replay WHERE stream=? AND point=? AND time=?
                    UNION ALL SELECT s.value, o.first_sent, 0 FROM received_sample s
                    LEFT JOIN received_ingest_origin o USING(stream,point,time)
                    WHERE s.stream=? AND s.point=? AND s.time=? AND s.value IS NOT NULL
                """, (self.stream, point, at) * 2).fetchall()
                # A compacted point can have no remaining chart row. Its original
                # signed heartbeat still determines whether to count or relabel it.
                live = statistics_store.live_receipt(db, self.stream, point, at)
                if live:
                    previous.append((*live, 0))
                if any(row[0] != value for row in previous):
                    return False
                # The sample may have arrived at the gateway after another
                # point/heartbeat with a later clock. Only *this point's*
                # original live receipt proves it was online before the outage.
                seen = any(replayed or origin is not None and origin < sent
                           for _, origin, replayed in previous)
                if seen:
                    outcomes[sent, point] = "duplicate"
                elif live:
                    reclassified.add((point, at))
                readings[point, at] = (value, seen)
        statistics_store.reclassify(db, self.stream, reclassified)
        statistics_store.accumulate(db, self.stream, (
            (p, at, value) for (p, at), (value, seen) in readings.items()
            if not seen and (p, at) not in reclassified
        ), replay=True)
        db.executemany("INSERT INTO received_ingest_replay VALUES (?, ?, ?, ?, ?)",
                       ((self.stream, p, at, value, received)
                        for (p, at), (value, seen) in readings.items() if not seen))
        for sent, frame, digest in pending:
            if self.devices:
                self._save_power(db, frame)
            db.execute("INSERT INTO received_delivery VALUES (?, ?, ?, ?, ?, ?, NULL)",
                       (self.stream, sent, digest, batch, received, not frame["samples"]))
            if sent >= latest - RECENT_LOAD_MS:
                self._save_recent(db, frame, latest)
        return True

    def accept(self, frame, *, received=None):
        """Serialize retries, the newest frame, history and alarm transitions in one transaction."""
        original = frame
        frame = self._scoped(original)
        sent, samples = frame["sentAt"], frame["samples"]
        # Direct writers have no transport delay. Signed pushes pass the
        # station's arrival time: a sample may have expired in transit.
        arrival = sent if received is None else received
        with self.documents.write() as db:
            previous = self.latest_frame(db)
            if previous and sent <= previous["sentAt"]:
                return previous == frame or (self.point_scope is not None and previous == original)
            old = previous["samples"] if previous else {}
            observations = []
            if self.mode == "ingest":
                for point, (at, value) in samples.items():
                    if point in old and at <= old[point][0]:
                        if [at, value] != old[point]:
                            return False
                        continue
                    replay = db.execute("""SELECT value FROM received_ingest_replay
                                           WHERE stream=? AND point=? AND time=?""",
                                        (self.stream, point, at)).fetchone()
                    if replay:
                        if replay[0] != value:
                            return False
                    else:
                        observations.append((point, at, value))
                    if point not in old and db.execute("""
                        SELECT 1 FROM received_sample WHERE stream=? AND point=? AND time>=? AND value IS NOT NULL
                    """, (self.stream, point, at)).fetchone():
                        return False

                statistics_store.remember_live(db, self.stream, sent, observations)
            else:
                observations = ((p, at, value) for p, (at, value) in samples.items())
            statistics_store.accumulate(db, self.stream, observations)
            statistics_store.prune(db, self.stream, sent, RETENTION)

            active = self._active(db)
            watermark = db.execute("SELECT coalesce(max(id),0) FROM simulation_alarm").fetchone()[0]
            self._expire(db, sent, active)
            interrupted = None in active
            # Preserve each delivered load, including explicit missing values.
            # Long-term history below has a lower sample rate.
            load = samples.get("in1.p")
            db.execute("INSERT OR REPLACE INTO received_load VALUES (?, ?, ?)",
                       (self.stream, sent, load[1] if load else None))
            if self.devices:
                self._save_power(db, frame)
                db.executemany("DELETE FROM received_power WHERE stream=? AND point=? AND time<?",
                               ((self.stream, f"{device}.p", sent - RETENTION) for device in self.devices))
            self._save_recent(db, frame)
            self._alarm(db, active, None, not samples, sent)
            fresh = {}
            if 0 <= arrival - sent < self.stale_ms:
                fresh = {point: pair for point, pair in samples.items()
                         if arrival - FRESH_MS < pair[0] <= sent}
            if self.station_rules_enabled:
                rule_edges = station_rules.evaluate(db, self.stream, self._review_points(),
                                                    sent, arrival, fresh, old, self.stale_ms, store=self)
            else:
                station_rules.disconnect(db, self.stream)
                rule_edges = set()
            if self.mode == "simulation":
                version = frame.get("pointTableVersion", 0)
                if version != (previous or {}).get("pointTableVersion", 0):
                    db.execute("INSERT INTO received_table_version VALUES (?,?,?)", (self.stream, sent, version))
                    rule_edges.update(EDITABLE)
                for switch, affected in LOAD_EDGES.items():
                    if switch in samples and switch in old and samples[switch][1] != old[switch][1]:
                        rule_edges.update(affected)
            # A complete simulation frame is synchronous and already durable in
            # received_stream. Flush its last value per 10 s bucket on rollover,
            # instead of deleting and rewriting hundreds of index pages every 2 s.
            # Ingest and partial frames retain independent per-point timestamps.
            catalog = self.point_scope if self.point_scope is not None else KNOWN_POINTS
            buffered = self.mode == "simulation" and samples.keys() == catalog
            # The last pre-upgrade frame may still contain the full catalog.
            was_buffered = self.mode == "simulation" and (old.keys() == catalog or old.keys() == KNOWN_POINTS)
            closing_bucket = was_buffered and (not buffered or previous["sentAt"] // BUCKET != sent // BUCKET)
            retain = set(old) if closing_bucket else set()
            inserts = []
            deletes = []
            missing = old.keys() - samples.keys()
            if missing:
                self._remember_live(db, ((point, *old[point]) for point in missing & self._review_points()))
            for point in missing:
                self._gap(db, point, min(sent, previous["sentAt"] + self.stale_ms, old[point][0] + FRESH_MS))
            for point, (at, value) in samples.items():
                prior = old.get(point)
                if prior and at == prior[0]:
                    continue
                edge = not prior or point in rule_edges
                if prior and at - prior[0] > self.stale_ms:
                    self._gap(db, point, prior[0] + self.stale_ms)
                    edge = True
                if point in CURRENT_RULES and point in fresh:
                    over = value > CURRENT_RULES[point][0]
                    edge |= self._alarm(db, active, point, over, at)
                if prior and point.endswith(".s") and value != prior[1]:
                    edge = True
                # Preserve the first zero and first restored voltage, even
                # when both fall inside the same ten-second history bucket.
                if (prior and point in ("in1.u", "hv-pt.uab", "out1.vab", "out2.vab", "out3.vab", "out4.vab")
                        and (value == 0) != (prior[1] == 0)):
                    edge = True
                if edge and was_buffered:
                    retain.add(point)
                if buffered and not edge:
                    continue
                # Keep a real reading per 10 s plus exact switch, alarm and gap boundaries.
                if prior and not was_buffered and not edge and at // BUCKET == prior[0] // BUCKET:
                    deletes.append((self.stream, point, prior[0]))
                # A delayed device reading can coincide with a previously recorded null marker.
                inserts.append((self.stream, point, at, value, edge))

            if retain:
                # Never overwrite an existing edge marker with an ordinary reading.
                db.executemany("INSERT OR IGNORE INTO received_sample VALUES (?, ?, ?, ?, 0)",
                               ((self.stream, point, *old[point]) for point in sorted(retain)))
            if deletes:
                db.executemany("DELETE FROM received_sample WHERE stream=? AND point=? AND time=? AND edge=0",
                               deletes)
            if inserts:
                db.executemany("INSERT OR REPLACE INTO received_sample VALUES (?, ?, ?, ?, ?)", inserts)
                if self.mode == "ingest":
                    db.executemany("INSERT OR IGNORE INTO received_ingest_origin VALUES (?, ?, ?, ?)",
                                   ((self.stream, p, at, sent) for _, p, at, _, _ in inserts))
                    if deletes:
                        db.executemany("""DELETE FROM received_ingest_origin
                            WHERE stream=? AND point=? AND time=? AND NOT EXISTS (
                                SELECT 1 FROM received_sample s WHERE s.stream=received_ingest_origin.stream
                                AND s.point=received_ingest_origin.point AND s.time=received_ingest_origin.time
                            )""", deletes)

            # Save the last valid frame before an explicit offline frame or a
            # timeout, before replacing the live snapshot with the new frame.
            if previous and "energy" in previous and (interrupted or "energy" not in frame):
                self._save_energy(db, previous)
            if "energy" in frame and (interrupted or not previous or "energy" not in previous
                                      or previous["sentAt"] // ENERGY_BUCKET != sent // ENERGY_BUCKET):
                self._save_energy(db, frame)
            db.execute("DELETE FROM received_energy WHERE stream=? AND time<?", (self.stream, sent - RETENTION))
            deadline = min(sent + self.stale_ms, max(pair[0] for pair in samples.values()) + FRESH_MS) if samples else None
            # Diagnostics record when the station accepted the write, including lock wait.
            # Keep this clock distinct from the transport arrival used for sample age.
            db.execute("UPDATE received_stream SET frame=?, received_at=?, deadline=? WHERE id=?",
                       (json.dumps(frame, separators=(",", ":"), allow_nan=False),
                        now_ms(), deadline, self.stream))
            db.execute("""
                INSERT INTO received_frame VALUES (?, ?, 1 + coalesce(
                    (SELECT seq FROM received_frame WHERE stream=? ORDER BY sent DESC LIMIT 1), 0))
            """, (self.stream, sent, self.stream))
            db.execute("DELETE FROM received_frame WHERE stream=? AND sent<?", (self.stream, sent - RETENTION))
            alarm_capture.record(db, self, frame, previous, watermark)
            db.execute("INSERT INTO received_delivery VALUES (?, ?, ?, NULL, NULL, ?, NULL)",
                       (self.stream, sent, _fingerprint(original), not samples))
            cutoff = sent - RETENTION
            db.execute("DELETE FROM received_point_review WHERE stream=? AND received_at<=?",
                       (self.stream, cutoff))
            db.execute("DELETE FROM received_batch_counts WHERE stream=? AND first_sent<?",
                       (self.stream, cutoff))
            if self.mode == "ingest":
                db.execute("DELETE FROM received_ingest_replay WHERE stream=? AND time<?", (self.stream, cutoff))
                db.executemany("DELETE FROM received_ingest_origin WHERE stream=? AND point=? AND time<?",
                               ((self.stream, p, cutoff) for p in self.catalog))
            else:
                db.execute("DELETE FROM received_series WHERE stream=? AND batch<?", (self.stream, cutoff))
                for batch, slot in db.execute("""
                    SELECT batch, slot FROM received_delivery
                    WHERE stream=? AND sent<? AND batch>=? AND slot IS NOT NULL ORDER BY sent
                """, (self.stream, cutoff, cutoff)):
                    db.execute("UPDATE received_series SET readings=json_remove(readings, ?) WHERE stream=? AND batch=?",
                               (f"$[{slot}]", self.stream, batch))
            db.execute("DELETE FROM received_delivery WHERE stream=? AND sent<?", (self.stream, cutoff))
            if self.mode == "simulation":
                self._prune_versions(db, cutoff)
            db.executemany("DELETE FROM received_sample WHERE stream=? AND point=? AND time<?",
                           ((self.stream, p, sent - RETENTION) for p in self.catalog))
        return True

    def _save_recent(self, db, frame, latest=None):
        sent, samples = frame["sentAt"], frame["samples"]
        if self.mode == "simulation":
            # Synchronous frames need one timestamp for the whole station.
            samples = {key: pair[1] for key, pair in samples.items()}
        db.execute("INSERT INTO received_recent VALUES (?, ?, ?)",
                   (self.stream, sent, json.dumps(samples, separators=(",", ":"), allow_nan=False)))
        for table in ("received_recent", "received_load"):
            db.execute(f"DELETE FROM {table} WHERE stream=? AND sent<?", (self.stream, (latest or sent) - RECENT_LOAD_MS))
            db.execute(f"""
                DELETE FROM {table} WHERE stream=? AND sent<=(
                    SELECT sent FROM {table} WHERE stream=? ORDER BY sent DESC LIMIT 1 OFFSET ?
                )
            """, (self.stream, self.stream, MAX_RECENT_FRAMES))

    def _recent(self, db, point, timestamp):
        start = timestamp - RECENT_LOAD_MS
        # The path is bound as data and quoted because point IDs contain a dot.
        path = f'$."{point}"'
        if self.mode == "ingest":
            rows = db.execute("""
                SELECT sent, json_extract(samples, ?), json_extract(samples, ?) FROM received_recent
                WHERE stream=? AND sent BETWEEN ? AND ? ORDER BY sent
            """, (path + "[0]", path + "[1]", self.stream, start, timestamp))
        else:
            rows = db.execute("""
                SELECT sent, sent, json_extract(samples, ?) FROM received_recent
                WHERE stream=? AND sent BETWEEN ? AND ? ORDER BY sent
            """, (path, self.stream, start, timestamp))
        values = {}
        deadline = None
        for sent, at, value in rows:
            if deadline is not None and sent > deadline:
                values[deadline] = None
            if value is None:
                values[sent] = None
                deadline = None
            else:
                # An ingest heartbeat can carry the same reading many times.
                if at >= start:
                    values[at] = value
                deadline = min(sent + self.stale_ms, at + FRESH_MS)
        if deadline is not None and deadline <= timestamp:
            values[deadline] = None
        return [{"time": at, "value": values[at]} for at in sorted(values)]

    def history_statistics(self, point, unit, days, date, now, *, hour=None):
        return statistics_store.query(self, point, unit, days, date, now, hour=hour)

    def point_window(self, end, includes_point):
        """Read the bounded recent frame log once for the whole station."""
        start, step = end - RECENT_LOAD_MS, 10_000
        with self.read() as db:
            frames = db.execute("""
                SELECT sent, samples FROM received_recent
                WHERE stream=? AND sent BETWEEN ? AND ? ORDER BY sent
            """, (self.stream, start, end)).fetchall()
        windows = {}
        allowed = {p for p in self.catalog if includes_point(p)}
        for sent, raw in frames:
            for point, reading in json.loads(raw).items():
                if point not in allowed:
                    continue
                at, value = reading if self.mode == "ingest" else (sent, reading)
                if value is None or at < start or at > end:
                    continue
                if point not in windows:
                    windows[point] = dict(min=value, max=value, count=0, total=0, changes=0,
                                          lastAt=0, last=value, bins=[None] * (RECENT_LOAD_MS // step))
                w = windows[point]
                if at <= w["lastAt"]:
                    continue
                if point.endswith(".s") and w["count"] and at - w["lastAt"] <= self.stale_ms and value != w["last"]:
                    w["changes"] += 1
                w["lastAt"], w["last"] = at, value
                w["min"], w["max"] = min(w["min"], value), max(w["max"], value)
                w["total"] += value
                w["count"] += 1
                w["bins"][min(len(w["bins"]) - 1, (at - start) // step)] = value
        for row in windows.values():
            row["mean"] = row.pop("total") / row["count"]
        return dict(start=start, end=end, stepMs=step, points=windows)

    def _save_power(self, db, frame):
        # Field values are already durable in the original receipt and replay
        # logs. Repeated heartbeats must never extend their integration interval.
        for device in self.devices:
            point = f"{device}.p"
            if point in self.point_scope:
                pair = frame["samples"].get(point)
                if self.mode == "ingest" and pair is not None:
                    continue
                db.execute("INSERT INTO received_power VALUES (?, ?, ?, ?)",
                           (self.stream, point, frame["sentAt"], pair[1] if pair else None))

    def power_rows(self, point, start, end):
        if not self.devices or point not in self.point_scope or not point.endswith(".p"):
            raise ValueError("该通道未绑定此功率测点。")
        with self.read() as db:
            if self.mode == "ingest":
                # Use one snapshot even if a replay arrives mid-query. Old
                # non-null received_power rows used heartbeat time, so rebuild
                # from original device receipts without rewriting the database.
                db.execute("BEGIN")
                rows = dict(db.execute("""SELECT time, value FROM received_power
                                          WHERE stream=? AND point=? AND time BETWEEN ? AND ?
                                            AND value IS NULL""", (self.stream, point, start, end)))
                first = start - start % statistics_store.MINUTE
                # Without the point-first index SQLite can scan the minute
                # rows for every device on every individual power request.
                minutes = db.execute("""SELECT minute, entries FROM history_device_receipt
                                        INDEXED BY history_power_receipts
                                        WHERE stream=? AND point=? AND point GLOB '*.p'
                                          AND minute BETWEEN ? AND ?""", (self.stream, point, first, end))
                receipt = statistics_store._RECEIPT
                for minute, entries in minutes:
                    if not isinstance(entries, bytes) or len(entries) % receipt.size:
                        raise ValueError("设备功率回执格式无效。")
                    for offset, _, value in receipt.iter_unpack(entries):
                        at = minute + offset
                        if start <= at <= end:
                            rows[at] = value
                # Reclassified readings may also have a live receipt. A valid
                # delayed reading supersedes a gap at the same timestamp.
                rows.update(db.execute("""SELECT time, value FROM received_ingest_replay
                                          WHERE stream=? AND point=? AND time BETWEEN ? AND ?""",
                                       (self.stream, point, start, end)))
                return sorted(rows.items())
            return db.execute("""SELECT time, value FROM received_power
                                 WHERE stream=? AND point=? AND time BETWEEN ? AND ? ORDER BY time""",
                              (self.stream, point, start, end)).fetchall()

    def _save_energy(self, db, frame):
        db.execute("INSERT OR IGNORE INTO received_energy VALUES (?, ?, ?)",
                   (self.stream, frame["sentAt"], json.dumps(frame["energy"], allow_nan=False)))

    def _gap(self, db, point, when):
        db.execute("INSERT OR IGNORE INTO received_sample VALUES (?, ?, ?, NULL, 1)", (self.stream, point, when))

    def _active(self, db):
        return dict(db.execute("""
            SELECT point_id, id FROM simulation_alarm JOIN received_alarm ON id=alarm_id
            WHERE stream=? AND end IS NULL
              AND NOT EXISTS (SELECT 1 FROM station_rule_event AS rule
                              WHERE rule.alarm_id=simulation_alarm.id AND rule.kind='trigger')
        """, (self.stream,)))

    def _alarm(self, db, active, point, raised, at):
        if raised == (point in active):
            return False
        if not raised:
            db.execute("UPDATE simulation_alarm SET end=max(start, ?) WHERE id=?", (at, active.pop(point)))
            return True
        if point is None:
            device, message, level = STATION, "站级通信中断，测点停止更新", 3
            if self.devices:
                device = self.gateway.gateway_id
                message = f"网关 {device} 通信中断，所接设备测点停止更新"
        else:
            limit, level = CURRENT_RULES[point]
            device = DEVICE_NAMES[point.split(".")[0]]
            message = f"电流高于 {limit} A 上限"
        alarm = db.execute("""
            INSERT INTO simulation_alarm(point_id, device, message, level, start) VALUES (?, ?, ?, ?, ?)
        """, (point, device, message, level, at)).lastrowid
        db.execute("INSERT INTO received_alarm VALUES (?, ?)", (alarm, self.stream))
        active[point] = alarm
        return True

    def _expire(self, db, timestamp, active):
        deadline = db.execute("SELECT deadline FROM received_stream WHERE id=?", (self.stream,)).fetchone()[0]
        if deadline is not None and timestamp >= deadline:
            station_rules.disconnect(db, self.stream)
            self._alarm(db, active, None, True, deadline)
            db.execute("INSERT OR IGNORE INTO received_load VALUES (?, ?, NULL)", (self.stream, deadline))
            db.execute("UPDATE received_stream SET deadline=NULL WHERE id=?", (self.stream,))

    def check_timeout(self, now_ms):
        # Recheck inside the transaction in case an incoming frame won the race.
        with self.read() as db:
            due = db.execute("SELECT 1 FROM received_stream WHERE id=? AND deadline<=?",
                             (self.stream, now_ms)).fetchone()
        if due:
            with self.documents.write() as db:
                self._expire(db, now_ms, self._active(db))

    def owns_alarm(self, alarm_id, db=None):
        if not isinstance(alarm_id, str) or not alarm_id.startswith(STATION_ALARM_PREFIX):
            return False
        number = alarm_id.removeprefix(STATION_ALARM_PREFIX)
        if not number.isascii() or not number.isdecimal() or len(number) > 15:
            return False
        with self.read(db) as conn:
            row = conn.execute("""SELECT point_id FROM received_alarm JOIN simulation_alarm ON alarm_id=id
                                  WHERE stream=? AND alarm_id=?""", (self.stream, int(number))).fetchone()
            return row is not None and (not row[0] or row[0] in self._review_points())

    def active_alarms(self, db, station):
        rows = db.execute("""
            SELECT id, device, point_id, message, level, start
            FROM simulation_alarm JOIN received_alarm ON id=alarm_id
            WHERE stream=? AND end IS NULL ORDER BY start DESC, id DESC
        """, (self.stream,))
        return [dict(id=f"{STATION_ALARM_PREFIX}{identifier}", device=device if point else station,
                     pointId=point, message=message, level=level, start=start)
                for identifier, device, point, message, level, start in rows
                if not point or point in self._review_points()]

    def alarm_evidence(self, db, alarm_id):
        scope = self._review_points()
        if db.execute("SELECT 1 FROM station_rule_event WHERE alarm_id=? AND instr(condition_set,'calc-') LIMIT 1",
                      (alarm_id,)).fetchone():
            scope = scope.union(calculated_points.rule_inputs(db, self, scope))
        return station_rules.alarm_evidence(db, self.stream, alarm_id, scope)

    def alarms(self, timestamp):
        with self.read() as db:
            rows = db.execute("""
                SELECT a.id, a.device, a.point_id, a.message, a.level, a.start, a.end, ended.kind
                FROM simulation_alarm AS a JOIN received_alarm AS r ON a.id=r.alarm_id
                LEFT JOIN station_rule_event AS ended ON ended.alarm_id=a.id AND ended.stream=r.stream
                    AND ended.kind IN ('recovery','disabled')
                WHERE r.stream=? AND (a.end IS NULL OR a.end >= ?) ORDER BY a.start DESC, a.id DESC
            """, (self.stream, timestamp - RETENTION)).fetchall()
        visible = self._review_points()
        return {
            "source": self.mode, "transport": "push",
            "events": [
                {"id": f"{STATION_ALARM_PREFIX}{event_id}", "device": device, "pointId": point,
                 "message": message, "level": level, "start": start, "end": end,
                 **({"closedManually": True} if kind == "disabled" else {})}
                for event_id, device, point, message, level, start, end, kind in rows
                if not point or point in visible
            ],
        }

    def energy_history(self, hours, now_ms):
        return self.energy_history_result(hours, now_ms)["samples"]

    def energy_history_result(self, hours, now_ms, *, integrate=False):
        start = now_ms - hours * HOUR
        with self.read() as db:
            db.execute("BEGIN")
            first = self._demo_boundary(db)
            rows = db.execute("""
                SELECT time, energy FROM received_energy
                WHERE stream=? AND time BETWEEN ? AND ? ORDER BY time
            """, (self.stream, start, now_ms))
            samples = [dict(json.loads(energy), timestamp=at) for at, energy in rows]
            frame = self.latest_frame(db)
            if (frame and "energy" in frame and start <= frame["sentAt"] <= now_ms
                    and (not samples or frame["sentAt"] > samples[-1]["timestamp"])):
                samples.append(dict(frame["energy"], timestamp=frame["sentAt"]))
            if self.point_scope is not None:
                samples = [{key: item[key] for key in ("timestamp", *self.energy_points) if key in item}
                           for item in samples if self.energy_points.keys() & item.keys()]
            times = [sample["timestamp"] for sample in samples]
            receipts, ranges, _ = self._backfills(db, start, now_ms, visible_times=set(times))
            _mark_backfill(samples, receipts, "timestamp")
            # A whole outage can fall between two retained readings. Mark the
            # first visible reading after recovery, including the live endpoint.
            if samples and (len(samples) > 1 or first):
                for (recovered,) in db.execute("""
                    SELECT end FROM simulation_alarm JOIN received_alarm ON id=alarm_id
                    WHERE stream=? AND point_id IS NULL AND start>? AND start<=? AND end<=?
                """, (self.stream, start if first else times[0], times[-1], times[-1])):
                    samples[bisect_left(times, recovered)]["gapBefore"] = True
                offline = [at for at, in db.execute("""
                    SELECT sent FROM received_delivery
                    WHERE stream=? AND sent BETWEEN ? AND ? AND batch IS NOT NULL AND offline=1 ORDER BY sent
                """, (self.stream, start, now_ms))]
                if receipts or offline:
                    # The communications alarm is still true for operations,
                    # but recovered readings can close the historical gap.
                    for prior, sample in zip(times, samples[1:]):
                        at = sample["timestamp"]
                        if bisect_left(offline, prior) < bisect_left(offline, at):
                            sample["gapBefore"] = True
                        elif prior in receipts or at in receipts:
                            if self._replay_gap(db, prior, at):
                                sample["gapBefore"] = True
                            elif sample.get("gapBefore") and at - prior <= self.stale_ms and not db.execute("""
                                SELECT 1 FROM received_delivery
                                WHERE stream=? AND sent>? AND sent<? AND offline=1 LIMIT 1
                            """, (self.stream, prior, at)).fetchone():
                                sample.pop("gapBefore", None)
        if receipts and not integrate:
            samples = _energy_chart(samples)
        if first and first > start:
            # No database read transaction is held during a gateway request.
            times = _demo_times(start, now_ms, first)
            prefix = [dict(timestamp=at, **dict(zip(self.energy_points, row)))
                      for at, row in self.gateway.demo_history(self.energy_points.values(), first, times)]
            samples = prefix + samples
        result = {"samples": samples}
        if ranges:
            result["backfillRanges"] = ranges
        return result

    def station_totals(self, point, timestamp):
        if point == "in1.p":
            history = self.history(point, "kW", 168, timestamp, resolution=DEMAND_HISTORY_STEP, integrate=True)
            pairs = [(s["time"], s["value"]) for s in history["samples"]]
            return power_summary(pairs, timestamp, DEMAND_HISTORY_STEP)
        key = "solarKw" if point == "pv1.p" else "batteryKw"
        pairs = []
        for sample in self.energy_history_result(168, timestamp, integrate=True)["samples"]:
            if sample.get("gapBefore"):
                pairs.append((sample["timestamp"], None))
            pairs.append((sample["timestamp"], sample[key]))
        return power_summary(pairs, timestamp, ENERGY_BUCKET + self.stale_ms, storage=point == "ess1.p")

    def history(self, point, unit, hours, timestamp, *, resolution=None, include_recent=False, integrate=False):
        start, step = timestamp - hours * HOUR, resolution or HISTORY_STEPS[hours]
        # Empty buckets and query endpoints carry no values. Never move a reading
        # onto a grid timestamp or interpolate across a sparse or offline interval.
        samples = {start: None, timestamp: None}
        buckets = {}
        with self.read() as db:
            db.execute("BEGIN")
            first = self._demo_boundary(db, point)
            receipts, ranges, recovered = self._backfills(db, start, timestamp, point=point)
            boundaries = {r[key] for r in ranges for key in ("start", "end")}
            table_edges = set()
            if receipts and point in EDITABLE:
                table_edges.update(row[0] for row in db.execute("""SELECT sent FROM received_table_version
                    WHERE stream=? AND sent BETWEEN ? AND ?""", (self.stream, start, timestamp)))
            recent = None
            if hours == 1 and ((include_recent and (point != "in1.p" or self.mode == "ingest"))
                               or (point == "in1.p" and (receipts or self.mode == "ingest"))):
                # Recompute timeouts from the merged frames instead of using
                # the original outage tombstone in received_load.
                recent = self._recent(db, point, timestamp)
            elif point == "in1.p" and hours == 1:
                recent = [{"time": at, "value": value} for at, value in db.execute("""
                    SELECT sent, value FROM received_load
                    WHERE stream=? AND sent BETWEEN ? AND ? ORDER BY sent
                """, (self.stream, timestamp - RECENT_LOAD_MS, timestamp))]
                # A read may land between the deadline and the watchdog's next run.
                if recent and recent[-1]["value"] is not None and recent[-1]["time"] + self.stale_ms <= timestamp:
                    recent.append({"time": recent[-1]["time"] + self.stale_ms, "value": None})
            previous = None
            stored = db.execute("""
                SELECT time, value, edge FROM received_sample
                WHERE stream=? AND point=? AND time BETWEEN ? AND ? ORDER BY time
            """, (self.stream, point, start, timestamp))
            # A recovery may land exactly on a synthetic timeout marker.
            rows = merge((row for row in stored if row[0] not in recovered),
                         ((at, value, value is None) for at, value in recovered.items()))
            for at, value, edge in rows:
                edge |= at in table_edges
                if previous and (at in receipts or previous[0] in receipts):
                    prior, before = previous
                    if (value is None and at not in receipts and before is not None
                            and at <= prior + self.stale_ms and not db.execute(
                                "SELECT 1 FROM received_frame WHERE stream=? AND sent=?",
                                (self.stream, at)).fetchone()):
                        # Live timeout superseded by the recovered reading.
                        continue
                    if before is not None and self._replay_gap(db, prior, at):
                        samples[prior + self.stale_ms] = None
                        edge = True
                    if before is None or value is None or (point.endswith(".s") and value != before):
                        edge = True
                    elif self.mode == "simulation" and point in LOAD_POINTS and (value == 0) != (before == 0):
                        edge = True
                    elif point in CURRENT_RULES:
                        limit = CURRENT_RULES[point][0]
                        edge |= (value > limit) != (before > limit)
                if at in boundaries or (at in receipts and (integrate or (hours == 1 and resolution is None))):
                    samples[at] = value
                # The demand and energy calculations require adjacent readings
                # within one step, even with slight gateway scheduling jitter.
                if at // step not in buckets:
                    samples[at] = value
                buckets[at // step] = (at, value)
                if edge or at == start:
                    samples[at] = value
                    if previous:
                        samples[previous[0]] = previous[1]
                previous = (at, value)
            # Read the open bucket from the same transaction as the retained
            # history. Only an actual in-range sample may extend the result.
            if self.mode == "simulation":
                frame = self.latest_frame(db)
                live = frame["samples"].get(point) if frame else None
                if live and start <= live[0] <= timestamp and (not previous or previous[0] < live[0]):
                    at, value = live
                    if (previous and previous[0] in receipts and previous[1] is not None
                            and self._replay_gap(db, previous[0], at)):
                        samples[previous[0] + self.stale_ms] = None
                    previous = buckets[at // step] = (at, value)
            if previous and previous[1] is not None and previous[0] + self.stale_ms <= timestamp:
                samples[previous[0] + self.stale_ms] = None
        if first and first > start:
            # The gateway may supply only pre-launch data. A missing reply
            # leaves a gap; live samples, alarms and counters are untouched.
            # The 24-hour meter view rejects spans longer than four minutes.
            cadence = min(step, DEMAND_HISTORY_STEP) if point == "in1.p" else DEMAND_HISTORY_STEP
            times = _demo_times(start, timestamp, first, cadence)
            samples.update((at, None) for at in times)
            for at, (value,) in self.gateway.demo_history((point,), first, times):
                samples[at] = value
            if first <= timestamp:
                samples.setdefault(first, None)
            start = first
        if start <= timestamp:
            for bucket in range(start // step, timestamp // step + 1):
                at, value = buckets.get(bucket, (max(start, bucket * step), None))
                samples[at] = value
        result = {"point": point, "unit": unit, "source": self.mode, "transport": "push",
                  "samples": [{"time": t, "value": samples[t]} for t in sorted(samples)]}
        if ranges:
            result["backfillRanges"] = ranges
            _mark_backfill(result["samples"], receipts, "time")
        if recent is not None:
            _mark_backfill(recent, receipts, "time")
            result["recent"] = recent
        if resolution is not None:
            result["stepMs"] = step
        return result
