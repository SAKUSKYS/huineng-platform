"""在临时源码副本中验证许可文件和安卓客户端的组装。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

if __package__:
    from . import restore
else:
    import restore


class RestoreTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "sources"
        self.output = self.root.parent / "restored"
        self.platform = self.output / "汇能智能"
        for name in restore.REPOS:
            self.write(name, f"docs/{name}.md")
        for script in restore.LAUNCHERS:
            self.write("platform", f"workspace/{script}")
        self.write("platform", "deploy/demo.example.json")

    def write(self, name, rel):
        path = self.root / f"huineng-{name}" / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"{name} 的 {rel}", encoding="utf-8")
        return path

    def test_licenses_by_repo_and_readme_links(self):
        expected = {}
        for name in restore.REPOS:
            files = ["LICENSE", "LICENSES/HSL-NC-1.0.md", "LICENSES/HSL-Commercial-1.0.md",
                     "LICENSES/附录/说明.md"]
            if name in ("platform", "docs", "site"):
                files.append("THIRD_PARTY_NOTICES.md")
            for rel in files:
                src = self.write(name, rel)
                expected[self.platform / "许可文件" / f"huineng-{name}" / rel] = src
                if name == "platform":
                    expected[self.platform / rel] = src
                if name == "site":
                    expected[self.output / "huineng-website" / rel] = src
        for rel in ("src/symbols/LICENSE", "public/THIRD_PARTY_NOTICES.md", "src/twin/LICENSES/a.txt"):
            expected[self.platform / rel] = self.write("models", rel)
        self.write("docs", "LICENSES/.env")
        restore.restore(self.root, self.output, allow_plain=True)
        for dest, src in expected.items():
            self.assertEqual(dest.read_bytes(), src.read_bytes(), dest)
        self.assertFalse(any(self.output.rglob(".env")))
        self.assertFalse(any(self.output.rglob("CONTRIBUTING.md")))

    def test_contribution_guides_and_review_drafts_stay_with_each_repo(self):
        files = ("CONTRIBUTING.md", "LICENSE", "LICENSES/HSL-NC-1.0.md",
                 "LICENSES/HSL-NC-1.1.md", "LICENSES/HSL-1.1-ROOT-DRAFT.md",
                 "LICENSES/HSL-Contributor-1.1.md", "LICENSES/HSL-1.1-ADOPTION.md")
        for name in restore.REPOS:
            for rel in files:
                self.write(name, rel)
        nested = self.write("edge", "gateway/CONTRIBUTING.md")
        restore.restore(self.root, self.output, allow_plain=True)
        for name in restore.REPOS:
            roots = [self.platform / "许可文件" / f"huineng-{name}"]
            if name == "platform":
                roots.append(self.platform)
            elif name == "site":
                roots.append(self.output / "huineng-website")
            for root in roots:
                for rel in files:
                    src = self.root / f"huineng-{name}" / rel
                    self.assertEqual((root / rel).read_bytes(), src.read_bytes(), root / rel)
        self.assertEqual((self.platform / "gateway/CONTRIBUTING.md").read_bytes(), nested.read_bytes())

    def test_snapshot_before_licenses(self):
        template = self.root / "huineng-platform/deploy/demo.example.json"
        restore.restore(self.root, self.output, allow_plain=True)
        self.assertFalse((self.platform / "许可文件").exists())
        self.assertEqual((self.platform / "deploy/local.json").read_bytes(), template.read_bytes())

    def test_archive_collision_aborts_before_writing(self):
        self.write("platform", "许可文件/huineng-edge/LICENSE")
        self.write("edge", "LICENSE")
        with self.assertRaisesRegex(ValueError, "路径冲突"):
            restore.restore(self.root, self.output, allow_plain=True)
        self.assertFalse(self.output.exists())

    def test_six_repo_restore_ignores_sibling_app(self):
        for rel in ("mobile/www/index.html", "打开安卓客户端.bat", "连接安卓平板.bat"):
            self.write("platform", rel)
            self.write("app", rel)
        self.write("app", "LICENSE")
        self.write("app", "mobile/www/app-only.js")
        restore.restore(self.root, self.output, allow_plain=True)
        for rel in ("mobile/www/index.html", "打开安卓客户端.bat", "连接安卓平板.bat"):
            self.assertEqual((self.platform / rel).read_text(encoding="utf-8"), f"platform 的 {rel}")
        self.assertFalse((self.platform / "mobile/www/app-only.js").exists())
        self.assertFalse((self.platform / "许可文件/huineng-app").exists())

    def test_app_replaces_whole_mobile_tree_and_launchers(self):
        files = ("mobile/www/index.html", "打开安卓客户端.bat", "连接安卓平板.bat")
        for rel in (*files, "package.json", "LICENSE"):
            self.write("platform", rel)
            self.write("app", rel)
        self.write("platform", "mobile/www/legacy.js")
        self.write("app", "mobile/android/licenses/THIRD_PARTY_NOTICES.md")
        self.write("app", "LICENSES/HSL-NC-1.0.md")
        excluded = ("package-lock.json", "src/model.ts", "mobile/android/.gradle/cache",
                    "mobile/android/local.properties", "mobile/test.apk", "mobile/test.keystore")
        for rel in excluded:
            self.write("app", rel)
        restore.restore(self.root, self.output, allow_plain=True, with_app=True)
        for rel in (*files, "mobile/android/licenses/THIRD_PARTY_NOTICES.md"):
            self.assertEqual((self.platform / rel).read_text(encoding="utf-8"), f"app 的 {rel}")
        for rel in ("package.json", "LICENSE"):
            self.assertEqual((self.platform / rel).read_text(encoding="utf-8"), f"platform 的 {rel}")
        for rel in ("LICENSE", "LICENSES/HSL-NC-1.0.md"):
            path = self.platform / "许可文件/huineng-app" / rel
            self.assertEqual(path.read_text(encoding="utf-8"), f"app 的 {rel}")
        for rel in (*excluded, "mobile/www/legacy.js"):
            self.assertFalse((self.platform / rel).exists(), rel)

    def test_requested_app_cannot_fall_back_to_platform(self):
        self.write("platform", "连接安卓平板.bat")
        with self.assertRaisesRegex(ValueError, "huineng-app"):
            restore.restore(self.root, self.output, allow_plain=True, with_app=True)
        self.assertFalse(self.output.exists())
        self.write("app", "mobile/www/index.html")
        self.write("app", "打开安卓客户端.bat")
        with self.assertRaisesRegex(ValueError, "连接安卓平板"):
            restore.restore(self.root, self.output, allow_plain=True, with_app=True)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
