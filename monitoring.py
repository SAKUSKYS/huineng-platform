"""Station history, simulation events and archived daily power reports."""

from contextlib import closing
from datetime import date, datetime, timedelta, timezone
import json
import logging
import math
import re
import sqlite3
from threading import Event, Lock, Thread

from customer_accounts import CustomerAccounts
from gateway.protocol import now_ms


MINUTE = 60_000
HOUR = 60 * MINUTE
HISTORY_STEPS = {1: 10_000, 6: MINUTE, 24: 4 * MINUTE, 168: 24 * MINUTE}
DEMAND_HISTORY_STEP = 5 * MINUTE
STATION = "园区示例站"
BEIJING = timezone(timedelta(hours=8))
DAY = 24 * HOUR
REPORT_DAYS = 6  # 168h retention always includes six complete Beijing days.

CURRENT_RULES = {
    **{
        f"{device}.{measure}": (limit, level)
        for device, limit, level in (("in1", 205, 1), ("out1", 140, 2))
        for measure in ("i", "ia", "ib", "ic")
    },
    "out2.i": (45, 1),
    "out3.i": (62, 2),
}


def ensure_alarm_schema(db):
    db.execute("""
        CREATE TABLE IF NOT EXISTS simulation_alarm (
            id INTEGER PRIMARY KEY,
            point_id TEXT,
            device TEXT NOT NULL,
            message TEXT NOT NULL,
            level INTEGER NOT NULL,
            start INTEGER NOT NULL,
            end INTEGER
        )
    """)
    db.execute("""
        CREATE INDEX IF NOT EXISTS simulation_alarm_start
            ON simulation_alarm(start DESC, id DESC)
    """)
    # Unmapped alarms predate gateway pushes and remain local to the legacy driver.
    db.execute("""
        CREATE TABLE IF NOT EXISTS received_alarm (
            alarm_id INTEGER PRIMARY KEY REFERENCES simulation_alarm(id),
            stream INTEGER NOT NULL
        )
    """)


