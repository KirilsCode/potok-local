import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYouTubeMusicTrack } from '../lib/parser-youtube.mjs';
import { rankCandidates } from '../lib/tracks.mjs';

test('YouTube Music preserves positions and falls back to clock for invalid seconds', t => {
  const base = { videoId: 'abcdefghijk', title: 'Сигнал 東京', artists: [{ name: 'Группа' }] };
  const items = [182, '182', 0, '0', true, '999999', null].map(duration_seconds =>
    ({ ...base, duration_seconds, duration: '3:02', album: null }));
  items.push({ ...base, artists: null, album: { name: null }, duration: '1:02:03', isAvailable: false },
    { title: '試験' }, { ...base, videoId: 'lmnopqrstuv', title: base.title + ' (Remix)' });
  // Run the real bridge with no installed provider modules or input commands.
  const result = spawnSync('python3', ['-I', '-S', '-c', `
import json, runpy, sys, types
items = json.load(sys.stdin)
sys.modules['requests'] = types.ModuleType('requests')
sys.modules['ytmusicapi'] = types.SimpleNamespace(YTMusic=None)
sys.modules['ytmusicapi.exceptions'] = types.SimpleNamespace(YTMusicError=Exception)
parse = runpy.run_path(sys.argv[1])['track_item']
print(json.dumps([parse(item) for item in items]))
`, fileURLToPath(new URL('../lib/youtube-music.py', import.meta.url))],
  { input: JSON.stringify(items), encoding: 'utf8' });
  if (result.error?.code === 'ENOENT') return t.skip('requires python3');
  assert.equal(result.status, 0, result.stderr);
  const tracks = JSON.parse(result.stdout).map((item, i) => parseYouTubeMusicTrack(item, i + 1));
  assert.deepEqual(tracks.slice(0, 7).map(row => row.duration), Array(7).fill(182000));
  assert.deepEqual(tracks.map(row => row.position), items.map((_, i) => i + 1));
  assert.equal(tracks[0].title, base.title);
  assert.equal(tracks[0].id, tracks[1].id);
  assert.equal(tracks[7].duration, 3723000);
  for (const row of tracks.slice(7, 9)) {
    assert.equal(row.artist, '');
    assert.equal(row.album, '');
    assert.equal(row.unavailable, true);
  }
  assert.equal(tracks[9].title, items[9].title);
  assert.equal(rankCandidates(tracks[0], [tracks[9]], 'spotify').match, null);
});
