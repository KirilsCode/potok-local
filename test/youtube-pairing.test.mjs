import test from 'node:test';
import assert from 'node:assert/strict';
import {youtubePairing} from '../lib/youtube-pairing.mjs';
test('playlist transfer is single use and preserves duplicates',()=>{
 const pair=youtubePairing('http://127.0.0.1:4317');
 const {id,code}=pair.start();
 const key='Bearer '+code.split('#')[1];
 const track={id:'abcdefghijk',artist:'A',title:'B',album:'',duration:0};
 assert.throws(()=>pair.consume(key,{total:2,tracks:[track]}));
 assert.throws(()=>pair.consume('wrong',{tracks:[track]}));
 assert.deepEqual(pair.take(id),{waiting:true});
 pair.consume(key,{tracks:[track,track]});
 assert.throws(()=>pair.consume(key,{tracks:[track]}));
 assert.deepEqual(pair.take(id).tracks,[track,track]);
 assert.throws(()=>pair.take(id));
});
