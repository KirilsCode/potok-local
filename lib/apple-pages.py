"""Render a public Apple Music playlist in a disposable, signed-out browser."""
import json
import re
import sys
import time
from urllib.parse import urlsplit, parse_qs
try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sys.exit(2)


def emit(**data):
    print(json.dumps(data, ensure_ascii=False), flush=True)


def read(browser, url):
    source = urlsplit(url)
    playlist = source.path.rstrip('/').split('/')[-1]
    path = f"/v1/catalog/{source.path.split('/')[1]}/playlists/{playlist}/tracks"
    page = browser.new_page(locale='ru-RU', viewport={'width': 1200, 'height': 1000})
    page.route('**/*', lambda route: route.abort() if route.request.resource_type in
               ['media', 'image', 'font'] else route.continue_())
    pending = []

    def collect(response):
        u = urlsplit(response.url)
        if u.hostname and u.hostname.endswith('.music.apple.com') and u.path == path:
            pending.append((parse_qs(u.query).get('offset', ['0'])[0], response))

    page.on('response', collect)
    document = page.goto(url, wait_until='domcontentloaded', timeout=45000)
    # Compare the first page with the server snapshot before joining pages.
    serialized = re.search(r'<script[^>]+id="serialized-server-data"[^>]*>(.*?)</script>',
                           document.text(), re.S).group(1)
    sections = next(p['data']['sections'] for p in json.loads(serialized)['data']
                    if any(s.get('id') == 'track-list - ' + playlist for s in p.get('data', {}).get('sections', [])))
    initial = next(s['items'] for s in sections if s['id'] == 'track-list - ' + playlist)
    emit(firstIds=[str(t['contentDescriptor']['identifiers']['storeAdamID']) for t in initial])
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        page.evaluate("""() => {
          const end = document.querySelector('[data-testid="infinite-scroll-spinner"]')
            || document.querySelector('footer');
          end?.scrollIntoView({block:'center'});
          window.scrollTo(0, document.body.scrollHeight);
          const main = document.querySelector('main');
          main?.scrollTo(0, main.scrollHeight);
        }""")
        page.mouse.move(820, 650)
        page.mouse.wheel(0, 100000)
        page.wait_for_timeout(450)
        while pending:
            offset, response = pending.pop(0)
            if not response.ok:
                raise ValueError(f'Apple Music HTTP {response.status}')
            body = response.json()
            tracks = []
            for item in body['data']:
                resource = body.get('resources', {}).get(item['type'], {}).get(item['id'], item)
                a = resource.get('attributes', {})
                artists = body.get('resources', {}).get('artists', {})
                links = resource.get('relationships', {}).get('artists', {}).get('data', [])
                names = [artists.get(link['id'], {}).get('attributes', {}).get('name') for link in links]
                artist = '; '.join(names) if names and all(names) else a.get('artistName')
                tracks.append(dict(id=item.get('id'), title=a.get('name'), artist=artist,
                                   album=a.get('albumName', ''), duration=a.get('durationInMillis', 0),
                                   isrc=a.get('isrc', '')))
            emit(offset=int(offset), tracks=tracks, next=body.get('next'))
            if not body.get('next'):
                return
            deadline = time.monotonic() + 30
    raise TimeoutError('No next page')


if __name__ == '__main__':
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel='chrome', headless=True, chromium_sandbox=True)
            try:
                read(browser, sys.argv[1])
            finally:
                browser.close()
    except Exception as exc:
        print(type(exc).__name__, str(exc).splitlines()[0][:100], file=sys.stderr)
        sys.exit(1)
