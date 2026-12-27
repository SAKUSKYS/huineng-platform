"""Prepare an isolated pair or run a loopback commissioning session."""
import argparse
import json
import os
from pathlib import Path
from secrets import token_urlsafe
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from gateway.field import load_config
from gateway.model import sampled_values
from gateway.protocol import encode, now_ms
from service_health import local_response
from gateway.transport import parse_origin
from scripts.export_server import FIELD_GATEWAY
from service_health import validate_instance_id


def write_new(path, data):
    with path.open("x", encoding="utf-8", newline="\n") as file:
        if os.name != "nt":
            os.chmod(path, 0o600)
        json.dump(data, file, indent=2, ensure_ascii=False)
        file.write("\n")


def prepare(path, customer, gateway, url, port=18885, interval=2000, *, channel=None):
    validate_instance_id(customer)
    validate_instance_id(gateway)
    url, host, remote_port, _ = parse_origin(url)
    if (not 0 < port <= 65535 or not 200 <= interval < 8000
            or (host in ("127.0.0.1", "localhost") and remote_port == port)):
        raise ValueError("端口冲突或周期参数无效")
    path = path.resolve()
    if any(path.is_relative_to(ROOT / p) for p in ("public", "projects", "dist", "releases", "provider", "website")):
        raise ValueError("将配对文件放在独立的私有目录")
    path.mkdir(parents=True, exist_ok=False, mode=0o700)
    field = path / "现场端"
    (field / "gateway").mkdir(parents=True)
    for name in [*FIELD_GATEWAY, "service_health.py"]:
        shutil.copyfile(ROOT / name, field / name)
    binding = dict(customerId=customer, gatewayId=gateway, mode="ingest",
                   secret=token_urlsafe(32), port=port, intervalMs=interval)
    if channel is None:
        write_new(path / "receiver.local.json", binding)
    else:
        binding.update(bindings=channel["bindings"], secret=channel["secret"])
    write_new(field / "field.local.json", dict(binding, ingestToken=token_urlsafe(32), receiverUrl=url))
    for label, option in (("启动现场转发", "--open"), ("测试服务器连接", "--check")):
        (field / (label + ".bat")).write_text(
            '@echo off\ncd /d "%~dp0"\npython -B -X utf8 -m gateway.field --config field.local.json '
            + option + '\npause\n', encoding="ascii", newline="\r\n")
    load_config(field / "field.local.json")
    print(f"已配对 {customer} / {gateway}   {url}\n现场目录  {field}")
    if channel is None:
        print(f"服务器配对文件  {path / 'receiver.local.json'}")


def prepare_project(config, output, url):
    """Read the active, verified customer inventory. Never bundle another gateway's key."""
    from platform_stack import Deployment
    plan = Deployment(config)
    if plan.mode != "standalone" or not plan.field_channels:
        raise ValueError("需要含 fieldChannels 的独立客户部署清单")
    customer = plan.customers[0]
    plan.validate_resources([customer])
    plan.validate_database(customer)
    bindings = plan.channel_bindings(customer)
    parsed, host, port, _ = parse_origin(url)
    if host in ("127.0.0.1", "localhost") and port != customer.port:
        raise ValueError("本机接收地址应指向所选项目")
    output = output.resolve()
    if any(output.is_relative_to(ROOT / p) for p in ("public", "projects", "dist", "releases", "provider", "website")):
        raise ValueError("配对目录不能位于发布资源中")
    output.mkdir(parents=True, exist_ok=False, mode=0o700)
    for i, channel in enumerate(plan.field_options(customer, bindings)["channels"], 1):
        folder = output / f"{i:02d}-{channel['id']}"
        prepare(folder, customer.id, channel["id"], parsed, channel["port"], channel=channel)
        load_config(folder / "现场端" / "field.local.json")


def sample_meter(cfg):
    if (cfg.customer_id, cfg.gateway_id, cfg.port, cfg.receiver.url) != (
            "local-test", "field-test", 18885, "http://127.0.0.1:18881"):
        raise ValueError("模拟仪表仅允许用于独立联调实例")
    at = now_ms()
    readings = sampled_values(at, "normal")
    body = encode(dict(customerId=cfg.customer_id, timestamp=at, values=readings))
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + cfg.ingest_token}
    with local_response(cfg.port, "POST", "/api/ingest", 2, body=body, headers=headers) as r:
        if r.status != 200:
            raise ValueError(f"本机采集端未接收读数，HTTP {r.status}")
        r.read()


