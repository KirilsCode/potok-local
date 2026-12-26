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
