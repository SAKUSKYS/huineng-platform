"""在临时六仓副本中验证许可文件的组装。"""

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


if __name__ == "__main__":
    unittest.main()
