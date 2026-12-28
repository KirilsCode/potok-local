import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeCsv, matchReason, parseCsv, parseSpotifyArchive, rankCandidates, youtubeTrack } from '../lib/tracks.mjs';
import { appendTracks, indexDestination, resolveTrack } from '../lib/operations.mjs';
import { parseSpotifyTrack } from '../lib/parser-spotify.mjs';
import { parseYouTubeMusicTrack } from '../lib/parser-youtube.mjs';
import { transferReport, verifyDestination } from '../lib/potok-engine.mjs';

test('CSV preserves IDs and escaped metadata on export and reimport', () => {
  const id = 'sp12345678901234567890';
  const rows = parseCsv(encodeCsv([{ id, title: '=Название, с "кавычками"', artist: 'Первый; Второй', album: 'Два\nслова' }], 'spotify'));
  assert.equal(rows[0].ids.spotify, id);
  assert.equal(rows[0].title, '=Название, с "кавычками"');
  assert.equal(rows[0].artist, 'Первый; Второй');
  assert.equal(rows[0].album, 'Два\nслова');
  assert.equal(parseCsv('\uFEFFTrack Name;Artist Name(s)\r\n"A; B";"C"')[0].title, 'A; B');
  assert.throws(() => parseCsv('title,artist\n"Track,Artist'), /кавычка/);
});

test('YouTube titles match an artist and song published on another channel', () => {
  const item = youtubeTrack({ id: 'm83', snippet: { title: 'M83 - Midnight City (Official Video)', channelTitle: 'Mute Records' } });
  const source = { title: 'Midnight City', artist: 'M83' };
  assert.equal(rankCandidates(source, [item]).match?.id, 'm83');
  assert.equal(rankCandidates(source, [item, { ...item, id: 'other' }]).match, null);
  assert.equal(rankCandidates({ ...source, artist: 'Other Artist' }, [item]).match, null);
});

test('Spotify distinguishes other songs and allows duplicate IDs for the same album recording', () => {
  const source = { title: 'LOT OF ME', artist: 'Lil Tecca', album: 'We Love You Tecca 2', duration: 124000 };
  const original = { ...source, id: 'standard', duration: 123000 };
  const duplicate = { ...original, id: 'another-release-id' };
  const otherSong = { ...original, id: 'unrelated', artist: 'Another Artist' };
  const remix = { ...original, id: 'remix', title: 'LOT OF ME - Remix' };
  const alternate = { ...original, id: 'alternate', duration: 126000 };
  assert.equal(rankCandidates(source, [otherSong, remix, original, duplicate], 'spotify').match?.id, 'standard');
  assert.equal(rankCandidates(source, [otherSong, remix], 'spotify').match, null);
  assert.equal(rankCandidates(source, [alternate, original], 'spotify').match?.id, 'standard');
  assert.equal(rankCandidates({ ...source, album: '' }, [original, duplicate], 'spotify').match?.id, 'standard');
});

test('Spotify account exports convert to importable CSV without access to Spotify', () => {
  const uri = 'spotify:track:0cgyeBU54kjmI54TflMANg';
  const data = { playlists: [
    { name: 'Плейлист', items: [
      { track: { trackName: 'Come a Little Closer', artistName: 'Cage the Elephant', trackUri: uri } },
      { track: null, localTrack: { uri: 'spotify:local:Local+Band:Demo:Local+Song:184' } },
      { track: {}, localTrack: { trackName: 'Local with only metadata', artistName: 'Local Band' } },
      { episode: { episodeName: 'Podcast' } },
    ] },
    { name: 'Пустой', items: [] },
  ] };
  const [playlist, empty] = parseSpotifyArchive(JSON.stringify(data));
  const rows = parseCsv(encodeCsv(playlist.tracks, 'spotify'));
  assert.equal(playlist.name, 'Плейлист');
  assert.equal(playlist.skipped, 1);
  assert.equal(rows[0].ids.spotify, uri.split(':').at(-1));
  assert.equal(rows[1].title, 'Local Song');
  assert.equal(rows[1].artist, 'Local Band');
  assert.equal(rows[2].title, 'Local with only metadata');
  assert.equal(empty.tracks.length, 0);
  assert.throws(() => parseSpotifyArchive('{"tracks":[]}'), /Playlist1\.json/);
});

