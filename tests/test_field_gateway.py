"""Isolated field gateway tests. No deployment credentials, services or databases."""

from contextlib import contextmanager, redirect_stdout
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import StringIO
from ipaddress import ip_address
from pathlib import Path
import ssl
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from unittest.mock import patch

from gateway.client import GatewayUnavailable
from gateway.field import initialize, load_config, main
from gateway.protocol import FRESH_MS, decode, encode, now_ms
from gateway.transport import Receiver
from server import Handler, HuinengServer
from service_health import local_response


@contextmanager
def running(app):
    with app:
        thread = Thread(target=app.serve_forever, args=(.02,))
        thread.start()
        try:
            yield app
        finally:
            app.shutdown()
            thread.join()


def expect(fn):
    deadline = time.monotonic() + 6
    while not fn():
        if time.monotonic() > deadline:
            raise AssertionError("Expected gateway activity")
        time.sleep(.02)


class FieldGatewayTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.path = self.root / "field.json"
        initialize(self.path)
        self.data = decode(self.path.read_bytes())
        self.enterContext(patch.object(Handler, "log_request"))

    def config(self, **overrides):
        self.path.write_bytes(encode(self.data | overrides))
        return replace(load_config(self.path), port=0)

    def site(self, mode="ingest"):
        return HuinengServer(0, self.root/"test.sqlite3", instance_id="station-1",
                             gateway=dict(id="gw-1", mode=mode, port=1, secret=self.data["secret"],
                                          push=True, intervalMs=500))

    def request(self, app, path, data=None, status=200, **headers):
        with local_response(app.server_port, "GET" if data is None else "POST", path, 4,
                            headers={"Content-Type": "application/json", **headers},
                            body=encode(data) if data is not None else None) as response:
            result = decode(response.read())
            self.assertEqual(response.status, status, result)
            return result

    def test_config_and_queue_ownership(self):
        with self.assertRaises(ValueError):
            initialize(self.path)
        for url in ("http://example.com", "http://127.0.0.1.example.com", "https://user:pw@test",
                    "https://test?q=x", "https://test/dir", "https://test#x", "https://test:0",
                    "http://localhost:8766", "https://foo\\bar", "https://test\r\n"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                self.config(receiverUrl=url)
        for invalid in (dict(ingestToken=self.data["secret"]), dict(intervalMs=True), dict(customerId="a/b"),
                        dict(port=0), dict(mode="bad"), dict(verify=False), dict(caFile="missing.pem")):
            with self.assertRaises(ValueError):
                self.config(**invalid)
        with self.config().server() as app:
            app.ingest(dict(customerId="station-1", values={"in1.p": 55}, timestamp=now_ms()))
        for change in (dict(mode="simulation"), dict(receiverUrl="https://example.org"),
                       dict(customerId="other"), dict(gatewayId="other")):
            with self.assertRaises(ValueError), self.config(**change).server():
                pass
        with self.config().server() as app:
            self.assertEqual(app.publisher.outbox.status()["pending"], 1)

    def test_expiry_during_capture_cannot_ack_an_empty_frame(self):
        at = now_ms()
        with self.config().server() as app, patch("gateway.publisher.now_ms", return_value=at+FRESH_MS):
            with self.assertRaises(ValueError):
                app.ingest(dict(customerId="station-1", values={"in1.p": 230}, timestamp=at))
            self.assertFalse(app.latest)
            self.assertEqual(app.publisher.outbox.status()["pending"], 0)

    def test_ingest_durability_restart_replay_and_check(self):
        site = self.enterContext(running(self.site()))
        config = self.config(receiverUrl=f"http://127.0.0.1:{site.server_port}", intervalMs=300)
        output = StringIO()
        with redirect_stdout(output):
            self.assertEqual(main(["--config", str(self.path), "--check"]), 0)
        self.assertNotIn(config.secret, output.getvalue())
        self.assertFalse(config.outbox_path.exists())
        self.assertIsNone(site.receiver.committed()["delivery"]["sentAt"])
        with self.assertRaises(GatewayUnavailable):
            replace(config, customer_id="wrong").check()
        at = now_ms() - 200
        data = dict(customerId=config.customer_id, values={"in1.p": 88.25}, timestamp=at)
        auth = {"Authorization": "Bearer " + config.ingest_token}
        with running(config.server()) as app:
            publisher = app.publisher
            expect(lambda: publisher.status()["connected"])
            self.request(app, "/api/field-check", {}, 403)
            self.request(app, "/api/field-check", {}, 403, Origin="https://example.com")
            self.request(app, "/api/field-check", {}, Origin=f"http://127.0.0.1:{app.server_port}")
            publisher.set_link_paused(True)
            self.request(app, "/api/ingest", data, 401, Authorization="Bearer " + config.secret)
            publisher.outbox.db.execute("PRAGMA query_only=ON")
            self.request(app, "/api/ingest", data, 503, **auth)
            self.assertFalse(app.latest)
            publisher.outbox.db.execute("PRAGMA query_only=OFF")
            self.request(app, "/api/ingest", data, **auth)
            self.request(app, "/api/ingest", data | {"timestamp": at+1, "values":{"in1.p": 90}}, **auth)
            status = self.request(app, "/api/delivery")
            self.assertGreaterEqual(status["outbox"]["pending"], 2)
            self.assertEqual(status["field"]["freshPoints"], 1)
            self.assertEqual(status["field"]["lastIngestAt"], at+1)
            self.assertTrue(status["field"]["lastCheckOk"])
            for private in (config.secret, config.ingest_token, str(self.path), "88.25"):
                self.assertNotIn(private, str(status))
        with running(config.server()) as app:
            self.request(app, "/api/ingest", data, 409, **auth)
            self.assertEqual(app.latest["in1.p"], [at+1, 90])
            app.publisher.set_link_paused(False)
            expect(lambda: app.publisher.outbox.status()["pending"] == 0)
            self.assertGreaterEqual(app.publisher.outbox.status()["replayed"], 2)
            latest = next(p for p in site.receiver.committed()["points"] if p["id"] == "in1.p")
            self.assertEqual((latest["time"], latest["value"]), (at+1, 90))
            expect(lambda: site.receiver.field_status and site.receiver.field_status["replayed"] >= 2)
            status = site.edge_collection("status", local=True)
            self.assertFalse(status["canSimulate"])
            self.assertTrue(status["outbox"]["enabled"])
            self.assertEqual(status["outbox"]["pending"], 0)
            self.assertNotIn(config.secret, str(status))
            self.assertNotIn(config.ingest_token, str(status))
            self.assertNotIn("fieldStatus", site.receiver.committed())

    def test_customer_sees_replay_failure_and_recovery_while_live_stays_connected(self):
        site = self.enterContext(running(self.site()))
        config = self.config(receiverUrl=f"http://127.0.0.1:{site.server_port}")
        with config.server() as app:
            publisher = app.publisher
            start = now_ms() - 1000

            def sample(at):
                # A second acquisition of the real, non-reentrant ingest lock
                # would hang the test as well as the uploader.
                with patch("gateway.publisher.now_ms", return_value=at), patch.object(app, "lock") as lock:
                    self.assertTrue(app.ingest(dict(customerId=config.customer_id, values={"in1.p": 10},
                                                    timestamp=at)))
                    lock.__enter__.assert_called_once()
                return publisher.live

            sample(start)
            publisher._post_live(sample(start + 1))
            with patch.object(publisher, "_post", side_effect=GatewayUnavailable("private detail")):
                with self.assertRaises(GatewayUnavailable):
                    publisher._replay()
            self.assertFalse(publisher.status()["outbox"]["healthy"])
            live = sample(start + 2)
            self.assertNotIn("private detail", str(live))
            self.assertNotIn("error", live["fieldStatus"])
            publisher._post_live(live)
            status = site.edge_collection("status", local=True)
            self.assertTrue(status["connected"])
            self.assertFalse(status["outbox"]["healthy"])
            self.assertNotIn("private detail", str(status))
            publisher._replay()
            publisher._post_live(sample(now_ms()))
            status = site.edge_collection("status", local=True)
            self.assertTrue(status["connected"])
            self.assertTrue(status["outbox"]["healthy"])
            self.assertEqual(status["outbox"]["pending"], 0)
            self.assertEqual(status["outbox"]["replayed"], 1)

    def test_no_redirect_or_unsigned_ack(self):
        seen = []

        class Redirect(BaseHTTPRequestHandler):
            def log_request(self, *args):
                pass

            def do_POST(self):
                seen.append(self.path)
                self.rfile.read(int(self.headers["Content-Length"]))
                self.send_response(307 if len(seen) == 1 else 200)
                self.send_header("Location", "/other")
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

        mock = self.enterContext(running(ThreadingHTTPServer(("127.0.0.1", 0), Redirect)))
        config = self.config(receiverUrl=f"http://localhost:{mock.server_port}")
        for message in ("重定向", "签名"):
            with self.assertRaisesRegex(GatewayUnavailable, message):
                config.check()
        self.assertEqual(seen, ["/internal/telemetry-probe"] * 2)

    def test_tls_certificate_and_host_verification(self):
        try:
            from cryptography import x509
            from cryptography.hazmat.primitives import hashes, serialization
            from cryptography.hazmat.primitives.asymmetric import ec
        except ImportError:
            self.skipTest("Optional cryptography package generates an ephemeral test certificate")
        key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "test")])
        now = datetime.now(timezone.utc)
        cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=2))
                .not_valid_after(now+timedelta(hours=1))
                .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ip_address("127.0.0.1"))]), False)
                .sign(key, hashes.SHA256()))
        pem = serialization.Encoding.PEM
        public, private = self.root / "test.pem", self.root / "test.key"
        public.write_bytes(cert.public_bytes(pem))
        private.write_bytes(key.private_bytes(pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(public, private)
        site = self.site(mode="simulation")
        site.socket = context.wrap_socket(site.socket, server_side=True)
        self.enterContext(running(site))
        url = f"https://127.0.0.1:{site.server_port}"
        config = self.config(receiverUrl=url, mode="simulation", caFile=public.name)
        config.check()
        for target in (Receiver(url), Receiver(url.replace("127.0.0.1", "localhost"), str(public))):
            with self.assertRaisesRegex(GatewayUnavailable, "证书"):
                replace(config, receiver=target).check()
        with running(config.server()) as app:
            expect(lambda: app.publisher.status()["connected"])
            self.assertTrue(site.receiver.committed()["delivery"]["connected"])
