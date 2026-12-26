"""Build from working sources, clone a room and exercise its standalone release on disposable ports."""
from contextlib import ExitStack
from pathlib import Path
import os
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from project_release import read, write, build_release, activate_release
from scripts.export_server import COMMON, GATEWAY, stage_server
from scripts.site_template import create_site


def main():
    with TemporaryDirectory() as temp:
        work = Path(temp).resolve()
        demo, field = work / "workspace", work / "field"
        for name in [*COMMON, *GATEWAY, "projects/enterprise-demo/project.json",
                     "projects/power-room/project.json", "templates/power-room.json"]:
            dest = demo / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
        assets = "projects/enterprise-demo/build"
        shutil.copytree(ROOT / assets, demo / assets)
        spec = read(demo / "projects/power-room/project.json")
        upstream = build_release("enterprise-demo", spec["sourceRelease"], root=demo)
        template = read(demo / "templates/power-room.json")
        room = build_release("power-room", template["sourceRelease"], root=demo)
        assert room.manifest["sourceDigest"] == upstream.manifest["digest"]
        assert (room.runtime / "server.py").read_bytes() == (upstream.runtime / "server.py").read_bytes()
        with ExitStack() as group:
            ports = []
            for _ in range(2):
                sock = group.enter_context(socket.socket())
                sock.bind(("127.0.0.1", 0))
                ports.append(sock.getsockname()[1])
        site = create_site("power-room", "room-preview", "二期变配电室", tenant="QA-ROOM",
                           port=ports[0], gateway_port=ports[1], root=demo)
        copy = build_release("room-preview", "1.0.0", root=demo)
        assert copy.manifest["profile"] == "distribution"
        assert copy.manifest["inventory"]["siteId"] == "room-preview"
        activate_release("room-preview", "1.0.0", root=demo)
        stage_server(demo, field, read(site / "deployment.example.json") | {"deploymentMode": "standalone"})
        assert not (field / "provider").exists()
        assert not (field / "releases/enterprise-demo").exists()
        command = [sys.executable, "-B", "-X", "utf8", "platform_stack.py"]
        try:
            subprocess.run([*command, "start"], check=True, cwd=field, timeout=50)
            subprocess.run(["node", "tests/distribution-browser.mjs"], check=True, cwd=ROOT, timeout=180,
                           env={**os.environ, "DISTRIBUTION_URL": f"http://127.0.0.1:{ports[0]}"})
        finally:
            subprocess.run([*command, "stop"], check=True, cwd=field, timeout=40)


if __name__ == "__main__":
    main()
