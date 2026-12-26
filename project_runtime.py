"""Per-instance runtime journal. Probes run without an open browser, never on GET."""
from collections import deque
from contextlib import closing
import json
import sqlite3
from threading import Event, Lock, Thread
import time

from project_probes import collect, enrich

INTERVAL_MS = 10_000
BUCKET_MS = 300_000
DAY_MS = 86_400_000
EVENT_LIMIT = 200
OBSERVATION_LIMIT = 60
SEVERITY = {"disabled": 0, "ok": 1, "unknown": 2, "warning": 3, "error": 4}


def clock_ms():
    return int(time.time() * 1000)


def project_info(server):
    release = server.project_release or {}
    inventory = release.get("inventory") or {}
    project = release.get("projectId") or server.instance_id
    return {
        "id": project,
        "name": inventory.get("name") or release.get("name") or (
            "汇能综合企业演示站" if project == "enterprise-demo" else project),
        "profile": release.get("profile") or "enterprise",
        "version": release.get("release") or "开发环境",
        "instanceId": server.instance_id,
    }


def rollup(bucket, rows):
    updated = dict(bucket)
    states = dict(bucket["states"])
    for row in rows:
        key, status = row["id"], row["status"]
        if key not in states or SEVERITY[status] > SEVERITY[states[key]]:
            states[key] = status
        if key in ("database", "api") and row.get("latencyMs") is not None:
            field = "apiMs" if key == "api" else "dbMs"
            updated[field] = max(updated[field] or 0, row["latencyMs"])
    updated["states"] = states
    return updated


