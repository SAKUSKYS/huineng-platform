"""Create a local deployment zip from a tested experience build, never a source checkout."""
import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
ALLOWED = {'.html', '.js', '.mjs', '.json', '.css', '.mp4', '.webp', '.jpg', '.png', '.svg', '.woff2', '.ttf', '.webm'}


def package(output):
    files = {'server.mjs': ROOT/'server.mjs', 'README.md': ROOT/'README.md'}
    dist = ROOT/'dist'
    for path in dist.rglob('*'):
        if path.is_symlink() or not path.resolve().is_relative_to(dist.resolve()):
            raise ValueError(path)
        if not path.is_file():
            continue
        name = path.relative_to(ROOT)
        if path.suffix not in ALLOWED or any(p.startswith('.') or '.local.' in p for p in name.parts):
            raise ValueError(name)
        files[name.as_posix()] = path
    for page in ('', 'enterprise/', 'power/', 'solar/', 'storage/', 'manage/', 'status/', 'control/'):
        assert 'dist/'+page+'index.html' in files
    for site in ('enterprise', 'power', 'solar', 'storage'):
        def data(key):
            return json.loads(files['dist/data/'+key+'.json'].read_text(encoding='utf8'))
        assert data(site)['telemetry']['source'] == 'simulation'
        assert data(site+'-history')['source'] == 'simulation'
        assert data(site+'-reports')['items']
        assert data(site+'-activity')['events']
    output.parent.mkdir(exist_ok=True,parents=True)
    with ZipFile(output, 'x', compression=ZIP_DEFLATED) as bundle:
        for name,path in sorted(files.items()):
            bundle.write(path,name)
    with ZipFile(output) as bundle:
        assert bundle.testzip() is None and set(bundle.namelist()) == set(files)
    print(output, len(files), output.stat().st_size)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    package(parser.parse_args().output)
