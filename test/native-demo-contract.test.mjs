import test from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('native demo reads localized playlists with stable IDs without configured accounts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'potok-native-'));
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
  async function get(path, status = 200, host = '127.0.0.1:4317') {
    let code, body;
    await handle({ method: 'GET', url: '/api/' + path, headers: { host } }, {
      writeHead(value) { code = value; },
      end(data) { body = JSON.parse(data); },
    });
    assert.equal(code, status, path);
    return body;
  }

  const status = await get('status?demo=1');
  assert.equal(typeof status.version, 'string');
  for (const [provider, id, count, ru, en] of [
    ['spotify', 'sp-slow', 8, 'Тихий час', 'Quiet Hour'],
    ['youtube', 'yt-night', 7, 'Ночное радио', 'Night Radio'],
  ]) {
    assert.equal(status.configured[provider], false);
    assert.equal(status.accounts[provider].name, 'Демо-библиотека');
    const path = 'playlists?demo=1&provider=' + provider;
    const original = await get(path);
    const translated = await get(path + '&lang=en');
    const counts = rows => rows.map(row => [row.id, row.count]).sort();
    assert.deepEqual(counts(original), counts(translated));
    for (const [rows, name] of [[original, ru], [translated, en]]) {
      const selected = rows.find(row => row.id === id);
      assert.equal(selected?.name, name);
      assert.equal(selected.count, count);
    }
  }
  assert.ok((await get('playlists?demo=1', 400)).error);
  assert.ok((await get('playlists?demo=1&provider=unknown&lang=en', 400)).error);
  assert.ok((await get('status?demo=1', 403, 'localhost:4317')).error);
});
