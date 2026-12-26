"""Run the Android bridge on a host JDK with the project's cached android-all jar.

python -B -X utf8 mobile/android/tests/check_bridge.py
Add --live to also read three history ranges on the local demo station at port 18741.
"""
import argparse
from contextlib import closing
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parents[2]
SRC = TESTS.parent / "app/src/main/java/cn/huinengkj/monitor"
TOOLS = ROOT / ".qa/android-tools"
sys.path.insert(0, str(ROOT))

from server import HOST, HuinengServer


def java_tool(name):
    home = os.environ.get("JAVA_HOME")
    local = TOOLS / "jdk-home.txt"
    if not home and local.is_file():
        home = local.read_text(encoding="utf-8-sig").strip()
    return str(Path(home) / "bin" / name) if home else name


def check(live):
    jar = TOOLS / "android.jar"
    if not jar.is_file():
        raise SystemExit("需要 .qa/android-tools/android.jar（android-all，含 org.json 实现）。")
    with TemporaryDirectory() as tmp:
        work = Path(tmp)
        classes = work / "classes"
        classes.mkdir()
        subprocess.run([java_tool("javac"), "-encoding", "UTF-8", "-d", classes, "-cp", jar,
                        SRC / "StationPolicy.java", SRC / "StationBridge.java", SRC / "SwitchRequest.java",
                        SRC / "AlarmDelta.java", TESTS / "AlarmDeltaTest.java",
                        TESTS / "host/android/os/SystemClock.java",
                        TESTS / "StationPolicyTest.java", TESTS / "StationHistoryTest.java"], check=True)
        subprocess.run([java_tool("java"), "-cp", os.pathsep.join([str(classes), str(jar)]),
                        "cn.huinengkj.monitor.AlarmDeltaTest"], check=True)
        database = work / "customer.sqlite3"
        with HuinengServer(0, database, dist=work / "web", instance_id="test-room") as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
            thread.start()
            try:
                # Only the fixture owner may enroll the fresh station. The app cannot call setup.
                client = HTTPConnection(HOST, server.server_port, timeout=5)
                try:
                    client.request("GET", "/api/session")
                    if not json.loads(client.getresponse().read())["canSetup"]:
                        raise AssertionError("Expected a fresh unclaimed customer station.")
                finally:
                    client.close()
                credentials = {"username": "test-" + secrets.token_hex(5), "password": secrets.token_urlsafe(28)}
                token, account, _ = server.accounts.setup(dict(credentials, name="临时验收"))
                server.accounts.logout(token, account)
                # Desktop HttpURLConnection suppresses Origin unless explicitly enabled.
                command = [java_tool("java"), "-Dsun.net.http.allowRestrictedHeaders=true", "-cp",
                           os.pathsep.join([str(classes), str(jar)]),
                           "cn.huinengkj.monitor.StationHistoryTest", "--session"]
                if live:
                    command.append("--live")
                payload = json.dumps({"credentials": credentials, "port": server.server_port})
                subprocess.run(command, input=payload.encode(), timeout=75, check=True)
                with closing(sqlite3.connect(database)) as db:
                    if db.execute("SELECT COUNT(*) FROM customer_session").fetchone()[0]:
                        raise AssertionError("Server retained an active session after logout.")
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true")
    check(parser.parse_args().live)
