import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorize, makeProvider } from '../lib/providers.mjs';
import { applyNativePlan, applyNativeSuccessor, bindNativeWrite, verifyNativePlan } from '../lib/native-write.mjs';
import { writeCheckpoints } from '../lib/write-checkpoint.mjs';

test('native Spotify write safety with official client and synthetic transport', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'potok-reverse-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const scopes = new URL(authorize('spotify', 'http://127.0.0.1:4317', 'a'.repeat(32))).searchParams.get('scope');
  const targetId = 'P'.repeat(22);
  const ids = Array.from({ length: 102 }, (_, i) => String(i).padStart(22, '0'));
  const selection = [...ids, ids[1], null];
  const journal = writeCheckpoints(profile, true);
  const from = { current: () => ({ userId: 'source' }), playlists: async () => [{ id: 'list' }] };
  const account = { userId: 'owner', accessToken: 'fixture', clientId: 'a'.repeat(32), expiresAt: Date.now() + 600000 };
  const official = makeProvider('spotify', () => account);
  const to = { current: () => account, official, async playlists() {
    const identity = await official.profile({ requirePremium: true });
    assert.equal(identity.userId, account.userId);
    return official.playlists();
  } };
  const body = { revision: 1, targetId, confirmed: true };
  for (const mode of ['scope', 'unknown', 'free', 'foreign', 'stop', 'switch', 'limited', 'lost',
    'success', 'successor', 'revoked', 'downgrade', 'laterLimit']) {
    const limited = mode === 'limited' || mode === 'laterLimit';
    const draft = { id: randomUUID(), source: 'youtube', sourceId: 'list', dest: 'spotify', targetId,
      status: 'ready', expiresAt: Date.now() + 600000, rows: selection.map(id => ({ track: {}, options: [{ id }] })),
      review: { sequence: 1, choices: { ...selection } } };
    const job = { profile, draft, from, to, check() {} };
    account.grantedScope = mode === 'scope' ? scopes.replace('playlist-modify-public', '') : scopes;
    const present = [ids[0]], batches = [];
    let owner = mode === 'foreign' ? 'other' : 'owner';
    const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
      const { origin, pathname, searchParams } = new URL(url);
      assert.equal(origin, 'https://api.spotify.com');
      if (pathname === '/v1/me') return Response.json({ id: 'owner',
        product: mode === 'unknown' ? undefined : mode === 'free' || (mode === 'downgrade' && batches.length) ? 'free' : 'premium' });
      if (pathname === '/v1/me/playlists') return Response.json({ items: [
        { id: targetId, owner: { id: owner }, items: { total: present.length } },
      ] });
      assert.equal(pathname, '/v1/playlists/' + targetId + '/items');
      if (options.method === 'GET') {
        const offset = Number(searchParams.get('offset'));
        const items = present.slice(offset, offset + 50).map(id => ({ item: { id, type: 'track', name: 'Fixture' } }));
        return Response.json({ items, offset, total: present.length, next: offset + items.length < present.length });
      }
      const batch = JSON.parse(options.body).uris.map(uri => uri.slice('spotify:track:'.length));
      batches.push(batch);
      if (mode === 'limited' || (mode === 'laterLimit' && batches.length === 2))
        return Response.json({}, { status: 429, headers: { 'Retry-After': '60' } });
      present.push(...batch);
      if (mode === 'stop') draft.stopRequested = true;
      if (mode === 'switch') account.userId = 'other';
      if (mode === 'revoked') owner = 'other';
      if (mode === 'lost') throw Error('Lost reply');
      return Response.json({ snapshot_id: 'fixture' });
    });
    const apply = () => applyNativePlan(job, body, journal, current => current === job);
    if (mode === 'successor') {
      const binding = bindNativeWrite(job, body, () => {});
      draft.accounts = binding.accounts;
      draft.target = { id:targetId };
      journal.begin(draft, new Set(ids.slice(1)), null, binding);
      const run = () => applyNativeSuccessor(journal, profile, draft.id, { ...body, ids:ids.slice(1) },
        provider => provider === 'spotify' ? to : from, () => {});
      const child = await run();
      assert.deepEqual(child.batches.map(b => [b.state, b.ids.length]), [['accepted',100],['accepted',1]]);
      await assert.rejects(run(), { status:409 });
      const report = await verifyNativePlan(writeCheckpoints(profile, true), profile, draft.id, targetId,
        provider => provider === 'spotify' ? to : from);
      assert.equal(report.saved.successor.accepted, 101);
      assert.deepEqual(report.missing, []);
      assert.equal(report.saved.rows[1].continuation, 'accepted');
      assert.equal(report.saved.rows[102].outcome, 'duplicate');
      assert.equal(report.saved.rows[102].continuation, undefined);
      assert.deepEqual(batches.flat(), ids.slice(1));
    } else if (['scope', 'unknown', 'free', 'foreign'].includes(mode)) {
      await assert.rejects(apply(), { status: 403 });
      assert.deepEqual(batches, []);
    } else {
      if (limited) await assert.rejects(apply(), { status: 429, retryAfter: 60 });
      else if (mode === 'stop' || mode === 'switch') await assert.rejects(apply(), { status: 409 });
      else if (mode === 'revoked' || mode === 'downgrade') await assert.rejects(apply(), { status: 403 });
      else assert.equal((await apply()).status, mode === 'lost' ? 'partial' : 'done');
      account.userId = owner = 'owner';
      const reopen = () => verifyNativePlan(writeCheckpoints(profile, true), profile, draft.id, targetId,
        provider => provider === 'spotify' ? to : from);
      if (limited) await assert.rejects(reopen(), { status: 429 });
      else if (mode === 'downgrade') await assert.rejects(reopen(), { status: 403 });
      else assert.deepEqual((await reopen()).missing, mode === 'success' ? [] : [ids[101]], mode);
      await assert.rejects(apply(), { status: 409 });
      const two = mode === 'success' || mode === 'laterLimit';
      assert.deepEqual(batches.map(batch => batch.length), two ? [100, 1] : [100], mode);
      assert.deepEqual(batches.flat(), ids.slice(1, two ? 102 : 101));
    }
    mock.mock.restore();
  }
});
