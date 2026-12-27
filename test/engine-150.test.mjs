import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { parseAppleTrack } from '../lib/parser-apple.mjs';
import { parseSpotifyTrack, parseSpotifyBrowserTrack } from '../lib/parser-spotify.mjs';
import { parseYouTubeVideo, parseYouTubeMusicTrack } from '../lib/parser-youtube.mjs';
import { reconcileSelections, readPlaylist, verifyDestination, snapshotRows } from '../lib/potok-engine.mjs';
import { encodeCsv } from '../lib/tracks.mjs';

test('all provider parsers agree on artists, duration, ID namespace and position', () => {
  const song = {title:'Example', artist:'Artist', duration:123000};
  const tracks = [
    parseAppleTrack({...song,id:'901'}, 1),
    parseSpotifyTrack({type:'track',id:'s',name:song.title,artists:[{name:song.artist}],
      duration_ms:song.duration, external_ids:{isrc:'xx123'}, album:{release_date:'2022-05-01'}}, 1),
    parseSpotifyBrowserTrack({...song,id:'a'.repeat(22)}, 1),
    parseYouTubeVideo({id:'v',snippet:{title:song.title,channelTitle:'Artist - Topic'}, contentDetails:{duration:'PT2M3S'}}, 1),
    parseYouTubeMusicTrack({...song,id:'m'}, 1)
  ];
  for (const track of tracks) {
    assert.equal(track.ids[track.provider], track.id);
    assert.deepEqual(track.artists, ['Artist']);
    assert.equal(track.duration,123000);
    assert.equal(track.position,1);
    assert.equal(track.unavailable,false);
  }
  assert.equal(parseSpotifyTrack(null, 2).unavailable,true);
  const [copy] = snapshotRows(encodeCsv([tracks[1]],'spotify'), [tracks[1]]);
  assert.equal(copy.year,2022);
  assert.equal(copy.isrc,'XX123');
});

test('a stale library count cannot invalidate confirmed IDs or relax source checks', async () => {
  const playlist = {id:'dest', count:1};
  const client = {tracks:async id => {
    assert.equal(id,'dest');
    return [{id:'a'},{id:'b'}];
  }};
  await assert.rejects(readPlaylist(client,playlist), {status:409});
  assert.deepEqual(await verifyDestination(client,playlist,['a','b','b']), {reported:1,observed:2,missing:[]});
  assert.deepEqual((await verifyDestination(client,{...playlist,count:5},['a','c'],undefined,async()=>{})).missing,['c']);
});

test('contradictory page totals are never silently confirmed', async () => {
  const client = {tracks:async (_, {onProgress}) => {
    onProgress(1,2);
    onProgress(2,3);
    return [{id:'a'},{id:'b'}];
  }};
  await assert.rejects(verifyDestination(client,{id:'dest'},['a']),{status:409});
});

test('a delayed write is verified with a second read only', async () => {
  let reads = 0;
  const client = {tracks:async () => ++reads === 1 ? [] : [{id:'a'}]};
  const result = await verifyDestination(client,{id:'dest'},['a'],undefined,async()=>{});
  assert.equal(result.firstMissing,1);
  assert.deepEqual(result.missing,[]);
  assert.equal(reads,2);
});

test('a temporary playlist read failure reports a retry before reading again', async () => {
  const phases = [];
  let attempts = 0;
  const client = { tracks: async () => ++attempts === 1 ? [] : [{ id: 'song' }] };
  const tracks = await readPlaylist(client, { id: 'dest', count: 1 },
    (_done, _total, _via, received, retrying) => phases.push(retrying ? 'retrying' : received ? 'received' : 'reading'),
    async () => {});
  assert.deepEqual(tracks, [{ id: 'song' }]);
  assert.deepEqual(phases, ['reading', 'received', 'retrying', 'reading', 'received']);
});

test('changed IDs are confirmed once, with priority for actual IDs', () => {
  const song = {title:'Example',artist:'Artist',duration:180000};
  const picks = new Map([['a',song],['b',song]]);
  const rows = [{...song,id:'b'}, {...song,id:'c',artist:'Other'}];
  assert.deepEqual(reconcileSelections(picks,rows).missing,['a']);
  rows.push({...song,id:'d',duration:181000});
  assert.deepEqual(reconcileSelections(picks,rows),{missing:[],alternatives:{a:'d'}});
});

