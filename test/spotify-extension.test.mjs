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
  runInNewContext(source.replace("import { connectYoutube } from './youtube-connect.js';", 'const connectYoutube = () => {};')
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

test('Preview popup confirms only the local challenge, independent of Electron storage', async () => {
  const { chromePairing } = await import('../lib/native-session.mjs');
  let now = 0, handler;
  const link = chromePairing(() => now);
  const origin = 'http://127.0.0.1:4317';
  const id = 'a'.repeat(32);
  const getURL = file => 'chrome-extension://' + id + '/' + file;
  const event = { addListener() {} };
  const source = readFileSync(new URL('../spotify-browser/background.js', import.meta.url), 'utf8');
  runInNewContext(source.replace(/^import .*$/m, '').replace('export async function execute', 'async function execute'), {
    URL, AbortSignal,
    chrome: { runtime: { getURL, onMessage: { addListener(fn) { handler = fn; } }, onInstalled: event, onStartup: event },
      alarms: { onAlarm: event } },
    fetch: async (url, options) => {
      assert.equal(url, origin + '/bridge/preview/hello');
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
});
