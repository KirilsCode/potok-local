import test from 'node:test';
import assert from 'node:assert/strict';
import {readPlaylist} from '../spotify-browser/youtube-connect.js';
test('extract playlist rows and duration from page',async()=>{
 globalThis.location=new URL('https://music.youtube.com/playlist?list=PLabc');
 const row={querySelector:s=>s.includes('watch')?{href:'https://music.youtube.com/watch?v=abcdefghijk',textContent:'Song'}:{textContent:'3:02'},querySelectorAll:()=>[{}, {textContent:'Artist'}]};
 globalThis.document={querySelector:s=>s.includes('shelf')?{isConnected:true,querySelectorAll:()=>[row]}:{textContent:'1 song',querySelector:()=>({textContent:'Test'})}};
 try { assert.deepEqual((await readPlaylist()).tracks,[{title:'Song',artist:'Artist',album:'',duration:182000,id:'abcdefghijk'}]); }
 finally {delete globalThis.location;delete globalThis.document;}
});

test('Preview reads only rendered YTM rows in place and rejects a changed playlist', async () => {
  globalThis.location = new URL('https://music.youtube.com/playlist?list=PLstub');
  globalThis.innerHeight = 600;
  const row = {
    getAttribute: () => null,
    getBoundingClientRect: () => ({ top: 20, bottom: 40 }),
    getClientRects: () => [{}],
    querySelector: s => s.includes('watch') ? { href: 'https://music.youtube.com/watch?v=abcdefghijk', textContent: 'Synthetic' } : { textContent: '1:02' },
    querySelectorAll: () => [{}, { textContent: 'Artist' }],
  };
  const shelf = { isConnected: true, lastElementChild: { scrollIntoView: () => assert.fail('unexpected scroll') },
    querySelectorAll: () => [row, { getClientRects: () => [] }, row] };
  globalThis.document = { visibilityState: 'visible', querySelector: s => s.includes('shelf') ? shelf :
    { textContent: '632 songs', querySelector: () => ({ textContent: 'Stub' }) } };
  try {
    assert.equal((await readPlaylist('PLother')).error, true);
    const data = await readPlaylist('PLstub');
    assert.equal(data.total, 632);
    assert.deepEqual(data.rows.map(r => [r.id, r.duration]), [['abcdefghijk', 62000], ['abcdefghijk', 62000]]);
    assert.equal(data.indexed, false);
    const indexed = n => ({ ...row, getAttribute: key => key === 'aria-setsize' ? '632' : String(n) });
    shelf.querySelectorAll = () => [indexed(501), indexed(502), { ...indexed(503),
      getBoundingClientRect: () => ({ top: 700, bottom: 740 }) }];
    const page = await readPlaylist('PLstub');
    assert.equal(page.indexed, true);
    assert.deepEqual(page.rows.map(r => r.position), [501, 502]);
    document.visibilityState = 'hidden';
    assert.equal((await readPlaylist('PLstub')).error, true);
  } finally { delete globalThis.innerHeight; delete globalThis.location; delete globalThis.document; }
});
