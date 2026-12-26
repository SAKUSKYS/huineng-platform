"""Operational states and access boundaries on the topology endpoint."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
from threading import Thread
import time
import unittest
from unittest.mock import patch

from provider.server import ProviderServer, HEARTBEAT, TOPOLOGY
from provider.topology import Topology, remote_view
from provider.architecture import Architecture
from service_health import utc
from supervision.config import Target


class TopologyTests(unittest.TestCase):
    def setUp(self):
        self.arch = Architecture([
            Target("provider", "provider", "中心", 18732),
            Target("customer", "site", "客户", 18731, "tenant", "企业"),
            Target("gateway", "gw", "采集网关", 18735, "tenant", "企业", "site", "simulation"),
            Target("monitor", "monitor", "节点状态", 18733),
        ], 5, 2)
        self.topology = Topology(self.arch, projects={"site": "station"})
        self.good = dict(status="healthy", release="1.2.3", devices=3, onlineDevices=2,
                         lastSampleAt=100, gateway=dict(id="gw", mode="simulation", status="healthy",
                                                        lastDeliveredAt=100))

    def test_remote_status_and_field_status_are_independent(self):
        site = dict(id="remote-x", tenantId="A", tenantName="公司", name="配电站", projectId="power-room",
                    intervalSeconds=60, lastContactAt=None, token="private", report=None,
                    gateway={"id": "gw", "mode": "simulation"})
        pending = remote_view(site, 1_000_000)
        self.assertNotIn("gateways", pending)
        self.assertEqual(pending["linkStatus"], "pending")
        self.assertEqual(pending["gateway"]["status"], "unknown")
        site.update(lastContactAt=1_000_000, report=dict(self.good, status="down", password="private"))
        for age, connection in ((0, "online"), (119999, "online"), (120000, "delayed"), (180000, "offline")):
            view = remote_view(site, 1_000_000 + age)
            self.assertEqual(view["linkStatus"], connection)
            self.assertEqual(view["status"], "unknown" if connection == "offline" else "down")
            self.assertNotIn("private", str(view))
            self.assertIsNone(view["port"])
        self.assertEqual(view["lastContactAt"], 1_000_000)
        self.assertEqual(view["gateway"]["status"], "unknown")
        site["lastContactAt"] = 1_180_001
        self.assertEqual(remote_view(site, 1_180_001)["linkStatus"], "online")

    def test_multiple_viewers_share_cache_no_inventory_or_push(self):
        with patch.object(self.arch, "statuses", return_value={}) as monitor, \
             patch.object(self.arch, "snapshot", side_effect=AssertionError("full inventory fetch")), \
             patch("provider.topology.read_local", return_value=self.good) as local:
            with ThreadPoolExecutor(max_workers=6) as pool:
                snapshots = list(pool.map(lambda _: self.topology.snapshot(), range(16)))
            local.assert_called_once()
            monitor.assert_called_once()
            self.assertEqual(local.call_args.args[0]["projectId"], "station")
            self.assertTrue(all(item["sites"][0]["release"] == "1.2.3" for item in snapshots))
            self.topology._next_check = 0
            self.topology.snapshot()
            local.assert_called_once()
            self.assertEqual(monitor.call_count, 2)

    def test_outage_recovery_and_gateway_loss(self):
        with patch.object(self.arch, "statuses", return_value={}) as monitor, \
             patch("provider.topology.read_local", return_value=self.good):
            before, = self.topology.snapshot()["sites"]
            now = time.time()
            stamp = utc(now + 0.1)
            monitor.return_value = {"site": {"status": "degraded", "checkedAt": stamp},
                                    "gw": {"status": "down", "checkedAt": utc(now + 0.05)}}
            self.topology._next_check = 0
            after, = self.topology.snapshot()["sites"]
            self.assertEqual(after["linkStatus"], "online")
            self.assertEqual(after["gateway"]["status"], "down")
            monitor.return_value["site"].update(status="down")
            self.topology._next_check = 0
            lost, = self.topology.snapshot()["sites"]
            self.assertEqual(lost["lastContactAt"], before["lastContactAt"])
            self.assertEqual(lost["linkStatus"], "offline")
            monitor.return_value["site"].update(status="healthy", checkedAt=utc(now + 0.3))
            self.topology._next_check = 0
            back, = self.topology.snapshot()["sites"]
            self.assertEqual(back["linkStatus"], "online")
            self.assertGreater(back["lastContactAt"], lost["lastContactAt"])

    def test_multiple_local_gateways_keep_separate_health_and_delivery_clocks(self):
        other = Target("gateway", "gw-west", "西区网关", 18736, "tenant", "企业", "site", "simulation")
        arch = Architecture([*self.arch.targets[:-1], other, self.arch.monitor], 5, 2)
        topology = Topology(arch)
        def report(customer, gateway, timeout):
            self.assertEqual(customer["id"], "site")
            return dict(id=gateway["id"], mode="simulation", status="healthy",
                        lastDeliveredAt=100 if gateway["id"] == "gw" else 200, secret="private")
        with patch.object(arch, "statuses", return_value={}) as monitor, \
             patch("provider.topology.read_local", return_value=dict(self.good, gateway=None)) as local, \
             patch("site_link.gateway_report", side_effect=report) as reader:
            before, = topology.snapshot()["sites"]
            self.assertIsNone(local.call_args.args[1])
            self.assertEqual([g["lastDeliveredAt"] for g in before["gateways"]], [100, 200])
            self.assertEqual(before["gateway"], before["gateways"][0])
            self.assertNotIn("private", str(before))
            monitor.return_value = {"gw-west": {"status": "down", "checkedAt": utc(time.time() + .1)}}
            topology._next_check = 0
            after, = topology.snapshot()["sites"]
            self.assertEqual([g["status"] for g in after["gateways"]], ["healthy", "down"])
            self.assertEqual(after["devices"], self.good["devices"])
            local.assert_called_once()
            self.assertEqual(reader.call_count, 2)
            topology._next_contact = topology._next_check = 0
            monitor.return_value = {}
            def mixed_report(customer, gateway, timeout):
                if gateway["id"] == "gw-west":
                    raise ValueError("private")
                return report(customer, gateway, timeout)
            reader.side_effect = mixed_report
            latest, = topology.snapshot()["sites"]
            self.assertEqual([g["status"] for g in latest["gateways"]], ["healthy", "unknown"])
            self.assertEqual(latest["linkStatus"], "online")

    def test_protected_routes_and_unconfigured_intake(self):
        with ProviderServer(0, 18733, architecture=self.arch) as server:
            th = Thread(target=server.serve_forever, args=(0.01,))
            th.start()
            try:
                for method, path, headers, code in [
                    ("GET", TOPOLOGY, {"Origin":"https://other.invalid"}, 403),
                    ("GET", TOPOLOGY+"?host=localhost", {}, 404),
                    ("POST", TOPOLOGY, {}, 405),
                    ("GET", HEARTBEAT, {}, 405),
                    ("POST", HEARTBEAT, {}, 404),
                    ("POST", HEARTBEAT, {"X-Forwarded-For":"127.0.0.1"}, 403),
                ]:
                    with closing(HTTPConnection("127.0.0.1", server.server_port, timeout=2)) as http:
                        http.request(method, path, headers=headers)
                        with http.getresponse() as response:
                            self.assertEqual(response.status, code)
            finally:
                server.shutdown()
                th.join()
