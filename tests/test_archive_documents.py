"""Offline archive rendering, citation boundaries and document navigation."""
import json
import re
import unittest
from unittest.mock import patch
from urllib.parse import quote

from scripts import archive_documents as archive, build_archives


RESEARCH = ("thingscloud", "tcaccess", "tcdata", "tcdelivery")
SOURCE = "docs/ThingsCloud调研-项目与决策.md"
OFFICIAL = "https://www.thingscloud.xyz"


class ArchiveDocumentsTests(unittest.TestCase):
    def test_build_without_writing_production_archives(self):
        outputs = {}
        with patch.object(build_archives, "save", side_effect=outputs.__setitem__):
            count = build_archives.build()
        page = outputs[build_archives.DESTINATION]
        bundle = outputs[build_archives.SOURCE / "documents.js"]
        self.assertIn(bundle, page)
        self.assertIn('http-equiv="x-dns-prefetch-control" content="off"', page)
        self.assertNotIn("<script src=", page)
        self.assertNotIn("<", bundle)
        docs = json.loads(bundle.removeprefix("window.HNDocuments = "))
        self.assertEqual(count, len(docs))
        self.assertEqual([d["id"] for d in docs if d["group"] == "平台调研"], list(RESEARCH))
        by_id = {d["id"]: d for d in docs}
        entries = archive.search_entries(docs)
        anchors = {row["id"] for row in entries}
        self.assertEqual(len(anchors), len(entries))
        self.assertIn("doc-gateway-2", anchors)
        self.assertIn("doc-pvgateways", anchors)
        self.assertIn("doc-handover", anchors)
        self.assertIn("doc-backup", anchors)
        self.assertIn('href="#doc-backup"', by_id["handover"]["html"])
        self.assertIn('href="#doc-backup"', by_id["storage"]["html"])
        for text in ("backup_project.py create", "backup_project.py verify", "backup_project.py restore",
                     "--verify-only", "外部采集端", "旧登录会话"):
            self.assertIn(text, by_id["backup"]["html"])
        self.assertIn('href="#doc-pvgateways"', by_id["gateway"]["html"])
        self.assertIn("pv-west", by_id["pvgateways"]["html"])
        self.assertIn("pv-east", by_id["pvgateways"]["html"])
        self.assertIn("doc-progress20261221", anchors)
        self.assertIn("doc-changelog", anchors)
        self.assertIn("doc-roadmap", anchors)
        self.assertIn('href="#doc-changelog"', by_id["progress20261221"]["html"])
        for doc in docs:
            key, body = doc["id"], doc["html"]
            for destination in re.findall(r'href="#([^"]+)"', body):
                self.assertIn(destination, anchors, key)
            urls = re.findall(r'href="(https?://[^"]+)"', body)
            if key not in RESEARCH:
                self.assertFalse(urls, key)
                continue
            self.assertTrue(urls, key)
            self.assertEqual(len(urls), body.count('target="_blank" rel="noopener noreferrer"'))
            self.assertTrue(all(archive._OFFICIAL.fullmatch(url) for url in urls))
            self.assertTrue(any(e["doc"] == key and "ThingsCloud" in e["text"] for e in entries))
            self.assertNotRegex(body, r"<(?:img|iframe|script|link|object)\b")
        for key in RESEARCH[1:]:
            self.assertIn(f'href="#doc-{key}"', by_id["thingscloud"]["html"])
            self.assertIn('href="#doc-thingscloud"', by_id[key]["html"])

    def test_log_bookmarks_survive_new_entries_and_commits_remain_offline(self):
        original = "## 2026-12-27\n### 站点升级\n[升级 `123abcd`](https://example.invalid/commit/123abcd)"
        prefix = "## 2026-12-28\n### 站点升级\n### 站点升级\n"
        args = ("changelog", "开发日志", "docs/开发日志.md")
        body, old = archive._render(*args, original)
        _, latest = archive._render(*args, prefix + original)
        self.assertIn("升级 <code>123abcd</code>", body)
        self.assertNotIn("example.invalid", body)
        self.assertEqual(old[1]["id"], "doc-changelog-2026-12-27")
        self.assertEqual(latest[-2:], old[-2:])
        self.assertEqual(len({s["id"] for s in latest}), len(latest))

    def test_public_citations_are_explicit_and_report_only(self):
        for path in ("/docs/guide/api/http-api-reference.html", "/docs/tutorials/a/b.html#用法",
                     "/blog/feature-meter-series-chart-total/", "/pricing/", "/"):
            link = f"[甲 & 乙]({OFFICIAL}{path})"
            body = archive._inline(link, SOURCE)
            self.assertIn(f'href="{OFFICIAL}{path}" target="_blank" rel="noopener noreferrer"', body)
            self.assertIn("甲 &amp; 乙", body)
            self.assertEqual(archive._inline(link, "docs/汇能项目架构与部署.md"), "甲 &amp; 乙")
            self.assertEqual(archive._inline("!" + link, SOURCE), "甲 &amp; 乙")

    def test_targets_outside_allowlist_stay_text(self):
        for url in ("http://www.thingscloud.xyz/docs/", "https://console.thingscloud.xyz/",
                    OFFICIAL + ".example.org/docs/", OFFICIAL + "@other.example/docs/",
                    OFFICIAL + ":8080/docs/", OFFICIAL + "/docs/../login",
                    OFFICIAL + "/docs/%2e%2e/login", OFFICIAL + "/docs/?next=elsewhere",
                    OFFICIAL + '/docs/" onclick="bad', "javascript:alert", "//other.example/path",
                    "file:///private/example", "../deploy/local.json", "../../secret.py"):
            with self.subTest(url=url):
                self.assertEqual(archive._inline(f"[说明]({url})", SOURCE), "说明")
        self.assertNotIn("sensitive", archive._inline("password=sensitive", SOURCE))

    def test_relative_documents_and_source_evidence(self):
        target = quote("ThingsCloud调研-接入与模型.md")
        self.assertEqual(archive._inline(f"[接入]({target}#说明)", SOURCE), '<a href="#doc-tcaccess">接入</a>')
        self.assertEqual(archive._inline("[接口](../server.py)", SOURCE), "接口（<code>server.py</code>）")
        self.assertEqual(archive._inline("[server.py](../server.py)", SOURCE), "server.py")
        self.assertEqual(archive._inline("[档案](客户平台配置与版本管理.md)", SOURCE),
                         '<a href="#doc-versions">档案</a>')
