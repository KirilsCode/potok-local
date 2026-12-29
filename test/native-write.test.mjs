import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, symlinkSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { reconcile } from '../lib/potok-engine.mjs';
import { applyNativePlan, bindNativeWrite } from '../lib/native-write.mjs';
import { appendTracks } from '../lib/operations.mjs';
import { writeCheckpoints } from '../lib/write-checkpoint.mjs';

test('native binding pins both accounts and journals only missing IDs until a grant changes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'potok-binding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const journal = writeCheckpoints(dir, true);
  const source = { userId: 'source' };
  const dest = { userId: 'owner', grantedScope: 'https://www.googleapis.com/auth/youtube.force-ssl' };
  const draft = { id: randomUUID(), source: 'spotify', sourceId: 'list', dest: 'youtube',
    targetId: 'target', target: { id: 'target' },
    rows: ['A', 'B', 'A', 'C'].map(id => ({ track: {}, options: [{ id }] })),
    review: { sequence: 4, choices: { 0: 'A', 1: 'B', 2: 'A', 3: 'C' } } };
  const sent = [];
  const official = {
    async add(target, ids, added, _, context) {
      assert.equal(target, 'target');
      for (const id of ids) {
        context.beforeWrite(id);
        assert.ok(journal.load(draft, binding).attempted.includes(id));
        sent.push(id);
        added(id);
        source.userId = 'changed';
      }
    },
  };
  const job = { draft, from: { current: () => source }, to: { current: () => dest, official } };
  const binding = bindNativeWrite(job, { targetId: 'target', revision: 4, confirmed: true }, () => {});
  draft.accounts = binding.accounts;
  assert.deepEqual(draft.accounts, { spotify: 'source', youtube: 'owner' });
  assert.deepEqual(binding.selectedIds, ['A', 'B', 'C']);
  const checkpoint = journal.begin(draft, new Set(binding.selectedIds), null, binding);
  const file = join(dir, 'write-' + draft.id + '.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const again = () => bindNativeWrite(job, { targetId: 'target', revision: 4, confirmed: true }, () => {});
  const begin = (store, copy) => store.begin(copy, new Set(binding.selectedIds), null, again());
  assert.throws(() => begin(journal, draft), { code: 'EEXIST' });
  assert.throws(() => begin(journal, { ...draft, id: '../escape' }), /Invalid native/);
  const submit = target => appendTracks(binding.client, target, [{ id: 'A' }], binding.selectedIds,
    checkpoint.received, undefined, undefined, { beforeWrite: (...batch) => checkpoint.sending(batch) });
  await assert.rejects(submit('other'), { status: 409 });
  for (const [object, key] of [[dest, 'userId'], [draft.review, 'sequence'], [draft, 'targetId']]) {
    const previous = object[key];
    object[key] = 'changed';
    await assert.rejects(submit('target'), { status: 409 });
    object[key] = previous;
  }
  await assert.rejects(submit('target'), { status: 409 });
  source.userId = 'source';
  await assert.rejects(submit('target'), { status: 409 });
  assert.deepEqual(sent, ['B']);
  assert.deepEqual(journal.load(draft, binding).attempted, ['B']);
  assert.deepEqual(journal.load(draft, binding).responded, ['B']);

  const restart = writeCheckpoints(dir, true);
  const saved = JSON.parse(JSON.stringify(draft));
  journal.clear(draft);
  assert.throws(() => begin(restart, saved), { code: 'EEXIST' });
  const reopened = bindNativeWrite({ ...job, draft: saved },
    { targetId: 'target', revision: 4, confirmed: true }, () => {});
  const snapshot = restart.load(saved, reopened);
  assert.deepEqual(snapshot.responded, ['B']);
  const readTarget = async id => {
    assert.equal(id, 'target');
    return [{ id: 'A' }, { id: 'B' }];
  };
  const observed = await readTarget(reopened.targetId);
  assert.deepEqual(reconcile(snapshot.attempted, observed), []);
  assert.deepEqual(reconcile(reopened.selectedIds, observed), ['C']);
  assert.deepEqual(sent, ['B']);
  for (const patch of [{ review: { sequence: 5 } }, { accounts: { ...saved.accounts, spotify: 'other' } }, { targetId: 'other' }]) {
    assert.equal(restart.load({ ...saved, ...patch }, again()), undefined);
  }
  draft.review.sequence++;
  assert.equal(restart.load(saved, binding), undefined);
  draft.review.sequence--;
  const outside = join(dir, 'sentinel');
  writeFileSync(outside, 'keep');
  unlinkSync(file);
  symlinkSync(outside, file);
  assert.equal(restart.load(saved, binding), undefined);
  assert.throws(() => begin(restart, saved), { code: 'EEXIST' });
  unlinkSync(file);
  symlinkSync(outside, file + '.tmp');
  assert.throws(() => begin(restart, saved), { code: 'EEXIST' });
  assert.equal(readFileSync(outside, 'utf8'), 'keep');
});

test('native plan precedes the first packet and reconciles a lost response without replay', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'potok-plan-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const journal = writeCheckpoints(profile, true);
  const draft = { id: randomUUID(), source: 'spotify', sourceId: 'list', dest: 'youtube',
    targetId: 'target', status: 'ready', expiresAt: Date.now() + 60000,
    rows: ['A', 'B', 'C'].map(id => ({ track: {}, options: [{ id }] })),
    review: { sequence: 3, choices: { 0: 'A', 1: 'B', 2: 'C' } } };
  const body = { targetId: 'target', revision: 3, confirmed: true };
  const tracks = [{ id: 'A' }];
  const sent = [];
  const file = join(profile, 'write-' + draft.id + '.json');
  const official = {
    async tracks(id) { assert.equal(id, 'target'); return tracks.slice(); },
    async add(target, ids, added, _, context) {
      assert.equal(draft.status, 'applying');
      assert.deepEqual(ids, ['B', 'C']);
      context.beforeWrite(...ids);
      const { plan, attempted } = JSON.parse(readFileSync(file));
      assert.deepEqual(attempted, ids);
      assert.deepEqual(plan.accounts, { spotify: 'source', youtube: 'owner' });
      assert.equal(plan.id, draft.id);
      assert.equal(plan.revision, 3);
      assert.equal(plan.targetId, target);
      assert.deepEqual(plan.choices, draft.review.choices);
      assert.deepEqual(plan.writePlan.allowed, ids);
      sent.push(...ids);
      tracks.push({ id: 'B' });
      throw new Error('Response lost');
    },
  };
  let owned = false;
  const job = { profile, draft, check() {},
    from: { current: () => ({ userId: 'source' }), playlists: async () => [{ id: 'list' }] },
    to: { official, current: () => ({ userId: 'owner', grantedScope: 'https://www.googleapis.com/auth/youtube.force-ssl' }),
      playlists: async () => owned ? [{ id: 'target', count: tracks.length }] : [] } };
  const submit = () => applyNativePlan(job, body, journal, current => current === job);
  await assert.rejects(submit(), { status: 403 });
  owned = true;
  job.profile = 'foreign';
  await assert.rejects(submit(), { status: 409 });
  job.profile = profile;
  const [first, duplicate] = await Promise.allSettled([submit(), submit()]);
  assert.deepEqual(first.value, { status: 'partial', added: 1, missing: ['C'], unverified: ['C'] });
  assert.equal(duplicate.reason.status, 409);
  await assert.rejects(submit(), { status: 409 });
  assert.deepEqual(sent, ['B', 'C']);
});
