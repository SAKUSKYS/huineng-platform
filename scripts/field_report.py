"""Portable, offline copy of a loopback acceptance result. Contains no device readings."""
from datetime import datetime
from html import escape
import json
from pathlib import Path
from secrets import token_hex
from string import Template

LAYOUT = Path(__file__).with_suffix(".html")


def clock(at, date=False):
    return datetime.fromisoformat(at).strftime("%Y-%m-%d %H:%M:%S" if date else "%H:%M:%S")


def render(report, reference):
    values = report["results"]
    full = report["mode"] == "minute"
    passed = report["passed"]
    rows = []
    for i, step in enumerate(report["steps"], 1):
        rows.append(f'<tr><td>{i:02d}</td><td>{clock(step["at"])}</td>'
                    f'<th scope="row">{escape(step["name"])}</th><td>{escape(step["note"])}</td></tr>')
    if not passed:
        rows.append(f'<tr class="failure"><td>!</td><td>{clock(report["finished"])}</td>'
                    f'<th scope="row">检查中止</th><td>{escape(report["failure"])}</td></tr>')

    def metric(key, label, unit):
        n = values.get(key)
        if n is None:
            return f"<div><dt>{label}</dt><dd>—</dd></div>"
        number = f"{n / 1000:.3f}" if key.endswith("Ms") else f"{n:,}"
        return f"<div><dt>{label}</dt><dd>{number}<small>{unit}</small></dd></div>"

    metrics = (
        metric("points", "实时测点", "个"),
        metric("offlineSamples", "离线采集", "条"),
        metric("replayedFrames", "补传签收", "帧"),
        metric("recoveryMs", "接收端重启至清零", "秒"),
    )
    if full:
        mode = "断线补传 · 局部停报" if report.get("version", 1) >= 2 else "断线补传 · 完整检查"
        scope = "完整离线分钟内相邻采样间隔应在 5 秒以内。"
    else:
        mode = "快速检查"
        scope = "本次未检查完整离线分钟及设备局部停报。"
    start = report["started"]
    finish = report["finished"]
    return Template(LAYOUT.read_text(encoding="utf-8")).substitute(
        reference=escape(reference), mode=mode, state="passed" if passed else "failed",
        status="通过" if passed else "未通过", start=clock(start, True),
        end=clock(finish, start[:10] != finish[:10]), seconds=f'{report["durationMs"] / 1000:.1f}',
        metrics="".join(metrics), rows="\n".join(rows), scope=scope)


def save_report(report, folder):
    folder.mkdir(parents=True, exist_ok=True)
    tag = datetime.fromisoformat(report["started"]).strftime("%Y%m%d-%H%M%S")
    reference = "HN-FC-" + tag + "-" + token_hex(3).upper()
    page = render(report, reference)
    html = folder / (reference + ".html")
    with html.with_suffix(".json").open("x", encoding="utf-8") as file:
        json.dump({**report, "reference": reference}, file, indent=2, ensure_ascii=False)
        file.write("\n")
    with html.open("x", encoding="utf-8") as file:
        file.write(page)
    return html