class ProjectRuntime:
    """One writer, short-lived snapshot lock. No network or disk I/O under that lock."""

    def __init__(self, server):
        self.server = server
        self.path = server.store.path.with_name(server.store.path.name + ".runtime.sqlite")
        self.started = clock_ms() - int((time.monotonic() - server.started) * 1000)
        self.stop = Event()
        self.worker = None
        self.lock = Lock()
        self.links = {}
        self.calls = {}
        self.observations = {}
        self.pending_observations = set()
        self.rows = {}
        self.events = deque(maxlen=EVENT_LIMIT)
        self.timeline = {}
        self.pending = deque(maxlen=EVENT_LIMIT)
        self.dirty = set()
        self.checked = None
        self.storage_ok = True
        self.loaded = False
        self.last_cleanup = None
        self.serial = 0

    @property
    def scope(self):
        return self.server.instance_id + "/" + project_info(self.server)["id"]

    def note_link(self, key, start, success, *, reason="", **counts):
        if key not in ("map", "weather", "enterprise"):
            return
        # Only short, server-defined outcome labels. No request URLs, provider payloads or tokens.
        result = dict(at=clock_ms(), success=success, latencyMs=round((time.perf_counter() - start) * 1000, 2),
                      reason=reason or ("请求成功" if success else "请求失败"))
        with self.lock:
            self.calls.setdefault(key, deque(maxlen=12)).appendleft(result)
            self.links[key] = dict(result, **counts)

    def link_history(self, key):
        with self.lock:
            return list(self.calls.get(key, ()))

    def get_link(self, key):
        with self.lock:
            return self.links.get(key)

    def start(self):
        if self.worker is None:
            self.worker = Thread(target=self.run, name="project-runtime", daemon=True)
            self.worker.start()

    def close(self):
        self.stop.set()
        if self.worker:
            self.worker.join(timeout=2)

    def run(self):
        while not self.stop.is_set():
            start = time.monotonic()
            now = clock_ms()
            try:
                readings = collect(self.server, now)
                try:
                    enrich(self.server, now, readings)
                except Exception:
                    # Detail collection must never obscure the base availability readings.
                    for reading in readings:
                        reading["detail"] += " 连接明细暂不可用。"
                if not readings or any(row.get("status") not in SEVERITY for row in readings):
                    raise ValueError("empty or invalid probe result")
            except Exception:
                # Never put exception strings (possibly paths, credentials or identifiers) into the journal.
                readings = [dict(id="sampler", name="项目巡检", group="service", status="error",
                                 summary="运行检查失败", detail="请检查项目服务日志", latencyMs=None,
                                 lastSeenAt=None, metrics=[])]
            if self.stop.is_set():
                return
            self.record(now, readings)
            self.stop.wait(max(1.0, INTERVAL_MS / 1000 - (time.monotonic() - start)))

    def _load(self, db, now):
        db.executescript("""
            CREATE TABLE IF NOT EXISTS checks(
              project TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(project, at)
            );
            CREATE TABLE IF NOT EXISTS observations(
              project TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(project, at)
            );
            CREATE TABLE IF NOT EXISTS changes(
              project TEXT NOT NULL, at INTEGER NOT NULL, seq INTEGER NOT NULL, payload TEXT NOT NULL,
              PRIMARY KEY(project, at, seq)
            );
        """)
        prior = [json.loads(row[0]) for row in db.execute(
            "SELECT payload FROM changes WHERE project=? AND at BETWEEN ? AND ? ORDER BY at DESC, seq DESC LIMIT ?",
            (self.scope, now - 30 * DAY_MS, now, EVENT_LIMIT))]
        samples = [json.loads(row[0]) for row in db.execute(
            "SELECT payload FROM checks WHERE project=? AND at BETWEEN ? AND ? ORDER BY at",
            (self.scope, now - DAY_MS, now))]
        recent = {at: json.loads(raw) for at, raw in db.execute(
            "SELECT at,payload FROM observations WHERE project=? AND at>? AND at<=? ORDER BY at DESC LIMIT ?",
            (self.scope, now - INTERVAL_MS * OBSERVATION_LIMIT, now, OBSERVATION_LIMIT))}
        with self.lock:
            self.observations = dict(sorted((recent | self.observations).items())[-OBSERVATION_LIMIT:])
            for sample in samples:
                key = sample["time"]
                # After storage recovers merge this process's samples with the persisted part of the bucket.
                if key in self.timeline:
                    current = self.timeline[key]
                    for name in ("dbMs", "apiMs"):
                        if current[name] is not None:
                            sample[name] = max(sample[name] or 0, current[name])
                    for component, status in current["states"].items():
                        if SEVERITY[status] > SEVERITY.get(sample["states"].get(component), -1):
                            sample["states"][component] = status
                self.timeline[key] = sample
            self.events.extend(prior[:EVENT_LIMIT - len(self.events)])
            self.loaded = True

    def _write(self, db, now, bucket):
        scope = self.scope
        with db:
            for at in self.dirty:
                db.execute("INSERT OR REPLACE INTO checks VALUES(?,?,?)",
                           (scope, at, json.dumps(self.timeline[at], ensure_ascii=False)))
            for at in self.pending_observations:
                db.execute("INSERT OR REPLACE INTO observations VALUES(?,?,?)",
                           (scope, at, json.dumps(self.observations[at], ensure_ascii=False)))
            db.execute("DELETE FROM observations WHERE project=? AND at<=?",
                       (scope, now - INTERVAL_MS * OBSERVATION_LIMIT))
            for event in self.pending:
                db.execute("INSERT OR REPLACE INTO changes VALUES(?,?,?,?)",
                           (scope, event["time"], event["id"], json.dumps(event, ensure_ascii=False)))
            if self.last_cleanup != bucket:
                db.execute("DELETE FROM checks WHERE project=? AND at<=?", (scope, now - DAY_MS))
                db.execute("DELETE FROM changes WHERE project=? AND at<?", (scope, now - 30 * DAY_MS))
        self.last_cleanup = bucket
        self.dirty.clear()
        self.pending.clear()
        self.pending_observations.clear()

    def record(self, now, readings):
        bucket = now // BUCKET_MS * BUCKET_MS
        with self.lock:
            previous = self.rows if self.checked and 0 <= now - self.checked < INTERVAL_MS * 3 else {}
            rows = {}
            for data in readings:
                key, status = data["id"], data["status"]
                old = previous.get(key)
                changed = not old or old["status"] != status
                rows[key] = dict(data, since=now if changed else old["since"])
                if changed and (old or status in ("error", "warning") or key == "api"):
                    self.serial = (self.serial + 1) % 1000
                    event = dict(id=now * 1000 + self.serial, time=now, component=key, name=data["name"],
                                 previous=old["status"] if old else None, status=status,
                                 summary=data["summary"], durationMs=now - old["since"] if old else None)
                    self.events.appendleft(event)
                    self.pending.append(event)
            self.rows = rows
            self.checked = now
            # Persist only the timeline columns. Inventory, device details and business data stay out of the journal.
            self.observations[now] = {
                key: dict(time=now, status=row["status"], latencyMs=row.get("latencyMs"),
                          lastSeenAt=row.get("lastSeenAt"), summary=row["summary"])
                for key, row in rows.items()
            }
            self.pending_observations.add(now)
            for at in list(self.observations):
                if at <= now - INTERVAL_MS * OBSERVATION_LIMIT or at > now or len(self.observations) > OBSERVATION_LIMIT:
                    self.observations.pop(at)
                    self.pending_observations.discard(at)
            base = self.timeline.get(bucket, dict(time=bucket, states={}, dbMs=None, apiMs=None))
            self.timeline[bucket] = rollup(base, readings)
            self.dirty.add(bucket)
            for at in list(self.timeline):
                if at <= now - DAY_MS or at > bucket:
                    del self.timeline[at]
                    self.dirty.discard(at)
        # This database is separate from the business DB: a lock/outage on either must not block the other.
        try:
            with closing(sqlite3.connect(self.path, timeout=.35)) as db:
                if not self.loaded:
                    self._load(db, now)
                self._write(db, now, bucket)
            ok = True
        except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
            ok = False
        with self.lock:
            self.storage_ok = ok

    def snapshot(self):
        now = clock_ms()
        with self.lock:
            return dict(project=project_info(self.server), startedAt=self.started, checkedAt=self.checked,
                        serverTime=now, intervalMs=INTERVAL_MS, storageOk=self.storage_ok,
                        components=[dict(row, observations=[values[key] for values in self.observations.values()
                                                           if key in values]) for key, row in self.rows.items()],
                        timeline=[self.timeline[t] for t in sorted(self.timeline) if t > now - DAY_MS],
                        events=[e for e in self.events if now - 30 * DAY_MS <= e["time"] <= now])
