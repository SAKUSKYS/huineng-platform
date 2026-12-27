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

from customer_identity import sso_user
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

    def call(self, server, path, body=None, status=200, session=None):
        headers = {"X-Role": "operator"} if path == SECURITY else {"X-Template-Editor": "1"}
        if session:
            headers.update(session)
        if body is not None:
            headers.update({"Origin": f"http://{HOST}:{server.server_port}", "Content-Type": "application/json"})
            body = json.dumps(body, ensure_ascii=False).encode()
        with closing(HTTPConnection(HOST, server.server_port, timeout=6)) as conn:
            conn.request("GET" if body is None else "POST", path, body=body, headers=headers)
            with conn.getresponse() as response:
                result = json.loads(response.read())
                self.assertEqual(response.status, status, (path, result))
                if path.startswith("/api/session/") and response.getheader("Set-Cookie"):
                    return {"Cookie":response.getheader("Set-Cookie").split(";")[0], "X-CSRF-Token":result["csrfToken"]}
                return result

    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(Handler, "log_request"))
        gateway = dict(id="meter", port=1, push=True, mode="simulation", intervalMs=200, secret=token_hex(32))
        lifetime = self.enterContext(ExitStack())
        self.site = self.start(lifetime, HuinengServer(0, self.root / "site.db", instance_id="park",
                                                      gateway=gateway, gateway_only=True))
        self.online = self.enterContext(ExitStack())
        self.provider = self.start(self.online, ProviderServer(0, 1, template_db=self.root / "library.db"))
        self.site.operation_security.provider_port = self.provider.server_port
        self.preview = {"action":"syncPreview"}

    def review(self, session=None):
        candidate = self.call(self.site, SECURITY, self.preview, session=session)["candidate"]
        return dict(action="sync", confirmation=candidate["confirmation"], confirmControl=candidate["controlChanged"])

    def test_explicit_sync_and_offline_snapshot(self):
        site, provider = self.site, self.provider
        with self.online:
            initial = self.call(provider, LIBRARY)
            templates = initial["templates"]
            templates["controlSms"].update(signature="汇能智能", templateId="SMS_001")
            templates["alarmEmail"]["subject"] = "{site} · {level}告警"
            draft = self.call(provider, DRAFT, dict(version=initial["version"], templates=templates))
            self.call(site, SECURITY, self.preview, 409)
            self.assertEqual(self.call(site, SECURITY)["templateRevision"], 0)
            published = self.call(provider, PUBLISH, dict(version=draft["version"]))
            self.assertEqual(published["revision"], 1)
            sync = self.review()
            self.assertTrue(sync["confirmControl"])
            self.call(site, SECURITY, dict(action="sync"), 400)
            self.call(site, SECURITY, dict(sync, confirmControl=1), 400)
            self.call(site, SECURITY, dict(sync, confirmControl=False), 409)
            self.call(site, SECURITY, dict(sync, confirmation="0"*64), 409)
            self.call(site, SECURITY, dict(sync, templates=templates), 400)
            self.assertEqual(self.call(site, SECURITY)["templateRevision"], 0)
            installed = self.call(site, SECURITY, sync)
            self.assertEqual(installed["templateRevision"], 1)
            self.assertEqual(installed["templates"], templates)
            self.call(site, SECURITY, sync, 409)
            pending = published["templates"]
            pending["controlSms"]["templateId"] = "SMS_002"
            draft = self.call(provider, DRAFT, dict(version=published["version"], templates=pending))
            current = self.review()
            self.assertFalse(current["confirmControl"])
            self.assertEqual(self.call(site, SECURITY, current)["templates"], templates)
            self.call(provider, PUBLISH, dict(version=draft["version"]))
            self.call(site, SECURITY, current, 409)
            self.assertEqual(self.call(site, SECURITY)["templates"], templates)
            sync = self.review()
            self.assertEqual(self.call(site, SECURITY, sync)["templateRevision"], 2)
            sync = self.review()
        self.call(site, SECURITY, self.preview, 503)
        self.call(site, SECURITY, sync, 503)
        retained = self.call(site, SECURITY)
        self.assertEqual(retained["templateRevision"], 2)
        self.assertEqual(retained["templates"], pending)

    def publish(self):
        state = self.call(self.provider, LIBRARY)
        state["templates"]["alarmSms"]["signature"] = f"通知{state['revision'] + 1}"
        draft = self.call(self.provider, DRAFT, dict(version=state["version"],templates=state["templates"]))
        return self.call(self.provider, PUBLISH, dict(version=draft["version"]))

    def test_same_revision_content_changed_and_alarm_only_upgrade(self):
        published = self.publish()
        request = self.review()
        self.assertTrue(request["confirmControl"])
        replacement = published["templates"]
        replacement["alarmSms"]["signature"] = "不同的发布内容"
        with patch.object(self.site.operation_security,"_publication",return_value=(1,replacement)):
            self.call(self.site, SECURITY, request, 409)
        self.assertEqual(self.call(self.site, SECURITY)["templateRevision"],0)
        self.call(self.site, SECURITY, request)
        self.publish()
        request = self.review()
        self.assertFalse(request["confirmControl"])
        self.call(self.site, SECURITY, dict(request,confirmControl=True), 409)
        self.assertEqual(self.call(self.site, SECURITY, request)["templateRevision"],2)

    def test_preview_bound_to_local_admin_and_session(self):
        self.publish()
        initial = self.review()
        user = dict(name="本站管理员",username="local-admin",password=token_hex(12))
        admin = self.call(self.site, "/api/session/setup", user)
        self.call(self.site, SECURITY, self.preview, 401)
        self.call(self.site, SECURITY, initial, 409, admin)
        request = self.review(admin)
        other = self.call(self.site, "/api/session/login", dict(username=user["username"],password=user["password"]))
        self.call(self.site, SECURITY, request, 409, other)
        self.call(self.site, SECURITY, request, 403, {"Cookie":admin["Cookie"]})
        password = token_hex(12)
        self.call(self.site, "/api/accounts", dict(username="staff",name="值班员",password=password,
                  groupId="viewer",grants=[],denials=[]),201,admin)
        first = self.call(self.site, "/api/session/login", dict(username="staff",password=password))
        viewer = self.call(self.site, "/api/session/password", dict(currentPassword=password,newPassword=token_hex(12)),
                           session=first)
        self.assertFalse(self.call(self.site, SECURITY, session=viewer)["canManage"])
        self.call(self.site, SECURITY, self.preview, 403, viewer)
        self.call(self.site, SECURITY, request, 403, viewer)
        account = sso_user(dict(user=dict(id="42",username="staff",displayName="统一账号")))
        with patch.object(self.site.identity,"resolve",return_value=(None,(account,admin["X-CSRF-Token"]))):
            self.assertFalse(self.call(self.site, SECURITY, session=admin)["canManage"])
            self.call(self.site, SECURITY, self.preview, 403, admin)
            self.call(self.site, SECURITY, request, 403, admin)
        self.assertEqual(self.call(self.site, SECURITY, request, session=admin)["templateRevision"],1)

    def test_enrollment_during_confirmation_prevents_anonymous_write(self):
        self.publish()
        request = self.review()
        original = self.site.operation_security._publication
        def delayed():
            release = original()
            self.call(self.site, "/api/session/setup",
                      dict(name="本站管理员",username="manager",password=token_hex(12)))
            return release
        with patch.object(self.site.operation_security,"_publication",side_effect=delayed):
            self.call(self.site, SECURITY, request, 403)
        self.assertEqual(self.site.operation_security._current()[0],0)
