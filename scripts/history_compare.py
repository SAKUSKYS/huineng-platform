"""Read-only query comparison of a verified backup and its incremental revision.

python scripts/history_compare.py --snapshot DIR --sqlite run.rehearsal.sqlite3
python scripts/history_compare.py --snapshot DIR --revision 2 --stream 1 --point in1.p --days 7 \
    --mysql-schema hn_rehearsal_trial --mysql-user reader --mysql-port 53306

An unqualified comparison requires the active revision. The receipt timestamp
is the query clock. No live frame, account, catalogue or service is loaded.
"""
import argparse
from contextlib import contextmanager
from datetime import datetime
import json
from math import ceil
from pathlib import Path
import sys
from time import perf_counter

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import history_statistics as stats
from scripts import history_incremental as inc
from scripts.history_rehearsal import digest, require


class SnapshotStream:
    """The production query owns its read transaction on this immutable copy."""
    def __init__(self, db, stream, mode, points):
        self.db = db
        self.stream = stream
        self.mode = mode
        self.catalog = self.point_scope = frozenset(points)

    @contextmanager
    def read(self):
        # history_statistics.query starts its own transaction. This handle
        # belongs solely to inc._source and was opened immutable, mode=ro.
        self.db.rollback()
        try:
            yield self.db
        finally:
            self.db.rollback()

    def latest_frame(self, db):
        return None


def _reference(store, point, days, until, now, hour):
    result = stats.query(store, point, "", days, until, now, hour=hour)
    # No live receipt or original frame is copied into the rehearsal schema.
    for key in ("unit", "lastReceivedAt", "stale"):
        del result[key]
    return result


def _projection(target, rev, stream, point, days, until, now, hour):
    start, end, step = stats._range(days, until, now)
    if hour is not None:
        require(days == 1 and type(hour) is int and 0 <= hour < 24, "单小时查询仅支持单日内的 0 至 23 时。")
        start += hour * stats.HOUR
        require(start < end, "所选时段尚未开始。")
        end = min(end, start + stats.HOUR)
    width = min(step, stats.HOUR)
    channel = target.read("""SELECT gateway_id,source_mode FROM hn_inc_stream WHERE stream_id=?
                             AND from_rev<=? AND (until_rev=0 OR until_rev>?)""", (stream, rev, rev))
    require(len(channel) == 1, "所选版本的采集流缺失或重叠")
    gateway, mode = channel[0]
    # Generate at most 8,760 hourly keys in one statement, using two sequences
    # of at most 96 entries. Driving the join from time slots constrains all
    # four primary-key columns, including point_id after bucket_at.
    count = len(range(start, end, width))
    span = min(count, 96)
    parts = (count + span - 1) // span
    join = "STRAIGHT_JOIN" if target.mysql else "CROSS JOIN"
    rows = target.read(f"""
        WITH RECURSIVE blocks(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM blocks WHERE i+1<?),
                     offsets_n(j) AS (SELECT 0 UNION ALL SELECT j+1 FROM offsets_n WHERE j+1<?)
        SELECT b.bucket_at,b.sample_count,b.replay_count,b.value_total,b.value_low,b.value_high,
               b.low_at,b.high_at,b.first_at,b.last_at
        FROM blocks g CROSS JOIN offsets_n o
        {join} hn_inc_bucket b ON b.bucket_at=?+(g.i*?+o.j)*?
        WHERE g.i*?+o.j<? AND b.stream_id=? AND b.step_ms=? AND b.point_id=?
          AND b.from_rev<=? AND (b.until_rev=0 OR b.until_rev>?)
        ORDER BY b.bucket_at
    """, (parts, span, start, span, width, span, count, stream, width, point, rev, rev))
    require(len({r[0] for r in rows}) == len(rows), "目标时段包含重叠的统计桶")
    groups = {}
    for row in rows:
        key = start + (row[0] - start) // step * step
        groups.setdefault(key, []).append(row)
    buckets = [dict(time=t, **stats._summary(groups.get(t))) for t in range(start, end, step)]
    return dict(point=point, source=mode, gatewayId=gateway, days=days, stepMs=step,
                start=start, end=end, generatedAt=now, summary=stats._summary(rows), buckets=buckets)


def _selection(copy, stream, point, limit):
    require(type(limit) is int and 1 <= limit <= 320, "每流抽查测点数须为 1 至 320")
    require(stream is None or type(stream) is int and stream > 0, "采集流编号无效")
    require(point is None or stream is not None, "指定测点时须同时指定采集流")
    channels = copy.db.execute(inc.base.STREAMS.query).fetchall()
    selected = []
    for number, gateway, mode in channels:
        if stream is not None and number != stream:
            continue
        if point is None:
            rows = copy.db.execute("""SELECT DISTINCT point FROM history_bucket
                                      WHERE stream=? ORDER BY point LIMIT ?""", (number, limit))
        else:
            rows = copy.db.execute("""SELECT point FROM history_bucket
                                      WHERE stream=? AND point=? LIMIT 1""", (number, point))
        points = [row[0] for row in rows]
        if points:
            selected.append((SnapshotStream(copy.db, number, mode, points), points))
    require(selected, "所选采集流没有对应的历史测点")
    return selected


