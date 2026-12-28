import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexDestination, primeSearches, resolveTrack } from '../lib/operations.mjs';
import { makeProvider } from '../lib/providers.mjs';

test('one YouTube search resolves clear matches across tracks and leaves ambiguous tracks for individual search', async t => {
  const source = [
    { title: 'First | Light', artist: 'Example Band' },
    { title: 'Second Song', artist: 'Another Band' },
    { title: 'Unclear Song', artist: 'Third Band', duration: 180_000 },
    { title: 'Fourth Song', artist: 'Third Band', ids: { youtube: 'direct' } },
  ];
  const video = (id, track, channel = `${track.artist} - Topic`) => ({
    id,
    snippet: { title: track.title, channelTitle: channel, categoryId: '10' },
    contentDetails: { duration: 'PT3M' },
  });
  const videos = [
    video('first', source[0]),
    video('second', source[1]),
    video('ambiguous1', source[2], 'Third Band; Guest'),
    video('ambiguous2', source[2], 'Third Band; Guest'),
    video('unrelated', { ...source[1], artist: 'Different Band' }),
  ];
  const queries = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/youtube/v3/search') {
      queries.push(searchParams.get('q'));
      const ids = searchParams.get('maxResults') === '50' ? videos.map(item => item.id) : ['ambiguous2'];
      return Response.json({ items: ids.map(videoId => ({ id: { videoId } })) });
    }
    assert.equal(pathname, '/youtube/v3/videos');
    const ids = searchParams.get('id').split(',');
    return Response.json({ items: videos.filter(item => ids.includes(item.id)) });
  });

  const client = makeProvider('youtube', () => ({ accessToken: 'test', expiresAt: Date.now() + 60_000 }));
  const cache = new Map();
  const destination = indexDestination([]);
  assert.equal(await primeSearches(source, client, 'youtube', destination, cache), 2);
  assert.deepEqual(queries, ['First Light Example Band|Second Song Another Band|Unclear Song Third Band']);

  const [first, second, third] = await Promise.all(source.slice(0, 3)
    .map(track => resolveTrack(track, client, 'youtube', destination, undefined, cache)));
  assert.equal(first.match.id, 'first');
  assert.deepEqual(second.options.map(item => item.id), ['second']);
  assert.equal(third.match, null);
  assert.deepEqual(third.options.map(item => item.id), ['ambiguous2']);
  assert.deepEqual(queries.slice(1), ['Unclear Song Third Band']);
});

test('destination lookup preserves match priority and sees tracks added during sync', async () => {
  const song = { title: 'Example', artist: 'Artist', duration: 180_000 };
  const sameTitle = { ...song, id: 'remix', title: 'Example (Remix)' };
  const video = { id: 'video', title: 'Artist — Example', artist: 'Video channel', alternative: song };
  const known = { id: 'known', title: 'A different title', artist: 'Artist', isrc: 'TEST12345678' };
  const destination = indexDestination([sameTitle, video, known]);
  const resolve = (track, memo) => resolveTrack(track, {
    search: async () => assert.fail('Unexpected remote search'),
  }, 'youtube', destination, memo, new Map());

  assert.equal((await resolve(song, known.id)).match.id, video.id);
  assert.equal((await resolve({ ...song, ids: { youtube: known.id } })).match.id, known.id);
  assert.equal((await resolve({ title: 'Another listing', artist: 'Artist', isrc: 'test12345678' })).match.id, known.id);
  const added = { id: 'added', title: 'New track', artist: 'Artist', duration: 200_000 };
  destination.add(added);
  assert.equal((await resolve({ ...added, title: '  new   track  ', duration: 212_000 })).match.id, added.id);
  const direct = { ...added, title: '  new   track  ', duration: 240_000, ids: { youtube: added.id } };
  assert.equal((await resolve(direct)).match.id, added.id);
});

for (const change of [{ isrc: 'USABC2400002' }, { explicit: true }, { duration: 192001 }]) {
  test(`destination metadata cannot bypass review for conflicting ${Object.keys(change)[0]}`, async () => {
    const source = { title: 'Song', artist: 'Artist', isrc: 'USABC2400001', explicit: false, duration: 180000 };
    const variant = { ...source, id: 'other', ...change };
    const correct = { ...source, id: 'correct' };
    const destination = indexDestination([variant]);
    const resolve = (track, search) => resolveTrack(track, { search }, 'youtube', destination, undefined, new Map());
    const review = await resolve(source, async () => [variant]);
    assert.equal(review.status, 'review');
    assert.equal(review.match, null);
    assert.deepEqual(review.options, [variant]);
    const found = await resolve(source, async () => [variant, correct]);
    assert.equal(found.status, 'matched');
    assert.equal(found.match, correct);
    destination.add(correct);
    const noSearch = async () => assert.fail('Unexpected remote search');
    const repeat = await resolve(source, noSearch);
    assert.equal(repeat.status, 'existing');
    assert.equal(repeat.match, correct);
    const direct = await resolve({ ...source, ids: { youtube: variant.id } }, noSearch);
    assert.equal(direct.status, 'existing');
    assert.equal(direct.match, variant);
  });
}
