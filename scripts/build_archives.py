"""Build the service desk's self-contained local archive from the handbook and curated docs."""
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

if __package__:
    from .archive_documents import documents
else:
    from archive_documents import documents


LIBRARY = Path(__file__).resolve().parents[2] / '内部资料'
SOURCE = LIBRARY / '汇能架构'
DESTINATION = LIBRARY / '汇能智能-平台关系图.html'


def save(path, data):
    if path.exists() and path.read_text(encoding='utf-8') == data:
        return
    with NamedTemporaryFile('w', dir=path.parent, encoding='utf-8', newline='\n', delete=False) as output:
        output.write(data)
    try:
        os.replace(output.name, path)
    finally:
        Path(output.name).unlink(missing_ok=True)


def build():
    entries = documents()
    data = json.dumps(entries, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    bundle = 'window.HNDocuments = ' + data + '\n'
    page = (SOURCE / 'index.html').read_text(encoding='utf-8')
    for asset in ('style.css', 'archive.css', 'overview.js', 'station.js', 'delivery.js', 'operations.js',
                  'documents.js', 'archive.js', 'app.js'):
        content = bundle if asset == 'documents.js' else (SOURCE / asset).read_text(encoding='utf-8')
        if asset.endswith('.css'):
            link, body = f'<link rel="stylesheet" href="{asset}">', f'<style>{content}</style>'
        else:
            link, body = f'<script src="{asset}"></script>', f'<script>{content}</script>'
        if page.count(link) != 1:
            raise ValueError(f'需核对档案资源 {asset}')
        page = page.replace(link, body)
    if '<script src=' in page or '<link rel="stylesheet"' in page:
        raise ValueError('离线档案中仍有未内嵌的脚本或样式')
    save(SOURCE / 'documents.js', bundle)
    save(DESTINATION, page)
    return len(entries)


if __name__ == '__main__':
    print(f'系统架构手册及 {build()} 份技术文档已编入 {DESTINATION.name}')
