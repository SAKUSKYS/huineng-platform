"""Exercise an isolated customer release with synthetic meter inputs on loopback."""
import argparse
import json
import secrets
import shutil
import socket
import subprocess
import sys
import time
from threading import Event, Thread
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from gateway.model import sampled_values
from project_release import activate_release, build_release, read, version as release_version, write
from scripts.export_server import COMMON, GATEWAY, export_server, license_files
from scripts.site_template import create_site

ID = "cj-room"
TENANT = "CJ-MFG"
COMPANY = "澄江精密制造"
NAME = COMPANY + "一号配电房"
BASE = "2.14.12"
MODULES = ["overview", "points", "my-dashboard", "screen", "history", "alarms",
           "devices", "accounts", "audit-records"]


def check(ok, detail):
    if not ok:
        raise RuntimeError(detail)


def command(root, *args):
    result = subprocess.run([sys.executable, "-E", "-s", "-B", "-X", "utf8", *args],
                            cwd=root, capture_output=True, encoding="utf-8", timeout=90)
    if result.returncode:
        raise RuntimeError(f"{args[0]} {args[1]} 失败，{result.stderr.strip()[-500:]}")


@contextmanager
def running(root):
    command(root, "platform_stack.py", "check")
    try:
        command(root, "platform_stack.py", "start")
        yield
    finally:
        command(root, "platform_stack.py", "stop")


def prepare(root, port, gateway, base):
    def copy(rel):
        destination = root / rel
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / rel, destination)

    for item in (*COMMON, *GATEWAY, *license_files(ROOT, {"customer", "gateway"}),
                 f"projects/power-room/locks/{base}.json"):
        copy(item)
    frozen = Path("releases/power-room") / base
    shutil.copytree(ROOT / frozen, root / frozen)
    template = read(ROOT / "templates/power-room.json")
    if template["sourceRelease"] != base:
        template.update(sourceRelease=base, modules=read(root / frozen / "release.json")["modules"])
    (root / "templates").mkdir()
    write(root / "templates/power-room.json", template)
    project = create_site("power-room", ID, NAME, mode="customer", port=port,
                          gateway_port=gateway, tenant=TENANT, root=root)
    spec = read(project / "project.json")
    config = read(project / "deployment.example.json")
    station, edge = config["services"]
    check(spec["setupStatus"] == "pending" and spec["mode"] == "customer", "客户模式错误")
    try:
        build_release(ID, "1.0.0", root)
    except ValueError as error:
        check("待配置" in str(error), "预期的待配置拦截未发生")
    else:
        raise RuntimeError("待配置项目不应通过发布")
    print("已复制单配电房，待配置时构建被拒绝。", flush=True)
    check(edge["mode"] == "ingest" and edge["customerId"] == station["id"] == ID
          and station["tenantId"] == TENANT and spec["profile"] == "distribution"
          and len(spec["inventory"]["devices"]) == 9, "站点或采集配置错误")
    check(config.get("deploymentMode") == "standalone", "客户站示例应直接支持独立部署")
    station["tenantName"] = COMPANY
    write(root / "deploy/local.json", config)
    # This approval applies only to the disposable rehearsal with synthetic readings.
    spec.update(setupStatus="ready", home="my-dashboard", modules=MODULES)
    spec["inventory"].update(name=NAME, siteId="CJ-ROOM-01")
    write(project / "project.json", spec)
    build_release(ID, "1.0.0", root)
    activate_release(ID, "1.0.0", root)
    spec["modules"] = MODULES + ["reports"]
    write(project / "project.json", spec)
    build_release(ID, "1.0.1", root)
    print("已构建独立发行版，首版 9 个模块，候选版增加报表。", flush=True)


class Client:
    def __init__(self, port):
        self.port = port
        self.headers = {}

    def call(self, path, data=None, expected=200, *, edge=False):
        headers = self.headers.copy()
        if data is not None:
            headers["Content-Type"] = "application/json"
            if not edge:
                headers["Origin"] = f"http://127.0.0.1:{self.port}"
        with closing(HTTPConnection("127.0.0.1", self.port, timeout=5)) as conn:
            conn.request("GET" if data is None else "POST", path,
                         None if data is None else json.dumps(data).encode(), headers)
            response = conn.getresponse()
            raw = response.read()
            check(response.status == expected, f"{path} 期望 {expected}，实际 {response.status}")
            body = json.loads(raw)
            if isinstance(body, dict) and body.get("csrfToken") and response.getheader("Set-Cookie"):
                self.headers.update({"Cookie": response.getheader("Set-Cookie").split(";")[0],
                                     "X-CSRF-Token": body["csrfToken"]})
            return body


