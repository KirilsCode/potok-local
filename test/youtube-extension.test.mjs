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