test('provider parsers retain positions when artist metadata is missing or malformed', () => {
  const spotify = parseSpotifyTrack({ id: 'song', name: 'Song', type: 'track', artists: {} }, 12);
  assert.equal(spotify.position, 12);
  assert.equal(spotify.title, 'Song');
  assert.deepEqual(spotify.artists, []);
  const youtube = parseYouTubeMusicTrack({ id: 'abcdefghijk', title: 'Song', artists: 'unexpected', artist: 'Band' }, 13);
  assert.equal(youtube.position, 13);
  assert.deepEqual(youtube.artists, ['Band']);
});

test('a repeated transfer skips IDs in the destination and duplicates in the input', async () => {
  const pushed = [];
  const client = { async add(id, ids, added) { assert.equal(id, 'playlist'); ids.forEach(added); } };
  await appendTracks(client, 'playlist', [{ id: 'already-there' }], ['already-there', 'new', 'new'], value => pushed.push(value));
  assert.deepEqual(pushed, ['new']);
});

test('full title and artist resolve a one-second difference when ISRC is missing', () => {
  const source = { title:'Song', artist:'Artist', duration:120000, isrc:'A' };
  const exact = { ...source, id:'exact', duration:121000, artist:'ARTIST', isrc:undefined };
  const wrong = { ...exact, artist:'Other' };
  assert.equal(rankCandidates(source,[wrong,exact],'youtube').match,exact);
  assert.equal(rankCandidates(source,[wrong],'youtube').match,null);
});

test('conflicting ISRC keeps an otherwise exact search result for manual review', async () => {
  const source = { title: 'Song', artist: 'Artist', duration: 120000, isrc: 'USABC2400001' };
  const candidate = { ...source, id: 'other', duration: 121000, isrc: 'USABC2400002' };
  const client = { search: async () => [candidate] };
  const result = await resolveTrack(source, client, 'youtube', indexDestination([]), null, new Map());
  assert.equal(result.status, 'review');
  assert.equal(result.match, null);
  assert.deepEqual(result.options, [candidate]);
});

test('collaborations match title credits and artist sets without substituting a different version', () => {
  const examples = [
    [{ title: 'Homecoming (feat. Chris Martin)', artist: 'Kanye West' },
      { title: 'Homecoming', artists: ['Chris Martin', 'Kanye West'] }],
    [{ title: 'Wandered To LA (with Justin Bieber)', artist: 'Juice WRLD' },
      { title: 'Wandered To LA', artist: 'Juice WRLD; Justin Bieber' }],
  ];
  for (const [source, candidate] of examples) {
    const target = { ...candidate, id: 'target', duration: 181000 };
    const original = { ...source, duration: 180000 };
    assert.equal(matchReason(original, target), 'credits');
    assert.equal(rankCandidates(original, [target]).match, target);
    for (const label of ['Live at Example Hall', 'Remix', 'Instrumental', 'Radio Edit', 'Acoustic']) {
      const version = { ...target, title: target.title + ' (' + label + ')', isrc: 'EXAMPLE' };
      assert.equal(rankCandidates({ ...original, isrc: 'EXAMPLE' }, [version]).match, null);
    }
    const different = { ...target, artist: original.artist + '; Different guest', artists: undefined };
    assert.equal(rankCandidates(original, [different]).match, null);
  }
});

test('The album track matches automatically with two guests joined by an ampersand', () => {
  const source = { title: 'In the Distance', artist: 'Lead Artist; Guest Artist One; møons',
    artists: ['Lead Artist', 'Guest Artist One', 'møons'], album: 'In the Distance', duration: 240_000 };
  const song = { id: 'song', title: 'In the Distance (feat. Guest Artist One & Møons)',
    artist: 'Lead Artist', album: 'In the Distance', duration: 241_000, officialAudio: true };
  const video = { ...song, id: 'video', album: '', officialAudio: false };
  const remix = { ...song, id: 'remix', title: song.title + ' (Remix)' };
  const radioEdit = { ...song, id: 'radio', title: song.title + ' (Radio Edit)' };
  const incomplete = { ...song, id: 'incomplete', title: 'In the Distance (feat. Guest Artist One)' };
  const otherGuest = { ...song, id: 'different', title: 'In the Distance (feat. Guest Artist One & Other Artist)' };

  assert.equal(matchReason(source, song), 'credits');
  assert.equal(rankCandidates(source, [video, remix, song, radioEdit, incomplete, otherGuest], 'youtube').match, song);
  assert.equal(rankCandidates(source, [remix, radioEdit, incomplete, otherGuest], 'youtube').match, null);
  assert.equal(rankCandidates(source, [song, { ...song, id: 'another-song' }], 'youtube').match, null);
  assert.equal(matchReason(source, { ...song, duration: 260_000 }), null);
});

