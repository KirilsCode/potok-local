import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

async function checkRead({ hiddenList }) {
  const source = readFileSync(new URL('../spotify-browser/background.js', import.meta.url), 'utf8');
  const config = { origin: 'http://127.0.0.1:4317', token: 'test' };
  const id = 'SP00000000000000000100';
  const url = `https://open.spotify.com/playlist/${id}?potok-read=playlist-data`;
  const job = { id: 'tracks-job', method: 'tracks', data: { id }, account: 'test', expires: Date.now() + 10_000 };
  const tracks = [{ id: 'SP00000000000000000001' }];
  const outgoing = [];
  const focusedWindows = [];
  let start;
  let onMessage;
  let opened;
  let handedOut = false;
  let tab;
  let attempts = 0;
  let focusedWindow = 9;
  let session = {};
  const result = Promise.withResolvers();
  const chrome = {
    storage: {
      local: { get: async () => ({ potok: config }) },
      session: {
        get: async () => session,
        set: async value => { session = value; },
        remove: async () => { session = {}; },
      },
    },
    tabs: {
      create: async options => {
        opened = options;
        tab = { id: 1, windowId: 1, status: 'complete', url };
        return tab;
      },
      get: async () => tab,
      onUpdated: { addListener() {}, removeListener() {} },
      remove: async () => {},
      sendMessage: async (target, message) => {
        assert.equal(target, tab.id);
        assert.equal(message.step, 'tracks');
        if (++attempts === 1 && hiddenList) return { error: 'Scroll paused', code: 'spotify-hidden-scroll' };
        assert.equal(focusedWindow, 9);
        onMessage({ type: 'potok-spotify-progress', job: message.job, done: 506, total: 506 }, { tab, url }, () => {});
        return { ok: true, data: tracks };
      },
    },
    windows: {
      create: async options => {
        opened = options;
        tab = { id: 1, windowId: 1, status: 'complete', url };
        return { id: 1, tabs: [tab] };
      },
      getLastFocused: async () => ({ id: focusedWindow }),
      get: async id => ({ id, focused: id === focusedWindow }),
      update: async (id, options) => {
        assert.equal(options.focused, true);
        focusedWindows.push(id);
        focusedWindow = id;
      },
    },
    scripting: { executeScript: async () => [] },
    runtime: {
      onMessage: { addListener: listener => { onMessage = listener; } },
      onInstalled: { addListener: listener => { start = listener; } },
      onStartup: { addListener() {} },
    },
    alarms: { onAlarm: { addListener() {} }, create: async () => {} },
  };
  const fetch = async (target, { body }) => {
    if (target.endsWith('/next')) {
      if (handedOut) throw new Error('Queue closed');
      handedOut = true;
      return Response.json({ job });
    }
    outgoing.push({ target, body: JSON.parse(body) });
    if (target.endsWith('/result')) result.resolve();
    return Response.json({ ok: true });
  };
  runInNewContext(source.replace("import { connectYoutube, readPlaylist } from './youtube-connect.js';", 'const connectYoutube = () => {};')
    .replace('export async function execute', 'async function execute'), {
    chrome, fetch, URL, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  const timeout = setTimeout(() => result.reject(new Error('Worker did not report the result')), 1000);
  try {
    start();
    await result.promise;
    assert.equal(opened.url, url);
    assert.equal(opened.active, false);
    assert.deepEqual(focusedWindows, []);
    assert.equal(attempts, hiddenList ? 2 : 1);
    assert.deepEqual(outgoing.map(item => item.body), [
      { id: job.id, done: 506, total: 506 },
      { id: job.id, data: tracks },
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

test('Spotify worker reads a queued playlist in an unfocused window and forwards progress', () => checkRead({ hiddenList: false }));
test('Spotify worker keeps focus on the user tab when Spotify pauses a hidden list', () => checkRead({ hiddenList: true }));

test('Spotify search gets the exact link of a result rendered without an anchor', async () => {
  const source = readFileSync(new URL('../spotify-browser/player.js', import.meta.url), 'utf8');
  const id = '2FoRvrNWBtrJiSgIjmivKG';
  const events = [];
  const row = {
    draggable: true,
    querySelector: selector => selector.includes('data-encore-id') ? { textContent: 'Hate Me' } : null,
    querySelectorAll: selector => ({
      'a[href*="/artist/"]': [{ textContent: 'Lil Peep' }],
      '[role="gridcell"]': [{ textContent: '3:00' }],
    }[selector] || []),
    dispatchEvent(event) {
      events.push(event.type);
      if (event.type === 'dragstart') event.dataTransfer.url = `https://open.spotify.com/track/${id}`;
    },
  };
  class DataTransfer {
    getData(type) { return type === 'text/uri-list' ? this.url : ''; }
  }
  class DragEvent {
    constructor(type, { dataTransfer }) { Object.assign(this, { type, dataTransfer }); }
  }
  let onMessage;
  runInNewContext(source, {
    document: { querySelector: () => ({ querySelectorAll: () => [row] }) },
    location: new URL('https://open.spotify.com/search/Hate%20Me%20Lil%20Peep/tracks'),
    chrome: { runtime: { id: 'test', onMessage: { addListener: fn => { onMessage = fn; } } } },
    URL, DataTransfer, DragEvent,
  });
  const result = await new Promise(resolve => onMessage(
    { type: 'potok-spotify', step: 'search', expires: Date.now() + 1000 }, { id: 'test' }, resolve));
  assert.equal(result.ok, true);
  assert.equal(result.data[0].id, id);
  assert.equal(result.data[0].artist, 'Lil Peep');
  assert.deepEqual(events, ['dragstart', 'dragend']);
});

async function checkNetworkPlaylist(changed) {
  const code = readFileSync(new URL('../spotify-browser/playlist-network.js', import.meta.url), 'utf8');
  const id = 'SP00000000000000000100';
  const uri = `spotify:playlist:${id}`;
  const location = new URL(`https://open.spotify.com/playlist/${id}?potok-read=playlist-data`);
  const endpoint = 'https://api-partner.spotify.com/pathfinder/v2/query';
  const request = { operationName: 'fetchPlaylist', variables: { uri, offset: 0, limit: 2 }, extensions: { persistedQuery: { version: 1 } } };
  const sample = i => ({ itemV2: { data: {
    uri: 'spotify:track:SP' + String(i % 4).padStart(20, '0'), name: `Track ${i}`, trackDuration: { totalMilliseconds: 123000 },
    artists: { items: [{ profile: { name: 'Artist' } }] }, albumOfTrack: { name: 'Album' },
  } } });
  const requests = [];
  const progress = [];
  const complete = Promise.withResolvers();
  let listen;
  const backend = async (input, init) => {
    const actual = new Request(input, init);
    const body = await actual.json();
    assert.equal(body.operationName, request.operationName);
    assert.equal(body.variables.uri, uri);
    assert.equal(body.variables.limit, 2);
    const { offset } = body.variables;
    requests.push(offset);
    const items = Array.from({ length: Math.min(5 - offset, 2) }, (_, index) => sample(offset + index));
    return Response.json({ data: { playlistV2: { uri, revisionId: changed && offset ? 'second' : 'first',
      content: { items, pagingInfo: { offset }, totalCount: 5 } } } });
  };
  const window = {
    fetch: backend,
    addEventListener(_type, callback) { listen = callback; },
    removeEventListener() {},
    postMessage(data, origin) {
      assert.equal(origin, location.origin);
      if (data.failed || data.tracks) complete.resolve(data);
      else progress.push([data.done, data.total]);
    },
  };
  runInNewContext(code, { window, location, URLSearchParams, Request, AbortSignal, setTimeout, clearTimeout });
  const reply = await window.fetch(endpoint, { method: 'POST', body: JSON.stringify(request) });
  assert.equal((await reply.json()).data.playlistV2.content.items.length, 2);
  listen({ source: window, origin: location.origin, data: { type: 'potok-spotify-read-playlist', id, nonce: 'probe' } });
  const result = await complete.promise;
  assert.equal(window.fetch, backend);
  if (changed) {
    assert.equal(result.failed, true);
    assert.deepEqual(requests, [0, 2]);
    assert.deepEqual(progress, [[2, 5]]);
  } else {
    assert.deepEqual(requests, [0, 2, 4]);
    assert.deepEqual(progress, [[2, 5], [4, 5], [5, 5]]);
    assert.equal(result.tracks.length, 5);
    assert.equal(result.tracks[0].id, result.tracks[4].id);
    assert.equal(result.tracks[0].artist, 'Artist');
  }
}

test('Spotify reads the complete web-player response in order, preserving repeated tracks', () => checkNetworkPlaylist(false));
test('Spotify discards a partial read when the playlist changes between pages', () => checkNetworkPlaylist(true));

test('Spotify finds the exact album track below the initially rendered rows', async () => {
  const source = readFileSync(new URL('../spotify-browser/player.js', import.meta.url), 'utf8');
  const targetId = '4aMbDYzMfDYvfOlFnCue3x';
  const target = {};
  const scroll = {
    clientHeight: 500, scrollHeight: 2200, scrollTop: 0,
    scrollTo({ top }) { this.scrollTop = top; },
    dispatchEvent() {},
  };
  const grid = {
    isConnected: true, parentElement: scroll,
    querySelectorAll() {
      return Array.from({ length: 10 }, (_, offset) => {
        const index = Math.floor(scroll.scrollTop / 50) + offset;
        const id = index === 31 ? targetId : 'SP' + String(index).padStart(20, '0');
        return {
          querySelector: selector => selector === '[data-testid="more-button"]' ? (id === targetId ? target : {})
            : { getAttribute: () => `/track/${id}` },
          closest: () => ({ getAttribute: () => String(index + 2) }),
          scrollIntoView() {},
        };
      });
    },
  };
  const context = {
    document: { hidden: false }, location: new URL('https://open.spotify.com/album/414O1ms2TxHfYLfkB7ytOb'),
    chrome: { runtime: { onMessage: { addListener() {} } } },
    URL, Event, setTimeout, clearTimeout, getComputedStyle: () => ({ overflowY: 'auto' }),
    MutationObserver: class { observe() {} disconnect() {} },
  };
  runInNewContext(source.replace('  const steps = {', '  globalThis.testAlbumMenu = albumTrackMenu;\n  const steps = {'), context);
  assert.equal(await context.testAlbumMenu(grid, targetId, Date.now() + 30_000), target);
  assert.ok(scroll.scrollTop > 1000);
});

test('Spotify does not close an expanded playlist submenu while its rows load', async () => {
  const script = readFileSync(new URL('../spotify-browser/player.js', import.meta.url), 'utf8');
  const id = 'SP00000000000000000002';
  const trackId = 'SP00000000000000000001';
  let expanded = false, writes = 0, polls = 0;
  const node = (label, attrs = {}) => ({
    getAttribute: key => key === 'aria-label' ? label : attrs[key],
    closest: () => null, isConnected: true, getClientRects: () => [1],
    querySelectorAll: () => [], querySelector: () => null,
  });
  const button = { ...node('Menu'), click() {} };
  const entry = { ...node('Добавить в плейлист', { get 'aria-expanded'() { return String(expanded); } }),
    dispatchEvent() { expanded = true; }, click() { assert.fail('closed expanded menu'); } };
  const target = { ...node('Сборка', { 'data-playlist-id': id }), click() { writes++; } };
  const root = { ...node('Menu'), querySelectorAll(selector) {
    if (selector.startsWith('input')) return [];
    return expanded && ++polls > 2 ? [entry, target] : [entry];
  } };
  const context = {
    location: new URL('https://open.spotify.com/track/' + trackId),
    document: { querySelector: () => button, querySelectorAll: () => [root] },
    chrome: { runtime: { onMessage: { addListener() {} } } },
    URL, MouseEvent: class {}, setTimeout: fn => queueMicrotask(fn),
  };
  runInNewContext(script.replace('  const steps = {', "  profile = async () => ({userId:'owner'}); globalThis.testAdd = add; const steps = {"), context);
  await context.testAdd({ account: 'owner', trackId, id, name: 'Сборка' }, Date.now() + 10000);
  assert.equal(writes, 1);
});

test('Preview popup confirms the local challenge and imports metadata, independent of Electron storage', async () => {
  const { chromePairing } = await import('../lib/native-session.mjs');
  let now = 0, handler;
  const link = chromePairing(() => now);
  const origin = 'http://127.0.0.1:4317';
  const id = 'a'.repeat(32);
  const getURL = file => 'chrome-extension://' + id + '/' + file;
  const session = {};
  const playlist = 'P'.repeat(22);
  const { readPlaylist } = await import('../spotify-browser/youtube-connect.js');
  let page, youtubeTab;
  const event = { addListener() {} };
  const source = readFileSync(new URL('../spotify-browser/background.js', import.meta.url), 'utf8');
  runInNewContext(source.replace(/^import .*$/m, '').replace('export async function execute', 'async function execute'), {
    URL, AbortSignal, crypto, TextEncoder, btoa, readPlaylist,
    chrome: { runtime: { getURL, onMessage: { addListener(fn) { handler = fn; } }, onInstalled: event, onStartup: event },
      storage: { session: { get: async () => session, set: async update => Object.assign(session, update) } },
      scripting: { executeScript: async ({ func, args }) => {
        if (!youtubeTab) return;
        assert.equal(func, readPlaylist);
        assert.deepEqual([...args], ['PLstub']);
        return [{ result: page }];
      } },
      tabs: { query: async () => [{ id: 4, url: youtubeTab || 'https://open.spotify.com/playlist/' + playlist }],
        sendMessage: async (tab, message) => {
          assert.equal(tab, 4);
          assert.equal(message.step, 'previewRows');
          return { ok: true, data: page };
        } },
      alarms: { onAlarm: event } },
    fetch: async (url, options) => {
      assert.ok([origin + '/bridge/preview/hello', origin + '/bridge/preview/snapshot'].includes(url));
      assert.ok(!options.body.includes('Synthetic'));
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      const req = { url: new URL(url).pathname, method: options.method,
        headers: { origin: getURL('').slice(0, -1), 'content-length': options.body.length } };
      if (!link.accepts(req)) return { ok: false };
      const result = link.confirm(req, JSON.parse(options.body));
      return { ok: true, json: async () => result };
    },
  });
  const pair = code => new Promise(resolve => handler({ type: 'pair', code }, { url: getURL('popup.html') }, resolve));
  const expired = link.command('start', id, origin);
  now = expired.until;
  assert.equal((await pair(expired.code)).ok, false);
  assert.deepEqual(link.command('status'), { linked: undefined });
  const fresh = link.command('start', id, origin);
  assert.equal((await pair(fresh.code)).preview, true);
  assert.equal(link.command('status').linked, id);
  const send = code => new Promise(resolve => handler({ type: 'preview-rows', code }, { url: getURL('popup.html') }, resolve));
  const request = () => link.command('import', undefined, origin);
  const yt = () => link.command('youtube', undefined, origin).code;
  const sendYT = code => new Promise(resolve => handler({ type: 'youtube-connect', code }, { url: getURL('popup.html') }, resolve));
  assert.equal((await sendYT(yt())).ok, false);
  youtubeTab = 'https://music.youtube.com/playlist?list=PLstub';
  const item = { id: 'abcdefghijk', title: 'Synthetic', artist: 'Artist', duration: 5000 };
  page = { id: 'PLstub', name: 'Synthetic', total: 632, rows: [item, { ...item, id: null }, item] };
  const key = yt();
  assert.equal((await sendYT(key)).ok, true);
  const fragment = link.command('status').youtube;
  assert.equal(fragment.partial, true);
  assert.equal(fragment.total, 632);
  assert.deepEqual(fragment.tracks.map(t => [t.position, t.id, t.unavailable]),
    [[1, item.id, false], [2, null, true], [3, item.id, false]]);
  assert.equal(link.playlist, undefined);
  assert.equal((await sendYT(key)).ok, false);
  link.command('cancel');
  assert.equal(link.command('status').youtube, undefined);
  youtubeTab = page = undefined;
  const timeout = request();
  now = timeout.until;
  assert.equal((await send(timeout.code)).ok, false);
  assert.equal(link.command('status').issue, 'timeout');
  assert.equal((await send(request().code)).ok, false);
  assert.equal(link.command('status').issue, 'unavailable');
  const track = { id: 'A'.repeat(22), artist: 'Synthetic', title: 'One', duration: 123000 };
  page = { id: playlist, name: 'Synthetic', total: 7, rows: [
    { ...track, position: 5 }, { ...track, position: 3 }, { ...track, position: 4, id: null },
  ] };
  const code = request().code;
  assert.equal((await send(code)).ok, true);
  const { tracks, partial } = link.command('status').playlist;
  assert.equal(partial, true);
  assert.deepEqual(tracks.map(row => row.position), [3, 4, 5]);
  assert.equal(tracks[0].id, tracks[2].id);
  assert.equal(tracks[1].unavailable, true);
  assert.equal(tracks[2].duration, 123000);
  assert.equal((await send(code)).ok, false);
  const append = () => link.command('append', undefined, origin);
  const late = append();
  now = late.until;
  assert.equal((await send(late.code)).ok, false);
  assert.equal(link.command('status').playlist.tracks.length, 3);
  page.rows = [2, 3].map(position => ({ ...track, position }));
  assert.equal((await send(append().code)).ok, true);
  assert.deepEqual(link.command('status').playlist.tracks.map(t => t.position), [2, 3, 4, 5]);
  const cancelled = append();
  link.command('disconnect');
  assert.equal((await send(cancelled.code)).ok, false);
  assert.equal(request().issue, 'unlinked');
});

test('Preview reads only rendered playlist rows, without navigation, drag or requests', async () => {
  let handler;
  const visible = { isConnected: true, getClientRects: () => [{}], closest: () => null };
  const row = {
    ...visible,
    closest: selector => selector === '[aria-rowindex]' ? { getAttribute: () => '9' } : null,
    getAttribute: () => 'true',
    querySelector: selector => selector.includes('aria-colindex') ? { innerText: 'Fixture' } : null,
    querySelectorAll: selector => [{ innerText: selector.includes('artist') ? 'Artist' : '3:40' }],
  };
  const grid = { ...visible, getAttribute: () => '20', querySelectorAll: () => [row] };
  const document = { visibilityState: 'visible', querySelector: selector =>
    selector === 'main h1' ? { innerText: 'List' } : grid };
  const location = new URL('https://open.spotify.com/playlist/' + 'P'.repeat(22));
  runInNewContext(readFileSync(new URL('../spotify-browser/player.js', import.meta.url), 'utf8'), {
    URL, document, location, chrome: { runtime: { id: 'fixture', onMessage: { addListener(fn) { handler = fn; } } } },
  });
  const read = () => new Promise(resolve => handler({ type: 'potok-spotify', step: 'previewRows',
    expires: Date.now() + 5000 }, { id: 'fixture' }, resolve));
  const { data } = await read();
  assert.equal(data.total, 19);
  assert.deepEqual(JSON.parse(JSON.stringify(data.rows)), [
    { id: null, artist: 'Artist', title: 'Fixture', album: '', duration: 220000, unavailable: true, position: 8 },
  ]);
  document.visibilityState = 'hidden';
  assert.equal((await read()).data.error, true);
});

test('Preview popup copies its own ID only on click and labels explicit confirmation in RU/EN', async () => {
  const script = readFileSync(new URL('../spotify-browser/preview-id.js', import.meta.url), 'utf8');
  for (const lang of ['ru', 'en']) {
    const html = readFileSync(new URL('../spotify-browser/popup' + (lang === 'ru' ? '' : '.en') + '.html', import.meta.url), 'utf8');
    assert.match(html, /type="button" id="copy-id"/);
    assert.match(html, /src="preview-id.js"/);
    const id = 'abcdefghijklmnop'.repeat(2);
    const writes = [];
    const nodes = new Map();
    function querySelector(name) {
      if (!nodes.has(name)) nodes.set(name, { textContent: 'Spotify', addEventListener(event, fn) { this[event] = fn; } });
      return nodes.get(name);
    }
    runInNewContext(script, { document: { documentElement: { lang }, querySelector },
      chrome: { runtime: { id } }, navigator: { clipboard: { writeText(value) {
        writes.push(value);
        if (writes.length > 1) throw Error('denied');
      } } } });
    assert.deepEqual(writes, []);
    await querySelector('#copy-id').click();
    assert.deepEqual(writes, [id]);
    assert.ok(querySelector('#id-hint').textContent.includes(id));
    await querySelector('#copy-id').click();
    assert.ok(querySelector('#id-hint').textContent.includes(id));
    const field = querySelector('#code');
    field.value = 'preview:fixture';
    field.input();
    assert.equal(querySelector('#pair button').textContent, lang === 'ru' ? 'Связать Preview' : 'Link Preview');
    field.value = 'electron';
    field.input();
    assert.equal(querySelector('#pair button').textContent, 'Spotify');
  }
});
