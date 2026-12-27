"""在离线档案中收录选定的说明文档，不扫描用户目录、业务库或运行配置。"""

from __future__ import annotations

import hashlib
import html
import posixpath
import re
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]

# 固定编号也是页面书签。新增条目只需补充清单和相关链接。
CATALOG = (
    ("changelog", "开发日志", "架构与部署", "docs/开发日志.md"),
    ("roadmap", "平台功能交付清单", "架构与部署", "docs/平台功能交付清单.md"),
    ("progress20261221", "开发进度与架构 · 2026-12-21", "架构与部署", "docs/开发进度与架构-20261221.md"),
    ("deploy", "平台连接与站点部署", "站点部署", "docs/汇能项目架构与部署.md"),
    ("local", "多层服务与本机部署", "站点部署", "docs/多层服务与本机部署.md"),
    ("versions", "客户平台配置与版本管理", "站点部署", "docs/客户平台配置与版本管理.md"),
    ("handover", "配电房项目交付演练", "站点部署", "docs/客户定制交付演练.md"),
    ("backup", "客户站业务库备份与恢复", "站点部署", "docs/客户站业务库备份与恢复.md"),
    ("gateway", "采集网关与上报验收", "采集与运维", "docs/采集网关与上报验收.md"),
    ("field", "现场网关配对与联调", "采集与运维", "docs/现场网关配对与联调.md"),
    ("pvgateways", "光伏双网关验收", "采集与运维", "docs/多网关光伏联调.md"),
    ("storage", "采集历史与存储规划", "采集与运维", "docs/项目采集与存储规划.md"),
    ("heartbeat", "远程节点联络", "采集与运维", "docs/远程节点联络.md"),
    ("monitor", "独立服务监测", "采集与运维", "supervision/README.md"),
    ("settings", "平台设置与生效范围", "业务操作", "docs/平台设置与生效范围.md"),
    ("alarms", "告警处置与工单", "业务操作", "docs/告警处置与工单.md"),
    ("inspection", "巡检计划与记录", "业务操作", "docs/巡检计划与记录.md"),
    ("reports", "用能分析与报表", "业务操作", "docs/用能分析与报表.md"),
    ("quality", "电能质量与样例回放", "业务操作", "docs/电能质量与样例回放.md"),
    ("twin", "三维看板与模型库", "设备与模型", "docs/三维看板.md"),
    ("switching", "仿真分合闸与点表发布", "设备与模型", "docs/仿真分合闸与点表发布.md"),
    ("sites", "多站点与产品模型", "设备与模型", "docs/多站点与产品模型.md"),
    ("models", "YQ 系列物模型与说明书索引", "设备与模型", "docs/产品物模型来源.md"),
    ("demo", "综合站演示与验收", "演示与核对", "docs/综合站演示与验收.md"),
    ("review", "快控演示站二次核对", "演示与核对", "docs/快控二次核对.md"),
    ("thingscloud", "ThingsCloud 调研 · 项目与决策", "平台调研", "docs/ThingsCloud调研-项目与决策.md"),
    ("tcaccess", "ThingsCloud 调研 · 接入与模型", "平台调研", "docs/ThingsCloud调研-接入与模型.md"),
    ("tcdata", "ThingsCloud 调研 · 数据与告警", "平台调研", "docs/ThingsCloud调研-数据与告警.md"),
    ("tcdelivery", "ThingsCloud 调研 · 权限与交付", "平台调研", "docs/ThingsCloud调研-权限与交付.md"),
)
RELATED = {
    "changelog": ("roadmap", "versions", "handover", "storage"),
    "roadmap": ("changelog", "handover", "storage", "alarms", "inspection"),
    "progress20261221": ("changelog", "switching", "twin", "settings", "heartbeat"),
    "switching": ("twin", "gateway", "settings"),
    "deploy": ("local", "versions", "gateway"), "local": ("monitor", "heartbeat"),
    "versions": ("deploy", "handover", "backup", "demo"),
    "handover": ("versions", "field", "backup"), "backup": ("handover", "versions", "storage"),
    "gateway": ("field", "pvgateways", "storage", "monitor"),
    "field": ("gateway", "storage", "deploy"), "pvgateways": ("gateway", "field", "storage"),
    "storage": ("gateway", "reports", "backup"), "heartbeat": ("monitor", "deploy"),
    "monitor": ("heartbeat", "local"), "alarms": ("inspection", "monitor"),
    "settings": ("reports", "alarms", "demo"),
    "inspection": ("alarms", "demo"), "reports": ("storage", "quality"),
    "quality": ("models", "reports"), "twin": ("switching", "sites", "gateway"),
    "sites": ("models", "twin"), "models": ("sites", "quality"),
    "demo": ("review", "alarms", "reports"), "review": ("demo", "reports"),
    "thingscloud": ("tcaccess", "tcdata", "tcdelivery"),
    "tcaccess": ("thingscloud", "models", "field"),
    "tcdata": ("thingscloud", "storage", "alarms"),
    "tcdelivery": ("thingscloud", "versions", "settings"),
}
_TITLES = {key: title for key, title, _, _ in CATALOG}
_FILES = {filename: key for key, _, _, filename in CATALOG}
_RESEARCH = {source for key, _, _, source in CATALOG if key in {"thingscloud", "tcaccess", "tcdata", "tcdelivery"}}
# 只接受官网公开页面的固定路径格式。排除控制台、查询参数、重定向地址和凭据。
_OFFICIAL = re.compile(
    r"https://www\.thingscloud\.xyz/(?:docs/(?:[a-zA-Z0-9_-]+/)*(?:[a-zA-Z0-9_-]+\.html)?"
    r"|blog/(?:[a-zA-Z0-9_-]+/)?|pricing/?)?(?:#[\w-]+)?"
)
_SOURCE_FILE = re.compile(
    r"\.\./(?:(?:src|gateway|provider|supervision|control|scripts|tests|site)/)*"
    r"[a-zA-Z0-9_-]+\.(?:py|vue|ts|js|mjs|html|json|md)"
)

