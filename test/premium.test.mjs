import test from 'node:test';
import assert from 'node:assert/strict';
import { authorize, exchange, makeProvider, spotifyErrorEnglish } from '../lib/providers.mjs';
import { encodeCsv,parseCsv } from '../lib/tracks.mjs';

test('Premium PKCE login, refresh, playlist pages, CSV and private destination',async t=>{
  const origin='http://127.0.0.1:4317', id='a'.repeat(32);
  assert.throws(()=>authorize('spotify',origin,'bad'));
  const params=new URL(authorize('spotify',origin,id)).searchParams;
  assert.equal(params.get('client_id'),id);
  assert.equal(params.get('code_challenge_method'),'S256');
  assert.equal(params.get('redirect_uri'),origin+'/auth/spotify/callback');
  const batches=[];
  const track={name:'Example',type:'track',id:'A'.repeat(22),artists:[{name:'Artist'}]};
  const requests=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const {pathname,searchParams}=new URL(url);
    requests.push(pathname);
    if(pathname==='/api/token'){
      assert.equal(options.body.get('client_id'),id);
      assert.equal(options.body.has('client_secret'),false);
      return Response.json({access_token:'test',refresh_token:'refresh',expires_in:3600});
    }
    if(pathname==='/v1/me') return Response.json({id:'owner'});
    if(pathname==='/v1/me/playlists'){
      if(options.method==='POST'){
        assert.equal(JSON.parse(options.body).public,false);
        return Response.json({id:'dest',name:'Test'});
      }
      return Response.json({items:[{owner:{id:'owner'},items:{total:3},id:'list',name:'Test'}]});
    }
    if(options.method==='POST'){
      batches.push(JSON.parse(options.body).uris.length);
      return Response.json({});
    }
    assert.equal(pathname,'/v1/playlists/list/items');
    return Response.json(searchParams.get('offset')==='0'
      ? {items:[{item:track},{item:null}],next:'next',total:3}
      : {items:[{track:{...track,restrictions:{reason:'market'}}}],total:3});
  });
  const account=await exchange('spotify',origin,new URLSearchParams({code:'test',state:params.get('state')}));
  account.expiresAt=0;
  const api=makeProvider('spotify',()=>account,next=>Object.assign(account,next));
  assert.equal((await api.playlists())[0].count,3);
  assert.equal(requests.filter(x=>x==='/api/token').length,2);
  const rows=await api.tracks('list');
  assert.equal(rows.filter(x=>x.unavailable).length,2);
  assert.equal(parseCsv(encodeCsv(rows,'spotify')).length,3);
  const dest=await api.create('Test');
  await api.add(dest.id,Array(101).fill(track.id),()=>{});
  assert.deepEqual(batches,[100,1]);
});

test('Spotify PKCE distinguishes permission, rate and quota errors without retrying or echoing credentials', async t => {
  const origin = 'http://127.0.0.1:4317';
  let calls, failure;
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(new URL(url).pathname);
    if (calls.length === 1) return Response.json({ access_token:'private-fixture', expires_in:3600 });
    return failure.clone();
  });
  for (const [status, reason, delay, expected, ru, en] of [
    [403, 'FORBIDDEN', '', 403, /права аккаунта/, /permissions/],
    [429, 'RATE_LIMIT', '37', 429, /через 37 с/, /37 seconds/],
    [429, 'RATE_LIMIT', 'private-fixture', 429, /позже/, /later/],
    [403, 'QUOTA_EXCEEDED', '', 429, /Квота/, /quota exhausted/],
    [429, 'QUOTA_EXCEEDED', '37', 429, /Квота/, /quota exhausted/]
  ]) {
    calls = [];
    failure = Response.json({error:{reason, message:'private-fixture'}}, {status, headers:{'Retry-After':delay}});
    const query = new URL(authorize('spotify',origin,'a'.repeat(32))).searchParams;
    query.set('code','private-fixture');
    await assert.rejects(exchange('spotify',origin,query), error => {
      assert.equal(error.status, expected);
      assert.match(error.message, ru);
      const english = spotifyErrorEnglish(error.message);
      assert.match(english, en);
      assert.doesNotMatch(error.message + english, /private-fixture|Premium/i);
      return true;
    });
    assert.deepEqual(calls, ['/api/token','/v1/me']);
  }
});
