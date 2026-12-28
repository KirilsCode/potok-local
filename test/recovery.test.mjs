import { keyFor, priorSearches } from "../lib/spotify-search.mjs";
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AppError, rankCandidates} from '../lib/tracks.mjs';
import {writingProgress, matchingProgress, timedSearch, resolvePosition, searchQueue, spotifyFailure, checkStop} from '../lib/recovery.mjs';
import {resolveTrack,indexDestination} from '../lib/operations.mjs';
import {formatReport} from '../lib/transfer-report.mjs';

const noop = () => {};
test('1000 positions, 50 isolated search failures, retry by original position only',async()=>{
  const draft={tracks:Array.from({length:1000},(_,i)=>i),rows:[]};
  let calls=0;
  for(const index of searchQueue(draft)) {
    draft.rows[index]=await resolvePosition(()=>{
      calls++;
      if(index%20===8) throw spotifyFailure('search','Spotify не открыл поиск.');
      return {status:'matched'};
    },noop,noop);
  }
  assert.equal(calls,1100);
  assert.equal(draft.rows.filter(r=>r.status==='matched').length,950);
  assert.equal(draft.rows[128].status,'searchFailed');
  assert.equal(draft.rows[129].status,'matched');
  assert.equal(searchQueue(draft,true).length,50);
  assert.equal(searchQueue(draft,true,{128:null}).includes(128),false);
  assert.equal(searchQueue(draft,true,{128:'manually-chosen'}).includes(128),false);
});
test('account, quota, disconnect and write errors never trigger automatic replay',async()=>{
  for(const error of [401,403,429,503].map(n=>new AppError('offline',n)).concat(spotifyFailure('add','Spotify не открыл поиск.'))) {
    let calls=0;
    await assert.rejects(resolvePosition(()=>{calls++;throw error},noop,noop),error);
    assert.equal(calls,1);
  }
  let stopped=false;
  await assert.rejects(resolvePosition(()=>{throw spotifyFailure('search','slow','search-page')},
    ()=>checkStop({stopRequested:stopped}),()=>{stopped=true}),/остановлена/);
});
test('recover unavailable metadata without choosing a different version',async()=>{
  const track={title:'Homecoming',artist:'Kanye West; Chris Martin',album:'Graduation',duration:203000,unavailable:true};
  const hit={title:'Homecoming (feat. Chris Martin)',artist:'Kanye West',album:'Graduation',duration:204000,id:'near'};
  const other={...hit,id:'far',duration:205000};
  const result=await resolveTrack(track,{search:async()=>[other,hit]},'youtube',indexDestination([]),null,new Map());
  assert.equal(result.match.id,'near');
  assert.equal(rankCandidates(track,[{...hit,title:hit.title+' (Live)'}],'youtube').match,null);
  assert.equal(rankCandidates(track,[hit,{...other,explicit:true}],'youtube').match,null);
  const original={title:'Wandered To LA (with Justin Bieber)',artist:'Juice WRLD; Justin Bieber',duration:189000};
  const song={...original,title:'Wandered To LA',id:'a',album:'Fighting Demons (Digital Deluxe)'};
  assert.equal(rankCandidates(original,[song,{...song,id:'b'}],'youtube').match.id,'a');
});
test('reports keep source discrepancy separate from missing and failed searches',()=>{
  const draft={total:619,sourceReceived:619,sourceExpected:632,sourceUnavailable:15,
    rows:[{status:'searchFailed',error:'timeout',source:{title:'Title'},options:[]}]};
  const report=fmt=>formatReport(draft,fmt,{},'ru').body;
  const data=JSON.parse(report('json'));
  assert.equal(data.tracks.length,619);
  assert.equal(data.sourceGap,13);
  assert.equal(data.tracks[0].error,'timeout');
  assert.match(report('csv'),/"632","619","13","15"/);
  assert.match(report('md'),/619 из 632.*13/);
});

import {checkpoints} from '../lib/checkpoints.mjs';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Server} from 'node:http';
import {Readable} from 'node:stream';

