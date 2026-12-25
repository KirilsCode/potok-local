import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWithRetry } from '../lib/operations.mjs';

test('Temporary read failure recovers once', async () => {
  let n=0;
  assert.equal(await readWithRetry(async()=>{
    if (!n++) throw {status:503};
    return 'ok';
  },async()=>{}),'ok');
  assert.equal(n,2);
});
test('Stop after second read failure and never retry quotas or permissions', async ()=>{
  for (const status of [401,403,409,429,502,504]) {
    let calls=0;
    await assert.rejects(readWithRetry(async()=>{calls++; throw {status};},async()=>{}));
    assert.equal(calls,status>=500?2:1);
  }
});

import {youtubePlaylistId} from '../lib/tracks.mjs';
test('YouTube link fallback accepts only known host and playlist ID',()=>{
  assert.equal(youtubePlaylistId('https://music.youtube.com/playlist?list=PLabc123&si=anything'),'PLabc123');
  assert.equal(youtubePlaylistId('https://music.youtube.com.fake.org/playlist?list=PLabc123'),undefined);
  assert.equal(youtubePlaylistId('https://music.youtube.com/watch?v=id'),undefined);
  assert.equal(youtubePlaylistId('https://youtube.com/playlist?list=..%2Fetc'),undefined);
});