# 只展示文档正文。即使在代码块、链接文字和标题中，也移除机器路径及凭据值。
_PATHS = re.compile(
    r"(?i)(?:file:/+|(?<![A-Za-z])[A-Za-z]:[\\/](?!/)|\\\\[^\\\s]+\\|"
    r"/(?:home|users|etc|opt|srv|tmp|var|root|mnt|usr|private|volumes)/)"
    r"[^'\"<>，。；、）|\x60\r\n]*"
)
_SECRET = re.compile(
    r"""(?ix)
    (?:\b(?:authorization|x-api-key|[\w-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key))\b
        |密码|密钥|令牌|口令)
    ["']?\s*(?:[:：=]\s*|\s+(?=["'\x60\w-]))(?:bearer\s+|basic\s+)?
    (?:["'\x60][^"'\x60\n]*["'\x60]|[^\s,;，。；}\]]+)
    |(?:\bbearer\s+)[A-Za-z0-9._~+/-]+=*
    |\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+
    |(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{36,}(?![A-Za-z0-9_-])
    |https?://[^\s/]*:[^\s/]*@[^\s\x60]+
    """
)
_PRIVATE = re.compile(r"-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|\Z)", re.S)
_INLINE = re.compile(
    r"\x60([^\x60\n]+)\x60|\*\*([^\n]+?)\*\*|!?\[([^\]\n]+)\]\(([^)\n]+)\)"
)
_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_LIST = re.compile(r"^\s*(?:(\d+)\.|[-*+])\s+(.+)$")
_SEPARATOR = re.compile(r":?-{3,}:?")


def _plain(text: str) -> str:
    text = _PATHS.sub("〔本机路径〕", text)
    return _SECRET.sub("〔凭据已省略〕", text)


def _escape(text: str) -> str:
    return html.escape(_plain(text), quote=True)


def _inline(text: str, source: str) -> str:
    """默认只链接清单中的文档。调研报告另允许读者主动打开官网资料。"""
    # 行内代码可能恰好包裹值，先按整行处理赋值，再逐个片段处理。
    text = _SECRET.sub("〔凭据已省略〕", text)
    result = []
    start = 0
    for m in _INLINE.finditer(text):
        result.append(_escape(text[start:m.start()]))
        code, strong, label, url = m.groups()
        if code is not None:
            result.append("<code>" + _escape(code) + "</code>")
        elif strong is not None:
            result.append("<strong>" + _inline(strong, source) + "</strong>")
        else:
            target = unquote(url.split("#", 1)[0])
            name = posixpath.normpath(posixpath.join(posixpath.dirname(source), target))
            key = _FILES.get(name)
            caption = _escape(label)
            if source == "docs/开发日志.md":
                # Keep short revision numbers legible without linking out from the offline library.
                caption = re.sub(r"`([a-f0-9]{7,40})`", r"<code>\1</code>", caption)
            if key and ":" not in target:
                result.append(f'<a href="#doc-{key}">{caption}</a>')
            elif source in _RESEARCH and not m[0].startswith("!") and _OFFICIAL.fullmatch(url):
                result.append(f'<a href="{html.escape(url, quote=True)}" target="_blank" '
                              f'rel="noopener noreferrer" title="在新窗口打开 ThingsCloud 官网">{caption}</a>')
            elif source in _RESEARCH and _SOURCE_FILE.fullmatch(url) and url[3:] not in label:
                result.append(f'{caption}（<code>{_escape(url[3:])}</code>）')
            else:
                result.append(caption)
        start = m.end()
    result.append(_escape(text[start:]))
    return "".join(result)


def _cells(line: str) -> list[str]:
    return [cell.strip().replace(r"\|", "|") for cell in re.split(r"(?<!\\)\|", line.strip().strip("|"))]


