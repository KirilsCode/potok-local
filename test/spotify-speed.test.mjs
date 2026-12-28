import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {priorSearches,keyFor,fillBatch,supportsBatch} from '../lib/spotify-search.mjs';
import {spotifyBrowser} from '../lib/spotify-browser.mjs';
const a='A'.repeat(22), b='B'.repeat(22);
const one={title:'One',artist:'Artist',duration:146000};
const two={...one,title:'Two'};
const script=name=>readFileSync(new URL('../spotify-browser/'+name+'.js',import.meta.url),'utf8');

test('only recent raw Spotify hits from same account and revision are reused',()=>{
  const d={id:'new',dest:'spotify',accounts:{spotify:'me'},matchingRevision:2};
  const old={...d,id:'old',tracks:[one,two],events:[{at:Date.now()}],choices:{0:b},
    searches:new Map([['one\0artist',[{id:a}]],[keyFor(two),[]]])};
  assert.equal(priorSearches(d,[old]).get(keyFor(one))[0].id,a);
  assert.equal(priorSearches(d,[old]).size,1);
  for (const change of [{demo:true},{accounts:{spotify:'other'}},{matchingRevision:1},{events:[{at:1}]}])
    assert.equal(priorSearches(d,[{...old,...change}]).size,0);
  assert.ok(supportsBatch('1.9.12')&&!supportsBatch('1.9.11'));
});
test('batch shares identical queries and leaves empty responses for individual search',async()=>{
  const searches=new Map(),stats={network:0},variant={...one,duration:145000};
  await fillBatch([one,two,variant],{searchBatch:async list=>{
    assert.deepEqual(list,[one,two]);return [[{id:a}],[]];
  }},searches,new Map(),{find:()=>null},stats);
  assert.equal(searches.get(keyFor(variant))[0].id,a);
  assert.equal(searches.size,2);
  assert.equal(stats.network,1);
});
test('same-name Spotify playlists require an unambiguous ID',async()=>{
  const ctx={URL,location:{origin:'https://open.spotify.com'},chrome:{runtime:{onMessage:{addListener(){}}}}};
  runInNewContext(script('player').replace('const steps = {','globalThis.targets=menuTargets; const steps = {'),ctx);
  const node=(id,children=[])=>({querySelectorAll:()=>children,getAttribute:k=>k==='aria-label'?'Music':k==='data-uri'&&id?'spotify:playlist:'+id:null});
  const correct=node(null,[node(a)]),args={name:'Music',id:a,requireId:true};
  assert.equal(ctx.targets([node(b),node(),correct],args)[0],correct);
  assert.equal(ctx.targets([node(b),node()],args).length,0);
  const client=spotifyBrowser(()=>({playlists:[{id:a,name:'Music'},{id:b,name:'Music'}]}),()=>{},()=>{},()=> '1.9.4');
  await assert.rejects(client.provider.add(a,[b],()=>{}),/1\.9\.12/);
});
test('Spotify search limits concurrency, preserves order and pauses after 429',async()=>{
  let active=0,peak=0,calls=0;
  const fetch=async req=>{
    const term=(await req.json()).variables.searchTerm;
    calls++;
    peak=Math.max(peak,++active);
    await new Promise(r=>setTimeout(r,term==='two'?8:2));
    active--;
    if(term==='stop')return new Response('',{status:429});
    const data={uri:'spotify:track:'+a,name:term,artists:{items:[{profile:{name:'Artist'}}]}};
    return Response.json({data:{searchV2:{tracksV2:{items:[{item:{data}}]}}}});
  };
  const window={fetch};
  runInNewContext(script('search-network'),{window,Request,URLSearchParams,AbortSignal,setTimeout,clearTimeout,location:{search:'?potok-read=search-data'}});
  await window.fetch('https://api-partner.spotify.com/pathfinder/v2/query',{method:'POST',body:JSON.stringify({operationName:'searchTracks',variables:{searchTerm:'one'}})});
  const terms=['one','two','three','four','five','six'];
  const run=q=>window.potokSearchBatch(q,Date.now()+5000);
  assert.deepEqual(Array.from(await run(terms),r=>r.tracks[0].title),terms);
  assert.equal(window.fetch,fetch);
  assert.equal(peak,3);
  assert.ok((await run(['stop'])).limited);
  assert.ok((await run(['avoid'])).limited);
  assert.equal(calls,7);
});
test('YouTube Topic suffix does not invalidate the same artist search',()=>{
  const topic={...one,provider:'youtube',artist:'Artist - Topic'};
  assert.equal(keyFor(topic),keyFor(one));
  assert.notEqual(keyFor({...topic,provider:'spotify'}),keyFor(one));
});
