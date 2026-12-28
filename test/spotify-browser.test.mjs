import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spotifyBrowser } from '../lib/spotify-browser.mjs';
import { spotifyQuery, manualSearch, queryKey, keyFor } from '../lib/spotify-search.mjs';
import { parseSpotifyBrowserTrack } from '../lib/parser-spotify.mjs';
import { rankCandidates } from '../lib/tracks.mjs';

const spotifyId = 'SP00000000000000000001';
const playlistId = 'SP00000000000000000100';

test('Spotify browser bridge binds to the account, registers an owned playlist and verifies write receipts', async () => {
  let config;
  let account;
  const bridge = spotifyBrowser(() => config, next => { config = next; }, () => account);
  const code = bridge.start('http://127.0.0.1:4317').code;
  const key = `Bearer ${new URL(code).hash.slice(1)}`;
  assert.throws(() => bridge.hello('Bearer invalid'), /Код подключения/);
  bridge.hello(key);
  assert.equal(bridge.online(), true);

  const complete = async (result, method, data, owner) => {
    const job = await bridge.next(key);
    assert.equal(job.method, method);
    assert.deepEqual(job.data, data);
    assert.equal(job.account, owner);
    bridge.result(key, { id: job.id, data: result });
  };
  const connection = bridge.profile();
  await complete({ userId: 'owner1', name: 'Owner' }, 'profile', {}, null);
  account = await connection;
  assert.equal(account.kind, 'browser');

  const url = `https://open.spotify.com/playlist/${playlistId}?si=anything`;
  const shared = bridge.register(url);
  await complete({ id: playlistId, owner: 'other', name: 'Other' }, 'playlist', { id: playlistId }, 'owner1');
  assert.equal((await shared).writable, false);
  await assert.rejects(bridge.provider.add(playlistId, [spotifyId], () => {}), /свои плейлисты/);

  const denied = bridge.provider.playlist(playlistId, true);
  const deniedCheck = assert.rejects(denied, /Для записи/);
  await complete({ id: playlistId, owner: 'other', name: 'Other' }, 'playlist', { id: playlistId, writable: true }, 'owner1');
  await deniedCheck;
  assert.equal((await bridge.provider.playlists())[0].writable, false);

  const register = bridge.register(url);
  await complete({ id: playlistId, owner: 'owner1', name: 'My playlist', count: 15 }, 'playlist', { id: playlistId }, 'owner1');
  assert.equal((await register).name, 'My playlist');
  assert.equal((await register).writable, true);
  assert.equal((await bridge.provider.playlists())[0].id, playlistId);

  const updates = [];
  const reading = bridge.provider.tracks(playlistId, { onProgress: (done, total) => updates.push([done, total]) });
  const job = await bridge.next(key);
  assert.equal(job.method, 'tracks');
  bridge.progress(key, { id: job.id, done: 28, total: 506 });
  bridge.progress(key, { id: job.id, done: 25, total: 506 });
  bridge.progress(key, { id: job.id, done: 507, total: 506 });
  bridge.progress(key, { id: job.id, done: 506, total: 506 });
  bridge.result(key, { id: job.id, data: [{ id: spotifyId }] });
  assert.equal((await reading)[0].id, spotifyId);
  assert.deepEqual(updates, [[28, 506], [506, 506]]);

  const added = [];
  const write = bridge.provider.add(playlistId, [spotifyId], id => added.push(id));
  await complete({ id: spotifyId, playlistId, added: true }, 'add', { id: playlistId, trackId: spotifyId }, 'owner1');
  await write;
  assert.deepEqual(added, [spotifyId]);

  const unconfirmed = bridge.provider.add(playlistId, [spotifyId], id => added.push(id));
  const unconfirmedCheck = assert.rejects(unconfirmed, /не подтвердил добавление/);
  await complete({ id: spotifyId, playlistId: 'another playlist', added: true }, 'add', { id: playlistId, trackId: spotifyId }, 'owner1');
  await unconfirmedCheck;
  assert.equal(added.length, 1);
  const failed = [];
  const secondId = 'SP00000000000000000002';
  const continueWriting = bridge.provider.add(playlistId, [spotifyId, secondId], id => added.push(id), id => failed.push(id));
  const firstWrite = await bridge.next(key);
  bridge.result(key, { id: firstWrite.id, error: 'Spotify не подтвердил запись. Поток перечитает плейлист при повторном переносе.' });
  await complete({ id: secondId, playlistId, added: true }, 'add', { id: playlistId, trackId: secondId }, 'owner1');
  await continueWriting;
  assert.deepEqual(failed, [spotifyId]);
  assert.deepEqual(added, [spotifyId, secondId]);
  bridge.cancel();
  assert.equal(bridge.online(), false);
});

test('manual Spotify search promotes a credited recording only for the original query', async () => {
  const source = { provider:'youtube', title:'Orbit 42 (feat. Zeta77)', artist:'Nova33', duration:182000 };
  const query = source.title + ' ' + source.artist;
  const rows = [
    ['Orbit 42', 'Other55', 248000], ['Else 17', 'Nova33', 182100],
    ['Away 29', 'Other55', 119000], ['Orbit 42', 'Nova33; Zeta77', 182000]
  ].map(([title, artist, duration], i) => ({ id:String(i+1).repeat(22), title, artist, duration }));
  const ids = rows.map(t => t.id);
  const calls = [];
  const client = { async search(input) {
    calls.push(spotifyQuery(input));
    return rows.map(row => parseSpotifyBrowserTrack(row));
  }};
  const results = await manualSearch(client, source, query, 'spotify');
  assert.deepEqual(calls, [query]);
  assert.deepEqual(results.map(t => t.id), [ids[3], ...ids.slice(0, 3)]);
  assert.equal(rankCandidates(source, results.slice(1), 'spotify').match, null);
  const custom = await manualSearch(client, source, 'Orbit 42', 'spotify');
  assert.deepEqual(custom.map(t => t.id), ids);
  assert.deepEqual(calls, [query, 'Orbit 42']);
});

test('manual Spotify guest fallback uses one distinct query and respects rate limits', async () => {
  const source = { provider:'youtube', title:'Orbit 42 (Feat. Zeta77)', artist:'Nova33', duration:182000 };
  const query = spotifyQuery(source);
  const plain = { ...source, title:'Orbit 42' };
  assert.notEqual(queryKey(source), queryKey(plain));
  assert.notEqual(keyFor(source), keyFor(plain));
  const weak = [
    { ...plain, id:'1'.repeat(22), artist:'Other55', duration:248000 },
    { ...plain, id:'2'.repeat(22), title:'Else 17' }
  ];
  const exact = { ...plain, id:'4'.repeat(22), artist:'Nova33; Zeta77' };
  const calls = [];
  const limited = Object.assign(new Error('Retry-After: 60'), { status:429 });
  let blocked;
  const client = { async search(input) {
    const q = spotifyQuery(input);
    calls.push(q);
    if (q === blocked) throw limited;
    return q === query ? weak : [weak[1], { ...exact, id:'3'.repeat(22), title:'Orbit 42 (Live)' }, exact];
  }};
  assert.equal(rankCandidates(source, weak, 'spotify').match, null);
  const results = await manualSearch(client, source, query, 'spotify');
  assert.deepEqual(calls, [query, 'Orbit 42 Nova33']);
  assert.deepEqual(results, [exact, ...weak]);
  for (blocked of [query, 'Orbit 42 Nova33']) {
    calls.length = 0;
    await assert.rejects(manualSearch(client, source, query, 'spotify'), error => error === limited);
    assert.deepEqual(calls, blocked === query ? [query] : [query, blocked]);
  }
});