test('restore only completed positions, including retries, after interruption',t=>{
  const dir=mkdtempSync(join(tmpdir(),'potok-rows-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const journal=checkpoints(dir);
  const draft={id:'a',tracks:[1,2,3],total:3,rows:[{status:'searchFailed'},{status:'missing'}]};
  journal.append(draft,0);
  journal.append(draft,1);
  draft.rows[0]={status:'matched'};
  journal.append(draft,0);
  const restored={...draft,rows:[]};
  journal.restore(restored);
  assert.deepEqual(restored.rows,draft.rows);
  journal.clear(draft);
  assert.deepEqual(searchQueue(restored),[2]);
});

test('server and extension bridge continue after failed search, retry in place and block duplicate creation',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'potok-run-'));
  const old=process.env.POTOK_DATA_DIR;
  process.env.POTOK_DATA_DIR=dir;
  t.after(()=>{
    if(old===undefined) delete process.env.POTOK_DATA_DIR; else process.env.POTOK_DATA_DIR=old;
    rmSync(dir,{recursive:true,force:true});
  });
  const token='c'.repeat(48);
  const file=join(dir,'state.json');
  writeFileSync(file,JSON.stringify({accounts:{spotify:{userId:'test',kind:'browser'}},spotifyBrowser:{token},pairs:[]}));
  let handler;
  t.mock.method(Server.prototype,'listen',function(port,host,ready){
    handler=this.listeners('request')[0];ready();return this;
  });
  await import('../server.mjs');
  const request = (url,body) => new Promise((resolve,reject)=>{
    const req=Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req,{url,method:body?'POST':'GET',headers:{host:'127.0.0.1:'+(process.env.PORT||4317),authorization:'Bearer '+token,'content-type':'application/json'}});
    handler(req,{writeHead(status){this.status=status;},end(text){
      const data=JSON.parse(text);
      if(this.status>=400) reject(new Error(data.error));else resolve(data);
    }});
  });
  const bridge=(path,body={})=>request('/bridge/spotify/'+path,body);
  await bridge('hello');
  const create=()=>request('/api/drafts',{source:'csv',dest:'spotify',name:'Test',csv:'title,artist\nOne,Artist\nTwo,Artist'});
  const draft=await create();
  const url='/api/drafts/'+draft.id;
  const reply=async(method,body,query)=>{
    const {job}=await bridge('next');
    assert.equal(job.method,method);
    if(query) assert.equal(job.data.query,query);
    await bridge('result',{id:job.id,...body});
    await new Promise(resolve=>setImmediate(resolve));
  };
  for(let i=0;i<3;i++)await reply('search',{error:'Spotify не открыл поиск.'},'One Artist');
  await reply('search',{data:[]},'Two Artist');
  const result=await request(url);
  assert.equal(result.status,'ready');
  assert.deepEqual(result.rows.map(r=>r.status),['searchFailed','missing']);
  await request(url+'/resume',{retryErrors:true});
  await reply('search',{data:[{id:'SP00000000000000000001',title:'One',artist:'Artist'}]},'One Artist');
  assert.deepEqual((await request(url)).rows.map(r=>r.status),['matched','missing']);
  await request(url+'/apply',{});
  await reply('create',{error:'lost receipt'});
  assert.equal((await request(url)).creationUnconfirmed,true);
  await assert.rejects(request(url+'/apply',{}),/создался/);
  // Use a fresh first query so stop happens while position one is still pending.
  const next=await request('/api/drafts',{source:'csv',dest:'spotify',name:'Test',csv:'title,artist\nThree,Artist\nTwo,Artist'});
  const nextUrl='/api/drafts/'+next.id;
  const {job}=await bridge('next');
  await request(nextUrl+'/stop',{});
  await bridge('result',{id:job.id,data:[]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await request(nextUrl)).status,'paused');
  assert.equal(JSON.parse(readFileSync(file)).drafts[next.id].rows.length,1);
});

