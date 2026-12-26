import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeCsv, parseCsv } from '../lib/tracks.mjs';
test('CSV round trip keeps Apple ID, explicit position and unavailable flag',()=>{
  const [row]=parseCsv(encodeCsv([{title:'Sample',id:'1234',position:7,unavailable:true}],'apple'));
  assert.equal(row.ids.apple,'1234');
  assert.equal(row.position,7);
  assert.equal(row.unavailable,true);
  assert.equal(parseCsv('title,artist\nSample,Band')[0].position,1);
});

test('CSV accepts a spreadsheet separator directive, blank preamble and quoted line breaks', () => {
  const rows = parseCsv('\uFEFF\r\nsep=;\r\nTrack Name;Artists;Album;Duration (ms);position\r\n"Песня; ""Эхо""";Артист;"Сторона A\r\nСторона B";123456;4\r\nПесня;Артист;;Infinity;9');
  assert.deepEqual(rows.map(({ title, album, duration, position }) => ({ title, album, duration, position })), [
    { title: 'Песня; "Эхо"', album: 'Сторона A\r\nСторона B', duration: 123456, position: 4 },
    { title: 'Песня', album: '', duration: 0, position: 9 },
  ]);
  assert.equal(parseCsv('\nTrack Name\tArtist\nSong\tBand')[0].artist, 'Band');
});

test('CSV refuses surplus values and round trips formula-protected metadata with spaces', () => {
  assert.throws(() => parseCsv('title,artist\nOne,Two,Three'), /№1 больше полей/);
  assert.equal(parseCsv('title,artist\nSong')[0].title, 'Song');
  const [track] = parseCsv(encodeCsv([{ title: '  =Song', artist: '+Artist' }]));
  assert.equal(track.title, '  =Song');
  assert.equal(track.artist, '+Artist');
});
