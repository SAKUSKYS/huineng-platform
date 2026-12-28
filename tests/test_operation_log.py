"""Disposable gateway, station and print queue. No OS print jobs or customer data."""

from dataclasses import replace
import os
from pathlib import Path
from secrets import token_hex
import sqlite3
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

from gateway import field
from gateway.client import GatewayUnavailable
from gateway.operation_log import OperationLog, PrinterUnavailable, initialize, load_print_config, main
from gateway.operation_printer import format_record
from gateway.protocol import decode, encode, now_ms
from gateway.server import GatewayServer
from server import Handler, HuinengServer
from service_health import local_response
from tests.test_field_gateway import running


def receipt(seq):
    return dict(seq=seq, requestId=f"{seq:032x}", site="园区", gatewayId="gw-1", pointId="out1.s", device="动力回路",
                operator="值班员", reason="确认回读", expected="合闸", target="分闸", status="回读已确认",
                time="2026-12-28 10:19:00+08:00", detail="网关模型 · 新上报已确认目标位置。")


def page(request, rows, **changes):
    out = {k: request[k] for k in ("nonce", "sentAt", "gatewayId", "customerId")}
    return out | dict(records=rows, next=rows[-1]["seq"] if rows else request["after"] or 0) | changes


def wait_for(check):
    until = time.monotonic() + 6
    while time.monotonic() < until:
        if result := check():
            return result
        time.sleep(.02)
    raise AssertionError("Timed out waiting for local fixture")


class OperationLogTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.path = self.root / "print.local.json"
        initialize(self.path)
        self.cfg = load_print_config(self.path)
        self.job = OperationLog(self.cfg)
        self.printed = self.enterContext(patch("gateway.operation_log.print_record"))
        self.enterContext(patch.object(Handler, "log_request"))

    def fill(self):
        with patch.object(self.cfg.receiver, "post",
                          side_effect=lambda p, k, r: page(r, [] if r["after"] is None else [receipt(1), receipt(2)])):
            self.assertEqual(self.job.sync(), 0)
            self.assertEqual(self.job.sync(), 2)

    def test_preflight_does_not_create_queue_or_change_cursor(self):
        import io
        args = ["--config", str(self.path)]
        with patch("sys.stdout", new_callable=io.StringIO) as output:
            with patch("gateway.transport.Receiver.post", side_effect=lambda p, k, r: page(r, [], next=81)):
                self.assertEqual(main(args + ["--check"]), 0)
            self.printed.assert_not_called()
            self.assertEqual(main(args + ["--test-page"]), 0)
        self.assertNotIn(self.cfg.key.decode(), output.getvalue())
        self.assertTrue(self.printed.call_args.kwargs["test_page"])
        with self.job._db() as db:
            self.assertIsNone(db.execute("SELECT cursor FROM source").fetchone()[0])

    def test_validates_entire_page_before_advancing(self):
        for bad in (lambda r: page(r, [receipt(1)]), lambda r: page(r, [], nonce="a"),
                    lambda r: page(r, [], customerId="elsewhere"), lambda r: page(r, [], next=True)):
            with patch.object(self.cfg.receiver, "post", side_effect=lambda p, k, r: bad(r)):
                with self.assertRaises(GatewayUnavailable):
                    self.job.sync()
        with patch.object(self.cfg.receiver, "post", side_effect=lambda p, k, r: page(r, [], next=42)):
            self.job.sync()
        for rows in ([receipt(43), receipt(43)], [receipt(43), receipt(44) | dict(device="\n")],
                     [receipt(43) | dict(gatewayId="other")], [receipt(42)],
                     [receipt(43), receipt(44) | dict(requestId=receipt(43)["requestId"])]):
            with patch.object(self.cfg.receiver, "post", side_effect=lambda p, k, r: page(r, rows)):
                with self.assertRaises((GatewayUnavailable, sqlite3.IntegrityError)):
                    self.job.sync()
        with self.job._db() as db:
            self.assertEqual(db.execute("SELECT cursor FROM source").fetchone()[0], 42)
        self.assertFalse(self.job.submit_one())
        self.printed.assert_not_called()

    def test_retry_or_manual_review_across_restarts(self):
        self.fill()
        self.printed.side_effect = [PrinterUnavailable(), RuntimeError(), None, None]
        self.assertFalse(self.job.submit_one())
        self.assertFalse(self.job.submit_one())
        self.assertEqual(self.printed.call_count, 1)
        with patch("gateway.operation_log.now_ms", return_value=now_ms() + 6000):
            self.assertTrue(self.job.submit_one())
        self.assertTrue(self.job.submit_one())
        queue = OperationLog(self.cfg)
        self.assertEqual(queue.status()["review"], 1)
        self.assertFalse(queue.submit_one())
        with self.assertRaises(ValueError):
            queue.resolve(2, True)
        queue.resolve(1, True)
        self.assertTrue(queue.submit_one())
        self.assertFalse(queue.submit_one())
        self.assertEqual(self.printed.call_count, 4)
        self.assertEqual(queue.status()["review"], 0)
        self.assertTrue(queue.status()["lastSubmittedAt"])
        with queue._db() as db:
            self.assertTrue(all("operator" not in decode(raw) for raw, in db.execute("SELECT body FROM job")))

    def test_crash_in_submit_and_concurrent_owners(self):
        self.fill()
        with self.job._db() as db:
            db.execute("UPDATE job SET state='submitting'")
        with patch.object(self.cfg.receiver, "post", side_effect=GatewayUnavailable("离线")):
            self.job.start()
            try:
                with self.assertRaises(ValueError):
                    OperationLog(self.cfg).start()
                self.assertEqual(self.job.status()["review"], 2)
                self.job.resolve(1, False)
                self.assertEqual(self.job.status()["review"], 1)
            finally:
                self.job.close()
        self.printed.assert_not_called()
        with self.assertRaises(ValueError):
            OperationLog(replace(self.cfg, gateway="other"))

    def test_field_status_and_key_separation(self):
        config = self.root / "field.json"
        field.initialize(config)
        raw = decode(config.read_bytes())
        self.assertIsNone(field.load_config(config).printing)
        raw["operationPrinting"] = self.path.name
        config.write_bytes(encode(raw))
        profile = replace(field.load_config(config), port=0)
        self.assertNotIn(self.cfg.key.decode(), repr(profile))
        with patch("gateway.transport.Receiver.post", side_effect=GatewayUnavailable("未连接")):
            with running(profile.server()) as edge:
                with local_response(edge.server_port, "GET", "/api/delivery", 2) as response:
                    info = decode(response.read())["printing"]
                self.assertFalse(info["connected"])
                self.assertEqual(info["recent"], [])
                self.assertEqual(info["printer"], "系统默认打印机")
        for bad in (dict(secret=self.cfg.key.decode()), dict(customerId="other"),
                    dict(ingestToken=self.cfg.key.decode()), dict(receiverUrl="https://other.invalid")):
            config.write_bytes(encode(raw | bad))
            with self.assertRaises(ValueError):
                field.load_config(config)
        self.printed.assert_not_called()

    def test_local_stack_automatically_submits_new_jobs_and_hides_sensitive_fields(self):
        key = token_hex(32)
        env = dict(HUINENG_OPERATION_PRINT_SCOPE="station-1/gw-1", HUINENG_OPERATION_PRINT_CONFIG=str(self.root / "stack.local.json"))
        (self.root / "stack.local.json").write_bytes(encode(decode(self.path.read_bytes()) | dict(receiverUrl="http://127.0.0.1:1")))
        def respond(path, secret, request):
            if request["after"] is None:
                return page(request, [], next=5)
            if request["after"] == 5:
                return page(request, [receipt(6), receipt(7)])
            return page(request, [])
        with patch.dict(os.environ, env), patch("gateway.transport.Receiver.post", side_effect=respond):
            with running(GatewayServer(0, instance_id="gw-1", customer_id="station-1", secret=key,
                                       customer_port=1, point_table_path=self.root / "switch.sqlite3",
                                       outbox_path=self.root / "frames.sqlite3")) as edge:
                self.assertIsNotNone(edge.operation_log)
                wait_for(lambda: self.printed.call_count == 2 and not edge.operation_log.status()["pending"])
                with local_response(edge.server_port, "GET", "/api/delivery", 2) as response:
                    status = decode(response.read())["printing"]
                self.assertEqual([item["seq"] for item in status["recent"]], [7, 6])
                self.assertEqual([call.args[0]["seq"] for call in self.printed.call_args_list], [6, 7])
                self.assertNotIn("operator", status["recent"][0])
                self.assertNotIn("reason", status["recent"][0])
                self.assertEqual(status["recent"][0]["state"], "submitted")

    def test_station_to_printer_after_offline_gap(self):
        env = dict(HUINENG_OPERATION_PRINT_SCOPE="station-1/gw-1", HUINENG_OPERATION_PRINT_KEY=self.cfg.key.decode())
        key = token_hex(32)
        gateway = dict(id="gw-1", port=1, secret=key, push=True, mode="simulation", intervalMs=150)
        with patch.dict(os.environ, env):
            site = self.enterContext(running(HuinengServer(
                0, self.root / "station.db", instance_id="station-1", gateway=gateway)))
        with patch.dict(os.environ, HUINENG_OPERATION_PRINT_CONFIG=""):
            edge = self.enterContext(running(GatewayServer(
                0, instance_id="gw-1", customer_id="station-1", secret=key, interval_ms=150,
                customer_port=site.server_port, point_table_path=self.root / "switch.sqlite3")))
        site.receiver.gateway.port = edge.server_port
        origin = f"http://127.0.0.1:{site.server_port}"
        self.path.write_bytes(encode(decode(self.path.read_bytes()) | dict(receiverUrl=origin, printer="A4")))
        config = load_print_config(self.path)
        queue = OperationLog(replace(config, path=self.root / "isolated.db"))
        controls = site.station_control

        def remote_operation(expected):
            def ready():
                frame = site.monitoring.latest_frame()
                if frame and frame["samples"]["out1.s"][1] == expected and now_ms() > frame["sentAt"]:
                    return frame["sentAt"]
            body = dict(requestId=token_hex(16), pointId="out1.s", expected=expected,
                        target=1 - expected, reason="核对回路", sampleTime=wait_for(ready))
            controls.submit(body, None, can_control=True)

            def verified():
                controls.process()
                records = controls.snapshot(None, can_control=True)["records"]
                return any(r["requestId"] == body["requestId"] and r["status"] == "verified" for r in records)
            wait_for(verified)
            return body["requestId"]

        remote_operation(1)
        self.assertEqual(queue.sync(), 0)  # Never print old records when first enabled.
        with patch.object(config.receiver, "post", side_effect=GatewayUnavailable("离线")):
            rid = remote_operation(0)
            with self.assertRaises(GatewayUnavailable):
                queue.sync()
        self.assertEqual(queue.sync(), 1)
        self.assertEqual(queue.sync(), 0)
        self.assertTrue(queue.submit_one())
        self.assertFalse(queue.submit_one())
        self.printed.assert_called_once()
        record, printer = self.printed.call_args.args
        self.assertEqual(printer, "A4")
        self.assertEqual(record["requestId"], rid)
        self.assertEqual(record["target"], "合闸")
        text = format_record(record)
        for item in ["远程操作记录", "网关模型", "核对回路", "动力回路", "合闸", rid]:
            self.assertIn(item, text)
        self.assertNotIn(key, text)
        self.assertNotIn(self.cfg.key.decode(), text)


if __name__ == "__main__":
    unittest.main()
