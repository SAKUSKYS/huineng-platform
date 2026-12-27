"""History read routing with local data, per-station credentials and no external service."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

import history_reader as reader
import history_statistics as stats
from scripts import history_mirror as mirror, history_read_service as service

OWNER = dict(tenantId="t", instanceId="room", projectId="power", bindingDigest="test",
             schemaVersion="1", channels=[dict(id="main", mode="ingest")])
T = 1_800_000_000_000
ROWS = [(T, 2, 1, 5.0, 2.0, 3.0, T, T+1, T, T+1)]


class ReadPolicyTests(unittest.TestCase):
    def setUp(self):
        path = Path(self.enterContext(TemporaryDirectory())).resolve() / "site.db"
        self.db = db = self.enterContext(closing(sqlite3.connect(path)))
        stats.ensure_schema(db)
        db.execute("CREATE TABLE received_stream(id INTEGER PRIMARY KEY,gateway TEXT,mode TEXT)")
        with db:
            db.execute("INSERT INTO received_stream VALUES(1,'main','ingest')")
        mirror.install(db, OWNER, "lab")
        with db:
            db.execute("UPDATE hn_mirror_state SET seeded=1,verified=heartbeat,phase='ok'")
        self.reader = reader.Reader(path, "room")
        self.path = path

    def start(self, mode="prefer"):
        server = self.enterContext(service.registered(self.path, OWNER, mode, preflight=lambda *_: None))
        thread = Thread(target=server.serve_forever, args=(.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        return self.reader.route()

    def request(self, route):
        return self.reader.snapshot(self.db, route, 1, "main", "ingest", "in1.p", T, T+60000, 60000)

    def test_no_network_for_missing_malformed_or_wrong_instance(self):
        with patch.object(reader, "fetch", side_effect=AssertionError()) as external:
            self.assertEqual(self.reader.route(), {"mode": "local"})
            for content in ("{}", "{", "x"*3000, json.dumps(dict(instance="another"))):
                self.reader.path.write_text(content)
                route = self.reader.route()
                rows, info = self.reader.select(route, self.request(route), ROWS)
                self.assertIs(rows, ROWS)
                self.assertEqual(info["reason"], "configuration")
            external.assert_not_called()

    def test_only_dirty_slots_of_selected_stream_and_window_block_reads(self):
        route = self.start()
        db = self.db
        with db:
            db.executemany("INSERT INTO hn_mirror_queue VALUES(?,?,?,NULL)",
                           [(1, 60000, T-60000), (1, 60000, T+60000), (2, 60000, T), (1, 3600000, T)])
        self.assertIsInstance(self.request(route), dict)
        with db:
            db.execute("INSERT INTO hn_mirror_queue VALUES(1,60000,?,NULL)", (T,))
        self.assertEqual(self.request(route), "lag")
        for change, expected in (("flight='test'", "lag"), ("verified=NULL", "unverified"),
                                 ("seeded=0", "unverified"), ("phase='review'", "unavailable"),
                                 ("heartbeat=heartbeat-31000", "unavailable"), ("epoch='another'", "identity")):
            self.db.execute("DELETE FROM hn_mirror_queue")
            self.db.execute("UPDATE hn_mirror_state SET " + change)
            self.assertEqual(self.request(route), expected)
            self.db.rollback()

    def test_local_peer_checks_request_and_reply_and_does_not_forward_errors(self):
        route = self.start()
        q = self.request(route)
        with patch.object(service, "read_rows", return_value=dict(rows=ROWS)) as query:
            with closing(HTTPConnection("127.0.0.1", route["port"], timeout=1)) as c:
                c.request("POST", reader.RESOURCE, reader.encode(q))
                self.assertEqual(c.getresponse().status, 403)
            query.assert_not_called()
            rows, info = self.reader.select(route, q, ROWS)
            self.assertIsNot(rows, ROWS)
            self.assertEqual(info, dict(mode="prefer", state="matched", servedBy="mysql"))
            self.assertEqual(self.reader.diagnostic()[:3], ("优先副本", "MySQL", "一致"))
            query.side_effect = ValueError("sensitive driver text")
            rows, info = self.reader.select(route, q, ROWS)
            self.assertIs(rows, ROWS)
            self.assertEqual(info["reason"], "unavailable")
            self.assertNotIn("sensitive", str(self.reader.diagnostic()))
            self.assertNotIn(route["key"], str(info))
        with patch.object(reader.hmac, "compare_digest", side_effect=[True, False]):
            with patch.object(service, "read_rows", return_value=dict(rows=ROWS)):
                self.assertEqual(self.reader.select(route, q, ROWS)[1]["reason"], "unavailable")

    def test_unverified_or_missing_rows_never_override_the_local_snapshot(self):
        route = self.start("compare")
        q = self.request(route)
        for data, expected in ((dict(rows=[]), "mismatch"), (dict(rows=[*ROWS, *ROWS]), "mismatch"),
                               (dict(rows=[[T, 2, 0, *ROWS[0][3:]]]), "mismatch"), (dict(reason="busy"), "busy"),
                               (dict(rows=[list(ROWS[0])]), None)):
            with patch.object(reader, "fetch", return_value=data):
                rows, info = self.reader.select(route, q, ROWS)
                self.assertEqual(info.get("reason"), expected)
                self.assertEqual(info["servedBy"], "sqlite")
                self.assertIs(rows, ROWS)
        with patch.object(reader, "fetch", side_effect=TimeoutError):
            self.assertEqual(self.reader.select(route, q, ROWS)[1]["reason"], "timeout")
        with self.reader._limit, self.reader._limit, self.reader._limit:
            self.assertEqual(self.reader.select(route, q, ROWS)[1]["reason"], "busy")

    def test_read_account_cannot_default_to_mirror_writer(self):
        with patch.dict("os.environ", {"HN_MIRROR_USER": "writer", "HN_MIRROR_PASSWORD": "example"}, clear=True):
            with self.assertRaises(mirror.Review):
                service.open_reader()
            with patch.dict("os.environ", {"HN_MIRROR_READ_USER": "writer"}):
                with self.assertRaises(mirror.Review):
                    service.open_reader()