def _render(key: str, title: str, source: str, text: str) -> tuple[str, list[dict]]:
    lines = _PRIVATE.sub("〔凭据已省略〕", text).splitlines()
    sections = [{"id": "doc-" + key, "title": title}]
    output = [f'<h2 id="doc-{key}">{_escape(title)}</h2>']
    day = ""
    topics = {}
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        i += 1
        if not line:
            continue
        if line.startswith(("\x60\x60\x60", "~~~")):
            fence = line[:3]
            code = []
            while i < len(lines) and not lines[i].strip().startswith(fence):
                code.append(_escape(lines[i]))
                i += 1
            i += 1
            output.append("<pre><code>" + "\n".join(code) + "</code></pre>")
            continue
        heading = _HEADING.match(line)
        if heading:
            if heading[1] == "#" and len(output) == 1:
                continue
            anchor = f"doc-{key}-{len(sections)}"
            level = min(6, max(3, len(heading[1]) + 1))
            caption = html.unescape(re.sub(r"<[^>]*>", "", _inline(heading[2], source)))
            if key == "changelog":
                # Newer entries are prepended. Do not redirect an older bookmark to today's entry.
                if heading[1] == "##" and re.fullmatch(r"\d{4}-\d{2}-\d{2}", caption):
                    day = caption
                    anchor = f"doc-changelog-{day}"
                elif day:
                    topic = hashlib.sha256(caption.encode("utf-8")).hexdigest()[:12]
                    anchor = f"doc-changelog-{day}-{topic}"
                topics[anchor] = topics.get(anchor, 0) + 1
                if topics[anchor] > 1:
                    anchor += f"-{topics[anchor]}"
            sections.append({"id": anchor, "title": caption})
            output.append(f'<h{level} id="{anchor}">{html.escape(caption)}</h{level}>')
            continue
        if line.startswith("|") and i < len(lines) and all(_SEPARATOR.fullmatch(c) for c in _cells(lines[i])):
            i += 1
            headers = _cells(line)
            output.append('<div class="doc-table"><table><thead><tr>' + "".join(
                '<th scope="col">' + _inline(cell, source) + "</th>" for cell in headers
            ) + "</tr></thead><tbody>")
            while i < len(lines) and lines[i].strip().startswith("|"):
                row = _cells(lines[i])
                output.append("<tr>" + "".join("<td>" + _inline(c, source) + "</td>" for c in row) + "</tr>")
                i += 1
            output.append("</tbody></table></div>")
            continue
        item = _LIST.match(line)
        if item:
            tag = "ol" if item[1] else "ul"
            attr = f' start="{item[1]}"' if item[1] and item[1] != "1" else ""
            output.append(f"<{tag}{attr}>")
            while item and bool(item[1]) == (tag == "ol"):
                output.append("<li>" + _inline(item[2], source) + "</li>")
                item = _LIST.match(lines[i]) if i < len(lines) else None
                if item and bool(item[1]) == (tag == "ol"):
                    i += 1
            output.append(f"</{tag}>")
            continue
        if line.startswith("> "):
            output.append("<blockquote>" + _inline(line[2:], source) + "</blockquote>")
        elif line != "---":
            output.append("<p>" + _inline(line, source) + "</p>")
    if key in RELATED:
        links = [f'<a href="#doc-{ref}">{_escape(_TITLES[ref])}</a>' for ref in RELATED[key]]
        output.append('<p class="doc-related"><strong>相关档案</strong>　' + " · ".join(links) + "</p>")
    return "\n".join(output), sections


def documents() -> list[dict]:
    """文档编号无前缀。开发日志按日期和标题定位，其他文档子章节沿用序号。"""
    if len(_TITLES) != len(CATALOG) or any(not re.fullmatch("[a-z][a-z0-9]*", key) for key in _TITLES):
        raise ValueError("档案编号重复或包含非法字符")
    result = []
    for key, title, group, source in CATALOG:
        file = (ROOT / source).resolve(strict=True)
        if not file.is_relative_to(ROOT):
            raise ValueError("文档必须位于项目内")
        body, sections = _render(key, title, source, file.read_text(encoding="utf-8-sig"))
        result.append(dict(id=key, title=title, group=group, html=body, sections=sections))
    return result


def search_entries(docs: list[dict] | None = None) -> list[dict]:
    """从已转义的档案提取逐章正文。检索结果为纯文本，应放入 textContent。"""
    entries = []
    for doc in documents() if docs is None else docs:
        parts = re.split(r'(?=<h[2-6] id="doc-)', doc["html"])[1:]
        for section, block in zip(doc["sections"], parts, strict=True):
            block = block.split('<p class="doc-related">', 1)[0]
            text = " ".join(html.unescape(re.sub(r"<[^>]*>", " ", block)).split())
            entries.append(dict(id=section["id"], doc=doc["id"], group=doc["group"],
                                title=section["title"], text=text))
    return entries
