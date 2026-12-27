"""The integration path uses a temporary loopback receiver, never a live camera."""

import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
from io import StringIO
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from gateway import watch_camera as camera
from gateway import watch_inference as inference
from gateway.watch_payload import MAX_JPEG, jpeg_dimensions, validate_detection

try:
    import cv2 as cv
    import numpy as np
except ImportError:
    cv = np = None
try:
    import onnx
except ImportError:
    onnx = None


class CameraSettings(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))

    def test_camera_has_no_address_or_secret(self):
        valid = {"id": "north", "name": "北门", "zone": "值班室", "devices": ["in1"]}
        self.assertEqual(inference.Target.parse(valid).devices, ["in1"])
        for change in (
            {"id": "../west"},
            {"url": "rtsp://invalid"},
            {"devices": ["in1", "in1"]},
            {"devices": None},
            {"name": ""},
            {"zone": " "},
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                inference.Target.parse({**valid, **change})

    def test_only_newest_local_capture_is_read(self):
        now = 1790000000000
        files = camera.Snapshots(self.root)
        for name in ["other.jpg", str(now - 8000) + ".jpg", str(now + 1) + ".jpg", str(now) + ".partial"]:
            (self.root / name).touch()
        with patch.object(camera, "now_ms", return_value=now), patch.object(camera, "read_image") as reader:
            self.assertIsNone(files.latest(0))
            reader.assert_not_called()
            for stamp in [now - 500, now - 2, now - 90]:
                (self.root / f"{stamp}.jpg").touch()
            self.assertEqual(files.latest(0)[0], now - 2)
            reader.assert_called_once_with(self.root / f"{now - 2}.jpg")
            self.assertIsNone(files.latest(now - 2))
            self.assertEqual(len(list(self.root.iterdir())), 7)

    def test_inspection_is_offline_and_upload_requires_binding(self):
        for tail in (
            ["--inspect", "local.jpg", "--config", "none"],
            ["--usb", "0"],
            ["--snapshots", ".", "--camera", "cam.json"],
            ["--usb", "-1", "--fps", "10"],
        ):
            with (
                self.subTest(tail=tail),
                self.assertRaises(SystemExit),
                redirect_stderr(StringIO()),
                patch.object(camera, "load_config", side_effect=AssertionError),
            ):
                camera.main(["--model", "model", "--classes", "classes", *tail])

    def test_duplicate_or_empty_classes_are_rejected(self):
        p = self.root / "names.txt"
        for value in ["", "person\nperson", "person\n\nhelmet", "a" * 25, "x" * 65537]:
            p.write_text(value, "utf-8")
            with self.assertRaises(ValueError):
                inference.classes(p)

    def test_usb_slot_invalidation(self):
        slot = camera.Usb.__new__(camera.Usb)
        slot.pending = (1790000000000, b"new")
        with patch.object(camera, "now_ms", return_value=1790000000100):
            self.assertEqual(slot.latest(0), slot.pending)
            self.assertIsNone(slot.latest(slot.pending[0]))
        with patch.object(camera, "now_ms", return_value=1790000010000):
            self.assertIsNone(slot.latest(0))

    def test_dropped_response_never_relabels_an_old_frame(self):
        source = Mock()
        source.latest.side_effect = [(111, "previous"), (222, "latest"), KeyboardInterrupt]
        with (
            patch.object(camera, "runtime", return_value=(Mock(error=OSError), None)),
            patch.object(
                camera,
                "process",
                side_effect=[camera.GatewayUnavailable("lost"), (0, {"capturedAt": 222, "sentAt": 224})],
            ) as capture,
            patch.object(camera, "sleep"),
            redirect_stdout(StringIO()),
            self.assertRaises(KeyboardInterrupt),
        ):
            camera.run(source, None, None, None)
        self.assertEqual([c.args for c in source.latest.call_args_list], [(0,), (111,), (222,)])
        self.assertEqual([c.args[3] for c in capture.call_args_list], [111, 222])
        source.close.assert_called_once()


@unittest.skipUnless(cv, "Optional OpenCV and numpy")
class CameraDetector(unittest.TestCase):
    @staticmethod
    def detector(layout="yolov8"):
        obj = inference.Detector.__new__(inference.Detector)
        obj.size = 128
        obj.names = ("person", "helmet")
        obj.include = set()
        obj.overlap = 0.5
        obj.confidence = 0.4
        obj.layout = layout
        return obj

    def test_yolov8_centered_padding_and_per_class_nms(self):
        d = self.detector()
        picture = np.zeros((64, 128, 3), np.uint8)
        picture[:, :, 2] = 255
        x, area = d.prepare(picture)
        self.assertEqual(area, inference.Geometry(0, 32, 128, 64))
        self.assertEqual(x.shape, (1, 3, 128, 128))
        self.assertAlmostEqual(x[0, 0, 64, 64], 1)
        self.assertAlmostEqual(x[0, 0, 0, 0], 114 / 255, places=6)
        rows = np.array(
            [
                [
                    [64, 64, 32, 48, 0.9, 0.1],
                    [64, 64, 31, 48, 0.8, 0.1],
                    [64, 64, 32, 48, 0.1, 0.7],
                    [32, 16, 32, 12, 0.1, 0.65],
                    [4, 36, 32, 24, 0.65, 0.1],
                ]
            ],
            np.float32,
        )
        for raw in [rows, rows.transpose(0, 2, 1)]:
            result = d.decode(raw, area)
            self.assertEqual([r[0] for r in result], ["person", "helmet", "person"])
            np.testing.assert_allclose(result[0][1:], [0.5, 0.5, 0.25, 0.75, 0.9])
            self.assertAlmostEqual(result[2][1], result[2][3] / 2)
            for row in result:
                validate_detection(row)
        d.include = {"helmet"}
        self.assertEqual(len(d.decode(rows, area)), 1)
        d.confidence = 0.99
        self.assertEqual(d.decode(rows, area), [])

    def test_yolox_objectness_grid_and_bad_shapes(self):
        d = self.detector("yolox")
        d.grid = np.array([[1, 1, 8], [1, 1, 8]], np.float32)
        x, area = d.prepare(np.full((64, 128, 3), 255, np.uint8))
        self.assertEqual(area, inference.Geometry(0, 0, 128, 64))
        self.assertEqual(x[0, 0, 0, 0], 255)
        self.assertEqual(x[0, 0, -1, 0], 114)
        out = np.array([[[0.5, 0.5, 0, 0, 0.8, 0.75, 0.01], [0.5, 0.5, 0, 0, 0.2, 0.02, 1]]], np.float32)
        rows = d.decode(out, area)
        self.assertEqual(len(rows), 1)
        np.testing.assert_allclose(rows[0][1:], [12 / 128, 12 / 64, 8 / 128, 8 / 64, 0.6])
        invalid = out.copy()
        invalid[0, 1, 4:] = [-1, -1, -2]
        for a in (out[0], out[:, :, :-1], out[:, :1], np.full_like(out, np.nan), invalid):
            with self.assertRaises(ValueError):
                d.decode(a, area)

    def test_frame_budget_and_dimension_limit(self):
        jpeg = inference.encode_frame(np.random.default_rng(117).integers(0, 256, (1080, 1920, 3), np.uint8))
        self.assertLessEqual(len(jpeg), MAX_JPEG)
        w, h = jpeg_dimensions(jpeg)
        self.assertLessEqual(w, 1280)
        self.assertLess(abs(w / h - 16 / 9), 0.01)

    @unittest.skipUnless(onnx, "Optional ONNX fixture generator")
    def test_real_dnn_to_signed_receiver(self):
        from tests.test_station_watch import VIDEO, VISION, WatchTests

        fixture = WatchTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.start("ingest")
        self.enterContext(fixture.user())
        paths = fixture.root
        # A deterministic single-head graph exercises the actual OpenCV importer,
        # preprocessing, receiver signature and frame association without weights.
        x = onnx.helper.make_tensor_value_info("input", onnx.TensorProto.FLOAT, [1, 3, 128, 128])
        y = onnx.helper.make_tensor_value_info("result", onnx.TensorProto.FLOAT, [1, 6, 2])
        init = [
            onnx.numpy_helper.from_array(v, name=n)
            for n, v in [
                ("weight", np.zeros((12, 3), np.float32)),
                (
                    "bias",
                    np.array([[64, 64, 32, 48, 0.93, 0.07], [64, 48, 12, 8, 0.01, 0.81]], np.float32).reshape(
                        -1
                    ),
                ),
                ("dims", np.array([1, 2, 6], np.int64)),
            ]
        ]
        node = onnx.helper.make_node
        graph = onnx.helper.make_graph(
            [
                node("GlobalAveragePool", ["input"], ["avg"]),
                node("Flatten", ["avg"], ["flat"]),
                node("Gemm", ["flat", "weight", "bias"], ["scores"], transB=1),
                node("Reshape", ["scores", "dims"], ["raw"]),
                node("Transpose", ["raw"], ["result"], perm=[0, 2, 1]),
            ],
            "local-test",
            [x],
            [y],
            init,
        )
        model = onnx.helper.make_model(graph, opset_imports=[onnx.helper.make_opsetid("", 13)])
        model.ir_version = 8
        onnx.checker.check_model(model)
        weight = paths / "fixture.onnx"
        onnx.save(model, weight)
        classes = paths / "classes.txt"
        classes.write_text("person\nhelmet\n", "utf8")
        settings = paths / "field.json"
        settings.write_text(
            json.dumps(
                {
                    "customerId": "isolated",
                    "gatewayId": "eye",
                    "mode": "ingest",
                    "receiverUrl": f"http://127.0.0.1:{fixture.site.server_port}",
                    "secret": fixture.key,
                    "ingestToken": token_hex(32),
                }
            ),
            "utf8",
        )
        metadata = paths / "north.json"
        metadata.write_text(
            json.dumps({"id": "north", "zone": "门口", "name": "北门", "devices": ["in1"]}), "utf8"
        )
        stamp = camera.now_ms()
        pic = paths / f"{stamp}.jpg"
        pic.write_bytes(inference.encode_frame(np.full((120, 240, 3), 90, np.uint8)))
        args = [
            "--model",
            str(weight),
            "--classes",
            str(classes),
            "--size",
            "128",
            "--sha256",
            sha256(weight.read_bytes()).hexdigest(),
        ]
        with redirect_stdout(StringIO()) as out:
            camera.main([*args, "--inspect", str(pic)])
            self.assertEqual(len(json.loads(out.getvalue())["boxes"]), 2)
        self.assertEqual(fixture.request(VISION)["cameras"], [])
        with redirect_stdout(StringIO()) as out:
            camera.main(
                [
                    *args,
                    "--snapshots",
                    str(paths),
                    "--config",
                    str(settings),
                    "--camera",
                    str(metadata),
                    "--once",
                ]
            )
            self.assertEqual(json.loads(out.getvalue())["capturedAt"], stamp)
        f = fixture.request(VISION + f"?camera=north&at={stamp}")["frame"]
        self.assertEqual((f["width"], f["height"], f["time"]), (240, 120, stamp))
        self.assertEqual([b[0] for b in f["boxes"]], ["person", "helmet"])
        self.assertEqual(fixture.request(VIDEO + "?camera=north")["frame"]["boxes"], [])
        with self.assertRaises(ValueError):
            inference.Detector(weight, ["person", "helmet"], digest="a" * 64)


if __name__ == "__main__":
    unittest.main()