test('a different channel label does not hide an exact match to the original song', () => {
  const original = {title:'Song',artist:'Artist',duration:180000};
  const picks = new Map([['video',{title:'Song (Lyrics)',artist:'Channel',original}]]);
  assert.deepEqual(reconcileSelections(picks,[{...original,id:'audio',duration:181000}]),
    {missing:[],alternatives:{video:'audio'}});
});

test('duplicate occurrences of an alternate ID cannot confirm two different selections', () => {
  const song = { title: 'Track', artist: 'Artist' };
  const picks = new Map([['first', song], ['second', song]]);
  const alternate = { ...song, id: 'alternate' };
  assert.deepEqual(reconcileSelections(picks, [alternate, { ...alternate }]), {
    missing: ['second'], alternatives: { first: 'alternate' },
  });
});

test('an original recording cannot verify an alternate version with a different title', () => {
  const original = { title: 'Song', artist: 'Artist' };
  const picks = new Map([['remix', { ...original, title: 'Song (Remix)', original }]]);
  assert.deepEqual(reconcileSelections(picks, [{ ...original, id: 'studio' }]), {
    missing: ['remix'], alternatives: {},
  });
});

test('a changed ID can confirm a collaboration only with matching credits and close duration', () => {
  const pick = { title: 'Song (feat. Guest A & Guest B)', artist: 'Lead', album: 'Release', duration: 240_000 };
  const observed = { id: 'listed', title: 'Song', artist: 'Lead; Guest A; Guest B', album: 'Release', duration: 241_000 };
  const selections = new Map([['selected', pick]]);
  assert.deepEqual(reconcileSelections(selections, [observed, observed]), {
    missing: [], alternatives: { selected: 'listed' },
  });
  for (const rows of [[{ ...observed, duration: 250_000 }], [{ ...observed, duration: 0 }],
    [{ ...observed, album: 'Different release' }], [{ ...observed, artist: 'Lead; Guest B' }],
    [{ ...observed, title: 'Song (Remix)' }], [observed, { ...observed, id: 'also-listed' }]]) {
    assert.deepEqual(reconcileSelections(selections, rows), { missing: ['selected'], alternatives: {} });
  }
});

