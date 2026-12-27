"""Isolated, loopback-only tests for the optional site heartbeat."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr
from copy import deepcopy
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import ssl
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

import site_link as link


class LocalFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, code, obj):
        raw = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.server.reads.append(self.path)
        if "Authorization" in self.headers or "Cookie" in self.headers:
            self.send(400, {})
        elif self.path in self.server.data:
            self.send(200, self.server.data[self.path])
        else:
            self.send(404, {})

    def do_POST(self):
        self.server.posts.append(self.path)
        if self.server.redirect:
            self.send_response(307)
            self.send_header("Location", "/must-not-be-contacted")
            self.end_headers()
            return
        self.send(*self.server.receiver.receive(self.headers, self.rfile))


class SiteLinkTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.config = self.root / "center.example.links.local.json"
        self.sender = self.root / "field.link.local.json"
        self.cache = self.root / ".runtime" / "center.example.links.local.state.json"
        self.token = "unit_test_credential_" + "A" * 32
        env = patch.dict(os.environ, HN_LINK_QA_ONE=self.token, HN_LINK_QA_TWO="B" * 43)
        env.start()
        self.addCleanup(env.stop)
        self.identity = dict(id="field-room", tenantId="FIELD-ROOM", projectId="power-room")
        self.gateway = dict(id="field-gateway", mode="ingest")
        self.site = dict(self.identity, name="配电室", tenantName="工厂", gateway=self.gateway, tokenEnv="HN_LINK_QA_ONE")
        self.write(self.config, {"sites": [self.site]})
        self.receiver = link.Receiver(self.config, {"provider"})
        self.report = dict(status="healthy", projectId="power-room", release="1.0.1", devices=9, onlineDevices=9,
                           lastSampleAt=None, gateway=dict(self.gateway, status="healthy", connected=True,
                                                          lastDeliveredAt=link.now_ms()-1500))
        self.data = dict(self.identity, sentAt=link.now_ms(), report=self.report)

    def write(self, path, obj):
        path.write_text(json.dumps(obj), encoding="utf-8")

    def server(self, **data):
        srv = ThreadingHTTPServer(("127.0.0.1", 0), LocalFixture)
        srv.data, srv.reads, srv.posts = data, [], []
        srv.receiver, srv.redirect = self.receiver, False
        worker = Thread(target=srv.serve_forever, args=(0.03,), daemon=True)
        worker.start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return srv

    def receive(self, data=None, token=None, mutate=None):
        raw = data if isinstance(data, bytes) else json.dumps(self.data if data is None else data).encode()
        headers = Message()
        headers["Content-Type"] = "application/json"
        headers["Content-Length"] = str(len(raw))
        headers["Authorization"] = "Bearer " + (token if token is not None else self.token)
        if mutate:
            mutate(headers)
        return self.receiver.receive(headers, io.BytesIO(raw))[0]

    def test_default_no_sites_and_unique_credentials(self):
        self.assertEqual(link.Receiver(self.root/"missing.json", set()).snapshot(), [])
        self.assertEqual(self.receiver.snapshot()[0]["intervalSeconds"], 60)
        self.assertIsNone(self.receiver.snapshot()[0]["lastContactAt"])
        with self.assertRaises(ValueError):
            link.Receiver(self.config, {"field-gateway"})
        for changed in (dict(intervalSeconds=29), dict(intervalSeconds=3601), dict(intervalSeconds=60.0),
                        dict(token=self.token), dict(tokenEnv="HN_NO_SUCH_LINK_VAR_42"), dict(tokenFile="x")):
            self.write(self.config, {"sites": [dict(self.site, **changed)]})
            with self.assertRaises(ValueError):
                link.Receiver(self.config, set())
        other = dict(self.site, id="other", gateway=None)
        self.write(self.config, {"sites": [self.site, other]})
        with self.assertRaises(ValueError):
            link.Receiver(self.config, set())
        self.write(self.config, {"sites": [self.site, dict(other, tokenEnv="HN_LINK_QA_TWO")]})
        self.receiver = link.Receiver(self.config, set())
        self.assertEqual(self.receive(token="B"*43), 403)
        self.assertEqual(self.receive(), 200)
        self.assertIsNone(self.receiver.snapshot()[1]["report"])

    def test_invalid_payload_does_not_advance_contact(self):
        self.assertEqual(self.receive(token="C"*43), 401)
        self.assertEqual(self.receive(token=""), 401)
        self.assertEqual(self.receive(token="密"*40), 401)
        for header in ["Content-Length","Authorization","Content-Type","Content-Encoding","Transfer-Encoding"]:
            with self.subTest(header=header):
                self.assertNotEqual(self.receive(mutate=lambda h: h.add_header(header, "extra")), 200)
        self.assertEqual(self.receive(b"z" * (link.MAX_BODY+1)), 413)
        for raw in (b"{", b"\xff", b"[]", b"{}",
                    b'{"id":"field-room",'+json.dumps(self.data).encode()[1:]):
            self.assertNotEqual(self.receive(raw), 200)
        for changed in (dict(id="other"), dict(tenantId="wrong"), dict(projectId="solar"), dict(sentAt=True),
                        dict(sentAt=link.now_ms()+100000), dict(sentAt=link.now_ms()-100000), dict(password="x")):
            self.assertNotEqual(self.receive(dict(self.data, **changed)), 200)
        for changed in (dict(status=True), dict(devices=False), dict(onlineDevices=10), dict(lastSampleAt=1.2),
                        dict(release="bad"), dict(projectId="solar"), dict(readings=[1]), dict(gateway=None),
                        dict(gateway=dict(self.report["gateway"], connected=1)),
                        dict(gateway=dict(self.report["gateway"], id="other")),
                        dict(gateway=dict(self.report["gateway"], mode="simulation"))):
            self.assertEqual(self.receive(dict(self.data, report=dict(self.report, **changed))), 400)
        self.assertIsNone(self.receiver.snapshot()[0]["report"])
        self.assertFalse(self.cache.exists())

    def test_race_restart_and_storage_failure(self):
        with patch("site_link.atomic_write", side_effect=OSError("no storage")):
            self.assertEqual(self.receive(), 503)
        self.assertIsNone(self.receiver.snapshot()[0]["report"])
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(lambda _: self.receive(), range(10)))
        self.assertEqual(results.count(200), 1)
        self.assertEqual(results.count(409), 9)
        snapshot = self.receiver.snapshot()
        state = self.cache.read_text(encoding="utf-8")+json.dumps(snapshot)
        for private in (self.token, "tokenEnv", "HN_LINK_QA_ONE", "Authorization", "127.0.0.1"):
            self.assertNotIn(private, state)
        self.receiver = link.Receiver(self.config, set())
        self.assertEqual(self.receiver.snapshot(), snapshot)
        self.assertEqual(self.receive(), 409)
        self.assertEqual(self.receive(dict(self.data, sentAt=self.data["sentAt"]-1)), 409)
        snapshot[0]["report"]["gateway"]["connected"] = False
        self.assertTrue(self.receiver.snapshot()[0]["report"]["gateway"]["connected"])

    def test_center_policy_and_private_files(self):
        for origin in ("http://localhost:19032", "http://127.0.0.2", "http://example.org", "http://127.0.0.1.example",
                       "https://user:secret@server", "https://server?secret", "https://server/redirect",
                       "https://server#x", "http://127.0.0.1:0", "https://server\n"):
            with self.assertRaises(ValueError):
                link.center_origin(origin)
        with patch("site_link.HTTPSConnection") as conn:
            conn.return_value.connect.side_effect = TimeoutError()
            with self.assertRaises(TimeoutError):
                link.post("https://center.invalid", self.token, self.data)
            context = conn.call_args.kwargs["context"]
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            self.assertTrue(context.check_hostname)
        token_file = self.root / "secret"
        token_file.write_text(self.token+"\n", encoding="ascii")
        if os.name == "posix":
            token_file.chmod(0o644)
            with self.assertRaises(ValueError):
                link.secret({"tokenFile":"secret"}, self.root)
            token_file.chmod(0o600)
        self.assertEqual(link.secret({"tokenFile":"secret"}, self.root), self.token)
        self.write(self.sender, dict(self.site, token=self.token))
        log = io.StringIO()
        with redirect_stderr(log):
            self.assertEqual(link.main(["--once","--config",str(self.sender)]),2)
        self.assertNotIn(self.token, log.getvalue())

    def test_optional_mobile_summary_is_strict_and_compatible(self):
        center = self.server()
        summary = dict(apiVersion=1,configured=True,version="0.11.2",lastSeenAt=link.now_ms()-5)
        customer = self.server(**{
            "/api/service-health":dict(role="customer",instanceId="field-room",status="healthy",mobile=summary),
            "/api/management/v1/manifest":dict(role="customer",instanceId="field-room",managementApi="v1",
                mode="release",projectId="power-room",release="1.0.1")})
        gateway = self.server()
        config = dict(self.identity, port=customer.server_port, gateway=dict(self.gateway,port=gateway.server_port),
                      tokenEnv="HN_LINK_QA_ONE", center="http://127.0.0.1:"+str(center.server_port))
        self.write(self.sender, config)
        link.SiteLink(self.sender).send()
        self.assertNotIn("mobile", self.receiver.snapshot()[0]["report"])
        self.write(self.sender, dict(config, includeMobile=True))
        link.SiteLink(self.sender).send()
        self.assertEqual(self.receiver.snapshot()[0]["report"]["mobile"],summary)
        for extra in [dict(name="private"),dict(version="1.2.3-dev"),dict(configured=1),dict(lastSeenAt=None),
                      dict(lastSeenAt=link.now_ms()+100000),dict(apiVersion=True),dict(version=None)]:
            with self.assertRaises(ValueError):
                link.validate_report(dict(self.report,mobile=dict(summary,**extra)),self.site,link.now_ms())
        customer.data["/api/service-health"]["mobile"]["user"]="private"
        self.assertNotIn("mobile", link.probe(dict(id="field-room",port=customer.server_port)))

    def test_gateway_diagnostics_opt_in_strict_and_persistent(self):
        center = self.server()
        customer = self.server(**{
            "/api/service-health": dict(role="customer", instanceId="field-room", status="healthy"),
            "/api/management/v1/manifest": dict(role="customer", instanceId="field-room", managementApi="v1",
                                                mode="release", projectId="power-room", release="1.0.1")})
        now = link.now_ms()
        queue = dict(pending=4, oldestAt=now-1000, lastReplayAt=None, replayed=0, retries=1,
                     expired=0, bytes=1024, healthy=True, paused=False)
        stats = dict(attempts=6, delivered=5, failures=1, intervalMs=1000, lastAttemptAt=now,
                     pointTable=None, outbox=queue)
        delivery = dict(stats, gatewayId="field-gateway", customerId="field-room", mode="ingest",
                        connected=True, lastDeliveredAt=now, field={"url": "PRIVATE"},
                        outbox=dict(queue, error="PRIVATE", pointReview=dict(name="PRIVATE")))
        gateway = self.server(**{
            "/api/service-health": dict(role="gateway", instanceId="field-gateway", status="healthy"),
            "/api/delivery": delivery})
        config = dict(self.identity, port=customer.server_port, gateway=dict(self.gateway, port=gateway.server_port),
                      tokenEnv="HN_LINK_QA_ONE", center="http://127.0.0.1:"+str(center.server_port))
        self.write(self.sender, config)
        link.SiteLink(self.sender).send()
        self.assertNotIn("diagnostics", self.receiver.snapshot()[0]["report"]["gateway"])
        self.write(self.sender, dict(config, includeGatewayDiagnostics=True))
        link.SiteLink(self.sender).send()
        stored = link.Receiver(self.config, {"provider"}).snapshot()[0]["report"]["gateway"]
        self.assertEqual(stored["diagnostics"], stats)
        self.assertNotIn("PRIVATE", self.cache.read_text(encoding="utf-8"))
        self.assertEqual(gateway.reads, ["/api/service-health", "/api/delivery"]*2)
        for extra in [dict(field="private"), dict(intervalMs=True), dict(delivered=7),
                      dict(failures=-1), dict(attempts=2**53), dict(lastAttemptAt=now+100000),
                      dict(outbox=dict(queue, error="private")), dict(outbox=dict(queue, pending=False)),
                      dict(outbox=dict(queue, oldestAt=None)), dict(outbox=dict(queue, healthy=1)),
                      dict(pointTable=dict(version=1, conflict=False, acknowledgedVersion=1))]:
            bad = dict(self.report, gateway=dict(stored, diagnostics=dict(stats, **extra)))
            self.assertEqual(self.receive(dict(self.data, sentAt=link.now_ms(), report=bad)), 400)
        # Invalid local stats are omitted without suppressing regular health.
        delivery["failures"] = -1
        link.SiteLink(self.sender).send()
        self.assertNotIn("diagnostics", self.receiver.snapshot()[0]["report"]["gateway"])
        self.write(self.sender, dict(config, includeGatewayDiagnostics="true"))
        with self.assertRaises(ValueError):
            link.SiteLink(self.sender)

    def test_point_table_summary_excludes_configuration_and_actor(self):
        table = dict(version=5, conflict=False, acknowledgedVersion=4)
        stats = link.gateway_diagnostics(dict(mode="simulation", intervalMs=2000, lastAttemptAt=None,
            attempts=0, delivered=0, failures=0, pointTable=dict(table, actor="PRIVATE", entries=[])))
        self.assertEqual(stats["pointTable"], table)
        self.assertIsNone(stats["outbox"])
        for extra in [dict(version=True), dict(conflict=0), dict(acknowledgedVersion=-1), dict(entries=[])]:
            with self.assertRaises(ValueError):
                link.validate_gateway_diagnostics(dict(stats, pointTable=dict(table, **extra)),
                                                  link.now_ms(), "simulation")

    def test_loopback_sender_bound_identity_no_redirect_or_payload_leaks(self):
        center = self.server()
        customer = self.server(**{
            "/api/service-health":dict(role="customer",instanceId="field-room",status="healthy",
                summary=dict(devices=9,onlineDevices=8,lastSampleAt="2025-01-01T00:00:00.000Z",readings=["PRIVATE"])),
            "/api/management/v1/manifest":dict(role="customer",instanceId="field-room",managementApi="v1",
                mode="release",projectId="power-room",release="1.0.1",name="PRIVATE")})
        gateway = self.server(**{
            "/api/service-health":dict(role="gateway",instanceId="field-gateway",status="healthy"),
            "/api/delivery":dict(gatewayId="field-gateway",customerId="field-room",mode="ingest",
                                connected=True,lastDeliveredAt=link.now_ms(),scenario="PRIVATE")})
        self.write(self.sender, dict(self.identity, port=customer.server_port,
            gateway=dict(self.gateway,port=gateway.server_port), tokenEnv="HN_LINK_QA_ONE",
            center="http://127.0.0.1:"+str(center.server_port)))
        agent = link.SiteLink(self.sender)
        agent.send()
        self.assertEqual(center.posts,[link.PATH])
        self.assertEqual(customer.reads,["/api/service-health","/api/management/v1/manifest"])
        self.assertEqual(gateway.reads,["/api/service-health","/api/delivery"])
        snapshot = self.receiver.snapshot()
        self.assertNotIn("PRIVATE",json.dumps(snapshot))
        self.assertEqual(snapshot[0]["report"]["onlineDevices"],8)
        self.assertTrue(snapshot[0]["report"]["gateway"]["connected"])
        probe = link.probe(dict(id="field-room",port=customer.server_port))
        self.assertEqual(probe["projectId"],"power-room")
        gateway.data["/api/delivery"]["customerId"]="other"
        with self.assertRaises(link.IdentityMismatch):
            agent.send()
        gateway.data["/api/delivery"]["customerId"]="field-room"
        customer.data["/api/management/v1/manifest"]["projectId"]="wrong"
        with self.assertRaises(link.IdentityMismatch):
            agent.send()
        self.assertEqual(center.posts,[link.PATH])
        customer.data.clear()
        gateway.data.clear()
        agent.send()
        self.assertEqual(self.receiver.snapshot()[0]["report"]["status"],"down")
        self.assertEqual(self.receiver.snapshot()[0]["report"]["gateway"]["status"],"down")
        center.redirect = True
        with self.assertRaises(ValueError):
            agent.send()
        self.assertEqual(center.posts,[link.PATH]*3)


if __name__ == "__main__":
    unittest.main()
