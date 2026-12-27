"""Commission an isolated station/field pair. Does not use any installed project or device."""
import argparse
from collections import defaultdict
from contextlib import ExitStack, closing, redirect_stdout
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection, HTTPException
from io import StringIO
import json
from math import fsum, isclose
from pathlib import Path
from secrets import token_hex
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from gateway.model import sampled_values
from gateway.protocol import FRESH_MS, encode, now_ms
from scripts.field_pair import prepare
from scripts.field_report import save_report

MINUTE = 60_000
BEIJING = timezone(timedelta(hours=8))
CHECK_POINTS = ("in1.p", "out4.p", "out1.s", "pv1.p", "ess1.soc")
FIELD_CMD = ["-m", "gateway.field", "--config", "field.local.json"]


class CheckFailed(Exception):
    pass


def require(ok, error):
    if not ok:
        raise CheckFailed(error)


def stamp(ms):
    return datetime.fromtimestamp(ms / 1000, BEIJING).isoformat(timespec="milliseconds")


def ports():
    with socket.socket() as first, socket.socket() as second:
        for sock in (first, second):
            sock.bind(("127.0.0.1", 0))
        return first.getsockname()[1], second.getsockname()[1]


def request(port, path, data=None, token=None):
    with closing(HTTPConnection("127.0.0.1", port, timeout=5)) as client:
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        client.request("POST" if data else "GET", path, encode(data) if data else None, headers)
        with client.getresponse() as response:
            require(response.status == 200, f"{path.split('?')[0]} 返回 HTTP {response.status}")
            return json.load(response)


def wait_for(check, message, processes, timeout=15):
    until = time.monotonic() + timeout
    while True:
        require(all(p.poll() is None for p in processes), "临时进程已退出，请检查运行环境或端口占用")
        try:
            result = check()
            if result:
                return result
        except (OSError, HTTPException):
            pass
        if time.monotonic() >= until:
            raise CheckFailed(message)
        time.sleep(.1)


def stop(proc):
    if proc.poll() is None:
        proc.kill()
    proc.wait(timeout=8)


