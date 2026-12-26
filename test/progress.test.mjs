import assert from 'node:assert/strict';
import { Server } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { parseCsv } from '../lib/tracks.mjs';

test('Spotify sync reads the full playlist, retries stale searches and reports progress to CSV', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'potok-progress-'));
  const oldDataDir = process.env.POTOK_DATA_DIR;
  const oldPort = process.env.PORT;
  process.env.POTOK_DATA_DIR = dir;
  process.env.PORT = '4317';
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.POTOK_DATA_DIR;
    else process.env.POTOK_DATA_DIR = oldDataDir;
    if (oldPort === undefined) delete process.env.PORT;
    else process.env.PORT = oldPort;
    await rm(dir, { recursive: true, force: true });
  });

  const id = 'SP00000000000000000100';
  const token = 'c'.repeat(48);
  const tracks = Array.from({ length: 506 }, (_, i) => ({
    id: 'SP' + String(i).padStart(20, '0'), title: `Track ${i}`, artist: 'Example',
  }));
  await writeFile(join(dir, 'state.json'), JSON.stringify({
    accounts: {
      spotify: { userId: 'test-spotify', kind: 'browser' },
      youtube: { userId: 'test-youtube', accessToken: 'test', expiresAt: Date.now() + 3_600_000 },
    },
    spotifyBrowser: { token, playlists: [{ id, name: 'Test 506', writable: true, count: 506 }] },
    pairs: [{
      id: 'test-pair', demo: false, names: { spotify: 'Test', youtube: 'Test' },
      playlists: { spotify: id, youtube: 'test-yt-playlist' }, mode: 'youtube', hours: 0,
      accounts: { spotify: 'test-spotify', youtube: 'test-youtube' },
      misses: { spotify: {}, youtube: { newYouTube1: Date.now() } },
    }],
  }));

  let handler;
  t.mock.method(Server.prototype, 'listen', function (_port, _host, onListening) {
    handler = this.listeners('request')[0];
    onListening();
    return this;
  });
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.equal(url.hostname, 'www.googleapis.com');
    const videoIds = ['testYouTube', 'newYouTube1'];
    const responses = {
      '/youtube/v3/playlists': { items: [{ id: 'test-yt-playlist', snippet: { title: 'Test' }, contentDetails: { itemCount: 2 } }] },
      '/youtube/v3/playlistItems': { items: videoIds.map(videoId => ({ contentDetails: { videoId } })), pageInfo: { totalResults: 2 } },
      '/youtube/v3/videos': { items: videoIds.map((id, i) => ({
        id, snippet: { categoryId: '10', title: i ? 'New track' : 'Track 0', channelTitle: 'Example - Topic' },
      })) },
    };
    assert.ok(responses[url.pathname]);
    return Response.json(responses[url.pathname]);
  });
  await import('../server.mjs');
  const request = (url, body) => new Promise((resolve, reject) => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.url = url;
    req.method = body ? 'POST' : 'GET';
    req.headers = { host: '127.0.0.1:4317', authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const res = {
      writeHead(status, headers) { this.status = status; this.type = headers['Content-Type']; },
      end(content) {
        const value = this.type.startsWith('application/json') ? JSON.parse(content) : content;
        if (this.status >= 400) reject(new Error(value.error));
        else resolve(value);
      },
    };
    void handler(req, res);
  });
  const bridge = (path, body = {}) => request(`/bridge/spotify/${path}`, body);
  async function playlistInfo() {
    const { job } = await bridge('next');
    assert.equal(job.method, 'playlist');
    await bridge('result', { id: job.id, data: { id, name: 'Test 506', owner: 'test-spotify', count: tracks.length } });
  }
  async function reading(getProgress, phase = 'reading') {
    const { job } = await bridge('next');
    assert.equal(job.method, 'tracks');
    for (const done of [28, tracks.length]) {
      await bridge('progress', { id: job.id, done, total: tracks.length });
      assert.deepEqual(await getProgress(), { phase, provider: 'spotify', done, total: tracks.length });
    }
    await bridge('result', { id: job.id, data: tracks });
  }
  async function finished(readJob) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const job = await readJob();
      if (!job.running) return job;
      await setImmediate();
    }
    assert.fail('Job did not finish');
  }

  await bridge('hello');
  assert.equal((await request('/api/pairs/test-pair/run', {})).running, true);
  await playlistInfo();
  await reading(async () => (await request('/api/pairs'))[0].progress);
  const { job: search } = await bridge('next');
  assert.equal(search.method, 'search');
  assert.equal(search.data.query, 'New track Example');
  const newTrack = { id: 'SP00000000000000001000', title: 'New track', artist: 'Example' };
  await bridge('result', { id: search.id, data: [newTrack] });
  const { job: add } = await bridge('next');
  assert.equal(add.method, 'add');
  assert.equal((await request('/api/pairs'))[0].progress.track, 'New track — Example');
  assert.equal(add.data.trackId, newTrack.id);
  await bridge('result', { id: add.id, data: { id: newTrack.id, playlistId: id, added: true } });
  tracks.push(newTrack);
  await playlistInfo();
  await reading(async () => (await request('/api/pairs'))[0].progress, 'verifying');
  const pair = await finished(async () => (await request('/api/pairs'))[0]);
  assert.deepEqual(pair.last.errors, []);
  assert.equal(pair.last.added.spotify, 1);
  assert.equal(pair.last.skipped, 0);
  assert.deepEqual(pair.last.outcomes.youtube, ['existing','added']);

  const job = await request('/api/exports', { provider: 'spotify', playlistId: id });
  assert.equal(job.running, true);
  await playlistInfo();
  await reading(async () => (await request(`/api/exports/${job.id}`)).progress);
  assert.equal((await finished(() => request(`/api/exports/${job.id}`))).error, undefined);
  assert.equal(parseCsv(await request(`/api/exports/${job.id}/file`)).length, 507);
});
