"""Run after initializing power-room. Uses fresh archives and disposable ports only."""
from contextlib import closing, ExitStack
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.export_server import export_server


def endpoints(count):
    with ExitStack() as group:
        ports = []
        for _ in range(count):
            sock = group.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            ports.append(sock.getsockname()[1])
        return ports


def get(port, path):
    with closing(HTTPConnection("127.0.0.1", port, timeout=5)) as conn:
        conn.request("GET", path)
        with conn.getresponse() as response:
            assert response.status == 200, (response.status, path)
            return json.load(response)


def dump(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def staged(root, mode, ports):
    archive = export_server(root / (mode + ".zip"), f"deploy/{mode}.example.json")
    target = root / mode
    with ZipFile(archive) as package:
        names = package.namelist()
        assert not any(n.startswith(("data/", "deploy/.runtime/")) or n.endswith(".local.json") for n in names)
        if mode == "standalone":
            assert not any(n.startswith("provider/") for n in names)
        else:
            assert not any(n.startswith(("projects/", "releases/", "gateway/")) for n in names)
        package.extractall(target)
    config = target / "deploy/local.json"
    plan = json.loads(config.read_text(encoding="utf-8"))
    for entry in plan["services"]:
        entry["port"] = ports[entry["role"]]
    if mode == "center":
        plan["monitorPort"] = ports["monitor"]
    dump(config, plan)
    return target


def exercise(root, ingress=None):
    ports = dict(zip(("provider", "monitor", "customer", "gateway"), endpoints(4)))
    field = staged(root, "standalone", ports)
    center = staged(root, "center", ports)
    keys = {"HN_TEST_LINK": secrets.token_urlsafe(32)}
    identity = dict(id="field-room", tenantId="FIELD-ROOM", projectId="power-room",
                    intervalSeconds=60, tokenEnv="HN_TEST_LINK")
    gateway = dict(id="field-gateway", mode="simulation")
    dump(center / "deploy/local.links.local.json", dict(sites=[
        dict(**identity, name="独立配电房", tenantName="测试企业", gateway=gateway)]))
    origin = "http://127.0.0.1:" + str(ports["provider"])
    if ingress:
        origin, extra = ingress(ports["provider"])
        keys.update(extra)
    dump(field / "deploy/field.link.local.json", dict(**identity, center=origin, port=ports["customer"],
                                                     gateway=dict(**gateway, port=ports["gateway"])))

    def run(folder, *args, fail=False, env=None):
        child = subprocess.run([sys.executable, "-B", "-X", "utf8", *args], cwd=folder,
                               env={**os.environ, **(env or {})}, capture_output=True,
                               encoding="utf-8", timeout=45)
        assert (child.returncode != 0) == fail, (args, child.stdout, child.stderr)
        assert keys["HN_TEST_LINK"] not in child.stdout + child.stderr

    def stack(folder, *args):
        run(folder, "platform_stack.py", *args, env=keys if folder == center else {})

    def contact(fail=False):
        run(field, "site_link.py", "--config", "deploy/field.link.local.json", "--once", env=keys, fail=fail)

    def station():
        data = get(ports["provider"], "/api/topology")
        assert "HN_TEST_LINK" not in str(data) and keys["HN_TEST_LINK"] not in str(data)
        assert "points" not in str(data) and "127.0.0.1" not in str(data)
        site, = data["sites"]
        assert site["connection"] == "remote" and site["port"] is None
        return site

    def tick():
        for _ in range(30):
            data = get(ports["customer"], "/api/telemetry")
            if data.get("delivery", {}).get("connected") and len(data["points"]) == 148:
                return data["timestamp"]
            time.sleep(0.25)
        raise AssertionError("现场采集未就绪")

    try:
        stack(field, "start")
        tick()
        print("中心未启动，独立客户站已采集 148 个测点。", flush=True)
        stack(center, "start")
        assert station()["linkStatus"] == "pending"
        contact()
        sample = station()
        assert sample["linkStatus"] == "online" and sample["gateway"]["status"] == "healthy", sample
        assert sample["devices"] == 9 and sample["release"]
        assert "diagnostics" not in sample["gateway"]
        config = field / "deploy/field.link.local.json"
        dump(config, dict(json.loads(config.read_text(encoding="utf-8")), includeGatewayDiagnostics=True))
        contact()
        sample = station()
        diagnostics = sample["gateway"]["diagnostics"]
        assert diagnostics["delivered"] > 0 and diagnostics["attempts"] >= diagnostics["delivered"]
        assert "field" not in diagnostics and "error" not in str(diagnostics)
        print("管理已联络，客户站与网关均正常。", flush=True)
        stack(center, "stop")
        before = tick()
        contact(fail=True)
        time.sleep(2.3)
        after = tick()
        assert after > before
        history = get(ports["customer"], "/api/history?hours=1&point=in1.p")
        assert any(x["value"] is not None for x in history["recent"] + history["samples"])
        print("关闭整个管理中心，客户站仍有新数据且可查询历史。", flush=True)
        stack(center, "start")
        assert station()["lastContactAt"] == sample["lastContactAt"]
        contact()
        assert station()["lastContactAt"] > sample["lastContactAt"]
        stack(field, "stop", "--only", "field-gateway")
        contact()
        stopped = station()
        assert stopped["linkStatus"] == "online" and stopped["gateway"]["status"] == "down"
        assert "diagnostics" not in stopped["gateway"]
        stack(field, "start", "--only", "field-gateway")
        tick()
        contact()
        assert station()["gateway"]["status"] == "healthy"
        assert station()["gateway"]["diagnostics"]["delivered"] > 0
        print("中心重启保留最近联络，网关单独停机、恢复均识别。", flush=True)
    finally:
        try:
            stack(center, "stop")
        finally:
            stack(field, "stop")


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        exercise(Path(directory).resolve())
