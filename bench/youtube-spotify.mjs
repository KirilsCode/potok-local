import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkpoints } from '../lib/checkpoints.mjs';
import { appendTracks, indexDestination, resolveTrack } from '../lib/operations.mjs';
import { fillBatch, keyFor, priorSearches } from '../lib/spotify-search.mjs';
import { rankCandidates } from '../lib/tracks.mjs';

const tracks = Array.from({ length: 632 }, (_, i) => ({
  provider: 'youtube', id: 'yt' + i, position: i + 1,
  title: 'Synthetic ' + i, artist: 'Fixture ' + (i % 31), duration: 180000 + i
}));
const expected = tracks.map((_, i) => 'sp' + i);
const candidates = ({ title, artist, duration, position }) => [
  { id: 'other' + position, title: 'Unrelated', artist: 'Other', duration: 90000 },
  { id: 'sp' + (position - 1), title, artist, duration }
];
const directory = fs.mkdtempSync(join(tmpdir(), 'potok-bench-'));
const journal = checkpoints(directory);
const now = () => performance.now();
const ms = n => +n.toFixed(2);
const original = fs.appendFileSync;
let flushes, flushMs, groupSize, journalPath;
const pending = [];

async function run(id, history) {
  const draft = { id, dest: 'spotify', accounts: { spotify: 'fixture' }, tracks,
    total: tracks.length, events: [{ at: Date.now() }], searches: new Map(), rows: [] };
  const calls = { batch: 0, single: 0, add: 0 };
  const written = [];
  const client = {
    async searchBatch(batch) { calls.batch++; return batch.map(candidates); },
    async search(track) { calls.single++; return candidates(track); },
    async add(_, ids) { calls.add++; written.push(...ids); }
  };
  const stats = { network: 0, individual: 0, reused: 0 };
  let journalMs = 0, resolveMs = 0;
  flushes = flushMs = 0;
  const start = now();
  const cache = priorSearches(draft, history);
  const destination = indexDestination([]);
  const size = 8; // server.mjs searchBatchSize, batch-capable extension
  for (const [i, track] of tracks.entries()) {
    if (i % size === 0)
      await fillBatch(tracks.slice(i, i + size), client, draft.searches, cache, destination, stats);
    const before = now();
    const result = await resolveTrack(track, client, draft.dest, destination, undefined, draft.searches, cache, stats);
    resolveMs += now() - before;
    draft.rows.push({ track, ...result, searchedAt: Date.now() });
    const checkpoint = now();
    journal.append(draft, i);
    journalMs += now() - checkpoint;
  }
  const ids = draft.rows.map(row => row.match?.id);
  await appendTracks(client, 'fixture', [], ids);
  const totalMs = now() - start;

  assert.deepEqual(ids, expected);
  assert.deepEqual(written, expected);
  assert.equal(new Set(written).size, tracks.length);
  assert.equal(pending.length, 0);
  assert.equal(flushes, tracks.length / groupSize);
  assert.equal(stats.reused, history.length ? tracks.length : 0);
  if (history.length) assert.equal(calls.batch + calls.single, 0);
  const restored = { ...draft, rows: [] };
  journal.restore(restored);
  assert.deepEqual(restored.rows.map(row => row.match.id), expected);

  // Isolate ranking in a separate replay outside the wall clock measurement.
  const inputs = tracks.map(track => draft.searches.get(keyFor(track)) ?? cache.get(keyFor(track)));
  const replay = now();
  const ranked = tracks.map((track, i) => rankCandidates(track, inputs[i], draft.dest).match?.id);
  const rankReplayMs = now() - replay;
  assert.deepEqual(ranked, expected);
  const measuredCalls = { ...calls };
  const recovery = await checkRecovery(draft, cache, client);
  console.log({ id, recovery, calls: measuredCalls, reused: stats.reused, flushes, totalMs: ms(totalMs),
    resolveMs: ms(resolveMs), rankReplayMs: ms(rankReplayMs), journalMs: ms(journalMs), flushMs: ms(flushMs) });
  // Replay against the populated destination outside the timed cold/warm runs.
  const existing = draft.rows.map(row => row.match);
  const populated = indexDestination(existing);
  const replayedIds = [];
  for (const track of tracks) {
    const row = await resolveTrack(track, client, draft.dest, populated, undefined, new Map());
    assert.equal(row.status, 'existing');
    replayedIds.push(row.match.id);
  }
  assert.deepEqual(replayedIds, expected);
  await appendTracks(client, 'fixture', existing, replayedIds);
  assert.equal(calls.add, 1);
  assert.deepEqual(written, expected);
  return draft;
}

// Replay disk prefixes of the last eight positions, outside the timed run.
// Discard the in-memory searches of the interrupted draft on every restart.
async function checkRecovery(draft, cache, client) {
  const lines = fs.readFileSync(journalPath, 'utf8').trimEnd().split('\n');
  const base = tracks.length - 8;
  let between = 0, torn = 0;
  async function restart(done, saved, fragment = '') {
    fs.writeFileSync(journalPath, lines.slice(0, saved).join('\n') + '\n' + fragment);
    const restored = { ...draft, rows: [], searches: new Map() };
    journal.restore(restored);
    assert.equal(restored.rows.length, saved);
    const destination = indexDestination([]);
    const stats = { network: 0, individual: 0, reused: 0 };
    await fillBatch(tracks.slice(saved), client, restored.searches, cache, destination, stats);
    for (const track of tracks.slice(saved)) {
      restored.rows.push(await resolveTrack(track, client, draft.dest, destination,
        undefined, restored.searches, cache, stats));
    }
    const ids = restored.rows.map(row => row.match.id);
    assert.deepEqual(ids, expected);
    assert.equal(new Set(ids).size, tracks.length);
    return done - saved;
  }
  for (let i = base; i < tracks.length; i++) {
    const start = i - i % groupSize;
    between = Math.max(between, await restart(i + 1, i + 1 - (i + 1) % groupSize));
    // All rows in this flush were computed, but only part of line i reached disk.
    torn = Math.max(torn, await restart(start + groupSize, i, lines[i].slice(0, lines[i].length / 2)));
  }
  assert.equal(between, groupSize - 1);
  assert.equal(torn, groupSize);
  return { between, torn };
}

try {
  fs.appendFileSync = function (path, data, options) {
    if (!options?.flush) return original(path, data, options);
    journalPath = path;
    pending.push(data);
    if (pending.length < groupSize) return;
    const chunk = pending.splice(0).join('');
    const start = now();
    original(path, chunk, options);
    flushMs += now() - start;
    flushes++;
  };
  syncBuiltinESMExports();
  for (groupSize of [1, 8]) {
    const cold = await run('cold-' + groupSize, []);
    await run('warm-' + groupSize, [cold]);
  }
} finally {
  fs.appendFileSync = original;
  syncBuiltinESMExports();
  fs.rmSync(directory, { recursive: true });
}
