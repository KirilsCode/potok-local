import assert from 'node:assert/strict';
import { test } from 'node:test';
import { primeSearches, resolveTrack } from '../lib/operations.mjs';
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
  assert.equal(await primeSearches(source, client, 'youtube', [], cache), 2);
  assert.deepEqual(queries, ['First Light Example Band|Second Song Another Band|Unclear Song Third Band']);

  const [first, second, third] = await Promise.all(source.slice(0, 3)
    .map(track => resolveTrack(track, client, 'youtube', [], undefined, cache)));
  assert.equal(first.match.id, 'first');
  assert.deepEqual(second.options.map(item => item.id), ['second']);
  assert.equal(third.match.id, 'ambiguous2');
  assert.deepEqual(queries.slice(1), ['Unclear Song Third Band']);
});
