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
assert json.loads((root/'package.json').read_text('utf-8'))['version']==manifest['version']=='0.11.0'
md=MarkdownIt('commonmark',{'html':True}).enable('table')
links=[]
class Links(HTMLParser):
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if tag in ('a','img'):
            target=a.get('href' if tag=='a' else 'src')
            assert target and not target.startswith(('file:', '/', 'javascript:')),target
            if tag=='img': assert a.get('alt')
            links.append((doc,target))
for doc in list(root.glob('*.md'))+list((root/'docs').glob('*/*.md')):
    content=doc.read_text('utf-8')
    assert not re.search(r'(?i)(?:[a-z]:[\\/](?:Users|AiCoding)|<!-- codex-relay-guard: [a-f0-9-]{36})',content),doc.name
    if doc.parent.parent==root/'docs' and doc.name=='README.md':
        assert all('`'+s['key']+'`' in content for s in settings),doc
        assert '](QUICKSTART.md)' in content,doc
    if doc.name=='QUICKSTART.md':
        other='en' if doc.parent.name=='zh-CN' else 'zh-CN'
        assert f'](../{other}/QUICKSTART.md)' in content and '](README.md)' in content,doc
        assert all(term in content for term in ('HANDOFF.md','75','65','150K','Chat')),doc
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
assert not (root/'HANDOFF.md').exists()
print('Documentation OK:',len(links),'links and images, 4 visual assets, 12 settings and 8 permissions')
