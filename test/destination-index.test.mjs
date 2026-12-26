import {test} from 'node:test';
import assert from 'node:assert/strict';
import {destinationIndex, resolveTrack} from '../lib/operations.mjs';
import {sameRecording} from '../lib/tracks.mjs';

test('indexed matching preserves playlist order, known IDs and alternative titles', () => {
  const song = {title:'Example',artist:'Band',duration:120000};
  const items = [
    {...song,id:'first',isrc:'abc'},
    {...song,id:'second',duration:121000},
    {title:'Video',artist:'Channel',alternative:{title:'Night',artist:'Other'},id:'third'},
    {title:'!!!',artist:'???',id:'symbols'},
  ];
  const index = destinationIndex(items);
  for (const track of [song,{title:'Release',artist:'Different',isrc:'ABC'},
    {title:'Night',artist:'Other'}, {...song,title:'Example (feat. Guest)',duration:180000},
    {...song,artist:'Unrelated'}, ...items]) {
    for (const known of [undefined,'second','third']) {
      const expected = items.find(t => t.id === known || sameRecording(track,t));
      assert.equal(index.findRecording(track,known),expected);
    }
  }
});

test('direct IDs win and confirmed sync additions become immediately searchable', async () => {
  const first = {title:'Song',artist:'Artist',id:'a'};
  const second = {...first,id:'b'};
  const index = destinationIndex([first,second]);
  const result = await resolveTrack({...first,ids:{youtube:'b'}},{},'youtube',index);
  assert.equal(result.match,second);
  const added = {title:'Another',artist:'Artist',id:'c'};
  assert.equal(index.findRecording(added),undefined);
  index.add(added);
  assert.equal(index.findRecording(added),added);
  assert.equal(index.byId('c'),added);
});
