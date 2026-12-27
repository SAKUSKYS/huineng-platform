"""Exercise enterprise delegation locally without contacting any services."""
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import platform_stack as stack
from project_release import read, write


class EnterpriseBoundaries(TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.parent = SimpleNamespace(id="customer", tenant_id="LOCAL-PARK")
        self.child = SimpleNamespace(id="room", tenant_id="HN-ROOM", name="配电房", port=1)
        self.entry = dict(instance="room", project="power-room", profile="distribution")
        self.hub = SimpleNamespace(manifest=dict(projectId="enterprise-demo", subprojects=[self.entry]))
        self.sub = SimpleNamespace(manifest=dict(projectId="power-room", profile="distribution"))
        self.plan = SimpleNamespace(
            mode="local", customers=[self.parent, self.child], grants={},
            projects={"customer": "enterprise-demo", "room": "power-room"},
            gateways={"room": SimpleNamespace(id="edge", mode="simulation")},
            station_key_path=lambda channel, _: self.root / (channel + ".key"),
            release_for=Mock(return_value=self.sub))
        self.enterContext(patch.object(stack, "local_response", side_effect=AssertionError("no remote lookup")))

    def forbidden(self):
        args = self.plan, self.parent, self.hub
        self.assertEqual(stack.project_directory(*args)(), {"sites": []})
        self.assertEqual(stack.station_channels(*args, "summary"), [])
        self.assertEqual(stack.station_channels(*args, "notifications"), [])
        self.assertFalse(list(self.root.iterdir()))

    def test_legacy_pairing_is_not_inherited_by_a_different_parent_or_child(self):
        with patch.dict(self.hub.manifest, projectId="another-project"), \
                patch.dict(self.plan.projects, customer="another-project"):
            self.forbidden()
        with patch.object(self.parent, "id", "other"), patch.dict(self.plan.projects, other="enterprise-demo"):
            self.forbidden()
        with patch.object(self.child, "id", "clone"), patch.dict(self.plan.projects, clone="power-room"), \
                patch.dict(self.entry, instance="clone"):
            self.forbidden()
        with patch.dict(self.hub.manifest, mode="customer"):
            self.forbidden()
        with patch.object(self.plan, "mode", "standalone"):
            self.forbidden()

    def test_cross_tenant_child_must_still_be_the_selected_demo(self):
        with patch.dict(self.sub.manifest, mode="customer"):
            self.forbidden()
        with patch.dict(self.sub.manifest, profile="solar"):
            self.forbidden()
        with patch.dict(self.sub.manifest, projectId="other"):
            self.forbidden()
        with patch.dict(self.plan.grants, room=dict(instance="other", project="another", scopes=["summary"])):
            self.forbidden()
        self.plan.release_for.side_effect = ValueError("child release unavailable")
        self.forbidden()

    def test_same_tenant_directory_requires_no_delegation_but_data_does(self):
        self.child.tenant_id = self.parent.tenant_id
        self.plan.mode = "standalone"
        self.assertEqual(stack.linked_projects(self.plan, self.parent, self.hub), [(self.child, self.entry)])
        for scope in ("summary", "notifications"):
            self.assertEqual(stack.station_channels(self.plan, self.parent, self.hub, scope), [])
        self.plan.grants["room"] = dict(instance="customer", project="enterprise-demo", scopes=["summary"])
        self.assertEqual(len(stack.station_channels(self.plan, self.parent, self.hub, "summary")), 1)
        self.assertFalse(stack.station_channels(self.plan, self.parent, self.hub, "notifications"))
        self.assertFalse((self.root / "notifications.key").exists())
        self.hub.manifest["mode"] = "customer"
        self.assertFalse(stack.station_channels(self.plan, self.parent, self.hub, "summary"))

    def test_standalone_receiver_with_reserved_names_does_not_provision_implicit_channels(self):
        # Start only the launcher's wiring logic, using an inert customer class and
        # a temporary runtime. No live gateway, release or station DB is opened.
        spec = read(stack.ROOT / "deploy/local.json")
        services = [row for row in spec["services"] if row["id"] == "room" or row.get("customerId") == "room"]
        config = self.root / "standalone.json"
        write(config, dict(deploymentMode="standalone", services=services))
        deployment = stack.Deployment(config)
        target, = deployment.customers
        deployment._releases[target.id] = SimpleNamespace(runtime=self.root, manifest=self.sub.manifest)
        deployment.frontends[target.id] = self.root
        fake = SimpleNamespace(summary_key=None, notification_key=None, RequestHandlerClass=object,
                               demo_tools_enabled=False)
        with patch.object(stack, "release_server", return_value=Mock(return_value=fake)), \
                patch("project_release.previous_web_assets", return_value=[]):
            service = deployment.service(target, dedicated=True)
        self.assertIsNone(service.summary_key)
        self.assertIsNone(service.notification_key)
        for channel in ("summary", "notifications"):
            self.assertFalse(deployment.station_key_path(channel, target).exists())