def _timings(values):
    values = sorted(values)
    return {label: round(values[ceil(len(values) * fraction) - 1], 3)
            for label, fraction in (("p50", .5), ("p95", .95), ("max", 1))}


def _match(expected, actual, index):
    for key in expected.keys() | actual.keys():
        if key == "buckets":
            continue
        require(expected.get(key) == actual.get(key), f"第 {index} 次查询的 {key} 不一致")
    left, right = expected["buckets"], actual["buckets"]
    require(len(left) == len(right), f"第 {index} 次查询的时间槽数不一致")
    for i, (a, b) in enumerate(zip(left, right), 1):
        require(a == b, f"第 {index} 次查询的第 {i} 个时间槽不一致")


def compare(directory, target, *, revision=None, stream=None, point=None, days=None, until=None,
            hour=None, points_per_stream=2):
    """Check query semantics, not the entire ledger payload (use inc.verify for that)."""
    with inc._source(directory) as copy, inc._ledger(target, copy.owner, read_only=True) as (records, state):
        rev = state["active"] if revision is None else revision
        require(type(rev) is int and 1 <= rev <= len(records), "演练版本不存在")
        require(records[rev - 1][:3] == (rev, copy.identity, copy.stamp), "所选版本与当前备份不匹配")
        now = round(datetime.fromisoformat(copy.stamp).timestamp() * 1000)
        selected = _selection(copy, stream, point, points_per_stream)
        if days is None and until is None and hour is None:
            slots = [(d, None) for d in stats.STEPS] + [(1, (now - stats.midnight(now)) // stats.HOUR)]
        else:
            slots = [(1 if days is None else days, hour)]
        source_ms, target_ms, checks = [], [], []
        for store, points in selected:
            for key in points:
                for duration, clock in slots:
                    start = perf_counter()
                    expected = _reference(store, key, duration, until, now, clock)
                    middle = perf_counter()
                    actual = _projection(target, rev, store.stream, key, duration, until, now, clock)
                    end = perf_counter()
                    source_ms.append((middle - start) * 1000)
                    target_ms.append((end - middle) * 1000)
                    _match(expected, actual, len(checks) + 1)
                    buckets, summary = expected["buckets"], expected["summary"]
                    checks.append(dict(stream=store.stream, point=key, days=duration, hour=clock,
                                       start=expected["start"], end=expected["end"], stepMs=expected["stepMs"],
                                       slots=len(buckets), emptySlots=sum(row["count"] == 0 for row in buckets),
                                       samples=summary["count"], backfillCount=summary["backfillCount"],
                                       sha256=digest(expected)))
            copy.unchanged()
        # Durations overlap. Do not aggregate sample counts across queries.
        nonempty = sum(bool(c["samples"]) for c in checks)
        return dict(status="verified" if nonempty else "empty", engine="mysql8" if target.mysql else "sqlite",
                    **state, selected=rev, streams=len(selected), points=sum(len(p) for _, p in selected),
                    queries=len(checks), nonemptyQueries=nonempty, slots=sum(c["slots"] for c in checks),
                    emptySlots=sum(c["emptySlots"] for c in checks),
                    backfillQueries=sum(bool(c["backfillCount"]) for c in checks),
                    sourceMs=_timings(source_ms), targetMs=_timings(target_ms), checks=checks)


def main(args=None):
    parser = argparse.ArgumentParser(description="离线对照历史统计查询，默认核验当前活动版。")
    parser.add_argument("--snapshot", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--sqlite", type=Path)
    mode.add_argument("--mysql-schema")
    parser.add_argument("--mysql-port", type=int)
    parser.add_argument("--mysql-user")
    parser.add_argument("--revision", type=int, help="指定已保存的版本号")
    parser.add_argument("--stream", type=int, help="采集流编号")
    parser.add_argument("--point", help="历史测点编号，区分大小写")
    parser.add_argument("--points-per-stream", type=int, default=2)
    parser.add_argument("--days", type=int, choices=tuple(stats.STEPS))
    parser.add_argument("--date", help="北京时间结束日期 YYYY-MM-DD")
    parser.add_argument("--hour", type=int, help="单日内指定小时 0 至 23")
    cfg = parser.parse_args(args)
    try:
        with inc.destination(cfg.sqlite, schema=cfg.mysql_schema, port=cfg.mysql_port, user=cfg.mysql_user,
                             verify=True) as target:
            report = compare(cfg.snapshot, target, revision=cfg.revision, stream=cfg.stream, point=cfg.point,
                             days=cfg.days, until=cfg.date, hour=cfg.hour, points_per_stream=cfg.points_per_stream)
    except ValueError as error:
        parser.error(str(error))
    except Exception as error:
        parser.error(f"核对失败 ({type(error).__name__})，请核对备份、版本和只读目标。")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["status"] == "verified" else 3


if __name__ == "__main__":
    sys.exit(main())
