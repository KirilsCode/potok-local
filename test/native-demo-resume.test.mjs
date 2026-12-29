import test from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';

test('demo draft stops, resumes matching and transfers once in original order', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'potok-resume-'));
  const env = process.env;
  process.env = { PORT: '4317', POTOK_DATA_DIR: dir };
  t.after(async () => {
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  });
  let handle;
  t.mock.method(Server.prototype, 'listen', function () {
    handle = this.listeners('request')[0];
    return this;
  });
  await import('../server.mjs');
  const request = (path, body, status = body ? 202 : 200) => new Promise((resolve, reject) => {
    handle({
      method: body ? 'POST' : 'GET', url: '/api/drafts' + path + '?demo=1',
      headers: { host: '127.0.0.1:4317', 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); }
    }, {
      writeHead(code) { if (code !== status) reject(new Error(path + ' HTTP ' + code)); },
      end(data) { resolve(JSON.parse(data)); }
    }).catch(reject);
  });
  const targetId = 'sp-city';
  const start = await request('', { source: 'youtube', sourceId: 'yt-night', dest: 'spotify', targetId });
  const path = '/' + start.id;
  // Interleave requests at the handler boundary before the in-memory demo finishes.
  await request(path + '/stop', {});
  const snapshot = async () => { await setImmediate(); return request(path); };
  const paused = await snapshot();
  assert.equal(paused.status, 'paused');
  assert.equal(paused.canResume, true);
  await request(path + '/resume', { choices: {} });
  const ready = await snapshot();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.processed, 7);
  assert.equal(ready.targetId, targetId);
  const target = async () => JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))
    .demo.spotify.find(item => item.id === targetId).ids;
  const before = await target();
  await request(path + '/apply', { choices: { 1: null } });
  const done = await snapshot();
  assert.equal(done.status, 'done');
  assert.equal(done.added, 6);
  await request(path + '/resume', {}, 409);
  await request(path + '/apply', { choices: {} }, 409);
  const after = await target();
  assert.deepEqual(after, [...before, ...ready.rows.filter((_, i) => i !== 1).map(row => row.match.id)]);
  assert.equal(new Set(after).size, after.length);
});