test('unavailable guest recordings distinguish missing labels from competing editions', async () => {
  const source = { title: 'Song', artist: 'Lead; Guest', duration: 180000, unavailable: true };
  const near = { title: 'Song (feat. Guest)', artist: 'Lead', duration: 181000, id: 'near' };
  const far = { ...near, duration: 182000, id: 'far' };
  const resolve = (explicit, candidates) => resolveTrack({ ...source, explicit },
    { search: async () => candidates }, 'youtube', indexDestination([]), null, new Map());
  for (const label of [true, false]) {
    const marked = { ...near, explicit: label };
    assert.equal((await resolve(null, [marked])).match, marked);
    assert.equal((await resolve(label, [marked])).match, marked);
    assert.equal((await resolve(!label, [marked])).status, 'review');
    assert.equal((await resolve(null, [marked, { ...far, explicit: label }])).match, marked);
    for (const other of [null, !label]) {
      const rival = { ...far, explicit: other };
      const result = await resolve(null, [rival, marked]);
      assert.equal(result.status, 'review');
      assert.equal(result.match, null);
      assert.deepEqual(result.options, [marked, rival]);
    }
  }
  assert.equal((await resolve(null, [near, { ...far, explicit: null }])).match, near);
});

test('matching pace counts finished positions, includes waiting and resets after pause', async () => {
  let time = 1000, reply;
  const stats = { startedAt: time, queued: 8, completed: 0 };
  const client = timedSearch({ searchBatch: () => new Promise(resolve => { reply = resolve; }) }, stats, () => time);
  const view = () => matchingProgress({ phase: 'matching', done: 44 }, stats, time);
  const pending = client.searchBatch(['a', 'b']);
  time += 10000;
  assert.equal(view().etaSeconds, undefined);
  assert.equal(view().lastSearchAt, undefined);
  reply([[], []]);
  await pending;
  assert.equal(view().lastSearchAt, time);
  assert.equal(view().done, 0);
  stats.completed = 2;
  assert.equal(view().perMinute, 12);
  assert.equal(view().etaSeconds, 30);
  time += 10000;
  assert.equal(view().etaSeconds, 60);
  time += 600000;
  const resumed = { startedAt: time, queued: 6, completed: 0 };
  assert.equal(matchingProgress({ phase: 'matching' }, resumed, time).done, 0);
  assert.equal(matchingProgress({ phase: 'matching' }, resumed, time).etaSeconds, undefined);
});

test('stop at 200 of 632, then resume only remaining positions with eligible Spotify history', async () => {
  const tracks = Array.from({length:632}, (_, i) => ({ title:'Fixture '+i, artist:'Artist', position:i+1 }));
  const draft = { id:'job', tracks, rows:[], dest:'spotify', accounts:{spotify:'owner'}, matchingRevision:3 };
  const match = track => [{ ...track, id:String(track.position) }];
  const now = 10 * 86400000;
  const history = [ {}, { accounts:{spotify:'other'} }, { matchingRevision:2 }, { events:[{at:1}] } ]
    .map((override,i) => {
      const track = tracks[200+i];
      return { ...draft, id:'old'+i, events:[{at:now}], tracks:[track],
        searches:new Map([[keyFor(track),match(track)]]), ...override };
    });
  const calls = [], searches = new Map(), destination = indexDestination([]);
  const client = { search(track) { calls.push(track.position); return match(track); } };
  async function run(stopAt) {
    const cache = priorSearches(draft, history, now);
    for (const index of searchQueue(draft)) {
      if (index === stopAt) draft.stopRequested = true;
      checkStop(draft);
      draft.rows.push(await resolveTrack(tracks[index], client, 'spotify', destination, undefined, searches, cache));
    }
  }
  await assert.rejects(run(200), e => e.status === 409);
  assert.equal(draft.rows.length, 200);
  assert.equal(searchQueue(draft).length, 432);
  draft.stopRequested = false;
  await run();
  assert.deepEqual(calls, tracks.map(t => t.position).filter(n => n !== 201));
  assert.deepEqual(draft.rows.map(row => row.match.id), tracks.map(t => String(t.position)));
});

test('write ETA excludes previous attempts, unverified ticks and pause time', () => {
  const progress = { phase:'writing', writeStartedAt:1000, accepted:0, done:200, total:630 };
  assert.equal(writingProgress(progress, 11000).etaSeconds, undefined);
  const batch = { ...progress, accepted:100, done:301 };
  assert.equal(writingProgress(batch, 1500).etaSeconds, undefined);
  assert.equal(writingProgress(batch, 11000).etaSeconds, 33);
  assert.equal(writingProgress({ ...batch, writeStartedAt:601000 }, 611000).etaSeconds, 33);
  assert.equal(writingProgress({ ...batch, phase:'verifying' }, 611000).etaSeconds, undefined);
});