class MonitoringStore:
    def __init__(self, documents, timestamp, sample, devices):
        self.documents = documents
        self.sample = sample
        self.devices = devices
        with documents.write() as db:
            if (db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='received_stream'").fetchone()
                    and db.execute("SELECT 1 FROM received_stream LIMIT 1").fetchone()):
                raise ValueError("此客户库已启用网关推送，请使用启动器连接原采集服务。")
            db.execute("""
                CREATE TABLE IF NOT EXISTS simulation_scenario (
                    id INTEGER PRIMARY KEY,
                    time INTEGER NOT NULL,
                    scenario TEXT NOT NULL
                )
            """)
            db.execute("""
                CREATE INDEX IF NOT EXISTS simulation_scenario_time
                    ON simulation_scenario(time, id)
            """)
            ensure_alarm_schema(db)
            if self.latest(db) is None:
                self.record(db, timestamp - 168 * HOUR, "normal")
                for offset, minutes, scenario in (
                    (141 * HOUR, 34, "cooling_overload"),
                    (83 * HOUR, 19, "offline"),
                    (48 * HOUR, 23, "lighting_overload"),
                    (15 * HOUR, 38, "overload"),
                    (7 * HOUR, 27, "offline"),
                    (4 * HOUR, 15, "cooling_overload"),
                    (22 * MINUTE, 8, "lighting_overload"),
                ):
                    start = timestamp - offset
                    self.record(db, start, scenario)
                    self.record(db, start + minutes * MINUTE, "normal")

    @staticmethod
    def latest(db):
        return db.execute("""
            SELECT time, scenario FROM simulation_scenario ORDER BY id DESC LIMIT 1
        """).fetchone()

    def state(self):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            return self.latest(db)

    def change(self, timestamp, scenario):
        with self.documents.write() as db:
            since, previous = self.latest(db)
            if scenario != previous:
                since = max(timestamp, since)
                self.record(db, since, scenario)
            return since, scenario

    def record(self, db, timestamp, scenario):
        db.execute("INSERT INTO simulation_scenario(time, scenario) VALUES (?, ?)", (timestamp, scenario))
        if scenario == "offline":
            db.execute("""
                INSERT INTO simulation_alarm(point_id, device, message, level, start)
                VALUES (NULL, ?, '站级通信中断，测点停止更新', 3, ?)
            """, (STATION, timestamp))
            return

        db.execute("""
            UPDATE simulation_alarm SET end = ? WHERE end IS NULL AND point_id IS NULL
            AND id NOT IN (SELECT alarm_id FROM received_alarm)
        """, (timestamp,))
        values = self.sample(timestamp, scenario)
        active = dict(db.execute("""
            SELECT point_id, id FROM simulation_alarm WHERE end IS NULL
            AND id NOT IN (SELECT alarm_id FROM received_alarm)
        """))
        for point, (limit, level) in CURRENT_RULES.items():
            if values[point] > limit:
                if point not in active:
                    device = self.devices[point.split(".")[0]]
                    db.execute("""
                        INSERT INTO simulation_alarm(point_id, device, message, level, start)
                        VALUES (?, ?, ?, ?, ?)
                    """, (point, device, f"电流高于 {limit} A 上限", level, timestamp))
            elif point in active:
                db.execute(
                    "UPDATE simulation_alarm SET end = ? WHERE id = ?",
                    (timestamp, active[point]),
                )

    def history(self, point, unit, hours, timestamp, *, resolution=None):
        start = timestamp - hours * HOUR
        step = resolution or HISTORY_STEPS[hours]
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            db.execute("BEGIN")
            before = db.execute("""
                SELECT scenario FROM simulation_scenario
                WHERE time < ? ORDER BY time DESC, id DESC LIMIT 1
            """, (start,)).fetchone()
            changes = db.execute("""
                SELECT time, scenario FROM simulation_scenario WHERE time BETWEEN ? AND ? ORDER BY time, id
            """, (start, timestamp)).fetchall()

        times = set(range((start // step + 1) * step, timestamp, step))
        times.update((start, timestamp))
        for change_time, _ in changes:
            times.update((max(start, change_time - 1), change_time))

        scenario = before[0] if before else "normal"
        changes = iter(changes)
        change = next(changes, None)
        samples = []
        for sample_time in sorted(times):
            while change is not None and change[0] <= sample_time:
                _, scenario = change
                change = next(changes, None)
            value = None if scenario == "offline" else self.sample(sample_time, scenario)[point]
            samples.append({"time": sample_time, "value": value})
        result = {"point": point, "unit": unit, "source": "simulation", "samples": samples}
        if resolution is not None:
            result["stepMs"] = step
        return result

    def alarms(self, timestamp):
        with closing(sqlite3.connect(self.documents.path, timeout=5)) as db:
            rows = db.execute("""
                SELECT id, device, point_id, message, level, start, end FROM simulation_alarm
                WHERE (end IS NULL OR end >= ?) AND id NOT IN (SELECT alarm_id FROM received_alarm)
                ORDER BY start DESC, id DESC
            """, (timestamp - 168 * HOUR,)).fetchall()
        return {
            "source": "simulation",
            "events": [
                {"id": f"simulation-{event_id}", "device": device, "pointId": point, "message": message,
                 "level": level, "start": start, "end": end}
                for event_id, device, point, message, level, start, end in rows
            ],
        }


class ReportError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def report_date(value):
    try:
        parsed = date.fromisoformat(value)
        if value == parsed.isoformat():
            return parsed
    except (TypeError, ValueError):
        pass
    raise ReportError("日期须使用 YYYY-MM-DD 格式。")


def beijing_day(timestamp):
    return datetime.fromtimestamp(timestamp / 1000, BEIJING).date()


def day_start(day):
    return int(datetime(day.year, day.month, day.day, tzinfo=BEIJING).timestamp()) * 1000


def next_run(timestamp, clock):
    hour, minute = map(int, clock.split(":"))
    due = day_start(beijing_day(timestamp)) + hour * HOUR + minute * MINUTE
    return due if due > timestamp else due + DAY


def report_metrics(samples, start, *, storage=False, max_interval=DEMAND_HISTORY_STEP):
    """Count observations in [00:00, 24:00), using the right endpoint only for integration."""
    def empty():
        return dict(coveredMs=0, sampleCount=0, peakKw=None, peakAt=None, area=0.0, charge=0.0, discharge=0.0)

    hours = [dict(hour=i, **empty()) for i in range(24)]
    total = empty()
    previous = None
    for sample in samples:
        at, value = sample["time"], sample["value"]
        if value is None or not math.isfinite(value):
            previous = None
            continue
        if start <= at < start + DAY:
            bucket = hours[(at - start) // HOUR]
            for entry in (bucket, total):
                entry["sampleCount"] += 1
                if entry["peakKw"] is None or value > entry["peakKw"]:
                    entry.update(peakKw=value, peakAt=at)
        if previous and 0 < at - previous[0] <= max_interval:
            left, prior = previous
            # Match station_totals: signed storage setpoints hold until the
            # next reading. Other meters use a trapezoid split at each hour.
            slope = 0 if storage else (value - prior) / (at - left)
            cursor = max(start, left)
            while cursor < min(at, start + DAY):
                index = (cursor - start) // HOUR
                end = min(at, start + (index + 1) * HOUR)
                duration = end - cursor
                area = (prior + slope * (cursor - left + duration / 2)) * duration
                for entry in (hours[index], total):
                    entry["coveredMs"] += duration
                    entry["area"] += area
                    if storage:
                        entry["charge"] += max(-area, 0)
                        entry["discharge"] += max(area, 0)
                cursor = end
        previous = (at, value)
    for entry in (*hours, total):
        area, duration = entry.pop("area"), entry["coveredMs"]
        charge, discharge = entry.pop("charge"), entry.pop("discharge")
        if not all(map(math.isfinite, (area, charge, discharge))):
            raise ValueError("功率积分超出范围。")
        entry.update(averageKw=area / duration if duration else None,
                     energyKwh=area / HOUR if duration else None)
        if storage:
            entry.update(chargeKwh=charge / HOUR if duration else None,
                         dischargeKwh=discharge / HOUR if duration else None)
    return dict(hours=hours, **total)


class DailyReports:
    """A station-local schedule and immutable, point-scoped successful snapshots."""
    def __init__(self, server):
        self.server = server
        self.documents = server.store
        self.lock = Lock()
        self.wake = Event()
        self.stopped = Event()
        self.worker = None
        with self.documents.write() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS daily_report_schedule (
                    site TEXT PRIMARY KEY, revision INTEGER NOT NULL, point TEXT NOT NULL,
                    clock TEXT NOT NULL, first_due INTEGER, demo INTEGER NOT NULL
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS daily_report (
                    id INTEGER PRIMARY KEY, site TEXT NOT NULL, day TEXT NOT NULL, point TEXT NOT NULL,
                    status TEXT NOT NULL, attempted INTEGER NOT NULL, attempts INTEGER NOT NULL,
                    summary TEXT NOT NULL, hours TEXT NOT NULL, UNIQUE(site, day, point)
                )
            """)

    def read(self):
        return closing(sqlite3.connect(self.documents.path.as_uri() + "?mode=ro", uri=True, timeout=5))

    @property
    def site(self):
        # A release upgrade retains history. A demo, an ingest stream and a
        # different project must never inherit one another's schedules.
        release = self.server.project_release or {}
        inventory = self.server.project_inventory or {}
        return json.dumps([self.server.instance_id, release.get("projectId"), inventory.get("siteId"),
                           release.get("mode", "demo"), self.server.telemetry.ingest])

    @property
    def station_name(self):
        return (self.server.project_inventory or {}).get("name", "当前采集站" if self.server.telemetry.ingest else STATION)

    def schedule(self, db, now):
        points = self.server.report_points()
        row = db.execute("SELECT revision, point, clock, first_due, demo FROM daily_report_schedule WHERE site=?",
                         (self.site,)).fetchone()
        revision, point, clock, first_due, demo = row or (0, None, "00:10", None, False)
        if point not in points or demo and CustomerAccounts.configured(db):
            point, first_due = next(iter(points), ""), None
        return dict(enabled=first_due is not None, revision=revision, time=clock, pointId=point,
                    firstRunAt=first_due, nextRunAt=next_run(now, clock) if first_due is not None else None), first_due, demo

    def configure(self, body, actor):
        if (body.keys() != {"enabled", "pointId", "time", "revision"} or type(body["enabled"]) is not bool
                or type(body["revision"]) is not int or body["revision"] < 0
                or not isinstance(body["time"], str)
                or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", body["time"])):
            raise ReportError("请提交有效的计划版本、开关、测点和 HH:mm 北京时间。")
        point = self.check_point(body["pointId"])
        with self.lock, self.documents.write() as db:
            now = now_ms()
            current, first_due, _ = self.schedule(db, now)
            if actor is None and CustomerAccounts.configured(db):
                raise ReportError("请先登录。", 403)
            if current["revision"] != body["revision"]:
                raise ReportError("日报计划已更新，请刷新后重试。", 409)
            if all(current[key] == body[key] for key in body):
                return {"schedule": current}
            clock = body["time"]
            first_due = next_run(now, clock) if body["enabled"] else None
            db.execute("""
                INSERT OR REPLACE INTO daily_report_schedule(site,revision,point,clock,first_due,demo)
                VALUES(?,?,?,?,?,?)
            """, (self.site, current["revision"] + 1, point, clock, first_due, actor is None))
            CustomerAccounts.audit(db, "operation", "report.schedule", actor, target_id=point,
                                   target_label=self.server.report_points()[point],
                                   detail=("启用" if first_due else "停用") + f"运行日报，每日 {clock}（北京时间）")
            result, _, _ = self.schedule(db, now)
        self.wake.set()
        return {"schedule": result}

    def check_point(self, point):
        if not isinstance(point, str) or point not in self.server.report_points():
            raise ReportError("请选择本站有历史记录权限的有功功率测点。")
        return point

    @staticmethod
    def check_day(value, today):
        day = report_date(value)
        if not today - timedelta(days=REPORT_DAYS) <= day < today:
            raise ReportError("仅支持最近六个完整自然日（北京时间）。")
        return day

    @staticmethod
    def detail(row):
        return dict(id=row[0], hours=json.loads(row[2]), **json.loads(row[1]))

    def query(self, params, can_manage):
        now = now_ms()
        today = beijing_day(now)
        if params.keys() == {"preview", "pointId"}:
            day = self.check_day(params["preview"], today)
            point = self.check_point(params["pointId"])
            if not self.lock.acquire(blocking=False):
                raise ReportError("正在生成日报，请稍后重试。", 429)
            try:
                return {"report": dict(id=0, **self.snapshot(day, point, "preview"))}
            finally:
                self.lock.release()
        points = self.server.report_points()
        with self.read() as db:
            db.execute("BEGIN")
            if params.keys() == {"id"}:
                if not re.fullmatch(r"[1-9][0-9]{0,17}", params["id"]):
                    raise ReportError("日报编号无效。")
                row = db.execute("SELECT id, summary, hours, point FROM daily_report WHERE site=? AND id=?",
                                 (self.site, params["id"])).fetchone()
                if not row or row[3] not in points:
                    raise ReportError("日报不存在。", 404)
                return {"report": self.detail(row)}
            if not params.keys() <= {"from", "to", "pointId"}:
                raise ReportError("日报查询参数无效。")
            last = report_date(params["to"]) if "to" in params else today - timedelta(days=1)
            first = report_date(params["from"]) if "from" in params else date.fromordinal(max(1, last.toordinal() - 29))
            if not 0 <= (last - first).days < 92:
                raise ReportError("归档查询范围须为连续 1 至 92 天。")
            selected = {self.check_point(params["pointId"])} if "pointId" in params else points
            schedule, _, _ = self.schedule(db, now)
            items = [dict(id=identifier, **json.loads(summary)) for identifier, point, summary in db.execute("""
                SELECT id, point, summary FROM daily_report WHERE site=? AND day BETWEEN ? AND ?
                ORDER BY day DESC, id DESC
            """, (self.site, first.isoformat(), last.isoformat())) if point in selected]
        return dict(canManage=can_manage, source="ingest" if self.server.telemetry.ingest else "simulation",
                    stationName=self.station_name,
                    today=today.isoformat(), minDate=(today - timedelta(days=REPORT_DAYS)).isoformat(),
                    maxDate=(today - timedelta(days=1)).isoformat(), schedule=schedule, items=items,
                    points=[dict(id=key, name=name) for key, name in points.items()])

    def snapshot(self, day, point, trigger):
        start = day_start(day)
        source = "ingest" if self.server.telemetry.ingest else "simulation"
        try:
            if getattr(self.server, "multi_gateway", False):
                samples = self.server.monitoring.daily_samples(point, start)
                metrics = report_metrics(samples, start, max_interval=self.server.monitoring.stale_ms,
                                         storage=self.server.monitoring.storage)
            else:
                history = self.server.monitoring.history(point, "kW", 24, start + DAY, resolution=DEMAND_HISTORY_STEP)
                if history["source"] != source or history["point"] != point or history["unit"] != "kW":
                    raise ValueError("历史数据来源或测点不匹配。")
                metrics = report_metrics(history["samples"], start, storage=point == "ess1.p")
            status, message = ("ready", "") if metrics["coveredMs"] else ("empty", "没有可积分的连续样本，可稍后重试。")
        except (sqlite3.Error, OSError, KeyError, TypeError, ValueError, ArithmeticError):
            logging.exception("无法生成 %s %s 运行日报", day, point)
            status, message = "failed", "读取或汇总历史失败，可稍后重试。"
            metrics = report_metrics([], start, storage=point == "ess1.p")
        return dict(date=day.isoformat(), pointId=point, pointName=self.server.report_points()[point],
                    stationName=self.station_name,
                    generatedAt=now_ms(), trigger=trigger, status=status, source=source, message=message, **metrics)

    def manual(self, body, actor):
        if body.keys() != {"date", "pointId"}:
            raise ReportError("请提交日报日期和测点。")
        with self.lock:
            day = self.check_day(body["date"], beijing_day(now_ms()))
            return self.archive(day, self.check_point(body["pointId"]), actor)

    def archive(self, day, point, actor, *, revision=None):
        key = self.site, day.isoformat(), point
        lookup = "SELECT id,summary,hours,status FROM daily_report WHERE site=? AND day=? AND point=?"
        with self.read() as db:
            row = db.execute(lookup, key).fetchone()
            if row and row[3] == "ready":
                return dict(report=self.detail(row), created=False)
        trigger = "scheduled" if revision is not None else "manual"
        snapshot = self.snapshot(day, point, trigger)
        hours = snapshot.pop("hours")
        with self.documents.write() as db:
            if revision is not None:
                current, _, _ = self.schedule(db, now_ms())
                if not current["enabled"] or current["revision"] != revision or self.stopped.is_set():
                    return
            elif actor is None and CustomerAccounts.configured(db):
                raise ReportError("请先登录。", 403)
            # The history query holds no writer lock. Recheck on commit even
            # when a second process raced the same manual or scheduled run.
            row = db.execute(lookup, key).fetchone()
            if row and row[3] == "ready":
                return dict(report=self.detail(row), created=False)
            db.execute("""
                INSERT INTO daily_report(site,day,point,status,attempted,attempts,summary,hours) VALUES(?,?,?,?,?,1,?,?)
                ON CONFLICT(site,day,point) DO UPDATE SET status=excluded.status,attempted=excluded.attempted,
                    attempts=attempts+1,summary=excluded.summary,hours=excluded.hours WHERE status!='ready'
            """, (*key, snapshot["status"], snapshot["generatedAt"], json.dumps(snapshot), json.dumps(hours)))
            report = self.detail(db.execute(lookup, key).fetchone())
            CustomerAccounts.audit(db, "operation", "report." + trigger, actor,
                                   result="success" if report["status"] == "ready" else "failure",
                                   target_id=str(report["id"]), target_label=f'{day} {report["pointName"]}',
                                   detail=report["message"] or f'运行日报已归档，样本数 {report["sampleCount"]}')
        return dict(report=report, created=True)

    def run_once(self, now):
        """Process at most one due day, oldest first. Return seconds until the next check."""
        with self.lock:
            with self.read() as db:
                plan, first_due, demo = self.schedule(db, now)
                if first_due is None:
                    return None
                point = plan["pointId"]
                delay = min(300, (plan["nextRunAt"] - now) / 1000)
                # A run at today's clock time targets yesterday. Retain
                # first_due across restarts, never backfill before opt-in.
                due = plan["nextRunAt"] - DAY
                pending = None
                for offset in range(REPORT_DAYS - 1, -1, -1):
                    when = due - offset * DAY
                    day = beijing_day(when - DAY)
                    if when < first_due or (beijing_day(now) - day).days > REPORT_DAYS:
                        continue
                    row = db.execute("SELECT status, attempted, attempts FROM daily_report WHERE site=? AND day=? AND point=?",
                                     (self.site, day.isoformat(), point)).fetchone()
                    if not row or (row[0] != "ready" and row[2] < 3 and now >= row[1] + HOUR):
                        pending = day
                        break
            if pending and self.server.report_authorized(demo):
                self.archive(pending, point, None, revision=plan["revision"])
                return 5
            return delay

    def run(self):
        while not self.stopped.is_set():
            self.wake.clear()
            try:
                delay = self.run_once(now_ms())
            except Exception:
                logging.exception("定时日报任务稍后重试")
                delay = 300
            if not self.stopped.is_set():
                self.wake.wait(delay)

    def start(self):
        self.worker = Thread(target=self.run, daemon=True, name="station-daily-report")
        self.worker.start()

    def close(self):
        self.stopped.set()
        self.wake.set()
        if self.worker:
            self.worker.join(timeout=6)
