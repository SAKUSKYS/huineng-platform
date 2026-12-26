"""Provider publication and station installation over loopback HTTP only."""
from contextlib import closing, ExitStack
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from operation_security import SECURITY
from provider.notification_templates import LIBRARY, DRAFT, PUBLISH
from provider.server import ProviderServer
from server import HOST, Handler, HuinengServer


class TemplateSyncTest(unittest.TestCase):
    def start(self, lifetime, server):
        lifetime.enter_context(server)
        thread = Thread(target=server.serve_forever, args=(.02,))
        thread.start()
        lifetime.callback(thread.join)
        lifetime.callback(server.shutdown)
        return server

    def call(self, server, path, body=None, status=200):
        headers = {"X-Role": "operator"} if path == SECURITY else {"X-Template-Editor": "1"}
        if body is not None:
            headers.update({"Origin": f"http://{HOST}:{server.server_port}", "Content-Type": "application/json"})
            body = json.dumps(body, ensure_ascii=False).encode()
        with closing(HTTPConnection(HOST, server.server_port, timeout=6)) as conn:
            conn.request("GET" if body is None else "POST", path, body=body, headers=headers)
            with conn.getresponse() as response:
                result = json.loads(response.read())
                self.assertEqual(response.status, status, (path, result))
                return result

    def test_explicit_sync_and_offline_snapshot(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        gateway = dict(id="meter", port=1, push=True, mode="simulation", intervalMs=200, secret=token_hex(32))
        lifetime = self.enterContext(ExitStack())
        site = self.start(lifetime, HuinengServer(0, root / "site.db", instance_id="park",
                                                 gateway=gateway, gateway_only=True))
        sync = {"action": "sync"}
        with ExitStack() as online:
            provider = self.start(online, ProviderServer(0, 1, template_db=root / "library.db"))
            site.operation_security.provider_port = provider.server_port
            initial = self.call(provider, LIBRARY)
            templates = initial["templates"]
            templates["controlSms"].update(signature="汇能智能", templateId="SMS_001")
            templates["alarmEmail"]["subject"] = "{site} · {level}告警"
            draft = self.call(provider, DRAFT, dict(version=initial["version"], templates=templates))
            self.call(site, SECURITY, sync, 409)
            self.assertEqual(self.call(site, SECURITY)["templateRevision"], 0)
            published = self.call(provider, PUBLISH, dict(version=draft["version"]))
            self.assertEqual(published["revision"], 1)
            self.assertEqual(self.call(site, SECURITY)["templateRevision"], 0)
            installed = self.call(site, SECURITY, sync)
            self.assertEqual(installed["templateRevision"], 1)
            self.assertEqual(installed["templates"], templates)
            pending = published["templates"]
            pending["controlSms"]["templateId"] = "SMS_002"
            draft = self.call(provider, DRAFT, dict(version=published["version"], templates=pending))
            self.assertEqual(self.call(site, SECURITY, sync)["templates"], templates)
            self.call(provider, PUBLISH, dict(version=draft["version"]))
            self.assertEqual(self.call(site, SECURITY, sync)["templateRevision"], 2)
        self.call(site, SECURITY, sync, 503)
        retained = self.call(site, SECURITY)
        self.assertEqual(retained["templateRevision"], 2)
        self.assertEqual(retained["templates"], pending)
