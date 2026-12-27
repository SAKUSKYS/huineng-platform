"""Disposable local gateways. Do not open real devices or customer stores."""
from base64 import b64decode, b64encode
from contextlib import closing
from hashlib import sha256
from http.client import HTTPConnection
import json
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from gateway.client import GatewayUnavailable
from gateway.protocol import SIGNATURE, encode, key_bytes, now_ms, signature
from gateway.server import GatewayServer
from gateway.transport import Receiver
from gateway.watch_payload import WATCH_PUSH, validate_camera, validate_sensors
from gateway.watch_source import CAMERAS, PROFILES, _fire, _video
from gateway.watch_upload import WatchSender, yolo_labels
from server import Handler, HuinengServer
from station_watch import FIRE, VIDEO, VISION, FieldObservations, ReceiverError
from tests.test_field_collection import running, eventually
from tests.test_multi_gateway import configuration


# Single, solid-color 24 x 16 JPEG. No captured images.
JPEG = b64decode(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwc"
    "KDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy"
    "MjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEA"
    "AAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIR"
    "AxEAPwCcAKacAA//2Q=="
)
SENSOR = dict(id="zone-1.heat", zone="值班室", name="感温探测器", camera="north", kind="heat",
              unit="℃", labels=[], value=26.5, state="normal")


class WatchTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.key = token_hex(32)
        self.enterContext(patch.object(Handler, "log_request"))

    def start(self, mode="simulation", multi=False):
        config = configuration() if multi else dict(
            id="eye", port=1, mode=mode, secret=self.key, push=True, intervalMs=120)
        self.site = HuinengServer(0, self.root / "site.db", instance_id="isolated",
                                  gateway=config, dist=Path(__file__).resolve().parents[1] / "public")
        if multi:
            bindings = [c["bindings"][0] for c in config["channels"]]
            self.site.project_release = dict(projectId="pv", profile="solar", release="1.0.0",
                                             modules=["points", "fire-monitoring", "vision-monitoring"],
                                             inventory=dict(siteId="site", name="东区屋顶", devices=["pv1", "pv2"],
                                                            bindings=bindings, excludePoints=[]))
        self.enterContext(running(self.site))
        if mode == "ingest":
            return WatchSender(SimpleNamespace(mode="ingest", customer_id="isolated", gateway_id="eye",
                                secret=self.key, receiver=Receiver(f"http://127.0.0.1:{self.site.server_port}")))
        gateways = []
        for ch in config.get("channels", [config]):
            app = GatewayServer(0, instance_id=ch["id"], customer_id="isolated", secret=ch["secret"],
                                customer_port=self.site.server_port, interval_ms=120,
                                outbox_path=self.root / (ch["id"] + ".db"), bindings=ch.get("bindings"))
            channel = self.site.receiver.channels[ch["id"]] if multi else self.site.receiver
            channel.gateway.port = app.server_port
            gateways.append(self.enterContext(running(app)))
            eventually(lambda: app.publisher.last_delivered)
        return gateways

    def request(self, path, status=200, *, headers=None, data=None, method="GET", binary=False):
        with closing(HTTPConnection("127.0.0.1", self.site.server_port, timeout=5)) as conn:
            conn.request(method, path, body=data, headers=headers or {})
            with conn.getresponse() as response:
                result = response.read()
                self.assertEqual(status, response.status, (path, result[:120]))
                if binary:
                    return response.headers, result
                self.assertIn("no-store", response.headers["Cache-Control"])
                return json.loads(result)

    def user(self, permissions=("monitor.view",), scope="all"):
        account = dict(administrator=False, permissions=permissions, siteScope=scope, mustChangePassword=False)
        return patch.object(self.site.identity, "resolve", return_value=(None, (account, "csrf")))

    def test_gateway_catalog_and_frame_alignment(self):
        self.start()
        data = self.request(VISION + "?camera=aisle")
        self.assertEqual(len(CAMERAS), len(data["cameras"]))
        self.assertIsNone(data["frame"])
        self.assertEqual(data["track"]["camera"], "aisle")
        for spec in data["cameras"]:
            t = next(row["time"] for row in data["events"] if row["camera"] == spec["id"])
            self.assertEqual((t + spec["offset"]) % 12000, 6000)
            track = self.request(VISION + "?camera=" + spec["id"])["track"]
            self.assertEqual(track["frames"], 144)
            self.assertEqual(track["fps"], 12)
            self.assertIsNotNone((track["tracks"].get("person") or track["tracks"]["rover"])[72])
            for boxes in track["tracks"].values():
                self.assertIn(len(boxes), (1, track["frames"]))
                for x, y, w, h in filter(None, boxes):
                    self.assertTrue(0 < w <= 2 * x <= 20001 - w and 0 < h <= 2 * y <= 20001 - h)
        self.assertIsNone(self.request(VIDEO + "?camera=aisle")["track"])
        self.request(VIDEO + "?camera=other", 404)
        self.request(VISION + "?camera=aisle&at=100", 410)
        self.request(WATCH_PUSH, status=404, method="POST")
        catalog = {row["path"]: row for row in self.site.api_catalog()["items"]}
        for path in (VIDEO, VISION, FIRE):
            self.assertTrue(catalog[path]["callable"])
        self.assertFalse(catalog["/internal/watch-source"]["callable"])
        self.assertNotIn(WATCH_PUSH, catalog)
        self.assertNotIn(self.key, json.dumps(data))

    def test_window_survives_short_transitions_and_shows_current_value(self):
        self.start()
        result = self.request(FIRE + "?point=pump.smoke&minutes=1440")
        sensor = next(row for row in result["sensors"] if row["id"] == "pump.smoke")
        samples = result["trend"]["samples"]
        self.assertEqual([sensor["time"], sensor["value"], sensor["state"]], samples[-1])
        event = next(e for e in result["events"] if e["point"] == sensor["id"])
        self.assertIn([event["time"], 1, "alarm"], samples)
        if event["endedAt"]:
            self.assertIn([event["endedAt"], 0, "normal"], samples)
        for q in ("?minutes=5", "?point=x&point=z", "?point=../", "?camera=aisle", "?profile=storage"):
            self.request(FIRE + q, 400)
        self.request(FIRE + "?point=foreign", 404)
        self.request(FIRE, 405, method="POST")
        self.assertIsNone(self.request(FIRE)["trend"])

    def test_gateway_stops_without_advancing_last_observation(self):
        self.start()
        last = self.request(FIRE + "?point=pump.level")
        self.site.receiver.gateway.edge_link("pause")
        stale = self.request(FIRE)
        self.assertFalse(stale["channels"][0]["connected"])
        self.assertTrue(all(s["state"] == "offline" and s["value"] is None for s in stale["sensors"]))
        self.assertEqual(last["sensors"][0]["time"], stale["sensors"][0]["time"])
        self.assertEqual(last["sensors"][0]["value"], stale["sensors"][0]["lastValue"])
        self.site.receiver.gateway.edge_link("resume")
        eventually(lambda: self.request(FIRE)["channels"][0]["connected"])
        with patch("gateway.client.signed_post", return_value={"customerId": "other"}):
            self.assertFalse(self.request(FIRE)["channels"][0]["connected"])

    def test_multi_gateway_separation_and_project_modules(self):
        self.start(multi=True)
        self.request(VIDEO, 404)
        result = self.request(VISION + "?camera=solar")
        self.assertEqual({c["id"] for c in result["cameras"]}, set(PROFILES["solar"]))
        self.assertEqual(result["track"]["camera"], "solar")
        row = next(c for c in result["cameras"] if c["id"] == "solar")
        self.assertEqual(row["devices"], ["pv2"])
        self.site.receiver.channels["west"].gateway.edge_link("pause")
        result = self.request(VISION)
        self.assertEqual([c["connected"] for c in result["channels"]], [True, False])
        self.assertTrue(all((c["state"] == "offline") == (c["gatewayId"] == "west") for c in result["cameras"]))

    def test_role_scope_and_invalid_queries(self):
        self.start()
        for path in (FIRE, VIDEO, VISION):
            with self.user(permissions=("analysis.view",)):
                self.request(path, 403)
            with self.user(scope=["other"]):
                self.request(path, 403)
            with self.user():
                self.request(path + "?siteId=other", 404)
                self.request(path)
        for part in ("camera", "at=17", "camera=a&at=-1", "camera=a&at=1&at=1", "camera=", "url=http"):
            self.request(VISION + "?" + part, 400)

    def test_seeking_video_bytes(self):
        self.start()
        path = "/patrol/aisle.mp4"
        headers, body = self.request(path, binary=True)
        self.assertEqual(headers["Content-Type"], "video/mp4")
        for q, expected in (("0-47", body[:48]), ("-4", body[-4:]), ("1122-", body[1122:])):
            h, block = self.request(path, 206, headers={"Range": "bytes=" + q}, binary=True)
            self.assertEqual(expected, block)
            self.assertTrue(h["Content-Range"].endswith("/" + str(len(body))))
        for q in ("0-9,18-24", "14-11", "-0", "9999999999-"):
            self.request(path, 416, headers={"Range": "bytes=" + q}, binary=True)

    def test_signed_field_camera_and_detector_ingress(self):
        sender = self.start(mode="ingest")
        for path in (FIRE, VIDEO, VISION):
            self.request(path, 401)
        self.enterContext(self.user())
        self.assertEqual(self.request(FIRE)["sensors"], [])
        base = now_ms() - 1700
        sender.fire([SENSOR], captured_at=base)
        sender.fire([dict(SENSOR, state="alarm", value=80)], captured_at=base + 300)
        sender.fire([SENSOR], captured_at=base + 500)
        data = self.request(FIRE + "?point=zone-1.heat")
        self.assertEqual(data["mode"], "ingest")
        self.assertEqual(data["events"][0]["endedAt"], base + 500)
        self.assertIn([base + 300, 80, "alarm"], data["trend"]["samples"])
        detections = yolo_labels(["0 .51 .43 .2 .17 .91", "0 .6 .32 .18 .03 .76"], ["人员"])
        args = ("north", "入口", "配电间", ["in1"], JPEG)
        sender.frame(*args, detections, captured_at=base)
        sender.frame(*args, [], captured_at=base + 100)
        latest = self.request(VISION + "?camera=north")
        self.assertEqual(latest["frame"]["boxes"], [])
        self.assertEqual(latest["events"][0]["time"], base)
        self.assertFalse(any("jpeg" in row for row in latest["cameras"]))
        replay = self.request(VISION + f"?camera=north&at={base}")["frame"]
        self.assertEqual(replay["boxes"], detections)
        self.assertEqual(replay["width"], 24)
        self.assertEqual(b64decode(replay["jpeg"]), JPEG)
        self.assertEqual(self.request(VIDEO + f"?camera=north&at={base}")["frame"]["boxes"], [])
        self.request(VISION + f"?camera=north&at={base+1}", 410)
        with self.assertRaises(GatewayUnavailable):
            sender.frame(*args, [], captured_at=base + 100)
        with self.assertRaises(GatewayUnavailable):
            sender.frame("outside", "门口", "外场", ["unbound"], JPEG, [], captured_at=base)
        with patch("station_watch.now_ms", return_value=base + 360_000):
            self.request(VISION + f"?camera=north&at={base}", 410)
            self.assertEqual(self.request(FIRE)["sensors"][0]["state"], "offline")
        self.assertFalse(self.site.telemetry.snapshot()["delivery"]["connected"])

    def test_fire_camera_alignment_across_channels_and_short_history(self):
        cache = FieldObservations()
        stamp = now_ms() - 6000
        frame = dict(id="north", name="北门", zone="值班室", devices=[],
                     boxes=[], jpeg=b64encode(JPEG).decode("ascii"))
        cache.accept("fire", [dict(SENSOR, value=82, state="alarm")], stamp, set())
        cache.accept("frame", dict(frame, id="south"), stamp, set())
        cache.accept("frame", frame, stamp - 1501, set())

        def associated():
            return cache.read("g", "fire", "", 30, None)["events"][0]["imageAt"]

        self.assertIsNone(associated())
        cache.accept("frame", frame, stamp - 700, set())
        self.assertEqual(associated(), stamp - 700)
        cache.accept("frame", frame, stamp + 400, set())
        self.assertEqual(associated(), stamp + 400)
        self.assertEqual(cache.read("g", "vision", "north", 30, stamp + 400)["frameTimes"],
                         [stamp - 1501, stamp - 700, stamp + 400])
        self.assertEqual(cache.read("g", "vision", "north", 30, None)["frameTimes"], [])
        with patch("station_watch.now_ms", return_value=stamp + 300000):
            self.assertEqual(associated(), stamp + 400)
            self.assertEqual(list(cache.frames), [("south", stamp), ("north", stamp + 400)])
        with patch("station_watch.now_ms", return_value=stamp + 300401):
            self.assertIsNone(associated())
            self.assertEqual(cache.bytes, 0)

    def test_invalid_field_authentication_and_expiry(self):
        sender = self.start(mode="ingest")
        self.assertIn(WATCH_PUSH, {r["path"] for r in self.site.api_catalog()["items"]})
        def raw(data, expected, extra=None):
            payload = encode(data)
            h = {SIGNATURE: signature(key_bytes(self.key), payload), "Content-Type": "application/json"}
            self.request(WATCH_PUSH, expected, method="POST", data=payload, headers=h | (extra or {}))
        now = now_ms() - 2
        packet = dict(gatewayId="eye", customerId="isolated", mode="ingest", sentAt=now, capturedAt=now,
                      kind="fire", payload=[SENSOR])
        raw(packet, 401, {SIGNATURE: "x" * 64})
        raw(packet, 403, {"Origin": "http://localhost"})
        raw(packet, 403, {"Cookie": "x"})
        for change in (dict(gatewayId="other"), dict(customerId="other"), dict(mode="simulation"),
                       dict(capturedAt=now - 40_000), dict(capturedAt=now + 1), dict(kind="control"), dict(token="x")):
            raw(packet | change, 400)
        raw(packet, 200)
        raw(packet, 409)
        with self.assertRaises(ValueError):
            sender.fire([SENSOR], captured_at=now - 50_000)

    def test_frame_validation_and_atomic_sensors(self):
        camera = dict(id="north", name="入口", zone="配电室", devices=["in1"],
                      boxes=[], jpeg=b64encode(JPEG).decode("ascii"))
        self.assertEqual(validate_camera(camera), (24, 16))
        for change in (dict(jpeg="YWJj"), dict(jpeg="!"), dict(id=".."), dict(devices=["in1", "in1"]),
                       dict(url="x"), dict(boxes=[["A", .5, .9, .1, .4, .9]])):
            with self.assertRaises(ValueError):
                validate_camera(camera | change)
        for row in ("0 .1 .4 1 1 .5", "0 .5 .5 .3 .3 -1", "2 0 0 1 1 1", "0 .2 nan 0 0 1", "0 .2 0 .1 .2"):
            with self.assertRaises(ValueError):
                yolo_labels([row], ["helmet"])
        for change in (dict(labels=["a"]), dict(state="offline"), dict(value=True), dict(value=None), dict(state="n/a")):
            with self.assertRaises(ValueError):
                validate_sensors([SENSOR | change])
        cache = FieldObservations()
        cache.accept("fire", [SENSOR], 100, set())
        with self.assertRaises(ReceiverError):
            cache.accept("fire", [dict(SENSOR, id="second"), SENSOR], 99, set())
        self.assertEqual(list(cache.points), [SENSOR["id"]])

    def test_yolox_pixels_are_separate_from_geometry(self):
        from scripts.upgrade_project import confirm_detector
        from gateway.patrol_detect import MODEL_DIGEST
        root = Path(__file__).resolve().parents[1] / "public" / "patrol"
        now = now_ms()
        plain = _video(tuple(CAMERAS), now, "aisle", vision=False, bindings=())
        self.assertIsNone(plain["track"])
        self.assertFalse(any("detector" in row for row in plain["cameras"]))
        self.assertFalse(any("score" in row for row in plain["events"]))
        for code in CAMERAS:
            report = _video(tuple(CAMERAS), now, code, vision=True, bindings=())
            self.assertLess(len(encode(report)), 95 * 1024)
            item = next(s for s in report["cameras"] if s["id"] == code)
            track = report["track"]
            layer = track["recognition"]
            self.assertEqual(layer["sha256"], MODEL_DIGEST)
            media = root / f"{code}.mp4"
            self.assertEqual(layer["clipSha256"], sha256(media.read_bytes()).hexdigest())
            confirm_detector(media, item, track)
            for event in report["events"]:
                if event["camera"] != code:
                    continue
                index = ((event["time"] + item["offset"]) % 12000) * item["fps"] // 1000
                boxes = layer["frames"][index]
                if event["kind"] == "person" and boxes:
                    self.assertEqual(event["score"], max(b[4] for b in boxes) / 10000)
                else:
                    self.assertNotIn("score", event)
            if code == "aisle":
                self.assertTrue(layer["frames"][72])
                self.assertTrue(any(rect and not boxes for rect, boxes in
                                    zip(track["tracks"]["person"], layer["frames"])))

    def test_gateway_frame_size_and_catalog_consistency(self):
        now = now_ms()
        for name, zones in PROFILES.items():
            self.assertLessEqual(set(zones), set(CAMERAS))
            result = _fire(zones, now, "pump.pressure", 1440)
            self.assertLess(len(encode(result)), 95 * 1024, name)
            validate_sensors([{k: v for k, v in s.items() if k != "time"} for s in result["sensors"]])
            video = _video(zones, now, zones[0], vision=True, bindings=())
            self.assertLess(len(encode(video)), 95 * 1024)
            self.assertTrue(all(s["camera"] in zones for s in result["sensors"]))
