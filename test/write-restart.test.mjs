import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Server } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCheckpoints } from '../lib/write-checkpoint.mjs';

for (const scenario of ['stop between batches', 'partial batch', 'fresh', 'delayed visibility', 'stopped', 'expired', 'changed account', 'already resumed']) {
  test('restart after Spotify accepted a write without replying: ' + scenario, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'potok-restart-'));
    const previous = process.env.POTOK_DATA_DIR;
    process.env.POTOK_DATA_DIR = dir;
    t.after(() => {
      if (previous === undefined) delete process.env.POTOK_DATA_DIR;
      else process.env.POTOK_DATA_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    });
    const large = scenario === 'stop between batches';
    const ids = large ? Array.from({ length: 632 }, (_, i) => String(i).padStart(22, '0')) : ['A'.repeat(22), 'B'.repeat(22)];
    const rows = ids.map(id => {
      const track = { id, title: id, artist: 'Artist' };
      return { track, match: track, options: [track], status: 'matched' };
    });
    const draft = { id: 'job', demo: false, source: 'csv', dest: 'spotify', accounts: { spotify: 'owner' },
      status: 'applying', target: { id: 'list' }, targetId: 'list', progress: { phase: 'writing' },
      expiresAt: Date.now() + 60000, rows, total: 2, added: 0, outcomes: ['unverified', 'unverified'],
      stopRequested: scenario === 'stopped' };
    const account = { userId: scenario === 'changed account' ? 'other' : 'owner',
      accessToken: 'stub', expiresAt: Date.now() + 3600000 };
    if (large) Object.assign(draft, { status: 'ready', total: ids.length, outcomes: undefined, schemaVersion: 1 });
    const checkpoint = !large && writeCheckpoints(dir).begin(draft, new Set(ids), scenario === 'already resumed' ? {} : null);
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ accounts: { spotify: account }, pairs: [], drafts: { job: draft } }));
    const partialBatch = scenario === 'partial batch';
    if (!large) checkpoint.sending(partialBatch ? ids : [ids[0]]);
    // The provider accepted A, but the process stopped before received() or a new draft save.
    const present = [ids[0]];
    if (scenario === 'expired') {
      const file = join(dir, 'write-job.json');
      const saved = JSON.parse(readFileSync(file));
      saved.at -= 16 * 60000;
      writeFileSync(file, JSON.stringify(saved));
    }
    let delayed = partialBatch || scenario === 'delayed visibility';
    const calls = [], samples = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const path = new URL(url).pathname;
      calls.push([options.method, path]);
      if (path === '/v1/me/playlists') return Response.json({ items: [
        { id: 'list', name: 'Test', owner: { id: account.userId }, items: { total: delayed ? 0 : present.length } }
      ] });
      assert.equal(path, '/v1/playlists/list/items');
      if (options.method === 'POST') {
        if (large) {
          const { progress, writeProgress } = (await request()).body;
          samples.push([progress.phase, progress.done, progress.total, writeProgress.responded]);
          if (samples.length === 2) {
            // The second provider reply is still in flight when the client asks to quit.
            const stop = await request('/stop', {});
            assert.equal(stop.status, 202);
            assert.equal(stop.body.status, 'applying');
            assert.equal(stop.body.stopRequested, true);
            assert.equal(isBusy(), true);
            assert.equal(stop.body.writeProgress.responded, 100);
          }
        }
        present.push(...JSON.parse(options.body).uris.map(uri => uri.split(':').at(-1)));
        return Response.json({});
      }
      if (delayed) {
        delayed = false;
        return Response.json({ total: 0, items: [] });
      }
      return Response.json({ total: present.length, items: present.map(id => ({
        item: { id, type: 'track', name: id, artists: [{ name: 'Artist' }] }
      })) });
    });
    let request, isBusy;
    t.mock.method(Server.prototype, 'listen', function (port, host, ready) {
      const handler = this.listeners('request')[0];
      request = (action = '', body) => new Promise(resolve => handler(Object.assign(
        Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
          url: '/api/drafts/job' + action, method: body ? 'POST' : 'GET',
          headers: { host: host + ':' + port, 'content-type': 'application/json' }
        }), {
        writeHead(status) { this.status = status; },
        end(data) { resolve({ status: this.status, body: JSON.parse(data) }); },
      }));
      ready();
      return this;
    });
    async function restart(n) {
      ({ isBusy } = await import('../server.mjs?restart=' + encodeURIComponent(scenario) + n));
      // All provider replies are synchronous promises. Drain the startup job.
      await new Promise(resolve => setImmediate(resolve));
      return request();
    }
    const { status, body } = await restart(1);
    async function settle(action, payload) {
      assert.equal((await request(action, payload)).status, 202);
      await new Promise(resolve => setImmediate(resolve));
      return (await request()).body;
    }
    if (large) {
      const stopped = await settle('/apply', { choices: { 631: null } });
      assert.equal(stopped.status, 'partial', stopped.error);
      assert.deepEqual(samples, [['writing', 0, 630, 0], ['writing', 100, 630, 100]]);
      assert.deepEqual(present, ids.slice(0, 201));
      assert.equal(stopped.progress.done, 200);
      assert.equal(stopped.writeProgress, undefined);
      assert.equal(isBusy(), false);
      const reopened = (await restart(2)).body;
      assert.equal(reopened.status, 'partial');
      assert.deepEqual(reopened.outcomes, stopped.outcomes);
      assert.deepEqual(reopened.choices, stopped.choices);
      assert.deepEqual(present, ids.slice(0, 201));
      const verified = await settle('/verify', {});
      const expected = n => ['existing', ...Array(n).fill('added'), ...Array(630 - n).fill('unverified'), 'skipped'];
      assert.equal(verified.added, 200);
      assert.deepEqual(verified.outcomes, expected(200));
      const retry = Array.from({ length: 430 }, (_, i) => 201 + i);
      const finished = await settle('/apply', { retry });
      assert.equal(finished.status, 'done', finished.error);
      assert.deepEqual(samples.slice(2), [0, 100, 200, 300, 400].map(n => ['writing', n, 430, n]));
      assert.equal(finished.added, 630);
      assert.deepEqual(finished.outcomes, expected(630));
      assert.deepEqual(present, ids.slice(0, 631));
      return;
    }
    if (partialBatch) {
      // Both IDs were sent, only A was accepted, and the first read was stale.
      assert.equal(body.status, 'partial', body.error);
      assert.deepEqual(body.outcomes, ['unverified', 'unverified']);
      const verified = await settle('/verify', {});
      assert.deepEqual(verified.outcomes, ['added', 'unverified']);
      assert.ok(calls.every(([method]) => method === 'GET'));
      const finished = await settle('/apply', { retry: [1] });
      assert.equal(finished.status, 'done', finished.error);
      assert.deepEqual(finished.outcomes, ['added', 'added']);
      assert.deepEqual(present, ids);
      assert.equal(calls.filter(([method]) => method === 'POST').length, 1);
      calls.length = 0;
      assert.equal((await restart(2)).body.status, 'done');
      assert.deepEqual(calls, []);
      return;
    }
    if (scenario !== 'fresh' && scenario !== 'delayed visibility') {
      assert.deepEqual(calls, []);
      if (scenario === 'changed account') assert.equal(status, 409);
      else {
        assert.equal(body.status, 'partial');
        assert.ok(body.error);
      }
      return;
    }
    assert.equal(body.status, 'done', body.error);
    assert.equal(body.added, 2);
    assert.deepEqual(body.outcomes, ['added', 'added']);
    assert.equal(body.events.filter(event => event.status === 'resuming').length, 1);
    assert.deepEqual(present, ids);
    assert.deepEqual(calls.filter(([, path]) => path.endsWith('/items')).map(([method]) => method),
      ['GET', 'POST', 'GET']);
    calls.length = 0;
    const again = await restart(2);
    assert.equal(again.body.status, 'done');
    assert.deepEqual(again.body.outcomes, body.outcomes);
    assert.deepEqual(calls, []);
  });
}
