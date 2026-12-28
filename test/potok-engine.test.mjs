import test from 'node:test';
import assert from 'node:assert/strict';
import { readPlaylist, reconcile, transferReport, diagnosticSummary, snapshotRows } from '../lib/potok-engine.mjs';
import { encodeCsv, AppError } from '../lib/tracks.mjs';

const instant = async () => {};
const rows = Array.from({length:625},(_,i)=>({id:String(i),title:'Title '+i,artist:'Artist'}));
test('39/625 retries a fresh snapshot without merging or showing false completion',async()=>{
  let reads=0;
  const progress=[];
  const result=await readPlaylist({tracks:async()=>++reads===1?rows.slice(0,39):rows},
    {count:625},(done,total)=>progress.push([done,total]),instant);
  assert.deepEqual(progress,[[0,625],[39,625],[0,undefined],[0,625],[625,625]]);
  assert.equal(result.length,625);
});
test('best partial snapshot survives retries but cannot be mistaken for success',async()=>{
  let reads=0;
  await assert.rejects(readPlaylist({tracks:async()=>rows.slice(0,++reads===1?618:39)},
    {count:625},undefined,instant),error=>error.status===502 && error.partial.tracks.length===618 && error.partial.expected===625);
  assert.equal(reads,2);
});
test('detects partial reads even if only pagination supplies a total',async()=>{
  await assert.rejects(readPlaylist({tracks:async(id,{onProgress})=>{
    onProgress(39,625);return rows.slice(0,39);
  }},{count:null},undefined,instant),/39 из 625/);
});
test('retry without a page total keeps 619 of 632 partial, including unavailable and repeated positions', async () => {
  const items = rows.slice(0, 619).map((row, i) => ({
    ...row, position: i + 1, unavailable: i < 15
  }));
  items[50] = { ...items[49], position: 51 };
  let reads = 0;
  const client = { async tracks(id, { onProgress }) {
    reads++;
    const snapshot = [];
    for (let i = 0; i < items.length; i += 50) {
      snapshot.push(...items.slice(i, i + 50));
      onProgress(snapshot.length, reads === 1 && i === 0 ? 632 : undefined);
    }
    return snapshot;
  } };
  await assert.rejects(readPlaylist(client, { count: null }, undefined, instant), error => {
    assert.equal(error.status, 502);
    const { tracks, expected } = error.partial;
    assert.equal(expected, 632);
    assert.equal(expected - tracks.length, 13);
    assert.equal(tracks.filter(t => t.unavailable).length, 15);
    assert.deepEqual(tracks, items);
    return true;
  });
  assert.equal(reads, 2);
});
test('playlist edits and authentication failures cannot leak partial results',async()=>{
  await assert.rejects(readPlaylist({tracks:async(id,{onProgress})=>{
    onProgress(625,625);return rows;
  }},{count:624},undefined,instant),e=>e.status===409 && !e.partial);
  let reads=0;
  await assert.rejects(readPlaylist({tracks:async()=>{
    if(++reads===1)return rows.slice(0,39);
    throw new AppError('auth',401);
  }},{count:625},undefined,instant),e=>e.status===401 && !e.partial);
});
test('CSV snapshots preserve duplicates, original positions and unavailable rows',()=>{
  const tracks=[rows[0],rows[0],{...rows[2],unavailable:true}];
  const snapshot=snapshotRows(encodeCsv(tracks,'apple'),tracks);
  assert.deepEqual(snapshot.map(t=>t.position),[1,2,3]);
  assert.equal(snapshot[2].unavailable,true);
});
test('actual destination IDs override claimed write success',()=>{
  assert.deepEqual(reconcile(['1','2','2','3'],[rows[1],rows[3]]),['2']);
});
test('every one of 625 positions has an outcome, including pending and duplicate rows',()=>{
  const data=rows.slice(0,624).map((match,i)=>i<100?{status:'unavailable'}:{match});
  data[103]=data[102];
  const report=transferReport(data,{104:null},new Set(['100']),new Set(['102']),new Set(['101']),625);
  assert.equal(report.length,625);
  assert.equal(report.filter(s=>s==='unavailable').length,100);
  assert.deepEqual(report.slice(100,105),['existing','unverified','added','duplicate','skipped']);
  assert.equal(report.at(-1),'pending');
});
test('diagnostics only include allowed status values',()=>{
  const report=diagnosticSummary('1.4.1',false,true,'secret',{spotify:'ok',youtube:'secret',token:'secret'});
  assert.equal(JSON.stringify(report).includes('secret'),false);
  assert.equal(report.csv,true);
});
test('a changing source count between partial reads invalidates both snapshots',async()=>{
  let count=632;
  await assert.rejects(readPlaylist({tracks:async(id,{onProgress})=>{
    onProgress(619,count++);return rows.slice(0,619);
  }},{count:null},undefined,instant),error=>error.status===409 && !error.partial);
});