def verify_site(port, version):
    api = Client(port)
    release = api.call("/api/management/v1/manifest")
    check(release["release"] == version and release["projectId"] == ID, "运行版本不符")
    config = api.call("/project-modules.json")
    check(config["home"] == "my-dashboard" and config["name"] == NAME
          and config["modules"] == MODULES + (["reports"] if version == "1.0.1" else []),
          "发布页面与定制内容不符")


def credential():
    return secrets.token_urlsafe(20) + "Aa9!"


def accounts(port, require_setup_lock):
    admin, viewer = Client(port), Client(port)
    password = credential()
    user = "duty-" + secrets.token_hex(4)
    first = admin.call("/api/session")
    check(first["canSetup"] is True, "本机未提供管理员认领入口")
    if first["mode"] == "login":
        Client(port).call("/api/telemetry", expected=401)
        print("未认领时已要求登录，匿名读取被拒绝。", flush=True)
    else:
        check(first["mode"] == "demo", "未知首启状态")
        Client(port).call("/api/telemetry")
        print("注意，旧版未认领时仍允许匿名读取，尚未注入仪表数据。", flush=True)
        check(not require_setup_lock, "未认领时未阻止匿名读取")
    admin.call("/api/session/setup", dict(username="owner-" + secrets.token_hex(4),
                                          name="演练管理员", password=credential()))
    Client(port).call("/api/telemetry", expected=401)
    denied = ["analysis.view", "drawings.view", "alarms.view", "inspections.view",
              "workorders.view", "notifications.manage", "devices.view"]
    account = admin.call("/api/accounts", dict(username=user, name="演练值班员", password=password,
                         groupId="viewer", grants=[], denials=denied, siteScope=["@current-station"]), 201)
    check(account["mustChangePassword"], "未要求改密")
    viewer.call("/api/session/login", dict(username=user, password=password))
    viewer.call("/api/telemetry", expected=403)
    changed = credential()
    session = viewer.call("/api/session/password", dict(currentPassword=password, newPassword=changed))
    check(session["user"]["permissions"] == ["monitor.view"], "值班权限范围不符")
    viewer.call("/api/telemetry")
    for path in ["/api/accounts", "/api/alarms", "/api/audit", "/api/history?point=in1.p&hours=1"]:
        viewer.call(path, expected=403)
    print("管理员认领、匿名访问拒绝、值班员强制改密与越权拒绝通过。", flush=True)
    return viewer, dict(username=user, password=changed)


def sample(root, gateway, viewer):
    edge = Client(gateway)
    frame = dict(customerId=ID, timestamp=time.time_ns() // 1_000_000,
                 values={"in1.u": 392.5, "in1.p": 83.25, "out1.i": 20})
    edge.call("/api/ingest", frame, 401, edge=True)
    key = root / "deploy/.runtime/local.json/channels" / f"gateway.{TENANT}.{ID}.key"
    edge.headers["Authorization"] = "Bearer " + key.read_text().strip()
    edge.call("/api/ingest", frame, edge=True)
    edge.call("/api/ingest", frame, 409, edge=True)
    deadline = time.monotonic() + 6
    while True:
        data = viewer.call("/api/telemetry")
        points = {p["id"]: p["value"] for p in data["points"]}
        if all(points.get(k) == v for k, v in frame["values"].items()):
            break
        check(time.monotonic() < deadline, "未收到模拟仪表数据")
        time.sleep(.2)
    check(data["source"] == "ingest" and len(points) == 148
          and sum(v is not None for v in points.values()) == 3, "采集来源或范围不符")
    print("模拟输入通过 ingest 到达客户站。148 点中 3 点有值，无凭据和重复输入被拒绝。", flush=True)
    return edge, list(points)


