"""Loopback fixture for the camera and fire browser suite. Exit when the parent closes stdin."""
import os
from pathlib import Path
import sys

from tests.test_station_watch import WatchTests, JPEG, SENSOR, now_ms, VISION, FIRE, eventually


def run():
    check = WatchTests()
    try:
        check.setUp()
        check.start()
        dist = Path(os.environ.get("HUINENG_TEST_DIST", "projects/enterprise-demo/build")).resolve()
        if not (dist / "index.html").is_file():
            raise RuntimeError("Build the enterprise project before running the browser test")
        check.site.dist = dist
        print(f"http://127.0.0.1:{check.site.server_port}", flush=True)
        for instruction in sys.stdin:
            action = instruction.strip()
            if action in ("pause", "resume"):
                check.site.receiver.gateway.edge_link(action)
                eventually(lambda: check.request(FIRE)["channels"][0]["connected"] == (action == "resume"))
                print(action, flush=True)
            elif action == "field":
                # Keep the temporary Web login in its own station. A second isolated
                # ingest receiver supplies signed camera + sensor responses to the suite.
                field = WatchTests()
                field.setUp()
                check.addCleanup(field.doCleanups)
                sender = field.start("ingest")
                field.enterContext(field.user())
                print(f"http://127.0.0.1:{field.site.server_port}", flush=True)
            elif action == "frame":
                at = now_ms() - 1000
                sender.fire([dict(SENSOR, state="alarm", value=83)], captured_at=at)
                sender.frame("north", "北门", "值班室", ["in1"], JPEG,
                             [["person", .35, .5, .3, .5, .92], ["helmet", .35, .25, .1, .12, .62]],
                             captured_at=at)
                field.request(VISION + "?camera=north")
                print(at, flush=True)
            elif action == "empty":
                at = now_ms()
                sender.frame("north", "北门", "值班室", ["in1"], JPEG, [], captured_at=at)
                print(at, flush=True)
            else:
                raise ValueError(action)
    finally:
        check.doCleanups()


if __name__ == "__main__":
    run()
