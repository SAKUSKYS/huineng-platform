"""Loopback field receiver and real CPU inference on two original patrol frames.

Only the optional field-vision browser test starts this fixture. It does not
touch an installed station, devices, external services, or production images.
"""
import json
import os
import sys
from pathlib import Path

from gateway.patrol_detect import MODEL_DIGEST
from gateway.watch_inference import Detector, Target, process, runtime
from tests.test_station_watch import SENSOR, WatchTests, now_ms


def source_frames():
    cv, _ = runtime()
    video = cv.VideoCapture("public/patrol/aisle.mp4")
    try:
        frames = {}
        for index in (0, 72):
            video.set(cv.CAP_PROP_POS_FRAMES, index)
            ok, image = video.read()
            if not ok:
                raise RuntimeError("Cannot decode the built-in patrol clip")
            frames[index] = image
        return frames
    finally:
        video.release()


def respond(**data):
    print(json.dumps(data), flush=True)


def run():
    dist = Path(os.environ.get("HUINENG_TEST_DIST", "projects/enterprise-demo/build")).resolve()
    if not (dist / "index.html").is_file():
        raise RuntimeError("Build the enterprise site before running this test")
    detector = Detector(
        Path(os.environ["HUINENG_YOLOX_MODEL"]),
        ["person"] + [f"unused-{n}" for n in range(1, 80)],
        layout="yolox", include=["person"], digest=MODEL_DIGEST,
    )
    images = source_frames()
    station = WatchTests()
    try:
        station.setUp()
        receiver = station.start("ingest")
        station.site.dist = dist
        respond(origin=f"http://127.0.0.1:{station.site.server_port}")
        camera = Target("north", "高压柜列", "高压配电室", ["hv-in"])
        heat = dict(SENSOR, zone=camera.zone)
        smoke = dict(heat, id="zone-1.smoke", name="感烟探测器", camera="south",
                     kind="smoke", unit="", labels=["正常", "动作"], value=0)
        for line in sys.stdin:
            action = line.strip()
            if action not in ("arrival", "clear", "recover"):
                raise ValueError(action)
            stamp = now_ms()
            if action == "arrival":
                receiver.fire([heat, smoke], captured_at=stamp - 950)
                receiver.fire([dict(heat, state="alarm", value=83), dict(smoke, state="alarm", value=1)],
                              captured_at=stamp - 90)
            else:
                receiver.fire([heat, smoke], captured_at=stamp)
            image = images[0 if action == "clear" else 72]
            count, reply = process(detector, image, camera, stamp, receiver)
            if reply["capturedAt"] != stamp:
                raise RuntimeError("Unexpected receipt timestamp")
            respond(time=stamp, count=count)
    finally:
        station.doCleanups()


if __name__ == "__main__":
    run()