@contextmanager
def full_simulated_meter(edge, ids, port):
    # Upgrade preflight requires all configured points to be fresh throughout the switch.
    stop = Event()
    failed = []

    def send():
        try:
            while not stop.is_set():
                now = time.time_ns() // 1_000_000
                values = sampled_values(now, "normal")
                edge.call("/api/ingest", dict(customerId=ID, timestamp=now,
                                              values={k: values[k] for k in ids}), edge=True)
                stop.wait(1)
        except Exception as error:
            failed.append(error)

    worker = Thread(target=send)
    worker.start()
    try:
        deadline = time.monotonic() + 8
        while Client(port).call("/api/service-health")["status"] != "healthy":
            if failed:
                raise failed[0]
            check(time.monotonic() < deadline, "完整仿真点表未达到健康状态")
            time.sleep(.25)
        print("148 个测点持续输入模拟值后，采集状态恢复健康。", flush=True)
        yield
    finally:
        stop.set()
        worker.join()
    if failed:
        raise failed[0]


def dashboard(port, login):
    # Keep the temporary sign-in out of both the command line and the filesystem.
    program = r"""
const { chromium } = require('playwright-core')
const { origin, login } = JSON.parse(require('fs').readFileSync(0, 'utf8'))
;(async () => {
  const browser = await chromium.launch(process.env.EDGE_PATH ?
    { executablePath: process.env.EDGE_PATH } : { channel: 'msedge' })
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    page.setDefaultTimeout(7500)
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ?
      route.continue() : route.abort())
    const button = name => page.getByRole('button', { name, exact: true })
    await page.goto(origin + '/#/my-dashboard')
    await page.getByLabel('账号', { exact: true }).fill(login.username)
    await page.getByLabel('密码', { exact: true }).fill(login.password)
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/session/login')
    await button('登录').click()
    if (!(await response).ok()) throw Error('登录失败')
    await page.getByRole('heading', { name: '我的看板', exact: true }).waitFor()
    await button('新建看板').click()
    await page.getByLabel('看板名称').fill('澄江值班看板')
    await button('创建看板').click()
    await button('澄江值班看板').waitFor()
    await page.reload()
    await button('澄江值班看板').waitFor()
  } finally {
    await browser.close()
  }
})().catch(error => { console.error(error.name); process.exitCode = 1 })
"""
    result = subprocess.run(["node", "-e", program], cwd=ROOT, capture_output=True,
                            input=json.dumps(dict(origin=f"http://127.0.0.1:{port}", login=login)),
                            encoding="utf-8", timeout=50)
    check(not result.returncode, "浏览器登录或看板创建、刷新复核失败")
    print("值班员已在独立浏览器新建看板，刷新后仍可见。", flush=True)


def run(args):
    with TemporaryDirectory(prefix="cj-") as temp:
        root = Path(temp).resolve() / "build"
        target = root.parent / "install"
        archive = root.parent / "server.zip"
        with socket.socket() as one, socket.socket() as two:
            one.bind(("127.0.0.1", 0))
            two.bind(("127.0.0.1", 0))
            port, gateway = one.getsockname()[1], two.getsockname()[1]
            prepare(root, port, gateway, release_version(args.base))
        with running(root):
            verify_site(port, "1.0.0")
            viewer, login = accounts(port, args.require_setup_lock)
            edge, ids = sample(root, gateway, viewer)
            check(Client(port).call("/api/service-health")["status"] == "degraded", "缺测未标记降级")
            with full_simulated_meter(edge, ids, port):
                if args.browser:
                    dashboard(port, login)
                for version in ("1.0.1", "1.0.0"):
                    command(root, "scripts/upgrade_project.py", ID, version)
                    verify_site(port, version)
                    again = Client(port)
                    again.call("/api/session/login", login)
                    again.call("/api/telemetry")
                    print("切换及值班账号复核通过", version, flush=True)
            check(len(list((root / "data").rglob("business.sqlite3"))) == 2, "缺少升级备份")
        export_server(archive, root=root)
        with ZipFile(archive) as package:
            check(not any(n.startswith(("data/", "deploy/.runtime/")) or n.endswith((".sqlite3", ".key"))
                          for n in package.namelist()), "交付包包含私有数据")
            package.extractall(target)
        with running(target):
            verify_site(port, "1.0.0")
            viewer, _ = accounts(port, args.require_setup_lock)
            sample(target, gateway, viewer)
        print("空目录首装包验收通过，已停止演练进程。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default=BASE, help="本机已冻结的 power-room 版本")
    parser.add_argument("--require-setup-lock", action="store_true", help="未认领时匿名可读即判失败")
    parser.add_argument("--browser", action="store_true", help="使用本机 Edge 和 playwright-core 验收看板")
    run(parser.parse_args())
