"""Exercise a private station under signed traffic. No deployment paths or network targets accepted."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import math
from pathlib import Path
import secrets
import sqlite3
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
from types import SimpleNamespace

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from gateway.client import signed_post
from gateway.model import POINT_IDS, sampled_values
from gateway.protocol import now_ms
from gateway_receiver import BACKFILL_PATH, MAX_BACKFILL_FRAMES, PUSH_PATH
from scripts import backup_project
from scripts.history_rehearsal import digest, require
from server import HuinengServer
from service_health import LocalServer, local_response


CHANNEL = dict(customerId="history-lab", gatewayId="lab-edge", mode="simulation")
POINT = "in1.p"


def latency(values):
    """Nearest-rank percentiles in milliseconds, including connection and signed reply."""
    ordered = sorted(values)
    require(ordered, "没有测量样本")
    return dict(count=len(values), **{
        label: round(ordered[math.ceil(len(ordered) * fraction) - 1], 3)
        for label, fraction in (("p50", .5), ("p95", .95), ("p99", .99), ("max", 1))})


def frame(at):
    readings = sampled_values(at, "normal")
    require(readings.keys() == set(POINT_IDS), "网关点表不完整")
    return dict(CHANNEL, scenario="normal", sentAt=at,
                samples={key: [at, value] for key, value in readings.items()})


def snapshot(database):
    # This fixture is not a release. The production backup API still binds each
    # receipt to the same temporary instance, channel, and point catalog.
    site = SimpleNamespace(id=CHANNEL["customerId"], tenant_id="lab")
    channel = SimpleNamespace(id=CHANNEL["gatewayId"], mode=CHANNEL["mode"])
    release = SimpleNamespace(manifest=dict(projectId=site.id, release="lab", schemaVersion="1",
                                            digest=digest(sorted(POINT_IDS))))
    plan = SimpleNamespace(databases={site.id: database}, gateway_groups={site.id: [channel]},
                           validate_database=lambda _: None, release_for=lambda _: release,
                           channel_bindings=lambda _: {}, binding_digest=digest)
    return backup_project.create(plan, site).parent


class Traffic:
    def __init__(self, port, key):
        self.port = port
        self.key = key
        self.live = []
        self.late = []
        self.latencies = []
        self.retries = 0
        self.overruns = 0

    def send(self):
        at = now_ms()
        while self.live and self.live[-1][0] == at:
            time.sleep(.001)
            at = now_ms()
        data = frame(at)
        start = time.perf_counter()
        result = signed_post(self.port, PUSH_PATH, self.key, data, timeout=3)
        elapsed = (time.perf_counter() - start) * 1000
        require(result == dict(ok=True, sentAt=at), "实时帧回执不匹配")
        self.live.append((at, data["samples"][POINT][1]))
        return elapsed

    def replay(self, times, *, retry=False):
        for offset in range(0, len(times), MAX_BACKFILL_FRAMES):
            batch = times[offset:offset + MAX_BACKFILL_FRAMES]
            frames = [frame(at) for at in batch]
            for attempt in range(2 if retry else 1):
                data = dict(CHANNEL, sentAt=now_ms(), frames=frames)
                reply = signed_post(self.port, BACKFILL_PATH, self.key, data, timeout=5)
                require(reply.get("ok") and reply.get("accepted") == batch
                        and reply.get("sentAt") == data["sentAt"], "补传批次回执不匹配")
                if attempt:
                    self.retries += len(batch)
            self.late.extend((f["sentAt"], f["samples"][POINT][1]) for f in frames)

    def push_loop(self, done, interval):
        deadline = time.perf_counter()
        while not done.is_set():
            self.latencies.append(self.send())
            deadline += interval
            remaining = deadline - time.perf_counter()
            # Skip missed slots, never burst to conceal an overrun.
            if remaining < 0:
                missed = math.ceil(-remaining / interval)
                self.overruns += missed
                deadline += interval * missed
            done.wait(max(0, deadline - time.perf_counter()))

    def query(self):
        with local_response(self.port, "GET", "/api/history-statistics?point=" + POINT + "&days=7", 5) as r:
            require(r.status == 200, "历史查询失败")
            result = json.load(r)
        require(result["gatewayId"] == CHANNEL["gatewayId"] and result["point"] == POINT,
                "历史查询返回其他通道")
        return result["summary"]

    def read_loop(self, done):
        samples = []
        previous = 0
        while not done.is_set():
            start = time.perf_counter()
            summary = self.query()
            samples.append((time.perf_counter() - start) * 1000)
            require(summary["count"] >= previous, "并发期间累计样本数倒退")
            previous = summary["count"]
            done.wait(.035)
        return samples

    def verify(self, folder):
        expected = self.live + self.late
        values = [value for _, value in expected]
        received = self.query()
        require(received["count"] == len(expected) and received["backfillCount"] == len(self.late)
                and received["lastAt"] == self.live[-1][0] and received["firstAt"] == min(at for at, _ in expected)
                and received["min"] == min(values) and received["max"] == max(values)
                and math.isclose(received["avg"], math.fsum(values) / len(values), abs_tol=1e-8),
                "进线有功功率统计与网关原始记录不一致")
        path = folder / backup_project.DATABASE
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            latest, = db.execute("SELECT frame FROM received_stream").fetchone()
            require(json.loads(latest)["sentAt"] == self.live[-1][0], "补传覆盖了实时帧")
            rows = db.execute("SELECT point, step, sum(n), sum(replayed), max(last_at) "
                              "FROM history_bucket GROUP BY point, step").fetchall()
        require({(point, step) for point, step, *_ in rows} ==
                {(p, s) for p in POINT_IDS for s in (60_000, 3_600_000)}, "缺少测点统计")
        require(all((n, replay, last) == (len(expected), len(self.late), self.live[-1][0])
                    for _, _, n, replay, last in rows), "分钟或小时统计漏记或重复")
        return dict(liveFrames=len(self.live), replayFrames=len(self.late), retriedFrames=self.retries,
                    uniqueSamples=len(expected) * len(POINT_IDS), points=len(POINT_IDS))


def exercise(app, database, key, *, seconds, minutes, readers, interval, incremental):
    traffic = Traffic(app.server_port, key)
    traffic.send()
    boundary = (traffic.live[0][0] // 60_000 - minutes) * 60_000
    history = [boundary + t * 60_000 for t in range(minutes)]
    traffic.replay(history)
    done = Event()
    backups = []
    changes = {}

    def copy():
        start = time.perf_counter()
        folder = snapshot(database)
        backups.append((time.perf_counter() - start) * 1000)
        return folder

    target = database.parent / "target.rehearsal.sqlite3"
    with ThreadPoolExecutor(max_workers=1 + readers) as pool:
        start = time.perf_counter()
        writing = pool.submit(traffic.push_loop, done, interval / 1000)
        reading = [pool.submit(traffic.read_loop, done) for _ in range(readers)]
        try:
            time.sleep(min(.25, seconds * .2))
            first = copy()
            # Re-open already aggregated minutes, then repeat the same batch
            # as if its first receipt had been lost.
            traffic.replay([at + 15_000 for at in history[:MAX_BACKFILL_FRAMES]], retry=True)
            time.sleep(min(.25, seconds * .2))
            second = copy()
            if incremental:
                from scripts import history_incremental as inc
                before = len(traffic.live)
                with inc.destination(target) as dest:
                    delta = inc.sync([first, second], dest, batch_size=500)
                    require(delta["active"] == 1 and delta["latest"] == 2, "同步时工作版本意外变化")
                    changed = delta["versions"][-1]["tables"]["hn_history_bucket"]
                    require(changed["updated"] >= min(minutes, MAX_BACKFILL_FRAMES) * len(POINT_IDS),
                            "增量漏掉了迟到的历史统计")
                    changes.update(liveDuringCopy=len(traffic.live) - before, revisedBuckets=changed["updated"])
            done.wait(max(0, start + seconds - time.perf_counter()))
        finally:
            done.set()
        writing.result()
        queries = [duration for r in reading for duration in r.result()]
    elapsed = time.perf_counter() - start
    # A final signed sample supplies a known high-water mark after the writer
    # stops, so the last snapshot cannot be identical to the online one.
    traffic.send()
    final = copy()
    check = traffic.verify(final)
    if incremental:
        with inc.destination(target) as dest:
            result = inc.sync([first, second, final], dest, batch_size=500)
            require(result["latest"] == 3 and result["active"] == 1, "最终追平失败")
            switched = inc.activate(final, dest)
            require(switched["active"] == 3, "校验后切换失败")
            inc.verify(final, dest)
            restored = inc.activate(first, dest, rollback=True)
            require(restored["active"] == 1, "旧版回退失败")
            inc.verify(first, dest)
            changes["verifiedVersions"] = [1, 3, 1]
    return dict(seconds=round(elapsed, 3), readers=readers, periodMs=interval, historyMinutes=minutes,
                pushMs=latency(traffic.latencies), queryMs=latency(queries), backupMs=latency(backups),
                overruns=traffic.overruns, stats=check, incremental=changes)


def run(*, seconds=15, minutes=60, readers=2, interval=100, incremental=False):
    require(1 <= seconds <= 900 and 1 <= minutes <= 1440 and 1 <= readers <= 4
            and 20 <= interval <= 500, "压测参数超出范围")
    with TemporaryDirectory(prefix="hn-history-lab-") as root:
        database = Path(root).resolve() / "lab.sqlite3"
        secret = secrets.token_hex(32)
        channel = dict(id=CHANNEL["gatewayId"], mode=CHANNEL["mode"], secret=secret, port=1, push=True)
        with HuinengServer(0, database, instance_id=CHANNEL["customerId"], gateway=channel) as app:
            worker = Thread(target=LocalServer.serve_forever, args=(app, .02))
            worker.start()
            try:
                return exercise(app, database, secret.encode("ascii"), seconds=seconds, minutes=minutes,
                                readers=readers, interval=interval, incremental=incremental)
            finally:
                app.shutdown()
                worker.join()


def main():
    parser = argparse.ArgumentParser(description="在临时目录与随机回环端口验证采集、查询、补传及在线备份。")
    parser.add_argument("--seconds", type=int, default=15, help="持续上报秒数下限，1 至 900")
    parser.add_argument("--minutes", type=int, default=60, help="预置网关历史分钟数，1 至 1440")
    parser.add_argument("--readers", type=int, default=2, help="并发查询数，1 至 4")
    parser.add_argument("--interval", type=int, default=100, help="目标上报间隔，20 至 500 毫秒")
    parser.add_argument("--incremental", action="store_true", help="增加快照增量同步、切换和回退复核")
    print(json.dumps(run(**vars(parser.parse_args())), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