def spawn(stack, cwd, cmd):
    # Hold the original Popen handle. Never find or stop a process by name/port.
    proc = subprocess.Popen([sys.executable, "-B", "-X", "utf8", *cmd], cwd=cwd,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    stack.callback(stop, proc)
    return proc


def checkpoint(report, name, note):
    at = now_ms()
    report["steps"].append(dict(at=stamp(at), name=name, note=note))
    print(f"{stamp(at)[11:19]}  {name}  {note}", flush=True)


def collect(port, config, held=()):
    at = now_ms()
    values = {k: v for k, v in sampled_values(at, "normal").items() if k not in held}
    request(port, "/api/ingest", {"customerId": config["customerId"], "timestamp": at,
                                  "values": values}, config["ingestToken"])
    return at, values


def check_summary(summary, group, offline, point):
    require(summary["count"] == len(group) and
            summary["backfillCount"] == sum(t in offline for t, _ in group),
            f"{point} 统计样本有重复、遗漏或补传标记不符")
    if not group:
        require(all(summary[k] is None for k in ("min", "max", "avg", "firstAt", "lastAt", "minAt", "maxAt")),
                f"{point} 无样本时段出现读数")
        return
    low = min(group, key=lambda x: x[1])
    high = max(group, key=lambda x: x[1])
    require(summary["firstAt"] == group[0][0] and summary["lastAt"] == group[-1][0] and
            (summary["minAt"], summary["min"]) == low and (summary["maxAt"], summary["max"]) == high and
            isclose(summary["avg"], fsum(v for _, v in group) / len(group), abs_tol=1e-10),
            f"{point} 首末采样时间、极值或均值不符")


def check_history(port, readings, offline, minute, points=CHECK_POINTS):
    # Match the station API to the simulator's own input journal. A replay ACK
    # alone does not prove the point samples are present or have the right times.
    by_day = defaultdict(list)
    for at, values in readings:
        by_day[stamp(at)[:10]].append((at, values))
    for point in points:
        path = "/api/history?point=" + point + "&hours=1"
        raw = request(port, path)["samples"]
        received = [(r["time"], r["value"]) for r in raw if r.get("backfilled")]
        expected = [(t, values[point]) for t, values in readings if t in offline and point in values]
        require(received == expected, f"{point} 补传的时间、数值、顺序或数量不符")
        for date, rows in by_day.items():
            # Hour-scoped requests stay small even for a run at the end of a day.
            for hour in sorted({int(stamp(t)[11:13]) for t, _ in rows}):
                group = [(t, values[point]) for t, values in rows if point in values and int(stamp(t)[11:13]) == hour]
                query = f"/api/history-statistics?point={point}&days=1&date={date}&hour={hour}"
                stats = request(port, query)
                require(stats["source"] == "ingest" and stats["point"] == point and
                        stats["stepMs"] == MINUTE and stats["gatewayId"] == "check-edge",
                        f"{point} 统计来源或时间粒度不符")
                check_summary(stats["summary"], group, offline, point)
                slots = defaultdict(list)
                for t, value in group:
                    slots[t - t % MINUTE].append((t, value))
                for bucket in stats["buckets"]:
                    check_summary(bucket, slots.pop(bucket["time"], []), offline, point)
                require(not slots, f"{point} 有样本的分钟缺少统计记录")
    if minute is not None:
        check_minute(port, readings, offline, minute)


def check_minute(port, readings, offline, minute):
    minute_end = minute + MINUTE
    expected = [(t, row) for t, row in readings if minute <= t < minute_end]
    times = [minute, *(t for t, _ in expected), minute_end]
    require(expected and all(t in offline for t, _ in expected) and
            all(0 <= b - a <= 5000 for a, b in zip(times, times[1:])),
            "离线分钟内采样不连续，请保持电脑运行并检查系统时钟")
    q = request(port, "/api/history-quality?date=" + stamp(minute)[:10])
    require(len(q["channels"]) == 1 and q["end"] >= minute_end, "分钟记录未闭合")
    ch = q["channels"][0]
    require(ch["source"] == "ingest" and ch["gatewayId"] == "check-edge" and
            ch["observedFrom"] is not None and ch["observedFrom"] <= minute,
            "统计来源或首个采样分钟不符")
    index = (minute - ch["observedFrom"]) // MINUTE
    points = ch["points"]
    require(len(points) == len(expected[0][1]) and {p["point"] for p in points} == set(expected[0][1]) and
            all(p["minutes"][index:index+1] == "2" for p in points),
            "存在未标记补传的测点")
    complete = [t for t, _ in readings if q["start"] <= t < q["end"]]
    require(all(p["count"] == len(complete) and p["backfillCount"] == sum(t in offline for t in complete)
                for p in points), "分钟统计中的样本数或补传数不符")


def check_receipts(queue, results):
    review = queue["pointReview"]
    results.update(pending=queue["pending"], expired=queue["expired"], replayedFrames=queue["replayed"],
                   written=review["written"], duplicate=review["duplicate"], expiredSamples=review["expired"],
                   skipped=review["skipped"], reviewedFrames=review["reviewedFrames"])
    require(queue["healthy"] and not queue["pending"] and not queue["expired"] and
            queue["replayed"] >= results["pendingAfterRestart"], "存在待传、过期或未签收的帧")
    require(not review["unreviewedFrames"] and queue["replayed"] == review["reviewedFrames"] and
            review["expired"] == review["skipped"] == 0 and
            review["written"] + review["duplicate"] == review["total"],
            "帧已签收，但逐点回执缺失或存在过期、跳过的读数")
    require(review["written"] == results["offlineSamples"], "补传确认的有效读数与离线输入不一致")


def check_interruption(payload, base, expected, held):
    """Only the most recent *actual* reading is evidence for a held point."""
    started, original = base
    sent, values = expected
    require(payload["delivery"]["connected"] and payload["delivery"]["mode"] == "ingest" and
            payload["delivery"]["gatewayId"] == "check-edge", "局部停报时网关断联或采集来源已变化")
    live = {row["id"]:row for row in payload["points"]}
    require(len(live) == len(payload["points"]) and live.keys() == original.keys(), "局部停报后点表发生变化")
    for key in held:
        row = live[key]
        require(row["value"] is None and row["quality"] == "stale" and row["staleReason"] == "sampleExpired",
                "超时测点仍显示有效值或失效原因不符")
        require(row["lastValid"] == dict(time=started, value=original[key]), "停报测点的上次有效时间或读数改变")
    for key, value in values.items():
        row = live[key]
        require(row["time"] == sent and row["value"] == value and row["quality"] in ("good", "alarm")
                and row["staleReason"] is None,
                "局部停报影响了仍在采集的测点")
    require(set(values) == original.keys() - held and values.get("out4.p") == 0 and "in1.p" in values,
            "备用出线零值或进线有效测点缺失")


def check_intervals(port, base, restored, held):
    minute = restored[0] - restored[0] % MINUTE
    require(minute <= base[0] <= restored[0] - FRESH_MS, "停报未在同一分钟内完成，请检查系统时钟和进程负载")
    data = request(port, "/api/history-quality?date=" + stamp(minute)[:10])
    require(data["end"] >= minute + MINUTE and len(data["channels"]) == 1, "恢复分钟未闭合或通道不符")
    ch = data["channels"][0]
    require(ch["gatewayId"] == "check-edge" and ch["source"] == "ingest" and
            ch["observedFrom"] is not None and ch["observedFrom"] <= minute, "恢复分钟来源不符")
    idx = (minute - ch["observedFrom"]) // MINUTE
    points = ch["points"]
    require(len(points) == len(restored[1]) and {p["point"] for p in points} == set(restored[1]) and
            all(p["minutes"][idx:idx+1] in ("1", "2") for p in points), "恢复分钟存在整分钟缺测")
    info = ch.get("intervals")
    require(info and info["thresholdMs"] == FRESH_MS and info["incomplete"] == [], "采样明细不完整或阈值不符")
    require(set(info["byPoint"]) == held, "长间隔涉及的测点与停报范围不符")
    pair = [base[0], restored[0]]
    for row in info["byPoint"].values():
        require(row["count"] == 1 and row["longest"] == pair and row["latest"] == [pair],
                "长间隔次数或采样时间与现场记录不符")


def interrupt_meter(port, field_port, config, report, processes, readings, offline, fresh, drained):
    def through_boundary(boundary):
        # Keep the rest of the station supplied while waiting for a closed minute.
        while readings[-1][0] < boundary:
            time.sleep(2)
            record = collect(field_port, config)
            require(0 < record[0] - readings[-1][0] <= 5000, "等待分钟闭合期间采样不连续")
            readings.append(record)
            wait_for(lambda: fresh(record) and drained(), "恢复后连续采样未签收", processes)

    # If startup took longer than usual, start the interruption in the next minute.
    now = now_ms()
    if now % MINUTE > MINUTE - FRESH_MS - 10_000:
        through_boundary(now - now % MINUTE + MINUTE)
    # The gateway remains connected. Omit one entire meter and one point on a
    # second device. Keep publishing the real zero on the spare feeder.
    base = collect(field_port, config)
    readings.append(base)
    wait_for(lambda: fresh(base) and drained(), "局部停报前未收到新读数", processes)
    device = {p for p in base[1] if p.startswith("out3.")}
    held = device | {"in1.i"}
    require("out3.p" in device and "in1.i" in base[1], "缺少停报验收的设备或测点")
    report["results"].update(lastFullAt=stamp(base[0]), freshnessMs=FRESH_MS)
    checkpoint(report, "局部停报", f"暂停空调回路 {len(device)} 个测点及进线电流，网关和其余测点保持上报")
    start = time.monotonic()
    cycles = 0
    while True:
        time.sleep(2)
        batch = collect(field_port, config, held)
        require(0 < batch[0] - readings[-1][0] <= 5000, "局部停报检查期间其余设备采样不连续")
        readings.append(batch)
        cycles += 1
        require(request(port, "/api/telemetry")["delivery"]["connected"], "局部停报检查期间网关连接中断")
        if batch[0] >= base[0] + FRESH_MS + 1000:
            break
        require(time.monotonic() - start < FRESH_MS / 1000 + 6, "等待测点过期超时")
    wait_for(lambda: fresh(batch) and drained(), "局部停报后未签收其余测点", processes)
    check_interruption(request(port, "/api/telemetry"), base, batch, held)
    events = request(port, "/api/alarms")["events"]
    require(not any(row["pointId"] is None and (row["start"] >= base[0] or row["end"] is None)
                    for row in events), "局部停报期间出现站级通信中断告警")
    report["results"].update(heldPoints=len(held), livePoints=len(batch[1]), partialBatches=cycles)
    checkpoint(report, "失效与零值", f"{len(held)} 个过期测点保留末次读数，{len(batch[1])} 个正常更新，备用出线零值有效")
    restored = collect(field_port, config)
    readings.append(restored)
    wait_for(lambda: fresh(restored) and drained(), "设备恢复后未收到全部实时测点", processes)
    payload = request(port, "/api/telemetry")
    require(all(p["staleReason"] is None and p["quality"] in ("good", "alarm") and
                p["lastValid"] == dict(time=restored[0], value=restored[1][p["id"]]) for p in payload["points"]),
            "设备恢复后仍有无效测点或时间未更新")
    check_history(port, readings, offline, None, ("out3.p", "in1.i", "in1.p", "out4.p"))
    report["results"].update(interruptionMs=restored[0] - base[0], recoveredPoints=len(restored[1]),
                             recoveredAt=stamp(restored[0]), interruptionHistoryChecks=4)
    checkpoint(report, "设备恢复", f"间隔 {(restored[0]-base[0])/1000:.1f} 秒，{len(restored[1])} 个测点恢复，4 项历史统计一致")
    through_boundary(restored[0] - restored[0] % MINUTE + MINUTE)
    check_intervals(port, base, restored, held)
    report["results"].update(intervalPoints=len(held), intervalMinute=stamp(restored[0])[:16])
    checkpoint(report, "间隔追溯", f"{stamp(restored[0])[11:16]} 分钟内有采样，{len(held)} 个停报点的间隔起止均与现场一致")


def exercise(directory, report, full):
    results = report["results"]
    site_port, field_port = ports()
    owner = "check-" + token_hex(6)
    site_cmd = ["server.py", "--port", str(site_port), "--db", str(directory/"site.db"),
                "--field-binding", str(directory/"receiver.local.json"), "--dist", str(directory/"empty")]
    field_dir = directory / "现场端"
    with redirect_stdout(StringIO()):
        prepare(directory, owner, "check-edge", f"http://127.0.0.1:{site_port}", field_port, 2000)
    config = json.loads((field_dir / "field.local.json").read_text(encoding="utf8"))

    def status():
        body = request(field_port, "/api/delivery")
        require(body.get("customerId") == owner and body.get("gatewayId") == "check-edge",
                "临时现场端身份不符")
        return body

    def fresh(record):
        data = request(site_port, "/api/telemetry")
        if not data["delivery"]["connected"]:
            return False
        at, values = record
        points = {p["id"]: p for p in data["points"]}
        return all(p in points and points[p]["time"] == at and points[p]["value"] == v
                   for p, v in values.items())

    def drained():
        s = status()
        q = s["outbox"]
        return q if s["connected"] and q["pending"] == 0 and q["healthy"] else None

    with ExitStack() as stack:
        site = spawn(stack, ROOT, site_cmd)
        wait_for(lambda: request(site_port, "/api/health"), "项目端启动超时", [site])
        probe = subprocess.run([sys.executable, "-B", "-X", "utf8", *FIELD_CMD, "--check"],
                               cwd=field_dir, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=12)
        require(not probe.returncode, "签名连接测试未通过")
        checkpoint(report, "独立配对", "临时项目和现场端签名连接通过")
        field = spawn(stack, field_dir, FIELD_CMD)
        wait_for(drained, "现场端未收到实时回执", [site, field])
        first = collect(field_port, config)
        wait_for(lambda: fresh(first) and drained(), "首批测点未全部到达", [site, field])
        readings = [first]
        size = len(first[1])
        results["points"] = size
        checkpoint(report, "实时接收", f"{size} 个测点的设备时间和读数一致")

        stop(site)
        lost = now_ms()
        begin = time.monotonic()
        next_update = begin + 15
        target = (lost // MINUTE + 1) * MINUTE if full else None
        finish = target + MINUTE if full else lost + 2500
        checkpoint(report, "停止项目接收", f"现场端独立采集至 {stamp(finish)[11:19]}")
        while True:
            readings.append(collect(field_port, config))
            remaining = finish - now_ms()
            elapsed = time.monotonic() - begin
            require(abs(now_ms() - lost - elapsed * 1000) < 5000, "系统时钟发生跳变，请校时后重新验收")
            if remaining <= 0:
                break
            if time.monotonic() >= next_update:
                print(f"          现场采集中  {len(readings) - 1} 批，剩余约 {(remaining+999)//1000} 秒", flush=True)
                next_update = time.monotonic() + 15
            time.sleep(max(.05, min(2 if full else .5, remaining / 1000)))
        offline = {t for t, _ in readings[1:]}
        queued = status()["outbox"]
        require(len(offline) == len(readings) - 1 and queued["pending"] >= len(offline) and queued["healthy"],
                "现场暂存异常或待传帧少于已采集批次")
        results.update(pendingBeforeRestart=queued["pending"], offlineBatches=len(offline),
                       offlineSamples=len(offline) * size)
        checkpoint(report, "本地暂存", f"{len(offline)} 批读数，{queued['pending']} 帧待确认")

        stop(field)
        field = spawn(stack, field_dir, FIELD_CMD)
        restored = wait_for(status, "现场端重启超时", [field])
        require(restored["outbox"]["pending"] >= queued["pending"] and
                restored["outbox"]["oldestAt"] == queued["oldestAt"] and
                restored["field"]["lastIngestAt"] == readings[-1][0], "现场端重启后队列或最后读数丢失")
        results["pendingAfterRestart"] = restored["outbox"]["pending"]
        readings.append(collect(field_port, config))
        require(readings[-1][0] > readings[-2][0], "现场端重启后采样时间未递增")
        offline.add(readings[-1][0])
        results.update(offlineBatches=len(offline), offlineSamples=len(offline) * size,
                       offlineMs=round((time.monotonic() - begin) * 1000))
        checkpoint(report, "现场端重启", f"队列与末次采样恢复，续采 1 批，离线 {results['offlineMs']/1000:.1f} 秒共 {len(offline)} 批")

        resume = time.monotonic()
        site = spawn(stack, ROOT, site_cmd)
        queue = wait_for(drained, "连接恢复或补传确认超时", [site, field], timeout=55)
        results["recoveryMs"] = round((time.monotonic() - resume) * 1000)
        check_receipts(queue, results)
        checkpoint(report, "恢复项目接收", f"签收 {queue['replayed']} 帧，待传 0 帧，过期 0 帧")
        checkpoint(report, "逐点回执", f"有效写入 {results['written']:,} 条，重复 {results['duplicate']:,} 条，过期和跳过均为 0")

        require(fresh(readings[-1]), "补传完成后，实时测点与现场末次采样不符")
        last = collect(field_port, config)
        readings.append(last)
        wait_for(lambda: fresh(last) and drained(), "恢复后最新读数不符", [site, field])
        check_history(site_port, readings, offline, target)
        results["historyChecks"] = len(CHECK_POINTS)
        checkpoint(report, "历史追溯", "核对进线、备用出线、开关、光伏和储能的原始记录与分钟统计")
        if full:
            results["closedMinute"] = stamp(target)
            checkpoint(report, "完整分钟", f"{stamp(target)[:16].replace('T',' ')}，{size} 个测点的统计和补传标记一致")
        stop(field)
        stop(site)
        site = spawn(stack, ROOT, site_cmd)
        wait_for(lambda: request(site_port, "/api/health"), "重启后项目服务未就绪", [site])
        check_history(site_port, readings, offline, target)
        checkpoint(report, "项目端重启", "重新读取历史、补传标记和统计，结果一致")
        if full:
            field = spawn(stack, field_dir, FIELD_CMD)
            wait_for(drained, "现场端未重新连接到项目", [site, field])
            interrupt_meter(site_port, field_port, config, report, [site, field], readings, offline, fresh, drained)


def rehearse(full):
    report = dict(version=3, mode="minute" if full else "quick", passed=False, started=stamp(now_ms()),
                  steps=[], results={})
    started = time.monotonic()
    try:
        with TemporaryDirectory(prefix="huineng-check-") as tmp:
            exercise(Path(tmp)/"pair", report, full)
        report["passed"] = True
    except CheckFailed as exc:
        report["failure"] = str(exc)
    except KeyboardInterrupt:
        report["failure"] = "操作员已中止本次检查"
    except (OSError, HTTPException, ValueError, subprocess.SubprocessError, KeyError, TypeError) as exc:
        report["failure"] = "临时程序、文件或接口异常，类型为 " + type(exc).__name__
    report["finished"] = stamp(now_ms())
    report["durationMs"] = round((time.monotonic() - started) * 1000)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description="独立现场采集验收，仅使用本机临时配对和网关模型")
    parser.add_argument("--quick", action="store_true", help="快速检查，跳过完整离线分钟和局部停报检查")
    parser.add_argument("--report", action="store_true", help="在本机保存 HTML 与 JSON 验收记录")
    parser.add_argument("--open", action="store_true", help="保存记录并在默认浏览器打开 HTML")
    args = parser.parse_args(argv)
    print("本机独立验收 · 网关模型输入 · 不连接现场设备", flush=True)
    report = rehearse(not args.quick)
    if report["passed"]:
        print("快速检查通过（已跳过完整分钟及局部停报）" if args.quick else "验收通过")
    else:
        print("验收未通过  " + report["failure"], file=sys.stderr)
    if args.report or args.open:
        try:
            html = save_report(report, ROOT / "deploy/.runtime/field-checks")
        except OSError as exc:
            print(f"记录保存失败  {type(exc).__name__}，请检查输出目录和剩余空间", file=sys.stderr)
            return 2
        print("验收记录  " + str(html), flush=True)
        if args.open:
            import webbrowser
            if not webbrowser.open(html.as_uri()):
                print("请从上方路径打开验收记录", file=sys.stderr)
                return 2
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
