"""The service desk exposes one curated local document only."""
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from provider.server import ProviderServer, HOST


class ArchiveAccessTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.document = root / "manual.html"
        self.document.write_text("local archive", encoding="utf-8")
        (root / "other.html").write_text("private", encoding="utf-8")
        self.enterContext(patch("provider.server.ARCHIVE", self.document))
        self.server = self.enterContext(ProviderServer(0, 18733))
        thread = Thread(target=self.server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, path="/archives.html", method="GET", **headers):
        with closing(HTTPConnection(HOST, self.server.server_port, timeout=3)) as conn:
            conn.request(method, path, headers=headers)
            with conn.getresponse() as response:
                return response.status, response.read()

    def test_local_and_read_only(self):
        self.assertIn(b'data-archives="enabled"', self.request("/")[1])
        self.assertEqual((200, b"local archive"), self.request())
        self.assertEqual((200, b""), self.request(method="HEAD"))
        self.assertEqual(405, self.request(method="POST")[0])
        for headers in ({"Sec-Fetch-Site":"cross-site"}, {"Origin":"null"}, {"Host":"other.local"},
                        {"X-Forwarded-For":"127.0.0.1"}):
            self.assertEqual(403, self.request(**headers)[0])
        for path in ("/archives.html/other.html", "/other.html", "/archives.html/%2e%2e/other.html"):
            self.assertEqual(404, self.request(path)[0])

    def test_missing_file_and_live_refresh(self):
        self.document.write_text("revision two", encoding="utf-8")
        self.assertEqual((200, b"revision two"), self.request())
        with patch("provider.server.ARCHIVE", self.document.with_name("uninstalled.html")):
            self.assertNotIn(b'data-archives="enabled"', self.request("/")[1])
            self.assertEqual(404, self.request()[0])
