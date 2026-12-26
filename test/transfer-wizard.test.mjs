import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewOrder, sameTransferSetup, setupFromDraft } from '../lib/transfer-wizard.mjs';

test('a saved draft reopens only for the same source and destination', () => {
  const draft = { source: 'apple', sourceId: 'https://music.apple.com/us/playlist/example/pl.1',
    sourceName: 'Original list', dest: 'youtube', name: 'New list' };
  const setup = setupFromDraft(draft);
  assert.equal(sameTransferSetup(setup, { ...draft, name: ' New list ' }), true);
  assert.equal(sameTransferSetup(setup, { ...draft, name: 'Another list' }), false);
  assert.equal(sameTransferSetup(setup, { ...draft, sourceId: 'https://music.apple.com/us/playlist/example/pl.2' }), false);
  assert.equal(sameTransferSetup(setup, { ...draft, dest: 'spotify' }), false);
  const existing = setupFromDraft({ ...draft, targetId: 'selected', target: { id: 'created', name: 'Created list' } });
  assert.equal(existing.targetId, 'created');
  assert.equal(sameTransferSetup(existing, { ...draft, targetId: 'created', name: '' }), true);
  assert.equal(sameTransferSetup(existing, { ...draft, targetId: 'selected' }), false);
});

test('sorting unresolved tracks preserves source indexes and respects decisions to skip', () => {
  const rows = ['matched', 'review', 'missing', 'existing', 'unavailable'].map(status => ({ status }));
  const choices = { 1: null };
  assert.deepEqual(reviewOrder(rows, choices, false).map(([index]) => index), [0, 1, 2, 3, 4]);
  assert.deepEqual(reviewOrder(rows, choices, true).map(([index]) => index), [2, 4, 0, 1, 3]);
});
