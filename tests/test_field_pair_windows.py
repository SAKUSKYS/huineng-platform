"""Use two independent processes. All credentials and files live in a temp directory."""
from contextlib import closing, contextmanager
from http.client import HTTPConnection
import json
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.field_pair import prepare


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def request(target, path, data=None, token=None):
    conn = HTTPConnection("127.0.0.1", target, timeout=3)
    try:
        headers = {"Content-Type":"application/json"}
        if token:
            headers.update(Authorization="Bearer " + token)
        conn.request("POST" if data else "GET", path, json.dumps(data) if data else None, headers)
        r = conn.getresponse()
        if r.status != 200:
            raise AssertionError((path, r.status, r.read()))
        return json.loads(r.read())
    finally:
        conn.close()


def wait(fn):
    for _ in range(100):
        try:
            result = fn()
            if result:
                return result
        except OSError:
            pass
        time.sleep(.12)
    raise AssertionError("Timed out waiting for isolated pair")


@contextmanager
def run(cwd, args):
    app = subprocess.Popen([sys.executable, "-B", "-X", "utf8", *args], cwd=cwd,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        yield app
    finally:
        if app.poll() is None:
            app.terminate()
        app.wait(timeout=6)


class FieldPairTests(unittest.TestCase):
    def test_receiver_checks_owner_before_opening_station(self):
        root = Path(self.enterContext(TemporaryDirectory())) / "new station"
        prepare(root, "first", "gw-1", "http://127.0.0.1:18881")
        profile = root / "receiver.local.json"
        original = json.loads(profile.read_text(encoding="utf-8"))
        db = root / "storage" / "site.db"
        site = port()
        def arguments(path):
            return ["server.py", "--port", str(site), "--db", str(path), "--field-binding", str(profile)]

        for _ in range(2):
            with run(ROOT, arguments(db)):
                wait(lambda: request(site, "/api/health"))

        def refused(message):
            before = db.read_bytes()
            result = subprocess.run([sys.executable, "-B", "-X", "utf8", *arguments(db)], cwd=ROOT,
                                    capture_output=True, encoding="utf-8", timeout=6)
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertIn(message, result.stderr)
            self.assertNotIn(original["secret"], result.stderr)
            self.assertEqual(db.read_bytes(), before)

        for change in ({"customerId":"second"}, {"gatewayId":"gw-2"}):
            profile.write_text(json.dumps(original | change), encoding="utf-8")
            refused("站点或网关不匹配")
        profile.write_text(json.dumps(original), encoding="utf-8")
        db = root / "existing.db"
        db.touch()
        refused("未登记")
        with closing(sqlite3.connect(db)) as conn:
            conn.execute("CREATE TABLE original (id INTEGER PRIMARY KEY)")
        refused("未登记")

    def test_standalone_software(self):
        site, edge = port(), port()
        folder = Path(self.enterContext(TemporaryDirectory())) / "station"
        prepare(folder, "demo", "gw", f"http://127.0.0.1:{site}", edge, 300)
        with self.assertRaises(FileExistsError):
            prepare(folder, "demo", "gw", f"http://127.0.0.1:{site}", edge)
        field = folder / "现场端"
        for name in ("watch_upload.py", "watch_camera.py", "watch_inference.py", "vision-requirements.txt"):
            self.assertTrue((field / "gateway" / name).is_file(), name)
        self.assertFalse(list(field.rglob("*.onnx")))
        # CLI and the electrical collector must still start without a CV backend.
        help_result = subprocess.run([sys.executable, "-S", "-m", "gateway.watch_camera", "--help"],
                                     cwd=field, timeout=15, capture_output=True)
        self.assertEqual(help_result.returncode, 0, help_result.stderr)
        self.assertIn(b"--inspect", help_result.stdout)
        self.assertFalse((field / "gateway/patrol").exists())
        self.assertFalse((field / "gateway/watch_source.py").exists())
        profile = json.loads((field / "field.local.json").read_text(encoding="utf-8"))
        binding = folder / "receiver.local.json"
        self.assertNotIn("ingestToken", json.loads(binding.read_text(encoding="utf-8")))
        command = ["-m", "gateway.field", "--config", "field.local.json"]
        self.enterContext(run(field, command))
        status = lambda: request(edge, "/api/delivery")
        wait(status)
        start = int(time.time() * 1000) - 400
        for n in range(3):
            request(edge, "/api/ingest", dict(customerId="demo", timestamp=start+n,
                    values={"in1.p":n * 20, "out1.s": (1 if n==1 else 0)}), profile["ingestToken"])
        self.assertGreaterEqual(status()["outbox"]["pending"], 3)
        self.enterContext(run(ROOT, ["server.py", "--port", str(site), "--db", str(folder/"site.db"),
                            "--field-binding", str(binding)]))
        wait(lambda: status()["connected"] and not status()["outbox"]["pending"])
        data = request(site, "/api/history?point=in1.p&hours=1&recent=1")
        for key in ("samples", "recent"):
            values = [(row["time"], row["value"]) for row in data[key] if row.get("backfilled")]
            self.assertEqual(values, [(start, 0), (start+1,20), (start+2,40)])
        window = request(site, "/api/point-window")
        p = window["points"]["in1.p"]
        self.assertEqual((p["min"], p["max"], p["mean"], p["count"]), (0,40,20,3))
        self.assertEqual(window["points"]["out1.s"]["changes"], 2)
        self.assertNotIn("ingestToken", json.dumps(status()))
        subprocess.run([sys.executable, "-B", "-X", "utf8", *command, "--check"], cwd=field, check=True, timeout=8)


if __name__ == "__main__":
    unittest.main()