test('interrupted drafts recover from their saved phase without repeating uncertain writes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'potok-retry-'));
  const previous = process.env.POTOK_DATA_DIR;
  process.env.POTOK_DATA_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.POTOK_DATA_DIR;
    else process.env.POTOK_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const known = { id: 'YT000000000', title: 'Midnight City', artist: 'M83' };
  const unseen = { id: 'YT000000001', title: 'Intro', artist: 'The xx' };
  const unapproved = { id: 'YT000000002', title: 'Nightcall', artist: 'Kavinsky' };
  const manual = { ...known, id: 'manual-cover', artist: 'Another artist' };
  const collaboration = { title: 'Collaboration', artist: 'Lead; Guest A; Guest B', duration: 180_000 };
  const release = { id: 'release', title: 'Collaboration (feat. Guest A & Guest B)', artist: 'Lead', duration: 181_000 };
  const collaborationRow = { track: collaboration, match: null, options: [release], status: 'review' };
  const rows = [known, unseen].map(track => ({ track, match: track, options: [track], status: 'matched' }));
  const saved = { demo: true, source: 'csv', dest: 'youtube', expiresAt: Date.now() + 60_000,
    rows, added: 0, total: 2, searches: [] };
  await writeFile(join(dir, 'state.json'), JSON.stringify({
    accounts: {}, pairs: [],
    demo: { youtube: [{ id: 'dest', name: 'Destination', ids: [known.id, 'unreadable'] },
      { id: 'complete', name: 'Complete destination', ids: [] }] },
    drafts: {
      draft: { ...saved, id: 'draft', status: 'applying', progress: { phase: 'writing' },
        target: { id: 'dest' }, outcomes: ['unverified', 'unverified'], pendingIds: [known.id, unseen.id] },
      creating: { ...saved, id: 'creating', status: 'applying', progress: { phase: 'creating' } },
      preparing: { ...saved, id: 'preparing', status: 'preparing', rows: rows.slice(0, 1),
        tracks: [known, { ...unseen, ids: { youtube: unseen.id } }], snapshot: 'saved CSV' },
      review: { ...saved, id: 'review', status: 'partial', target: { id: 'complete' },
        rows: [{ track: unseen, match: unseen }, { track: unapproved, match: unapproved }]
          .map(row => ({ ...row, options: [row.match], status: 'matched' })),
        outcomes: ['unverified', 'unverified'] },
      manual: { ...saved, id: 'manual', status: 'partial', target: { id: 'dest' },
        rows: [{ track: known, match: known, options: [known, manual], status: 'matched' }],
        total: 1, outcomes: ['unverified'], pendingIds: [manual.id], choices: { 0: manual.id } },
      cached: { ...saved, id: 'cached', status: 'ready', rows: [collaborationRow, collaborationRow], choices: { 1: null } },
    },
  }));
  let handler;
  let port;
  t.mock.method(Server.prototype, 'listen', function (value, _host, onListening) {
    handler = this.listeners('request')[0];
    port = value;
    onListening();
    return this;
  });
  await import('../server.mjs');
  const request = (action = '', body, id = 'draft') => new Promise(resolve => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.url = '/api/drafts/' + id + action + '?demo=1';
    req.method = body ? 'POST' : 'GET';
    req.headers = { host: '127.0.0.1:' + port, 'content-type': 'application/json' };
    handler(req, {
      writeHead(status) { this.status = status; },
      end(data) { resolve({ status: this.status, draft: JSON.parse(data) }); },
    });
  });
  async function settledDraft(id) {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const { draft } = await request('', undefined, id);
      if (!['applying', 'preparing'].includes(draft.status)) return draft;
      await delay(20);
    }
    assert.fail('Transfer did not settle');
  }
  const interrupted = (await request()).draft;
  const cached = (await request('', undefined, 'cached')).draft;
  assert.deepEqual(cached.rows.map(row => row.status), ['matched', 'review']);
  assert.equal(cached.rows[0].match.id, release.id);
  assert.deepEqual(cached.choices, { 1: null });
  assert.equal(interrupted.status, 'partial');
  assert.equal(interrupted.events.at(-1).status, 'interrupted');
  const creating = (await request('', undefined, 'creating')).draft;
  assert.equal(creating.creationUnconfirmed, true);
  assert.equal((await request('/apply', {}, 'creating')).status, 409);

  const preparing = (await request('', undefined, 'preparing')).draft;
  assert.equal(preparing.canResume, true);
  assert.equal(preparing.hasCsv, true);
  assert.equal(preparing.processed, 1);
  assert.equal((await request('/resume', {}, 'preparing')).status, 202);
  const ready = await settledDraft('preparing');
  assert.equal(ready.status, 'ready');
  assert.equal(ready.processed, 2);
  assert.equal(ready.rows[1].match.id, unseen.id);

  assert.equal((await request('/verify', {})).status, 202);
  const verified = await settledDraft();
  assert.deepEqual(verified.outcomes, ['added', 'unverified']);
  assert.ok(Number.isSafeInteger(verified.lastReadAt));
  assert.equal(verified.canResume, false);

  assert.equal((await request('/apply', { retry: [1] })).status, 202);
  const result = await settledDraft();
  assert.equal(result.status, 'partial');
  assert.match(result.error, /1 из 2/);
  assert.deepEqual(result.outcomes, ['added', 'unverified']);
  assert.ok(result.lastReadAt >= verified.lastReadAt);
  assert.ok(result.events.every(event => event.requested === undefined));

  assert.equal((await request('/apply', { retry: [0] }, 'review')).status, 202);
  const reviewed = await settledDraft('review');
  assert.deepEqual(reviewed.outcomes, ['added', 'unverified']);
  const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
  assert.deepEqual(state.demo.youtube.find(item => item.id === 'complete').ids, [unseen.id]);
  assert.deepEqual(state.drafts.review.pendingIds, []);

  assert.equal((await request('/verify', {}, 'manual')).status, 202);
  const manualResult = await settledDraft('manual');
  assert.deepEqual(manualResult.outcomes, ['unverified']);
  assert.equal(manualResult.added, 0);
});