def local_session(simulate=False):
    # Keep both the operator's projects and any production credentials out of this drill.
    path = ROOT / "deploy/.runtime/field-lab"
    if not path.exists():
        prepare(path, "local-test", "field-test", "http://127.0.0.1:18881")
    profile = path / "现场端/field.local.json"
    cfg = load_config(profile)
    if (cfg.receiver.url != "http://127.0.0.1:18881" or cfg.port != 18885
            or cfg.customer_id != "local-test" or cfg.gateway_id != "field-test"):
        raise ValueError("仅可使用本地联调配置")
    web = ROOT / "projects/enterprise-demo/build"
    if not (web / "index.html").is_file():
        raise ValueError("请先构建综合站前端")
    py = [sys.executable, "-B", "-X", "utf8"]
    children = []
    try:
        def receiver():
            return subprocess.Popen([*py, "server.py", "--port", "18881", "--db", path / "receiver.db",
                                    "--field-binding", path / "receiver.local.json", "--dist", web], cwd=ROOT)
        children.append(receiver())
        children.append(subprocess.Popen([*py, "-m", "gateway.field", "--config", profile], cwd=ROOT))
        interactive = os.name == "nt" and sys.stdin.isatty()
        if interactive:
            import msvcrt
        print("\n独立联调 · 本机测试数据\n现场端     http://127.0.0.1:18885/\n项目测点   http://127.0.0.1:18881/#/points"
              "\n本机入口   POST http://127.0.0.1:18885/api/ingest", flush=True)
        if interactive:
            print("  [1] 开关模拟仪表   [2] 停止或恢复接收服务   [0] 退出", flush=True)
        print("模拟仪表已启用，每 2 秒上报" if simulate else "等待本机采集程序上报", flush=True)
        paused = False
        next_sample = time.monotonic() + 1.5
        while children[1].poll() is None and (paused or children[0].poll() is None):
            if interactive and msvcrt.kbhit():
                key = msvcrt.getwch()
                if key == "0":
                    return
                if key == "1":
                    simulate = not simulate
                    print("模拟仪表已启用" if simulate else "模拟仪表已停止", flush=True)
                if key == "2":
                    if paused:
                        children[0] = receiver()
                        print("正在恢复接收服务，等待网关重新连接", flush=True)
                    else:
                        children[0].terminate()
                        children[0].wait(timeout=8)
                        print("已停止联调接收服务，现场端继续运行", flush=True)
                    paused = not paused
            if simulate and time.monotonic() >= next_sample:
                try:
                    sample_meter(cfg)
                except OSError:
                    print("现场端尚未就绪，稍后重试", flush=True)
                next_sample = time.monotonic() + 2
            time.sleep(.1)
        raise ValueError("联调进程退出，请检查端口或配置。")
    except KeyboardInterrupt:
        pass
    finally:
        for child in children:
            if child.poll() is None:
                child.terminate()
            child.wait(timeout=8)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="汇能现场端配对")
    p.add_argument("--local", action="store_true", help="隔离的本机接收站与现场网关")
    p.add_argument("--simulate-meter", action="store_true", help="只在本机联调中开启模拟仪表")
    p.add_argument("--output", type=Path)
    p.add_argument("--deployment", type=Path, help="按已发布独立项目的 fieldChannels 分通道配对")
    p.add_argument("--customer")
    p.add_argument("--gateway")
    p.add_argument("--url")
    p.add_argument("--port", default=18885, type=int)
    p.add_argument("--interval", default=2000, type=int)
    args = p.parse_args()
    try:
        if args.local:
            if any((args.output, args.customer, args.gateway, args.url, args.deployment)):
                p.error("联调模式固定使用本机地址")
            local_session(args.simulate_meter)
        elif args.simulate_meter:
            p.error("模拟仪表仅可用于 --local")
        elif args.deployment:
            if not (args.output and args.url) or args.customer or args.gateway or args.port != 18885 or args.interval != 2000:
                p.error("项目配对仅使用 --deployment、--output、--url")
            prepare_project(args.deployment, args.output, args.url)
        elif all((args.output, args.customer, args.gateway, args.url)):
            prepare(args.output, args.customer, args.gateway, args.url, args.port, args.interval)
        else:
            p.error("请选择 --local，或提供 --output、--customer、--gateway 和 --url")
    except FileExistsError:
        p.error("配对目录已存在，未覆盖。")
    except (OSError, ValueError) as error:
        p.error(str(error))
