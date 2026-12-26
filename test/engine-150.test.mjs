import test from 'node:test';
import assert from 'node:assert/strict';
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