test('a guest name containing an ampersand can still match as a single artist', () => {
  const source = { title: 'Song', artist: 'Lead; Guest & The Band' };
  const target = { title: 'Song (feat. Guest & The Band)', artist: 'Lead' };
  assert.equal(matchReason(source, target), 'credits');
  assert.equal(matchReason({ title: 'Song', artist: 'Lead; Guest; The Band' },
    { title: 'Song', artist: 'Lead; Guest & The Band' }), null);
});

test('equally ranked recordings retain search order after duplicate IDs are removed', () => {
  const source = { title: 'Song', artist: 'Artist', album: 'Album', duration: 120000 };
  const first = { ...source, id: 'z' };
  const second = { ...source, id: 'a' };
  for (const [a, b] of [[first, second], [second, first]]) {
    const result = rankCandidates(source, [a, { ...a }, b], 'spotify');
    assert.equal(result.match, a);
    assert.deepEqual(result.options, [a, b]);
  }
});

test('Spotify → YouTube Music: 622 positions keep order across interruption and replay', async () => {
  const order = Array.from({ length: 620 }, (_, i) => (i * 17) % 620);
  order.splice(300, 0, order[1], order[0]);
  const source = order.map((n, i) => parseSpotifyTrack({
    type: 'track', id: String(n).padStart(22, '0'), name: 'Song ' + n,
    artists: [{ name: 'Artist' }], duration_ms: 180000,
  }, i + 1));
  const catalog = Array.from({ length: 620 }, (_, n) => parseYouTubeMusicTrack({
    id: String(n).padStart(11, '0'), title: 'Song ' + n, artist: 'Artist', duration: 180000,
  }));
  const destination = [catalog[34], catalog[0]];
  const expected = order.filter((n, i) => order.indexOf(n) === i && ![0, 34, 51].includes(n));
  const batches = [];
  const youtube = {
    tracks: async () => destination.slice(),
    search: async track => catalog.filter(item => item.title === track.title && item !== catalog[51]),
    async add(target, ids, added) {
      batches.push(ids.length);
      for (const id of ids) {
        if (destination.length === 202 && batches.length === 1) throw new Error('interrupted');
        destination.push(catalog[Number(id)]);
        added(id);
      }
    },
  };
  async function run() {
    const index = indexDestination(destination);
    const existing = new Set(destination.map(track => track.id));
    const searches = new Map();
    const rows = [];
    for (const track of source) rows.push(await resolveTrack(track, youtube, 'youtube', index, null, searches));
    const ids = rows.flatMap(row => row.match ? [row.match.id] : []);
    const added = new Set();
    await appendTracks(youtube, 'target', destination, ids, id => added.add(id));
    const check = await verifyDestination(youtube, { id: 'target' }, new Set(ids));
    assert.deepEqual(check.missing, []);
    return transferReport(rows, {}, existing, added, new Set(check.missing), source.length);
  }

  await assert.rejects(run(), /interrupted/);
  assert.deepEqual(destination.slice(2), expected.slice(0, 200).map(n => catalog[n]));
  const interrupted = await verifyDestination(youtube, { id: 'target' },
    expected.map(n => catalog[n].id), undefined, async () => {});
  assert.deepEqual(interrupted.missing, expected.slice(200).map(n => catalog[n].id));
  const alreadyPresent = new Set([34, 0, ...expected.slice(0, 200)]);
  for (const replay of [false, true]) {
    const report = await run();
    assert.deepEqual(report, order.map((n, i) => {
      if (order.indexOf(n) !== i) return 'duplicate';
      if (n === 51) return 'missing';
      return replay || alreadyPresent.has(n) ? 'existing' : 'added';
    }));
    assert.deepEqual(destination, [34, 0, ...expected].map(n => catalog[n]));
    assert.deepEqual(batches, [617, 417]);
  }
});
