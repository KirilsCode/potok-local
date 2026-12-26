import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appleLink, applePlaylist, completeApplePlaylist, parseApplePage } from '../lib/apple-music.mjs';
import { parseCsv, encodeCsv } from '../lib/tracks.mjs';

const id = 'pl.u-DdAN8l3T01a55NJ';
const link = 'https://music.apple.com/ua/playlist/список/' + id;
function fixture(count = 300) {
  const sections = [
    { id: 'playlist-detail-header-section - ' + id, items: [{ title: 'Плейлист' }] },
    { id: 'track-list - ' + id, items: Array.from({ length: 300 }, (_, i) => ({
      title: 'Песня, ' + (i % 299), subtitleLinks: [{ title: 'A' }, { title: 'B' }],
      duration: 123000, contentDescriptor: { identifiers: { storeAdamID: String(100 + i % 299) } },
    })) },
    { id: 'track-list-footer-section - ' + id, items: [{ description: 'Песен: ' + count + ', 14 ч.' }] },
  ];
  return '<script id="serialized-server-data">' + JSON.stringify({ data: [{ data: { sections } }] }) + '</script>';
}

test('Apple Music accepts only public playlist paths and refuses redirects', async t => {
  for (const bad of [link.replace('https:', 'http:'), link.replace('.com', '.com.evil.test'), link.replace('playlist', 'album'), 'file:///etc/hosts']) {
    assert.throws(() => appleLink(bad));
  }
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url.search, '?l=ru');
    assert.equal(opts.redirect, 'error');
    return new Response(fixture());
  });
  const result = await applePlaylist(link + '?token=discard');
  const rows = parseCsv(encodeCsv(result.tracks, 'apple'));
  assert.equal(rows.length, 300);
  assert.equal(rows[1].artist, 'A; B');
  assert.equal(rows[1].duration, 123000);
  assert.equal(rows[1].title, 'Песня, 1');
  assert.equal(rows[299].ids.apple, rows[0].ids.apple);
  assert.equal(rows[0].ids.youtube, undefined);
});

test('Apple Music rejects a truncated list, a different ID and an unreadable page', () => {
  assert.throws(() => parseApplePage(fixture(625), id), /300 из 625/);
  assert.throws(() => parseApplePage(fixture(), 'pl.other'));
  assert.throws(() => parseApplePage('', id));
});

test('CSV preserves a YouTube ID beginning with a minus sign', () => {
  const row = parseCsv(encodeCsv([{ id: '-abcdefghij', title: 'Song' }], 'youtube'))[0];
  assert.equal(row.ids.youtube, '-abcdefghij');
});

