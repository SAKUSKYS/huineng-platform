"""No print job leaves this test process."""

import base64
import json
import subprocess
import unittest
from unittest.mock import patch

from gateway.operation_printer import PrinterUnavailable, format_record, print_record


def result(code=0, stdout=b""):
    return subprocess.CompletedProcess([], code, stdout)


class OperationPrinterTests(unittest.TestCase):
    def setUp(self):
        self.run = self.enterContext(patch("gateway.operation_printer.subprocess.run"))
        self.enterContext(patch("gateway.operation_printer.sys.platform", "win32"))
        self.enterContext(patch("subprocess.CREATE_NO_WINDOW", 0x08000000, create=True))

    def test_preview_has_all_local_fields_and_cannot_add_lines_or_pages(self):
        record = dict(site="一号站", gatewayId="edge", requestId="a"*32, pointId="out1.s",
                      device="一号出线", operator="王工", reason="检修\r\n\f\x1b\u202e试验",
                      expected="合闸", target="分闸", status="已确认", time="2026-01-01 18:00",
                      detail="已分闸", secret="不要打印")
        rows = format_record(record).splitlines()
        self.assertEqual(rows, [
            "远程操作记录", "操作时间：2026-01-01 18:00", "站点名称：一号站", "网关编号：edge",
            "操作人员：王工", "设备名称：一号出线", "测点编号：out1.s", "操作前状态：合闸",
            "目标状态：分闸", "操作原因：检修     试验", "执行状态：已确认", "回读结果：已分闸",
            "请求编号：" + "a"*32,
        ])
        self.run.assert_not_called()

    def test_wrap_preserves_reason_and_detail_and_bounds_excess(self):
        text = format_record(dict(reason="验"*120, detail="读"*128, operator="名"*500))
        self.assertEqual(text.count("验"), 120)
        self.assertEqual(text.count("读"), 129)  # includes 回读结果
        self.assertIn("名"*8 + "…", text)
        self.assertIn("操作时间：—", text)
        self.assertIn("\n" + "　"*5 + "验"*24 + "\n", text)

    def test_windows_data_only_on_stdin(self):
        self.run.return_value = result(stdout=b"SUBMITTED\r\n")
        record = dict(site="试验站 $(exit 8)")
        printer = "Office'; exit 8; #"
        print_record(record, printer)
        args, options = self.run.call_args
        self.assertFalse(options.get("shell"))
        self.assertIn("-NonInteractive", args[0])
        script = base64.b64decode(args[0][-1]).decode("utf-16le")
        self.assertNotIn("exit 8", script)
        self.assertIn("PrintToFile = $false", script)
        job = json.loads(options["input"].decode("ascii"))
        self.assertEqual(job["printer"], printer)
        self.assertEqual(job["lines"], format_record(record).splitlines())

    def test_reject_known_virtual_queues_and_control_characters_before_launch(self):
        for name in ("Microsoft Print to PDF", "XPS Writer", "OneNote", "Fax", "x\nz", "FILE:"):
            with self.subTest(name=name), self.assertRaises(PrinterUnavailable):
                print_record({}, name)
        self.run.assert_not_called()

    def test_windows_only_explicit_preflight_failure_is_retryable(self):
        self.run.side_effect = [result(2, b"UNAVAILABLE\r\n"), FileNotFoundError(),
                                result(2), result(), subprocess.TimeoutExpired("powershell", 30)]
        for _ in range(2):
            with self.assertRaises(PrinterUnavailable):
                print_record({})
        for _ in range(3):
            with self.assertRaises(RuntimeError) as error:
                print_record({})
            self.assertNotIsInstance(error.exception, PrinterUnavailable)
        self.assertEqual(self.run.call_count, 5)

    @patch("gateway.operation_printer.sys.platform", "linux")
    def test_cups_pins_checked_default_and_uses_utf8_plain_text(self):
        self.run.side_effect = [result(stdout=b"system default destination: office\n"
                                              b"device for office: ipp://office/printer\n"), result()]
        record = dict(site="现场站点")
        print_record(record)
        args, options = self.run.call_args
        self.assertEqual(args[0][:3], ["lp", "-d", "office"])
        self.assertIn("document-format=text/plain", args[0])
        self.assertEqual(options["input"].decode(), format_record(record))

    @patch("gateway.operation_printer.sys.platform", "linux")
    def test_cups_missing_virtual_or_unreachable_queue_cannot_submit(self):
        self.run.side_effect = [result(stdout=b"device for office2: usb://printer\n"),
                                result(stdout=b"device for office: cups-pdf:/\n"),
                                subprocess.TimeoutExpired("lpstat", 10)]
        for _ in range(3):
            with self.assertRaises(PrinterUnavailable):
                print_record({}, "office")
        self.assertEqual([c.args[0][0] for c in self.run.call_args_list], ["lpstat"]*3)

    @patch("gateway.operation_printer.sys.platform", "linux")
    def test_cups_submission_failure_requires_review(self):
        self.run.side_effect = [result(stdout=b"device for office: usb://printer\n"), result(1)]
        with self.assertRaises(RuntimeError) as error:
            print_record({}, "office")
        self.assertNotIsInstance(error.exception, PrinterUnavailable)
        self.assertEqual(self.run.call_count, 2)
