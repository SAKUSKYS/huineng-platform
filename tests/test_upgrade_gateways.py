"""A customer can restart before all of its local acquisition routes have recovered."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from gateway.client import GatewayUnavailable
import platform_stack
from scripts import upgrade_project as upgrade


class GatewayChecks(unittest.TestCase):
    def setUp(self):
        self.site = SimpleNamespace(id="room")
        members = [SimpleNamespace(id=name, port=8000+i) for i, name in enumerate(("east", "west"))]
        self.workers = {g.id: dict(port=g.port, run=g.id, signature="valid") for g in members}
        self.plan = SimpleNamespace(config="config", gateway_groups={"room":members}, field_queues=self.workers.copy(),
                                    instance_signature=lambda member: "valid", channel_bindings=lambda t: {},
                                    gateway_options=Mock(side_effect=lambda owner, member, binding, **kw: member.id))
        self.apps = {g.id: Mock() for g in members}
        self.good = dict(expired=1, replayed=3, pending=0, bytes=0, healthy=True, paused=False, lastDeliveredAt=101)
        for app in self.apps.values():
            app.edge_link.return_value = self.good.copy()
        self.west = self.apps["west"].edge_link
        self.before = {g.id:dict(run=g.id, expired=1, replayed=2) for g in members}
        self.enterContext(patch.object(upgrade.manager, "records", return_value=self.workers))
        self.probe = self.enterContext(patch.object(upgrade.manager, "probe", return_value="healthy"))
        self.enterContext(patch("gateway.client.GatewayClient", side_effect=lambda site, name:self.apps[name]))
        self.timer = self.enterContext(patch.object(upgrade, "time"))
        self.timer.time_ns.side_effect = [100_000_000] + [104_000_000]*50
        self.timer.monotonic.return_value = 0

    def verify(self, wait=0):
        return upgrade.confirm_gateways(self.plan, self.site, wait=wait, before=self.before)

    def test_every_channel_requires_new_live_ack_and_drained_queue(self):
        self.west.side_effect = [GatewayUnavailable(), self.good | dict(lastDeliveredAt=99),
                                 self.good | dict(pending=2, bytes=500), self.good]
        result = self.verify(5)
        self.assertEqual(set(result), {"east", "west"})
        self.assertEqual(result["west"]["replayed"], 3)
        self.assertEqual(self.timer.sleep.call_count, 3)
        for app in self.apps.values():
            self.assertEqual(app.edge_link.call_args_list, [call("status")]*4)
        self.assertTrue(all(c.kwargs["existing_only"] for c in self.plan.gateway_options.call_args_list))

    def test_stale_future_missing_or_bad_queue_on_one_gateway_blocks_success(self):
        for diff, error in [
                (dict(lastDeliveredAt=100), "实时回执"), (dict(lastDeliveredAt=105), "实时回执"),
                (dict(lastDeliveredAt=None), "实时回执"), (dict(lastDeliveredAt=True), "实时回执"),
                (dict(pending=1), "待补传 1 帧"), (dict(bytes=123), "待补传"),
                (dict(expired=2), "过期帧"), (dict(replayed=0), "计数已回退"),
                (dict(paused=True), "暂停"), (dict(healthy=False), "异常")]:
            with self.subTest(diff=diff), self.assertRaisesRegex(ValueError, "west .*" + error):
                self.west.return_value = self.good | diff
                self.verify()
        self.west.side_effect = GatewayUnavailable
        with self.assertRaisesRegex(ValueError, "west 未取得队列回执"):
            self.verify()

    def test_unhealthy_or_replaced_workers_cannot_be_reported_as_recovered(self):
        self.probe.side_effect = lambda port,run,target: "healthy" if run=="east" else "degraded"
        with self.assertRaisesRegex(ValueError, "west 尚未恢复健康"):
            self.verify()
        self.west.assert_not_called()
        self.workers["west"]["run"] = "next"
        with self.assertRaisesRegex(ValueError, "网关在切换期间已重启"):
            self.verify()
        self.workers["west"]["signature"] = "wrong"
        with self.assertRaisesRegex(ValueError, "身份或配置"):
            self.verify()

    def test_enabled_feeds_require_paired_observations_and_same_camera_tracks(self):
        with TemporaryDirectory() as folder:
            web = Path(folder)
            (web / "patrol").mkdir()
            package = SimpleNamespace(web=web, manifest={"profile": "solar", "modules": [
                "fire-monitoring", "equipment-monitoring", "vision-monitoring"]})

            def check():
                return upgrade.confirm_observations(self.plan, self.site, package)

            for name, client in self.apps.items():
                (web / "patrol" / f"{name}.mp4").write_bytes(b"clip")
                def serve(params, name=name):
                    self.assertEqual(params["total"], 2)
                    self.assertEqual(params["index"], 0 if name == "east" else 1)
                    self.assertEqual(params["profile"], "solar")
                    camera = dict(id=name, state="normal", time=100, source="model",
                                  frames=12, fps=1, width=960, height=540)
                    track = dict(camera, camera=name, tracks={"helmet":[None]})
                    return {"payload": dict(cameras=[camera], track=track, sensors=[
                        dict(id=name + ".heat", time=100, state="normal")])}
                client.watch_source.side_effect = serve
            self.assertEqual(check(), {"消防点位": 2, "监控通道": 2, "识别通道": 2})
            self.assertTrue(all(c.kwargs["existing_only"] for c in self.plan.gateway_options.call_args_list))
            west = self.apps["west"].watch_source
            reply = west.side_effect
            def missing_track(q):
                result = reply(q)
                result["payload"]["track"] = None
                return result
            west.side_effect = missing_track
            with self.assertRaisesRegex(ValueError, "west 识别通道"):
                check()
            west.side_effect = GatewayUnavailable
            with self.assertRaisesRegex(ValueError, "west 消防点位"):
                check()
            west.side_effect = reply
            (web / "patrol" / "west.mp4").unlink()
            with self.assertRaisesRegex(ValueError, "west 监控通道"):
                check()

    def test_recognition_requires_matching_clip_digest_frames_and_geometry(self):
        with TemporaryDirectory() as folder:
            video = Path(folder) / "entry.mp4"
            video.write_bytes(b"clip")
            info = dict(name="YOLOX", kind="person", minScore=2500)
            item = dict(detector=dict(info, hitFrames=1), frames=2)
            box = [5000, 5000, 1500, 2100, 7600]
            layer = dict(info, frames=[[box], []], clipSha256=sha256(b"clip").hexdigest())
            def check(value):
                upgrade.confirm_detector(video, item, dict(recognition=value))
            check(layer)
            for value in [None, {}, dict(layer, kind="rover"), dict(layer, frames=[[box]]),
                          dict(layer, frames=[[], []]), dict(layer, frames=[[], [[0, 0, 999, 42, 2500]]]),
                          dict(layer, frames=[[], [[*box[:4], 2300]]])]:
                with self.subTest(value=value), self.assertRaises(ValueError):
                    check(value)
            video.write_bytes(b"edit")
            with self.assertRaises(ValueError):
                check(layer)

    def test_legacy_or_external_gateways_do_not_invent_observations(self):
        package = SimpleNamespace(manifest={"modules": ["points"]})
        self.assertEqual(upgrade.confirm_observations(self.plan, self.site, package), {})
        package.manifest["modules"].append("fire-monitoring")
        self.plan.field_queues.clear()
        self.assertEqual(upgrade.confirm_observations(self.plan, self.site, package), {})
        self.plan.gateway_options.assert_not_called()

    def test_external_ingest_claims_health_only(self):
        self.plan.field_queues.clear()
        self.assertEqual(self.verify(), {"east":{"run":"east"}, "west":{"run":"west"}})
        self.plan.gateway_options.assert_not_called()
        self.plan.gateway_groups.clear()
        self.assertEqual(self.verify(), {})

    def test_read_only_key_lookup_never_creates_channel(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "channels" / "gateway.key"
            with self.assertRaises(FileNotFoundError):
                platform_stack.channel_key(path, existing_only=True)
            self.assertFalse(path.parent.exists())
            key = platform_stack.channel_key(path)
            self.assertEqual(key, platform_stack.channel_key(path, existing_only=True))