test('Apple Music → saved CSV → new YouTube demo playlist, without duplicate inserts', async t => {
  const { Server } = await import('node:http');
  const { Readable } = await import('node:stream');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'apple-potok-'));
  const env = { ...process.env };
  process.env.POTOK_DATA_DIR = dir;
  process.env.PORT = '4317';
  t.after(async () => {
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  });
  let handle;
  t.mock.method(Server.prototype, 'listen', function () { handle = this.listeners('request')[0]; return this; });
  t.mock.method(globalThis, 'fetch', async () => new Response(fixture()
    .replace(/Песня, \d+/g, 'Roads').replaceAll('{"title":"A"},{"title":"B"}', '{"title":"Portishead"}')
    .replaceAll('123000', '0')));
  await import('../server.mjs');
  const api = (path, body) => new Promise((resolve, reject) => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.url = '/api/drafts' + path + '?demo=1';
    req.headers = { host: '127.0.0.1:4317', 'content-type': 'application/json' };
    req.method = body ? 'POST' : 'GET';
    handle(req, {
      writeHead(status) { this.status = status; },
      end(data) {
        if (this.status >= 400) reject(new Error(data));
        else resolve(path.endsWith('/csv') ? data : JSON.parse(data));
      },
    });
  });
  const draft = await api('', { source: 'apple', sourceId: link, dest: 'youtube' });
  const path = '/' + draft.id;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await api(path)).status, 'ready');
  assert.equal(parseCsv(await api(path + '/csv')).length, 300);
  await api(path + '/apply', { choices: {} });
  await new Promise(resolve => setImmediate(resolve));
  const result = await api(path);
  assert.equal(result.status, 'done');
  assert.equal(result.target.name, 'Плейлист');
  assert.equal(result.added, 1);
  assert.equal(result.events.at(-1).status, 'done');
  const check = result.events.find(event => event.phase === 'verifying' && event.observed);
  assert.equal(check.targetId, result.target.id);
  assert.deepEqual(check.missing, []);
  assert.equal(result.outcomes.filter(value => value === 'duplicate').length, 299);
  await assert.rejects(api(path + '/apply', { choices: {} }));
  const missing = await api('', {source:'spotify',sourceId:'sp-slow',dest:'youtube'});
  const route = '/'+missing.id;
  await new Promise(resolve=>setImmediate(resolve));
  const pending = await api(route);
  assert.equal(pending.rows[7].status,'missing');
  assert.equal(parseCsv(await api(route+'/csv')).length,8);
  const search = (query,index=7)=>api(route+'/search',{index,query});
  const options = await search('Roads Portishead');
  assert.equal(options[0].artist,'Portishead');
  assert.equal((await api(route)).rows[7].match,null);
  await assert.rejects(search('https://example.com/song'));
  await assert.rejects(search('Roads',-1));
  assert.equal((await search('https://music.youtube.com/watch?v='+options[0].id))[0].id,options[0].id);
  assert.equal((await api(route)).rows[7].options.length,1);
  await assert.rejects(api(route+'/apply',{choices:{7:'unknown'}}));
  await api(route+'/apply',{choices:{7:null}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await api(route)).added,7);
  await assert.rejects(search('Roads'));
  assert.equal((await api(''))[0].added,7);

});

const nextUrl = offset => '/v1/catalog/ua/playlists/' + id + '/tracks?l=ru&offset=' + offset;
test('Apple Music recognizes localized thousands and retains a track with incomplete credit links', () => {
  const intent = { id, url: nextUrl(300) };
  for (const footer of ['Песен: 1,751, 14 ч.', '1.751 songs', '1\u202f751 пісень']) {
    const html = fixture().replace('Песен: 300, 14 ч.', footer)
      .replace('"sections":', '"nextIntent":' + JSON.stringify(intent) + ',"sections":')
      .replace('[{"title":"A"},{"title":"B"}]', '[null,{"title":" B "}]');
    const result = parseApplePage(html, id);
    assert.equal(result.expected, 1751);
    assert.equal(result.tracks[0].artist, 'B');
    assert.equal(result.tracks[299].id, result.tracks[0].id);
  }
});

function paginatedFixture() {
  const intent = { id, url: nextUrl(300), $kind: 'PlaylistPaginationIntent' };
  return parseApplePage(fixture().replace('"sections":', '"nextIntent":' + JSON.stringify(intent) + ',"sections":'), id);
}

test('Apple Music follows continuation even when the footer and initial count both say 300', async () => {
  const first = paginatedFixture();
  const updates = [];
  const pages = Array.from({ length: 15 }, (_, i) => ({
    offset: 300 + 100 * i,
    next: i < 14 ? nextUrl(400 + i * 100) : null,
    tracks: first.tracks.slice(0, i < 14 ? 100 : 51),
  }));
  const result = await completeApplePlaylist(first, new URL(link), pages, n => updates.push(n));
  assert.equal(result.tracks.length, 1751);
  assert.deepEqual(updates, [300, ...pages.map(page => page.offset + page.tracks.length)]);
  assert.equal(result.tracks[1750].id, first.tracks[50].id);
});

test('Apple Music stops on a gap, a repeated page, missing metadata or an interrupted read', async () => {
  const first = paginatedFixture();
  const page = { offset: 300, tracks: first.tracks.slice(0, 100), next: nextUrl(400) };
  for (const pages of [[], [page], [page, page], [{ ...page, offset: 350 }], [{ ...page, tracks: [{}], next: null }],
    [{ ...page, next: nextUrl(300) }], [{ ...page, next: nextUrl(400).replace(id, 'pl.other') }]]) {
    await assert.rejects(completeApplePlaylist(first, new URL(link), pages), /не загрузил все страницы/);
  }
});
