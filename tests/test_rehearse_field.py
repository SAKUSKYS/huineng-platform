"""Inspect a temporary local station. No customer endpoint or real meter is used."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import field_report
from scripts import rehearse_field as rf


class FieldRehearsalTests(unittest.TestCase):
    def test_end_to_end_exercise_and_portable_report(self):
        with redirect_stdout(StringIO()):
            report = rf.rehearse(False)
        self.assertTrue(report["passed"], report.get("failure"))
        self.assertEqual(report["mode"], "quick")
        results = report["results"]
        self.assertGreater(results["points"], 0)
        self.assertGreaterEqual(results["pendingAfterRestart"], results["pendingBeforeRestart"])
        self.assertGreaterEqual(results["replayedFrames"], results["pendingAfterRestart"])
        self.assertEqual(results["reviewedFrames"], results["replayedFrames"])
        self.assertEqual((results["pending"], results["expired"], results["skipped"], results["expiredSamples"]),
                         (0, 0, 0, 0))
        self.assertEqual(results["offlineBatches"] * results["points"], results["written"])
        self.assertEqual(results["historyChecks"], len(rf.CHECK_POINTS))
        self.assertNotIn("closedMinute", results)
        self.assertEqual(report["steps"][-1]["name"], "项目端重启")
        with TemporaryDirectory() as directory:
            out = Path(directory) / "输出"
            page = field_report.save_report(report, out)
            self.assertNotEqual(page, field_report.save_report(report, out))
            self.assertEqual(len(list(out.glob("*"))), 4)
            raw = page.with_suffix(".json").read_text(encoding="utf-8")
            self.assertEqual(json.loads(raw), dict(report, reference=page.stem))
            text = page.read_text(encoding="utf-8")
            self.assertIn(page.stem, text)
            self.assertIn("本次未检查完整离线分钟", text)
            for item in ("secret", "token", "customerId", "receiverUrl", "field.local.json",
                         "http://", "https://", "127.0.0.1", "<script", directory, *rf.CHECK_POINTS):
                self.assertNotIn(item, raw + text)
            with patch.object(rf, "rehearse", return_value=report), patch.object(rf, "ROOT", Path(directory)):
                with patch("webbrowser.open", return_value=True) as launch, redirect_stdout(StringIO()):
                    self.assertEqual(rf.main(["--quick", "--report"]), 0)
                    launch.assert_not_called()
                    self.assertEqual(rf.main(["--quick", "--open"]), 0)
                    self.assertTrue(launch.call_args.args[0].startswith("file:"))

    def test_failure_has_no_fabricated_metrics_or_local_identifiers(self):
        with patch.object(rf, "exercise", side_effect=OSError("private-path")):
            report = rf.rehearse(True)
        self.assertFalse(report["passed"])
        self.assertNotIn("private-path", json.dumps(report))
        report["failure"] = "接口异常 <img src=x>"
        html = field_report.render(report, "test")
        self.assertNotIn("<img", html)
        self.assertIn("接口异常 &lt;img", html)
        self.assertIn("未通过", html)
        self.assertEqual(html.count("<dd>—</dd>"), 4)
        with patch.object(rf, "rehearse", return_value=report), redirect_stderr(StringIO()), redirect_stdout(StringIO()):
            self.assertEqual(rf.main([]), 1)
            with patch.object(rf, "save_report", side_effect=OSError("disk full")):
                self.assertEqual(rf.main(["--report"]), 2)

    def test_replay_receipts_must_cover_frames_and_points(self):
        review = dict(unreviewedFrames=0, reviewedFrames=5, skipped=0, written=40, duplicate=10, expired=0, total=50)
        q = dict(healthy=True, pending=0, expired=0, replayed=5, pointReview=review)
        rf.check_receipts(q, dict(pendingAfterRestart=4, offlineSamples=40))
        for changed in (dict(q, expired=1), dict(q, healthy=False), dict(q, pending=1), dict(q, replayed=2),
                        *(dict(q, pointReview=dict(review, **patches)) for patches in [
                            dict(skipped=1), dict(expired=1), dict(reviewedFrames=4), dict(unreviewedFrames=1),
                            dict(total=51), dict(written=39, duplicate=11)])):
            with self.subTest(change=changed), self.assertRaises(rf.CheckFailed):
                rf.check_receipts(changed, dict(pendingAfterRestart=4, offlineSamples=40))

    def test_closed_minute_requires_every_identifier_and_a_continuous_input(self):
        minute = 16 * 3600_000  # Midnight at UTC+8.
        rows = [(t, {"a": 1, "b": 0}) for t in range(minute - 2000, minute + 61000, 2000)]
        offline = {t for t, _ in rows if minute <= t < minute + rf.MINUTE}
        points = [dict(point=p, count=30, backfillCount=30, minutes="2") for p in ("a", "b")]
        ch = dict(source="ingest", gatewayId="check-edge", observedFrom=minute, points=points)
        response = dict(start=minute, end=minute + rf.MINUTE, channels=[ch])
        with patch.object(rf, "request", return_value=response) as get:
            rf.check_minute(0, rows, offline, minute)
            get.assert_called_with(0, "/api/history-quality?date=1970-01-02")
            for change in (dict(point="a"), dict(count=31), dict(backfillCount=29), dict(minutes="1"), dict(minutes="")):
                ch["points"] = [points[0], dict(points[1], **change)]
                with self.subTest(change=change), self.assertRaises(rf.CheckFailed):
                    rf.check_minute(0, rows, offline, minute)
            ch["points"] = points
            with self.assertRaisesRegex(rf.CheckFailed, "不连续"):
                rf.check_minute(0, rows[5:], offline, minute)
            with self.assertRaisesRegex(rf.CheckFailed, "不连续"):
                rf.check_minute(0, rows, set(), minute)

    def test_local_interruption_preserves_other_points_last_valid_and_zero(self):
        old = (1000, {"in1.i":21, "in1.p":3, "out3.p":9, "out4.p":0})
        held = {"in1.i", "out3.p"}
        new = (35000, {"in1.p":2, "out4.p":0})
        items = {key: dict(id=key, value=None, quality="stale", staleReason="sampleExpired",
                          lastValid=dict(time=old[0], value=old[1][key])) for key in held}
        items.update({key:dict(id=key, time=new[0], value=value, quality="good", staleReason=None)
                      for key, value in new[1].items()})
        delivery = dict(connected=True, mode="ingest", gatewayId="check-edge")
        data = dict(points=list(items.values()), delivery=delivery)
        rf.check_interruption(data, old, new, held)
        for key, change in [
            ("out3.p", dict(value=0)), ("in1.i", dict(lastValid=None)),
            ("in1.i", dict(staleReason="gatewayTimeout")), ("out3.p", dict(quality="good")),
            ("in1.p", dict(time=old[0])), ("out4.p", dict(value=None)), ("out4.p", dict(quality="stale"))
        ]:
            with self.subTest(point=key, change=change), patch.dict(items[key], change), self.assertRaises(rf.CheckFailed):
                rf.check_interruption(data, old, new, held)
        with patch.dict(delivery, connected=False), self.assertRaises(rf.CheckFailed):
            rf.check_interruption(data, old, new, held)
        with self.assertRaises(rf.CheckFailed):
            rf.check_interruption(dict(data, points=data["points"][:-1]), old, new, held)

    def test_intervals_match_only_interrupted_points_down_to_the_millisecond(self):
        minute = 16 * 3_600_000  # Midnight at UTC+8.
        base = (minute + 1456, {"p": 5, "q": 0})
        restored = (base[0] + rf.FRESH_MS + 450, {"p": 2, "q": 0})
        pair = [base[0], restored[0]]
        row = dict(count=1, longest=pair, latest=[pair])
        info = dict(byPoint={"p": row}, thresholdMs=rf.FRESH_MS, incomplete=[])
        points = [dict(point="p", minutes="1"), dict(point="q", minutes="2")]
        ch = dict(source="ingest", gatewayId="check-edge", observedFrom=minute, points=points, intervals=info)
        data = dict(end=minute + rf.MINUTE, channels=[ch])
        with patch.object(rf, "request", return_value=data) as request:
            def check():
                rf.check_intervals(1, base, restored, {"p"})

            check()
            request.assert_called_once_with(1, "/api/history-quality?date=1970-01-02")
            off = [pair[0], pair[1] + 1]
            for target, change in (
                (row, dict(count=2)), (row, dict(longest=off)), (row, dict(latest=[off])),
                (info, dict(byPoint={})), (info, dict(byPoint={"p": row, "q": row})),
                (info, dict(incomplete=["q"])), (info, dict(thresholdMs=rf.FRESH_MS + 1)),
                (ch, dict(intervals=None)), (ch, dict(points=points[:1])), (ch, dict(gatewayId="other")),
                (points[0], dict(minutes="0")), (data, dict(end=minute)),
            ):
                with self.subTest(change=change), patch.dict(target, change), self.assertRaises(rf.CheckFailed):
                    check()
            with self.assertRaises(rf.CheckFailed):
                rf.check_intervals(1, (minute - 1, base[1]), restored, {"p"})

    def test_summary_keeps_zero_values_and_first_extremum(self):
        values = [(5, 1), (6, 0), (7, 1), (8, 0)]
        stats = dict(firstAt=5, lastAt=8, avg=.5, min=0, max=1, minAt=6, maxAt=5, count=4, backfillCount=3)
        rf.check_summary(stats, values, {6, 7, 8}, "p")
        for change in (dict(minAt=8), dict(avg=0), dict(maxAt=7), dict(backfillCount=4), dict(count=3)):
            with self.subTest(change=change), self.assertRaises(rf.CheckFailed):
                rf.check_summary(dict(stats, **change), values, {6, 7, 8}, "p")
        with self.assertRaises(rf.CheckFailed):
            rf.check_summary(dict(stats, count=0, backfillCount=0), [], set(), "p")


if __name__ == "__main__":
    unittest.main()
