"""Check a clean export or extracted ZIP. Requires markdown-it-py and Pillow."""
from pathlib import Path
import re, json, sys
from urllib.parse import unquote
from html.parser import HTMLParser
from markdown_it import MarkdownIt
from PIL import Image
root=Path(sys.argv[1]).resolve()
manifest=json.loads((root/'orca-plugin.json').read_text('utf-8'))
settings=manifest['contributes']['settings']
assert len(settings)==12 and len(manifest['capabilities'])==8
assert {s['key']:s['default'] for s in settings if s['key'] in ('enabled','autoRelay')} == {'enabled':False,'autoRelay':False}
assert 'not affiliated with or endorsed by OpenAI' in manifest['description']
assert settings[0]['key']=='language' and settings[0]['default']=='zh-CN'
assert json.loads((root/'package.json').read_text('utf-8'))['version']==manifest['version']=='0.13.0'
defaults = {s['key']: s['default'] for s in settings}
assert (defaults['warningRounds'], defaults['warningTokensK']) == (75, 180)
md=MarkdownIt('commonmark',{'html':True}).enable('table')
links=[]
chapters = set("README QUICKSTART INSTALL PANEL RELAY CHECKS STATUS MODELS MOBILE INTERNALS".split())
assert manifest["id"] == "codex-relay-guard" and "publisher" not in manifest
assert manifest["execution"] == "trusted-worker" and manifest["manifestVersion"] == 2
assert {x["kind"] for x in manifest["capabilities"]} == set(
    "workspace:read workspace:write agent:read agent:launch terminal:send notifications:show storage:own settings:own".split())
repo = "https://github.com/JensenHeDev/codex-relay-guard"
assert manifest["author"] == {"name": "JensenHeDev", "url": "https://github.com/JensenHeDev"}
assert manifest["repository"] == repo and manifest["homepage"] == repo + "#readme"
for lang in ("en", "zh-CN"):
    directory = root / "docs" / lang
    assert {p.stem for p in directory.glob("*.md")} == chapters
    index = (directory / "README.md").read_text("utf-8")
    assert all("]("+c+".md)" in index for c in chapters - {"README"})
    assert "SECURITY.md" in index and "CONTRIBUTING.md" in index
    panel = (directory / "PANEL.md").read_text("utf-8")
    assert all("`"+s["key"]+"`" in panel for s in settings)
    for key in ('warningRounds', 'warningTokensK'):
        assert f"| `{key}` | {defaults[key]} |" in panel, (lang, key)
    relay = (directory / "RELAY.md").read_text("utf-8")
    assert all(term in relay for term in ("75", "180K", "60", "144K", "85", "225K", "100", "250K")), lang
    for c in chapters:
        body = (directory / (c+".md")).read_text("utf-8")
        other = "zh-CN" if lang == "en" else "en"
        assert "](../"+other+"/"+c+".md)" in body and "v0.13.0" in body, (lang, c)
        assert c == "README" or "](README.md)" in body, (lang, c)
        assert body.count("```") % 2 == 0, (lang, c)
assert {s["theme"] for s in manifest["screenshots"]} == {"dark", "light"}
assert len(manifest["screenshots"]) == 2
total = 0
for entry in [manifest["cover"], *manifest["screenshots"]]:
    p = root / entry["path"]
    assert p.resolve().parent == (root / "assets/store").resolve() and entry["alt"].strip()
    is_cover = entry is manifest["cover"]
    total += p.stat().st_size
    assert p.stat().st_size <= (1024 if is_cover else 1536) * 1024
    with Image.open(p) as im:
        assert im.format in ("JPEG", "PNG", "WEBP") and getattr(im, "n_frames", 1) == 1
        assert im.size == (1600, 1000) and not im.getexif()
    with Image.open(p) as im:
        im.verify()
assert total <= 8 * 1024 * 1024
class Links(HTMLParser):
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if tag in ('a','img'):
            target=a.get('href' if tag=='a' else 'src')
            assert target and not target.startswith(('file:', '/', 'javascript:')),target
            if tag=='img': assert a.get('alt')
            links.append((doc,target))
for doc in list(root.glob('*.md'))+list((root/'docs').glob('*/*.md')):
    if doc.name == 'HANDOFF.md': continue
    content=doc.read_text('utf-8')
    assert not re.search(r'(?i)(?:[a-z]:[\\/](?:Users|AiCoding)|<!-- codex-relay-guard: [a-f0-9-]{36})',content),doc.name
    if doc.name=='QUICKSTART.md':
        other='en' if doc.parent.name=='zh-CN' else 'zh-CN'
        assert f'](../{other}/QUICKSTART.md)' in content and '](README.md)' in content,doc
        assert all(term in content for term in ('HANDOFF.md','75','180K','Chat')),doc
    if doc.name=='SECURITY.md':
        assert all('`'+s['kind']+'`' in content for s in manifest['capabilities'])
    rendered=md.render(content)
    parse=Links()
    parse.feed(rendered)
    if doc.parent==root and doc.name in ('README.md','README.en.md'):
        lang='zh' if doc.name == 'README.md' else 'en'
        locale='zh-CN' if lang=='zh' else 'en'
        assert f'href="docs/{locale}/QUICKSTART.md"' in rendered.split('<h1>')[0],doc
        assert ('未获得 OpenAI 认可' if lang=='zh' else 'Not affiliated with or endorsed by OpenAI') in content
        assert rendered.count('<h1>')==1 and rendered.count('<img ')==7
        assert 'crg-hero-banner-'+lang+'.jpg' in rendered and 'crg-social-preview-'+lang+'.png' in rendered
        assert ('href="README.en.md"' if lang=='zh' else 'href="README.md"') in rendered
        assert rendered.count('https://img.shields.io/')==5
        assert 'orca plugin update' in rendered and 'orca plugin install https://github.com/JensenHeDev/codex-relay-guard' in rendered
        assert '<details>' in rendered and '</details>' in rendered
for doc,link in links:
    if link.startswith('https://img.shields.io/'):
        assert re.fullmatch(r'https://img\.shields\.io/(?:github/(?:v/release|downloads|stars)/JensenHeDev/codex-relay-guard(?:/total)?\?color=[0-9a-f]{6}|badge/(?:Orca-Windows-495abf|license-MIT-516173))',link),link
        continue
    if link.startswith('https://'):
        assert link == 'https://github.com/JensenHeDev/codex-relay-guard' or link.startswith('https://github.com/JensenHeDev/codex-relay-guard/'),link
        continue
    relative,_,anchor=link.partition('#')
    dest=(doc.parent/unquote(relative)).resolve()
    assert dest.is_relative_to(root) and dest.is_file(),(doc,link)
    assert all(p.name in [f.name for f in p.parent.iterdir()] for p in [dest,*dest.parents] if p.is_relative_to(root) and p!=root)
    if anchor:
        heads=re.findall(r'^#{1,6} (.+)$',dest.read_text('utf-8'),re.M)
        assert anchor in [h.lower().replace(' ','-') for h in heads],link
for p in (root/'assets/github').iterdir():
    with Image.open(p) as im:
        assert im.size==((1280,640) if 'social' in p.name else (1376,768))
        im.verify()
if not (root/'.git').exists(): assert not (root/'HANDOFF.md').exists()
print('Documentation OK:',len(links),'links and images, 7 visual assets, 2 × 9 chapters, 12 settings and 8 permissions')
