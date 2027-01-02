import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readdir, rm, stat, symlink, unlink, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('native account owner pipe, private profile, loopback and OAuth boundaries', { timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'potok-accounts-'));
  const profile = join(root, 'PotokNativeAccounts-v1');
  const foreign = createServer().listen(0, '127.0.0.1');
  await once(foreign, 'listening');
  const port = foreign.address().port;
  const children = [];
  let csvJournalForReset;
  t.after(async () => {
    await rm(join(root, 'hold'), { force: true });
    await rm(join(root, 'search-waiting'), { force: true });
    foreign.close();
    for (const { child, closed } of children) {
      if (child.exitCode === null) child.kill();
      await closed;
    }
    await rm(root, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + port;
  await writeFile(join(root, 'official-stub.mjs'), `
    import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
    const accepted = () => existsSync('accepted') ? JSON.parse(readFileSync('accepted')) : [];
    const bench = process.env.TEST_APPLY === 'bench';
    if (bench) {
      const now = Date.now;
      Date.now = () => now() + (existsSync('expire-consent') ? 121000 : 0) + (existsSync('advance-clock') ? 301000 : 0);
    }
    let active = 0;
    globalThis.fetch = async (url, options) => {
      const path = new URL(url);
      if (bench && existsSync('sync-test') && options.method === 'POST' &&
          path.origin + path.pathname === 'https://www.googleapis.com/youtube/v3/playlistItems') {
        const { playlistId, resourceId } = JSON.parse(options.body).snippet;
        const log = JSON.parse(readFileSync('PotokNativeAccounts-v1/sync.json'));
        const id = resourceId.videoId;
        if (playlistId !== 'PL_ok' || !(existsSync('subset-write') ? /^rightvid6(?:1[0-9]|2[01])$/.test(id) : ['rightvid033','rightvid610','rightvid611'].includes(id)) ||
            log.batches.at(-1)?.id !== id || log.batches.at(-1).state !== 'intent') throw Error('Bad sync intent');
        appendFileSync('sync-sent', id);
        if (id === 'rightvid611' && (!existsSync('subset-write') || existsSync('subset-hold'))) while (existsSync('hold')) await new Promise(resolve => setTimeout(resolve, 10));
        if (id !== 'rightvid611' || (existsSync('subset-write') && !existsSync('subset-429'))) {
          writeFileSync('accepted', JSON.stringify([...accepted(), id]));
          return Response.json({ id:'stub-entry' });
        }
        return Response.json({}, { status:429, headers:{ 'Retry-After':'60' } });
      }
      if (bench && existsSync('long-quota') && options.method === 'POST' &&
          path.origin + path.pathname === 'https://www.googleapis.com/youtube/v3/playlistItems') {
        const { playlistId, resourceId } = JSON.parse(options.body).snippet;
        const id = resourceId.videoId;
        const log = JSON.parse(readFileSync('PotokNativeAccounts-v1/write-' + readFileSync('draft', 'utf8') + '.json'));
        if (playlistId !== 'PL_ok' || !(log.successor ? log.successor.batches.at(-1)?.state === 'intent' &&
            log.successor.batches.at(-1).ids.includes(id) : log.attempted.includes(id))) throw Error('Missing intent');
        appendFileSync('long-sent', id + ',');
        if (id === 'rightvid200' && !existsSync('quota-hit')) {
          writeFileSync('quota-hit', '');
          return Response.json({ error:{ errors:[{ reason:'quotaExceeded' }] } }, { status:403 });
        }
        writeFileSync('accepted', JSON.stringify([...accepted(), id]));
        return Response.json({ id:'receipt' });
      }
      if (bench && options.method && options.method !== 'GET') writeFileSync('unexpected-write', options.method);
      if (path.origin === 'https://music.apple.com' && path.search === '?l=ru' && options.redirect === 'error') {
        const id = path.pathname.split('/').at(-1);
        const sections = [
          { id: 'playlist-detail-header-section - ' + id, items: [{ title: 'Stub' }] },
          { id: 'track-list - ' + id, items: ['101', '202', '101'].map(id => ({
            id, title: id === '101' ? 'Fixture' : 'Second', artist: 'Artist'
          })) },
          { id: 'track-list-footer-section - ' + id, items: [{ description: id === 'pl.full' ? '3 songs' : '4 songs' }] }
        ];
        return new Response('<script id="serialized-server-data">' + JSON.stringify({data:[{data:{sections}}]}) + '</script>');
      }
      if (process.env.TEST_PREVIEW && path.href === 'https://oauth2.googleapis.com/token') {
        const form = options.body;
        if (form.get('client_id') !== '123-demo.apps.googleusercontent.com' ||
            form.get('client_secret') !== 'synthetic-only' || !form.get('code_verifier') ||
            form.get('redirect_uri') !== 'http://127.0.0.1:' + process.env.PORT + '/auth/youtube/callback')
          throw Error('Unexpected OAuth exchange');
        return Response.json({ access_token: 'fixture', expires_in: 3600,
          scope: form.get('code') === 'ok' ? 'https://www.googleapis.com/auth/youtube.force-ssl' : '' });
      }
      if (process.env.TEST_APPLY === 'reverse' && path.origin === 'https://api.spotify.com') {
        const target = 'A'.repeat(22);
        const track = { id: 'C'.repeat(22), type: 'track', name: 'Fixture', artists: [{ name: 'Artist' }], duration_ms: 180000 };
        const sent = readFileSync('sent', 'utf8');
        if (path.pathname === '/v1/search') return Response.json({ tracks: { items: [track] } });
        if (path.pathname === '/v1/me/playlists') return Response.json({ items: [
          { id: target, name: 'Destination', owner: { id: 'synthetic' }, items: { total: sent ? 1 : 0 } }
        ] });
        if (path.pathname === '/v1/playlists/' + target + '/items') {
          if (options.method === 'GET') return Response.json({ items: sent ? [{ item: track }] : [] });
          if (options.method !== 'POST') throw Error('Unexpected method');
          appendFileSync('sent', JSON.parse(options.body).uris.join(','));
          throw Error('Lost reply');
        }
      }
      if (process.env.TEST_APPLY === 'target' && options.method === 'POST' &&
          path.origin + path.pathname === 'https://www.googleapis.com/youtube/v3/playlists') {
        const { snippet, status } = JSON.parse(options.body);
        const saved = JSON.parse(readFileSync('PotokNativeAccounts-v1/state.json'));
        if (status.privacyStatus !== 'private' || !Object.keys(saved.nativeTargetAttempts).length) throw Error('Unsafe create');
        appendFileSync('creates', snippet.title + ',');
        if (snippet.title === 'Lost') throw Error('Lost response');
        if (snippet.title === 'Denied') return Response.json({}, { status:403 });
        writeFileSync('new-target', '');
        return Response.json({ id:'PL_created', snippet });
      }
      if (process.env.TEST_APPLY && options.method === 'POST' &&
          path.origin + path.pathname === 'https://www.googleapis.com/youtube/v3/playlistItems') {
        const { playlistId, resourceId } = JSON.parse(options.body).snippet;
        const id = resourceId.videoId;
        const log = JSON.parse(readFileSync('PotokNativeAccounts-v1/write-' + readFileSync('draft', 'utf8') + '.json'));
        if (playlistId !== 'PL_ok' || log.plan.targetId !== playlistId || log.plan.revision !== (process.env.TEST_APPLY === 'csv-stop' ? 632 : 3) ||
            !(log.successor ? log.successor.batches.at(-1).state === 'intent' && log.successor.batches.at(-1).ids.includes(id) : log.attempted.includes(id))) throw Error('Missing journal');
        appendFileSync('sent', id + ',');
        if (log.successor && process.env.TEST_APPLY === 'csv-stop') throw Error('Lost reply');
        if (process.env.TEST_APPLY === 'quota' && id === 'secondvideo')
          return Response.json({ error:{ errors:[{ reason:'quotaExceeded' }] } }, { status:403 });
        if (['limited','stop'].includes(process.env.TEST_APPLY) && id === 'secondvideo')
          return Response.json({}, { status:429, headers:{ 'Retry-After':'60' } });
        writeFileSync('accepted', JSON.stringify([...accepted(), id]));
        if (process.env.TEST_APPLY === 'stop') await new Promise(resolve => process.stdin.once('end', resolve));
        else while (existsSync('hold')) await new Promise(resolve => setTimeout(resolve, 10));
        return Response.json({ id:'receipt' });
      }
      if (options.method !== 'GET') throw Error('Unexpected write');
      if (path.origin === 'https://api.spotify.com' && ['Bearer fixture', 'Bearer free'].includes(options.headers.Authorization)) {
        if (path.pathname === '/v1/me') {
          if (existsSync('profile-denial')) return Response.json({}, {
            status: Number(readFileSync('profile-denial')), headers: { 'Retry-After': '60' },
          });
          // Personal /me does not expose product, even with user-read-private.
          return Response.json({ id: existsSync('changed') ? 'other' : 'synthetic',
            ...(options.headers.Authorization === 'Bearer free' && { product: 'free' }) });
        }
        if (path.pathname === '/v1/playlists/' + 'A'.repeat(22) + '/items') {
          const item = { id: 'track', type: 'track', name: 'Fixture', artists: [{ name: 'Artist' }], duration_ms: 180000 };
          const middle = process.env.TEST_PREVIEW ? { ...item, id: 'different', name: 'Second' } : null;
          return Response.json({ items: [{ item }, { item: middle }, { item: ['cancel','quota'].includes(process.env.TEST_APPLY) ? { ...item, id:'third', name:'Third' } : item }] });
        }
        if (path.pathname === '/v1/me/playlists') return Response.json({ items: [
          { id: 'A'.repeat(22), name: 'Fixture', owner: { id: 'synthetic' }, items: { total: 3 } },
          { id: 'B'.repeat(22), owner: { id: 'other' } }
        ] });
      }
      if (process.env.TEST_PREVIEW && path.origin === 'https://www.googleapis.com') {
        if (existsSync('measure')) appendFileSync('measure', path.pathname.split('/').pop() + ',');
        const page = items => Response.json({ items });
        if (bench && ['/youtube/v3/search','/youtube/v3/videos'].includes(path.pathname)) {
          if (++active > 1) throw Error('Parallel provider calls');
          await new Promise(resolve => setImmediate(resolve));
          active--;
          if (path.pathname.endsWith('/search')) {
            const key = path.searchParams.get('q').match(/Cut([0-9]{3})/i)?.[1];
            if (existsSync('search-quota') && key) {
              appendFileSync('quota-searches', key + ',');
              if (['996','997'].includes(key)) return Response.json({ error:{ errors:[{ reason:'quotaExceeded' }] } }, { status:403 });
            }
            if (key === '998' && !existsSync('search-released')) {
              writeFileSync('search-waiting', '');
              while (existsSync('search-waiting')) await new Promise(resolve => setTimeout(resolve, 10));
            }
            if (key === '999') return Response.json({}, { status:429, headers:{ 'Retry-After':'60' } });
            return page((key === '598' ? ['decoyvid'] : ['decoyvid','rightvid']).map(prefix => ({ id:{videoId:prefix + key} })));
          }
          if (path.searchParams.get('id').includes('rightvid998') && !existsSync('search-released'))
            setImmediate(() => writeFileSync('search-released', ''));
          return page(path.searchParams.get('id').split(',').map(id => {
            const key = id.slice(-3), wrong = id.startsWith('decoy');
            return { id, contentDetails:{ duration: wrong ? 'PT6M' : 'PT3M' }, snippet:{
              categoryId:'10', channelTitle:wrong ? 'Unrelated' : 'Artist' + key,
              title:(wrong ? '' : 'Artist' + key + ' - ') + 'Cut' + key + '!' } };
          }));
        }
        switch (path.pathname) {
          case '/youtube/v3/channels':
            if (existsSync('google-limit')) {
              const reason = readFileSync('google-limit', 'utf8');
              return Response.json({ error:{ errors:[{reason}] } }, { status:reason === 'quotaExceeded' ? 403 : 429 });
            }
            return page([{ id: existsSync('other-channel') ? 'foreign' : 'synthetic', snippet: { title: 'Owner' } }]);
          case '/youtube/v3/playlists': return existsSync('revoked') ? page([]) : page(['PL_ok', 'PL_limit', 'PL_short', ...(existsSync('new-target') ? ['PL_created'] : [])].map(id =>
            ({ id, snippet: { title: id }, contentDetails: { itemCount: id === 'PL_short' ? 2 : existsSync('stale-count') ? 0 : accepted().length } })));
          case '/youtube/v3/playlistItems':
            if (path.searchParams.get('playlistId') === 'PL_ok')
              return page(accepted().map(videoId => ({ contentDetails: { videoId }, snippet: { title:'Fixture' } })));
            if (path.searchParams.get('playlistId') === 'PL_limit')
              return Response.json({}, { status: 429, headers: { 'Retry-After': '60' } });
            return page(path.searchParams.get('playlistId') === 'PL_short' ? [{ snippet: { title: 'Unavailable' } }] : []);
          case '/youtube/v3/search': return page([{ id: {
            videoId: path.searchParams.get('q').startsWith('Third') ? 'thirdvideo1' : path.searchParams.get('q').startsWith('Second') ? 'secondvideo' : 'abcdefghijk'
          } }]);
          case '/youtube/v3/videos': return page(path.searchParams.get('id').split(',').map(id => ({ id, contentDetails: { duration: 'PT3M' },
            snippet: { categoryId: '10', title: path.searchParams.get('id') === 'secondvideo' ? 'Second' : 'Fixture', channelTitle: 'Artist' } })));
        }
      }
      if (path.href.startsWith('https://www.googleapis.com/youtube/v3/channels?'))
        return Response.json({ error: {} }, { status: 403 });
      throw Error('Unexpected provider');
    };
  `);
  function launch(extra = {}, ...flags) {
    const key = randomBytes(32);
    const child = spawn(process.execPath, ['--import', './official-stub.mjs', fileURLToPath(new URL('../server.mjs', import.meta.url)), '--native-accounts', ...flags], {
      cwd: root, env: { PATH: '', PORT: String(port), POTOK_NATIVE_ROOT: root, ...extra },
    });
    const closed = once(child, 'close');
    children.push({ child, closed });
    let logs = '';
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });
    child.stdin.write(key);
    const token = key.toString('base64url');
    return { child, closed, auth: { Authorization: 'Bearer ' + token },
      ready: () => logs.includes('Поток · ' + origin), leaked: () => logs.includes(token) };
  }
  const conflict = launch();
  assert.notEqual((await conflict.closed)[0], 0);
  assert.ok(foreign.listening && !conflict.ready());
  foreign.close();
  await once(foreign, 'close');
  const owner = launch({ SPOTIFY_CLIENT_ID: 'x'.repeat(32) });
  await once(owner.child.stdout, 'data');
  assert.ok(owner.ready());
  assert.equal((await stat(profile)).mode & 0o777, 0o700);
  const second = launch();
  assert.notEqual((await second.closed)[0], 0);
  const call = (path, headers = {}, post = false) => fetch(origin + path, {
    headers: { 'Content-Type': 'application/json', ...headers }, redirect: 'manual',
    method: post ? 'POST' : 'GET', body: post ? JSON.stringify(post === true ? {} : post) : undefined,
  });
  for (const headers of [{}, second.auth, { ...owner.auth, Origin: 'https://invalid.example' }]) {
    assert.equal((await call('/api/status', headers)).status, 403);
  }
  for (const path of ['/api/status?demo=1', '/api/drafts', '/']) {
    assert.equal((await call(path, owner.auth)).status, 403);
  }
  const playlists = '/api/playlists?provider=spotify';
  for (const headers of [{}, second.auth]) assert.equal((await call(playlists, headers)).status, 403);
  assert.equal((await call(playlists, owner.auth)).status, 401);
  assert.equal((await call(playlists + '&demo=1', owner.auth)).status, 403);
  assert.equal((await call(playlists, owner.auth, true)).status, 403);
  const status = await (await call('/api/status', owner.auth)).json();
  assert.deepEqual(status.accounts, { spotify: null, youtube: null });
  assert.equal((await call('/api/connect/spotify', {}, true)).status, 403);
  assert.equal((await call('/api/connect/spotify', { ...owner.auth, Origin: 'https://invalid.example' }, true)).status, 403);
  assert.equal((await call('/api/disconnect/youtube', {}, true)).status, 403);
  const link = await (await call('/api/connect/spotify', { ...owner.auth, Origin: origin }, true)).json();
  const url = new URL(link.url);
  assert.equal(url.origin, 'https://accounts.spotify.com');
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/spotify/callback');
  assert.equal((await call('/auth/spotify/callback?state=invalid')).status, 200);
  owner.child.stdin.end();
  assert.equal((await owner.closed)[0], 0);
  assert.ok(!owner.leaked());
  assert.deepEqual(await readdir(profile), ['.native-accounts-v1']);
  await assert.rejects(stat(join(profile, 'csv-skips.json')), { code:'ENOENT' });
  const next = launch();
  await once(next.child.stdout, 'data');
  assert.equal((await call('/api/status', owner.auth)).status, 403);
  assert.equal((await call('/api/status', next.auth)).status, 200);
  const config = '/api/config/spotify';
  const first = 'a'.repeat(32);
  const secondId = 'b'.repeat(32);
  assert.equal((await call(config, owner.auth, { clientId: first })).status, 403);
  for (const body of [{ clientId: 'bad' }, { clientId: first, clientSecret: 'invalid' }]) {
    assert.equal((await call(config, next.auth, body)).status, 400);
  }
  assert.equal((await call(config, next.auth, { clientId: first })).status, 200);
  const configured = await (await call('/api/status', next.auth)).json();
  assert.equal(configured.configured.spotify, true);
  assert.ok(!JSON.stringify(configured).includes(first));
  assert.equal((await call(config, next.auth, { clientId: secondId })).status, 409);
  next.child.stdin.end();
  await next.closed;
  const file = join(profile, 'state.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const db = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(db.nativeSpotifyClientId, first);
  const grant = { accessToken: 'fixture', expiresAt: Date.now() + 600000, userId: 'synthetic' };
  db.accounts.spotify = { ...grant, name: 'Fixture', clientId: first, grantedScope: 'playlist-read-private' };

  await writeFile(file, JSON.stringify(db));
  const selection = { source: 'spotify', sourceId: 'A'.repeat(22), dest: 'youtube', targetId: 'PL_ok' };
  let previewOwner = launch({ TEST_PREVIEW: '1' }, '--native-pipe');
  await once(previewOwner.child.stdout, 'data');
  const previewPath = '/api/preview';
  const submit = (body, auth = previewOwner.auth) => call(previewPath, auth, body);
  async function poll(id) {
    for (let i = 0; i < 150; i++) {
      const response = await call(previewPath + '/' + id, previewOwner.auth);
      const data = await response.json();
      if (data.status !== 'preparing') return { response, data };
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('Preview did not settle');
  }
  async function start(body) {
    const response = await submit(body);
    assert.equal(response.status, 202);
    return (await response.json()).id;
  }
  const google = 'google-desktop\t' + JSON.stringify({
    client_id: '123-demo.apps.googleusercontent.com', client_secret: 'synthetic-only',
  });
  assert.equal((await pipeCommand('/api/status', 200)).configured.youtube, false);
  await pipeCommand('/api/playlists?provider=youtube', 401);
  assert.equal((await call('/api/config/youtube', previewOwner.auth, {})).status, 403);
  await pipeCommand('google-desktop\t{}', 400);
  await pipeCommand(google, 200);
  const beginGoogle = async () => {
    const link = new URL((await pipeCommand('/api/connect/youtube', 200)).url);
    assert.equal(link.origin, 'https://accounts.google.com');
    assert.equal(link.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(link.searchParams.get('redirect_uri'), origin + '/auth/youtube/callback');
    assert.ok(!link.href.includes('synthetic-only'));
    return '/auth/youtube/callback?state=' + link.searchParams.get('state');
  };
  const stale = await beginGoogle();
  await pipeCommand(google, 200);
  await call(stale + '&code=ok');
  assert.equal((await pipeCommand('/api/status', 200)).accounts.youtube, null);
  await call(await beginGoogle() + '&error=access_denied');
  assert.equal((await pipeCommand('/api/status', 200)).googleIssue, 'declined');
  for (const [reason, issue] of [['quotaExceeded','quota'], ['rateLimitExceeded','rate']]) {
    await writeFile(join(root, 'google-limit'), reason);
    await call(await beginGoogle() + '&code=ok');
    const rejected = await pipeCommand('/api/status', 200);
    assert.equal(rejected.googleIssue, issue);
    assert.equal(rejected.accounts.youtube, null);
    await unlink(join(root, 'google-limit'));
  }
  await call(await beginGoogle() + '&code=missing');
  assert.equal((await pipeCommand('/api/status', 200)).googleIssue, 'permission');
  await call(await beginGoogle() + '&code=ok');
  const connected = await pipeCommand('/api/status', 200);
  assert.equal(connected.accounts.youtube?.name, 'Owner');
  assert.ok(!JSON.stringify(connected).includes('synthetic-only'));
  await pipeCommand(google, 409);
  const saved = await readFile(file, 'utf8');
  assert.ok(!saved.includes('synthetic-only'));
  db.accounts.youtube = JSON.parse(saved).accounts.youtube;
  const lists = await pipeCommand('/api/playlists?provider=youtube', 200);
  assert.ok(lists.some(target => target.id === selection.targetId));
  assert.equal((await submit(selection, next.auth)).status, 403);
  assert.equal((await submit({ ...selection, profile: 'foreign' })).status, 400);
  assert.equal((await submit({ ...selection, targetId: '' })).status, 400);
  const foreignDraft = await start({ ...selection, targetId: 'PL_other' });
  assert.equal((await poll(foreignDraft)).response.status, 403);
  const partial = await poll(await start({ ...selection, targetId: 'PL_short' }));
  assert.equal(partial.data.status, 'partial');
  assert.equal(partial.data.sourceReceived, 3);
  assert.equal(partial.data.targetExpected, 2);
  assert.equal(partial.data.targetReceived, 1);
  assert.equal((await call(previewPath + '/' + partial.data.id + '/review', previewOwner.auth,
    { position: 1, revision: 0, candidateId: null })).status, 409);
  async function pipeCommand(command, expected) {
    previewOwner.child.stdin.write(command + '\n');
    let line = '';
    while (!line.endsWith('\n')) line += (await once(previewOwner.child.stdout, 'data'))[0];
    const receipt = JSON.parse(line);
    assert.equal(receipt.status, expected);
    return JSON.parse(Buffer.from(receipt.body, 'base64'));
  }
  const extension = 'a'.repeat(32);
  const pairing = await pipeCommand('chrome/start\t' + extension, 200);
  assert.ok(pairing.code.startsWith('preview:' + origin + '#'));
  const hello = (id, code, extra = {}) => call('/bridge/preview/hello',
    { Origin: 'chrome-extension://' + id, ...extra }, { code });
  const challenge = pairing.code.split('#')[1];
  assert.equal((await hello('b'.repeat(32), challenge)).status, 403);
  assert.equal((await hello(extension, challenge, { Cookie: 'fixture=1' })).status, 403);
  assert.equal((await hello(extension, challenge, previewOwner.auth)).status, 403);
  assert.equal((await hello(extension, '0'.repeat(48))).status, 403);
  assert.equal((await hello(extension, challenge)).status, 200);
  assert.equal((await hello(extension, challenge)).status, 403);
  assert.deepEqual(await pipeCommand('chrome/status', 200), { linked: extension });
  const snapshot = await pipeCommand('chrome/import', 200);
  function seal(snapshot, data) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-192-gcm', Buffer.from(snapshot.code.split('#')[1], 'hex'), iv);
    return Buffer.concat([iv, cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]).toString('base64');
  }
  const entry = { id: 'A'.repeat(22), title: 'One', artist: 'Synthetic', duration: 1000 };
  const packet = seal(snapshot, { id: 'P'.repeat(22), name: 'Stub', total: 4,
    rows: [1, 2].map(position => ({ ...entry, position })) });
  const upload = (id, value) => call('/bridge/preview/snapshot', { Origin: 'chrome-extension://' + id }, { packet: value });
  assert.equal((await upload('b'.repeat(32), packet)).status, 403);
  assert.equal((await upload(extension, 'broken')).status, 400);
  assert.equal((await upload(extension, packet)).status, 200);
  const imported = (await pipeCommand('chrome/status', 200)).playlist;
  assert.equal(imported.partial, true);
  assert.deepEqual(imported.tracks.map(t => t.id), [entry.id, entry.id]);
  assert.equal((await upload(extension, packet)).status, 403);
  async function checkImport(source, sourceId, positions) {
    const selected = { source, sourceId, dest: 'youtube', targetId: 'PL_ok' };
    assert.equal((await submit({ ...selected, sourceId: 'stale' })).status, 409);
    assert.equal((await poll(await start({ ...selected, targetId: 'PL_other' }))).response.status, 403);
    const { id } = await pipeCommand(previewPath + '\t' + JSON.stringify(selected), 202);
    const path = previewPath + '/' + id;
    const { data } = await poll(id);
    assert.equal(data.status, 'ready');
    assert.equal(data.importPartial, true);
    assert.deepEqual(data.rows.map(row => row.originalPosition), positions);
    assert.deepEqual(data.rows.map(row => row.position), positions.map((_, i) => i + 1));
    assert.ok(data.rows[0].options.some(track => track.id === 'abcdefghijk'));
    const command = (action, body, status = 200) => pipeCommand(path + '/' + action + '\t' + JSON.stringify(body), status);
    const search = { position: 1, revision: 0, query: 'Second' };
    assert.deepEqual((await command('search', search)).ids, ['secondvideo']);
    await command('review', { position: 1, revision: 0, candidateId: 'secondvideo' });
    await command('search', search, 409);
    await command('review', { position: positions.length, revision: 1, candidateId: 'secondvideo' }, 409);
    await command('review', { position: positions.length, revision: 1, candidateId: null });
    const current = await pipeCommand(path, 200);
    assert.deepEqual(current.review.choices, { 0: 'secondvideo', [positions.length - 1]: null });
    for (const action of ['preflight', 'apply'])
      await command(action, { confirmed: true, targetId: 'PL_ok', revision: 2 }, 403);
    return path;
  }
  const chromeDraft = await checkImport('chrome', imported.importId, [1, 2]);
  assert.deepEqual(await pipeCommand('chrome/disconnect', 200), {});
  await pipeCommand(chromeDraft, 409);
  const again = await pipeCommand('chrome/start\t' + extension, 200);
  assert.equal((await hello(extension, again.code.split('#')[1])).status, 200);
  // Each visible page requires a fresh code. One bad row rejects the entire page.
  const page = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => ({
    ...entry, position: first + i, unavailable: first + i === 501,
  }));
  const sendPage = async (rows, overrides = {}, status = 200, action = 'append') => {
    const code = await pipeCommand('chrome/' + action, 200);
    const data = { id: 'P'.repeat(22), name: 'Stub', total: 632, rows, ...overrides };
    assert.equal((await upload(extension, seal(code, data))).status, status);
    return (await pipeCommand('chrome/status', 200)).playlist;
  };
  const exportCSV = (id, status = 200) => pipeCommand('export-csv\t' + id, status);
  async function checkExport(list, provider) {
    const { csv, partial } = await exportCSV(list.importId);
    assert.equal(partial, list.partial);
    const rows = await pipeCommand('csv\t' + list.total + ':' + Buffer.from(csv).toString('base64'), 200);
    await pipeCommand("csv\t" + Buffer.from("title\n").toString("base64"), 400);
    assert.deepEqual(rows.map(r => [r.position, r.ids[provider], r.unavailable, !!r.partial]),
      list.tracks.map(t => [t.position, t.id, !!t.unavailable, list.partial]));
  }
  const tail = await sendPage(page(401, 632), {}, 200, 'import');
  assert.equal(tail.partial, true);
  for (const change of [{ id: 'X'.repeat(22) }, { total: 631 }, { name: 'Changed' }])
    assert.equal((await sendPage(page(1, 2), change, 409)).importId, tail.importId);
  for (const invalid of [[...page(1, 2), ...page(2, 2)], page(633, 633),
    [...page(1, 2), { ...entry, position: 401, title: 'Changed' }]])
    assert.equal((await sendPage(invalid, {}, 409)).tracks.length, 232);
  assert.equal((await sendPage(page(0, 1))).importId, tail.importId);
  assert.equal((await pipeCommand('chrome/status', 200)).issue, 'unavailable');
  const gap = await sendPage(page(1, 399));
  assert.equal(gap.partial, true);
  assert.equal(gap.tracks.length, 631);
  await checkExport(gap, 'spotify');
  const complete = await sendPage(page(399, 402));
  assert.equal(complete.partial, false);
  assert.deepEqual(complete.tracks.map(t => t.position), page(1, 632).map(t => t.position));
  assert.ok(complete.tracks.every(t => t.id === entry.id));
  assert.equal(complete.tracks[500].unavailable, true);
  await exportCSV(gap.importId, 409);
  await checkExport(complete, 'spotify');
  const chromeId = await start({ source: 'chrome', sourceId: complete.importId, dest: 'youtube', targetId: 'PL_ok' });
  const { data: review } = await poll(chromeId);
  assert.equal(review.status, 'ready');
  assert.equal(review.sourceExpected, 632);
  assert.equal(review.sourceUnavailable, 1);
  assert.deepEqual(review.rows.map(r => r.originalPosition), complete.tracks.map(t => t.position));
  await sendPage(page(1, 2), {}, 200, 'import');
  const cancelled = await pipeCommand('chrome/append', 200);
  assert.deepEqual(await pipeCommand('chrome/cancel', 200), { linked: extension });
  assert.equal((await upload(extension, seal(cancelled, { error: true }))).status, 403);
  const unknown = await sendPage(page(1, 2), { total: 0 }, 200, 'import');
  assert.equal(unknown.partial, true);
  assert.equal((await pipeCommand('chrome/append', 200)).issue, 'unavailable');
  const targetCode = source => pipeCommand('chrome/target\t' + source, 200);
  const ytKey = await pipeCommand('chrome/youtube', 200);
  const yt = { ...entry, id: 'abcdefghijk' };
  const fragment = { id: 'PL_stub', name: 'YTM', total: 9, rows: [yt, { ...yt, title: 'Other' }, yt, { ...yt, id: null }] };
  assert.equal((await upload(extension, seal(ytKey, fragment))).status, 200);
  const source = (await pipeCommand('chrome/status', 200)).youtube.importId;
  assert.equal((await pipeCommand('chrome/append', 200)).issue, 'unavailable');
  const target = { id: 'T'.repeat(22), name: 'Destination', total: 20, rows: page(3, 4) };
  const staleKey = await targetCode(source);
  assert.equal(staleKey.target, true);
  const freshTarget = await targetCode(source);
  assert.equal((await upload(extension, seal(staleKey, target))).status, 400);
  assert.equal((await upload(extension, seal(freshTarget, target))).status, 200);
  const compared = await pipeCommand('chrome/status', 200);
  assert.equal(compared.playlist, undefined);
  assert.equal(compared.comparison.targetId, target.id);
  assert.equal(compared.comparison.partial, true);
  assert.equal(compared.comparison.rows[0].youtubeID, yt.id);
  assert.equal(compared.comparison.rows[0].spotifyID, undefined);
  assert.deepEqual(compared.comparison.rows.map(r => [r.position, r.status, r.candidate?.position]),
    [[1, 'candidate', 3], [2, 'unknown', undefined], [3, 'candidate', 3], [4, 'unavailable', undefined]]);
  const change = await targetCode(source);
  assert.equal((await upload(extension, seal(change, { ...target, id: 'X'.repeat(22), rows: page(5, 5) }))).status, 200);
  assert.equal((await pipeCommand('chrome/status', 200)).comparison.rows[0].candidate.position, 5);
  const abort = await targetCode(source);
  await pipeCommand('chrome/cancel', 200);
  assert.equal((await upload(extension, seal(abort, target))).status, 403);
  assert.equal((await targetCode(source)).issue, 'stale');
  const ytmPage = async (first, last, change = {}, status = 200, action = 'append') => {
    const code = await pipeCommand('chrome/' + action, 200);
    assert.ok(code.code.startsWith('ytm:'));
    const rows = page(first, last).map(({ position }) => ({ ...yt, position }));
    const packet = seal(code, { ...fragment, indexed: true, total: 632, rows, ...change });
    assert.equal((await upload(extension, packet)).status, status);
    return (await pipeCommand('chrome/status', 200)).youtube;
  };
  const lastPage = await ytmPage(401, 632, {}, 200, 'youtube');
  assert.equal(lastPage.partial, true);
  for (const change of [{ id: 'PL_other' }, { total: 633 }, { indexed: false },
    { rows: [{ ...yt, position: 401, title: 'Different' }] }])
    assert.equal((await ytmPage(1, 2, change, 409)).importId, lastPage.importId);
  const oneMissing = await ytmPage(1, 399);
  assert.equal(oneMissing.partial, true);
  assert.equal(oneMissing.tracks.length, 631);
  await checkExport(oneMissing, 'youtube');
  const completeYT = await ytmPage(399, 402);
  assert.equal(completeYT.partial, false);
  await checkExport(completeYT, 'youtube');
  assert.deepEqual(completeYT.tracks.map(t => t.position), page(1, 632).map(t => t.position));
  assert.equal((await targetCode(oneMissing.importId)).issue, 'stale');
  const reviewKey = await targetCode(completeYT.importId);
  assert.equal((await upload(extension, seal(reviewKey, target))).status, 200);
  const view = await pipeCommand('chrome/status', 200);
  assert.equal(view.playlist, undefined);
  assert.equal(view.comparison.rows.length, 632);
  assert.ok(view.comparison.rows.every((r, i) => r.position === i + 1 && r.youtubeID === yt.id && r.status === 'candidate'));
  const replacement = await ytmPage(1, 3, {}, 200, 'youtube');
  await exportCSV(completeYT.importId, 409);
  const cancelledYT = await pipeCommand('chrome/append', 200);
  await pipeCommand('chrome/cancel', 200);
  await exportCSV(replacement.importId, 409);
  assert.equal((await upload(extension, seal(cancelledYT, fragment))).status, 403);
  const fileInput = 'csv\t1:' + Buffer.from('title,spotify_id\nOne,' + entry.id).toString('base64');
  const [csvInput] = await pipeCommand(fileInput, 200);
  const csvKey = await targetCode(csvInput.importId);
  assert.equal((await upload(extension, seal(csvKey, target))).status, 200);
  const exactRow = (await pipeCommand('chrome/status', 200)).comparison.rows[0];
  assert.equal(exactRow.status, 'present');
  assert.equal(exactRow.spotifyID, entry.id);
  const oldKey = await targetCode(csvInput.importId);
  await pipeCommand(fileInput, 200);
  assert.equal((await upload(extension, seal(oldKey, target))).status, 403);
  assert.equal((await targetCode(csvInput.importId)).issue, 'stale');
  assert.deepEqual(await pipeCommand('chrome/disconnect', 200), {});
  assert.equal((await hello(extension, challenge)).status, 403);
  await pipeCommand('chrome/start\t' + extension, 200);
  const apple = 'apple\thttps://music.apple.com/us/playlist/pl.';
  await pipeCommand('apple\thttps://example.invalid/us/playlist/pl.full', 400);
  await pipeCommand(apple + 'short', 400);
  const appleRows = await pipeCommand(apple + 'full?discard=1', 200);
  assert.deepEqual(appleRows.map(r => [r.position, r.ids.apple, r.partial]),
    [[1, '101', false], [2, '202', false], [3, '101', false]]);
  const appleDraft = await poll(await start({ source: 'csv', sourceId: appleRows[0].importId, dest: 'youtube', targetId: 'PL_ok' }));
  assert.equal(appleDraft.data.status, 'ready');
  assert.deepEqual(appleDraft.data.rows.map(r => r.originalPosition), [1, 2, 3]);
  assert.ok(appleDraft.data.rows[0].options.some(t => t.id === 'abcdefghijk'));
  const csv = (text, count) => 'csv\t' + (count ? count + ':' : '') + Buffer.from(text).toString('base64');
  await pipeCommand(csv('title\n'), 400);
  await exportCSV(appleRows[0].importId, 409);
  const inputCSV = 'title,artist,album,position,unavailable,password\n"Я, ""А""",X,Y,1,0,omit-me\nB,X,Y,2,1,\n"Я, ""А""",X,Y,3,0,';
  const originalRows = await pipeCommand(csv(inputCSV, 3), 200);
  const exportId = originalRows[0].importId;
  await exportCSV(exportId + 'x', 409);
  const savedCSV = await exportCSV(exportId);
  assert.equal(savedCSV.partial, false);
  assert.doesNotMatch(savedCSV.csv, /password|omit-me|importId/);
  const restoredRows = await pipeCommand(csv(savedCSV.csv, 3), 200);
  assert.deepEqual(restoredRows.map(({ importId, ...row }) => row), originalRows.map(({ importId, ...row }) => row));
  await exportCSV(exportId, 409);
  const [shortCSV] = await pipeCommand(csv(inputCSV, 4), 200);
  const incompleteCSV = await exportCSV(shortCSV.importId);
  assert.equal(incompleteCSV.partial, true);
  assert.ok((await pipeCommand(csv(incompleteCSV.csv, 3), 200)).every(row => row.partial));
  for (const positions of [[1, 3], [1, 1, 3], [2, 1, 3], [1, 2]]) {
    const [row] = await pipeCommand(csv('title,position\n' + positions.map(n => 'Fixture,' + n).join('\n'), 3), 200);
    assert.equal(row.partial, true);
  }
  await pipeCommand(csv('title,position\nFixture,0', 1), 400);
  const ids = Array.from({ length: 632 }, (_, i) => (i % 2 ? 'B' : 'A').repeat(22));
  const longCSV = 'position,title,artist,spotify_id,unavailable\n' + ids.map((id, i) =>
    [i + 1, i % 2 ? 'Second' : 'Fixture', 'Artist', id, Number(i === 500)].join(',')).join('\n');
  const [full] = await pipeCommand(csv(longCSV, 632), 200);
  assert.equal(full.partial, false);
  const longId = await start({ source: 'csv', sourceId: full.importId, dest: 'youtube', targetId: 'PL_ok' });
  const { data: matched } = await poll(longId);
  assert.equal(matched.status, 'ready');
  assert.equal(matched.importPartial, false);
  assert.equal(matched.sourceExpected, 632);
  assert.equal(matched.sourceUnavailable, 1);
  assert.deepEqual(matched.rows.map(r => r.originalPosition), ids.map((_, i) => i + 1));
  assert.deepEqual(matched.rows.map(r => r.source.ids.spotify), ids);
  assert.ok(matched.rows.at(-1).options.some(t => t.id === 'secondvideo'));
  const csvRows = await pipeCommand(csv('title,artist,position,unavailable\nА,X,7,0\n"B,C",Y,3,1\nА,X,7,0'), 200);
  assert.deepEqual(csvRows.map(r => [r.row, r.position, r.title, r.unavailable]),
    [[2, 7, 'А', false], [3, 3, 'B,C', true], [4, 7, 'А', false]]);
  await pipeCommand(previewPath + '/' + longId, 409);
  const csvDraft = await checkImport('csv', csvRows[0].importId, [7, 3, 7]);
  await pipeCommand(csv('title\n"broken'), 400);
  await pipeCommand(csvDraft, 409);
  assert.equal((await call('/api/csv', previewOwner.auth)).status, 403);
  const { id } = await pipeCommand(previewPath + '\t' + JSON.stringify(selection), 202);
  assert.equal((await call(previewPath + '/' + id, next.auth)).status, 403);
  const { data } = await poll(id);
  assert.equal(data.status, 'ready');
  assert.deepEqual(await pipeCommand(previewPath + '/' + id, 200), data);
  assert.deepEqual(data.rows.map(row => [row.position, row.source.id, row.status]),
    [[1, 'track', 'matched'], [2, 'different', 'matched'], [3, 'track', 'matched']]);
  const reviewPath = previewPath + '/' + id + '/review';
  const decide = (body, auth = previewOwner.auth) => call(reviewPath, auth, body);
  const choice = { revision: data.revision, position: 1, candidateId: 'abcdefghijk' };
  assert.equal(data.revision, 0);
  assert.equal((await decide(choice, next.auth)).status, 403);
  assert.equal((await decide({ ...choice, position: 0 })).status, 400);
  assert.equal((await decide({ ...choice, position: 2 })).status, 409);
  assert.equal((await decide({ ...choice, targetId: 'PL_other' })).status, 400);
  for (const flag of ['changed', 'revoked']) {
    await writeFile(join(root, flag), '');
    assert.equal((await decide(choice)).status, 403);
    await unlink(join(root, flag));
  }
  assert.deepEqual(await pipeCommand(reviewPath + '	' + JSON.stringify(choice), 200), { revision: 1 });
  const skip = { revision: 1, position: 3, candidateId: null };
  assert.equal((await decide({ ...skip, revision: 0 })).status, 409);
  const refreshed = (await poll(id)).data;
  assert.equal(refreshed.revision, 1);
  assert.deepEqual(refreshed.review.choices, { 0: 'abcdefghijk' });
  const race = await Promise.all([decide(skip), decide(skip)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const edited = (await poll(id)).data;
  assert.equal(edited.revision, 2);
  assert.deepEqual(edited.review.choices, { 0: 'abcdefghijk', 2: null });
  assert.deepEqual(edited.rows, data.rows);
  const preflightPath = previewPath + '/' + id + '/preflight';
  const confirm = { revision: 3, targetId: selection.targetId, confirmed: true };
  const check = (patch, auth = previewOwner.auth) => call(preflightPath, auth, { ...confirm, ...patch });
  assert.equal((await check({ revision: 2 })).status, 409); // middle position undecided
  assert.equal((await decide({ revision: 2, position: 2, candidateId: 'secondvideo' })).status, 200);
  assert.equal((await check({}, next.auth)).status, 403);
  assert.equal((await check({ revision: 2 })).status, 409);
  assert.equal((await check({ confirmed: false })).status, 400);
  assert.equal((await check({ targetId: 'PL_other' })).status, 400);
  assert.equal((await check({ choices: {} })).status, 400);
  for (const flag of ['changed', 'revoked']) {
    await writeFile(join(root, flag), '');
    assert.equal((await check({})).status, 403);
    await unlink(join(root, flag));
  }
  const counts = { revision: 3, selected: 2, unique: 2, skipped: 1 };
  assert.deepEqual(await pipeCommand(preflightPath + '\t' + JSON.stringify(confirm), 200), counts);
  assert.deepEqual(await (await check({})).json(), counts);
  assert.equal((await poll(id)).data.revision, 3);
  assert.equal((await call('/api/drafts/' + id + '/apply', previewOwner.auth, true)).status, 403);
  const reverse = await start({ source: 'youtube', sourceId: selection.targetId,
    dest: 'spotify', targetId: selection.sourceId });
  assert.equal((await poll(reverse)).data.status, 'ready');
  assert.equal((await call(previewPath + '/' + reverse + '/preflight', previewOwner.auth,
    { revision: 0, confirmed: true, targetId: selection.sourceId })).status, 403); // read-only Spotify
  const [local] = await pipeCommand(csv('title,artist\nFixture,Artist'), 200);
  const limit = await poll(await start({ source: 'csv', sourceId: local.importId, dest: 'youtube', targetId: 'PL_limit' }));
  assert.equal((await decide(choice)).status, 404);
  assert.equal(limit.response.status, 429);
  assert.equal(limit.response.headers.get('retry-after'), '60');
  assert.equal(limit.data.retryAfter, 60);
  assert.equal((await submit(selection)).status, 429);
  previewOwner.child.stdin.end();
  await previewOwner.closed;
  await assert.rejects(hello(extension, challenge));
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), db);
  // Real server + owner pipe. Only the child provider transport is stubbed.
  const openPipe = async mode => {
    previewOwner = launch({ TEST_PREVIEW: '1', TEST_APPLY: mode }, '--native-pipe');
    await once(previewOwner.child.stdout, 'data');
  };
  const postPipe = (path, body, code) => pipeCommand(path + '\t' + JSON.stringify(body), code);
  async function until(predicate) {
    for (let n = 0; n < 200; n++) {
      if (await predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Timed out waiting for native transfer');
  }
  // Create only through the owner pipe, with no Spotify account.
  await writeFile(file, JSON.stringify({ ...db, accounts:{ youtube:db.accounts.youtube } }));
  await openPipe('target');
  const create = (body, status = 200) => postPipe('/api/preview/youtube-target', body, status);
  const accept = ({ ticket }, code) => create({ ticket, confirmed:true }, code);
  await create({ name:' ' }, 400);
  await create({ name:'PL_ok' }, 409);
  const cancelledTicket = await create({ name:'Cancel' });
  await create({ ticket:cancelledTicket.ticket, confirmed:false }, 409);
  await accept(cancelledTicket, 409);
  const staleTicket = await create({ name:'Stale' });
  await writeFile(join(root, 'other-channel'), '');
  await accept(staleTicket, 403);
  await unlink(join(root, 'other-channel'));
  const ticket = await create({ name:' Fresh ' });
  assert.equal(ticket.channel, 'Owner');
  assert.equal((await accept(ticket, 200)).id, 'PL_created');
  await accept(ticket, 409);
  await create({ name:'fresh' }, 409);
  const [csvSource] = await pipeCommand(csv('title,artist,position\nFixture,Artist,1', 1), 200);
  const newDraft = await postPipe(previewPath, { ...selection, source:'csv', sourceId:csvSource.importId, targetId:'PL_created' }, 202);
  assert.equal((await poll(newDraft.id)).data.status, 'ready');
  await accept(await create({ name:'Denied' }), 403);
  await accept(await create({ name:'Lost' }), 503);
  previewOwner.child.stdin.end();
  await previewOwner.closed;
  await openPipe('target');
  await create({ name:'Lost' }, 409);
  assert.equal(await readFile(join(root, 'creates'), 'utf8'), 'Fresh,Denied,Lost,');
  previewOwner.child.stdin.end();
  await previewOwner.closed;
  await unlink(join(root, 'new-target'));
  await writeFile(file, JSON.stringify(db));
  // One engine session, four fresh drafts. Count provider calls separately from status polling.
  await openPipe('bench');
  const resumeKeys = Array.from({ length:632 }, (_, i) => String(i === 200 ? 998 : i).padStart(3, '0'));
  const resumeCSV = 'title,artist,duration_ms\n' + resumeKeys.map(k => 'Cut' + k + '!,Artist' + k + ',180000').join('\n');
  const meter = join(root, 'measure');
  const chromeRows = resumeKeys.map((key, i) => ({
    id: key.padStart(22, 'X'), position: i + 1, title: 'Cut' + key + '!', artist: 'Artist' + key, duration: 180000,
  }));
  async function chromeSnapshot() {
    const tail = await sendPage(chromeRows.slice(400), {}, 200, 'import');
    assert.equal(tail.partial, true);
    await postPipe('continuation/status', { matching:'chrome', sourceId:tail.importId }, 409);
    const full = await sendPage(chromeRows.slice(0, 402));
    assert.notEqual(full.importId, tail.importId);
    assert.equal(full.partial, false);
    assert.equal(full.tracks.length, 632);
    return full;
  }
  for (const source of ['csv', 'chrome']) {
    if (source === 'chrome') {
      await unlink(join(root, 'search-released'));
      const pair = await pipeCommand('chrome/start\t' + extension, 200);
      assert.equal((await hello(extension, pair.code.split('#')[1])).status, 200);
    }
    const snapshot = source === 'chrome' ? chromeSnapshot : async () => (await pipeCommand(csv(resumeCSV, 632), 200))[0];
    const delayed = await snapshot();
    const delayedInput = { ...selection, source, sourceId:delayed.importId };
    const reopen = (status = 200, sourceId = delayed.importId) => postPipe('continuation/status', { matching:source, sourceId }, status);
    const initial = await postPipe(previewPath, delayedInput, 202);
    assert.equal(initial.progress.phase, 'checking');
    assert.equal(initial.progress.etaSeconds, undefined);
    const currentPath = previewPath + '/' + initial.id;
    const waiting = join(root, 'search-waiting');
    await until(async () => (await readFile(waiting, 'utf8').catch(() => null)) === '');
    await writeFile(join(root, 'advance-clock'), '');
    const current = await pipeCommand(currentPath, 200);
    await unlink(join(root, 'advance-clock'));
    assert.equal(current.progress.phase, 'matching');
    assert.deepEqual([current.processed, current.progress.done, current.progress.total], [200, 200, 632]);
    assert.ok(current.progress.etaSeconds > 0);
    assert.deepEqual(await reopen(), { state:'busy' });
    await postPipe(previewPath, delayedInput, 409);
    const stopMatch = { phase:'matching', targetId:selection.targetId };
    await postPipe(currentPath + '/stop', { ...stopMatch, targetId:'PL_other' }, 409);
    const paused = await postPipe(currentPath + '/stop', stopMatch, 202);
    assert.deepEqual([paused.id, paused.saved, paused.remaining], [initial.id, 200, 432]);
    assert.ok(paused.expires > Date.now() && paused.expires <= Date.now() + 300000);
    await unlink(waiting);
    await until(async () => (await readFile(join(root, 'search-released'), 'utf8').catch(() => null)) === '');
    await pipeCommand(currentPath, 409);
    await writeFile(join(root, 'other-channel'), '');
    await pipeCommand('/api/playlists?provider=youtube', 403);
    await unlink(join(root, 'other-channel'));
    await writeFile(meter, '');
    const restored = await reopen();
    assert.deepEqual(restored, { ...paused, state:'paused', targetId:selection.targetId });
    await reopen(409, randomUUID());
    assert.deepEqual(await reopen(), restored);
    const resumeInput = { ...delayedInput, resumeId: restored.id };
    await postPipe(previewPath, { ...resumeInput, targetId:'PL_other' }, 409);
    await postPipe(previewPath, { ...resumeInput, resumeId:randomUUID() }, 409);
    await writeFile(join(root, 'advance-clock'), '');
    await reopen(409);
    await postPipe(previewPath, resumeInput, 409);
    await unlink(join(root, 'advance-clock'));
    assert.equal(await readFile(meter, 'utf8'), '');
    for (const pass of ['resume', 'fresh']) {
      if (pass === 'fresh') {
        const fresh = await snapshot();
        await reopen(409);
        await postPipe(previewPath, delayedInput, 409);
        await postPipe(previewPath, resumeInput, 409);
        delayedInput.sourceId = fresh.importId;
      }
      await writeFile(meter, '');
      const { data } = await poll((await postPipe(previewPath, pass === 'resume' ? resumeInput : delayedInput, 202)).id);
      const calls = (await readFile(meter, 'utf8')).split(',').filter(Boolean);
      await unlink(meter);
      const searches = calls.filter(name => name === 'search').length;
      t.diagnostic(source + ' ' + pass + ' after stop at 200/632: searches=' + searches + ' calls=' + calls.length);
      assert.equal(data.status, 'ready');
      assert.equal(searches, pass === 'resume' ? 432 : 632);
      assert.deepEqual(data.rows.map(row => row.originalPosition), resumeKeys.map((_, i) => i + 1));
      assert.equal(data.rows[200].match.id, 'rightvid998');
    }
    await writeFile(join(root, 'other-channel'), '');
    assert.equal((await poll((await postPipe(previewPath, delayedInput, 202)).id)).response.status, 403);
    await unlink(join(root, 'other-channel'));
  }
  // Explicit CSV skips persist without provider metadata or prior selections.
  {
    const original = 'title,artist\nCut001,Artist001\nCut002,Artist002\nCut003,Artist003';
    const openCSV = async (text, targetId = 'PL_ok') => {
      const [item] = await pipeCommand(csv(text, 3), 200);
      const input = { ...selection, targetId, source:'csv', sourceId:item.importId };
      const id = (await postPipe(previewPath, input, 202)).id;
      assert.equal((await poll(id)).data.status, 'ready');
      return previewPath + '/' + id;
    };
    const firstPath = await openCSV(original);
    await postPipe(firstPath + '/review', { revision:0, position:1, candidateId:null }, 200);
    await postPipe(firstPath + '/review', { revision:1, position:2, candidateId:'rightvid002' }, 200);
    assert.equal((await call(firstPath + '/csv-checkpoint', next.auth, { action:'save', revision:2 })).status, 403);
    assert.deepEqual(await postPipe(firstPath + '/csv-checkpoint', { action:'save', revision:2 }, 200), { saved:true, skipped:1, revision:2 });
    const savedText = await readFile(join(profile, 'csv-skips.json'), 'utf8');
    assert.deepEqual(Object.keys(JSON.parse(savedText)).sort(), ['checksum','fingerprint','skipped','total','version']);
    assert.ok(!/rightvid|Cut001|Artist|synthetic|PL_ok/.test(savedText));
    previewOwner.child.stdin.end(); await previewOwner.closed;
    await openPipe('bench');
    const [reimport] = await pipeCommand(csv(original, 3), 200);
    const input = { ...selection, source:'csv', sourceId:reimport.importId };
    const checkSkips = { sourceId:reimport.importId, targetId:'PL_ok' };
    assert.equal((await call(previewPath + '/csv-checkpoint', next.auth, checkSkips)).status, 403);
    const offer = await postPipe(previewPath + '/csv-checkpoint', checkSkips, 200);
    assert.deepEqual(offer, { count:1, ticket:JSON.parse(savedText).checksum });
    const journalPath = join(profile, 'csv-skips.json');
    const legacy = { ...JSON.parse(savedText), version:1 }; delete legacy.checksum;
    await writeFile(journalPath, JSON.stringify(legacy), { mode:0o600 });
    await postPipe(previewPath + '/csv-checkpoint', checkSkips, 409);
    await writeFile(journalPath, '{', { mode:0o600 });
    await postPipe(previewPath + '/csv-checkpoint', checkSkips, 500);
    await writeFile(meter, '');
    const corruptID = (await postPipe(previewPath, { ...input, restoreSkips:offer.ticket }, 202)).id;
    assert.equal((await poll(corruptID)).response.status, 500);
    assert.equal((await readFile(meter, 'utf8')).includes('search'), false);
    await writeFile(journalPath, savedText, { mode:0o600 });
    const tampered = { ...JSON.parse(savedText), skipped:[1] };
    await writeFile(journalPath, JSON.stringify(tampered), { mode:0o600 });
    await postPipe(previewPath + '/csv-checkpoint', checkSkips, 409);
    await writeFile(meter, '');
    const invalidID = (await postPipe(previewPath, { ...input, restoreSkips:offer.ticket }, 202)).id;
    assert.equal((await poll(invalidID)).response.status, 409);
    assert.equal((await readFile(meter, 'utf8')).includes('search'), false);
    await writeFile(journalPath, savedText, { mode:0o600 });
    await writeFile(join(root, 'new-target'), '');
    await postPipe(previewPath + '/csv-checkpoint', { ...checkSkips, targetId:'PL_created' }, 409);
    await unlink(join(root, 'new-target'));
    await writeFile(join(root, 'other-channel'), '');
    await postPipe(previewPath + '/csv-checkpoint', checkSkips, 403);
    await writeFile(meter, '');
    const foreignID = (await postPipe(previewPath, { ...input, restoreSkips:offer.ticket }, 202)).id;
    assert.equal((await poll(foreignID)).response.status, 403);
    assert.equal((await readFile(meter, 'utf8')).includes('search'), false);
    await unlink(join(root, 'other-channel'));
    await writeFile(meter, '');
    const staleID = (await postPipe(previewPath, { ...input, restoreSkips:'0'.repeat(64) }, 202)).id;
    assert.equal((await poll(staleID)).response.status, 409);
    const restoredID = (await postPipe(previewPath, { ...input, restoreSkips:offer.ticket }, 202)).id;
    const restoredDraft = (await poll(restoredID)).data;
    assert.equal(restoredDraft.status, 'ready');
    assert.deepEqual(restoredDraft.rows.map(row => row.originalPosition), [1,2,3]);
    assert.equal(restoredDraft.rows[0].status, 'skipped');
    assert.deepEqual(restoredDraft.review.choices, { 0:null });
    assert.equal((await readFile(meter, 'utf8')).split(',').filter(name => name === 'search').length, 2);
    await writeFile(meter, '');
    const ordinaryID = (await postPipe(previewPath, { ...input, resumeId:'fresh' }, 202)).id;
    const ordinary = (await poll(ordinaryID)).data;
    assert.equal(ordinary.status, 'ready');
    assert.equal(ordinary.rows[0].status, 'matched');
    assert.equal(ordinary.review, undefined);
    assert.equal((await readFile(meter, 'utf8')).split(',').filter(name => name === 'search').length, 3);
    await unlink(meter);
    const changed = await openCSV(original.replace('Cut003','Cut004'));
    const [changedImport] = await pipeCommand(csv(original.replace('Cut003','Cut004'), 3), 200);
    await postPipe(previewPath + '/csv-checkpoint', { sourceId:changedImport.importId, targetId:'PL_ok' }, 409);
    await postPipe(changed + '/csv-checkpoint', { action:'restore', revision:0 }, 409);
    const changedBytes = await openCSV(original.replaceAll('\n','\r\n'));
    await postPipe(changedBytes + '/csv-checkpoint', { action:'restore', revision:0 }, 409);
    await writeFile(join(root, 'new-target'), '');
    const wrongTarget = await openCSV(original, 'PL_created');
    await postPipe(wrongTarget + '/csv-checkpoint', { action:'restore', revision:0 }, 409);
    await unlink(join(root, 'new-target'));
    const fresh = await openCSV(original);
    await writeFile(join(root, 'other-channel'), '');
    await postPipe(fresh + '/csv-checkpoint', { action:'restore', revision:0 }, 403);
    await unlink(join(root, 'other-channel'));
    assert.deepEqual(await postPipe(fresh + '/csv-checkpoint', { action:'restore', revision:0 }, 200), { restored:true, skipped:1, revision:1 });
    const restored = await pipeCommand(fresh, 200);
    assert.deepEqual(restored.review.choices, { 0:null });
    await postPipe(fresh + '/csv-checkpoint', { action:'restore', revision:1 }, 409);
    await postPipe(fresh + '/preflight', { revision:1, targetId:'PL_ok', confirmed:true }, 409);
    await assert.rejects(stat(join(root, 'unexpected-write')), { code:'ENOENT' });
  }
  // User decisions survive a failed manual search only in the current process.
  {
    const original = 'title,artist\nCut001,Artist001\nCut002,Artist002';
    const [snapshot] = await pipeCommand(csv(original, 2), 200);
    const input = { ...selection, source:'csv', sourceId:snapshot.importId };
    const id = (await postPipe(previewPath, input, 202)).id;
    assert.equal((await poll(id)).data.status, 'ready');
    const path = previewPath + '/' + id;
    await postPipe(path + '/review', { revision:0, position:1, candidateId:'rightvid001' }, 200);
    await writeFile(join(root, 'search-quota'), '');
    await writeFile(join(root, 'quota-searches'), '');
    for (const key of ['997','996'])
      await postPipe(path + '/search', { revision:1, position:2, query:'Cut'+key }, 429);
    const retained = await pipeCommand(path, 200);
    assert.equal(retained.review.sequence, 1);
    assert.deepEqual(retained.review.choices, { 0:'rightvid001' });
    assert.equal(await readFile(join(root, 'quota-searches'), 'utf8'), '997,996,');
    previewOwner.child.stdin.end();
    await previewOwner.closed;
    await openPipe('bench');
    const [same] = await pipeCommand(csv(original, 2), 200);
    assert.notEqual(same.importId, snapshot.importId);
    assert.deepEqual(await postPipe('continuation/status', { matching:'csv', sourceId:same.importId }, 200), { state:'empty' });
    await pipeCommand(path, 404);
    await postPipe(previewPath, { ...input, sourceId:same.importId, resumeId:id }, 409);
    await writeFile(join(root, 'other-channel'), '');
    const foreign = (await postPipe(previewPath, { ...input, sourceId:same.importId }, 202)).id;
    assert.equal((await poll(foreign)).response.status, 403);
    await unlink(join(root, 'other-channel'));
    const [changed] = await pipeCommand(csv(original + '\nCut003,Artist003', 3), 200);
    await postPipe(previewPath, { ...input, sourceId:changed.importId, resumeId:id }, 409);
    await writeFile(join(root, 'quota-searches'), '');
    const [limited] = await pipeCommand(csv('title,artist\nCut001,Artist001\nCut997,Artist997\nCut996,Artist996', 3), 200);
    const interrupted = (await postPipe(previewPath, { ...input, sourceId:limited.importId }, 202)).id;
    assert.equal((await poll(interrupted)).response.status, 429);
    assert.equal(await readFile(join(root, 'quota-searches'), 'utf8'), '001,997,');
    await postPipe('continuation/status', { matching:'csv', sourceId:limited.importId }, 409);
    await assert.rejects(stat(join(root, 'unexpected-write')), { code:'ENOENT' });
    await unlink(join(root, 'search-quota'));
  }
  const keys = Array.from({ length:632 }, (_, i) => String(i % 600).padStart(3, '0'));
  const catalog = 'position,title,artist,duration_ms,spotify_id,unavailable\n' + keys.map((key, i) =>
    [i+1, 'Cut' + key + '!', key === '599' ? '' : 'Artist' + key + (+key % 10 ? '' : ' feat. Guest'),
      180000, key.padStart(22, 'X'), Number(key === '599')].join(',')).join('\n');
  let benchInput;
  for (const pass of ['cold', 'warm', 'reimport', 'expired']) {
    if (pass === 'expired') await writeFile(join(root, 'advance-clock'), '');
    if (pass === 'cold' || pass === 'reimport') {
      const [snapshot] = await pipeCommand(csv(catalog, keys.length), 200);
      benchInput = { ...selection, source:'csv', sourceId:snapshot.importId };
    }
    await writeFile(meter, '');
    const before = performance.now();
    const draftId = (await postPipe(previewPath, benchInput, 202)).id;
    const { data: draft } = await poll(draftId);
    const elapsed = Math.round(performance.now() - before);
    const calls = (await readFile(meter, 'utf8')).split(',').filter(Boolean);
    await unlink(meter);
    const searches = calls.filter(name => name === 'search').length;
    t.diagnostic(pass + ' ' + elapsed + 'ms calls=' + calls.length + ' searches=' + searches + ' ' + JSON.stringify(draft.counts));
    assert.equal(draft.status, 'ready');
    assert.equal(draft.revision, 0);
    assert.equal(searches, pass === 'warm' ? 61 : 599);
    assert.equal(calls.length, 3 + 2 * searches);
    assert.deepEqual(draft.counts, { matched:566, review:65, unavailable:1 });
    assert.equal(draft.rows.length, keys.length);
    for (const [i, row] of draft.rows.entries()) {
      const key = keys[i];
      assert.equal(row.originalPosition, i+1);
      if (key === '599') assert.equal(row.status, 'unavailable');
      else if (key === '598') assert.equal(row.status, 'review');
      else if (Number(key) % 10 === 0) {
        assert.equal(row.status, 'review');
        assert.equal(row.options[0].id, 'rightvid' + key);
      } else assert.equal(row.match?.id, 'rightvid' + key, key);
      if (row.status !== 'matched') assert.equal(row.match, null);
    }
    const review = previewPath + '/' + draftId + '/review';
    await postPipe(review, { revision:0, position:1, candidateId:'rightvid000' }, 200);
    await postPipe(review, { revision:1, position:599, candidateId:null }, 200);
    assert.deepEqual((await poll(draftId)).data.review.choices, { 0:'rightvid000', 598:null });
    if (pass !== 'expired') continue;
    // Pin two user choices, one still in the destination and one now missing.
    await postPipe(review, { revision:2, position:33, candidateId:'rightvid032' }, 200);
    await postPipe(review, { revision:3, position:34, candidateId:'rightvid033' }, 200);
    const updated = keys.filter(key => key !== '100').concat(Array.from({ length:10 }, (_, i) => String(600+i)), '601');
    const changedCSV = 'position,title,artist,spotify_id,youtube_id,unavailable\n' + updated.map((key, i) =>
      [i+1, 'Cut' + key + '!', 'Artist' + key, key.padStart(22, 'X'),
        Number(key) < 598 && !['032','033'].includes(key) || key === '600' ? 'rightvid' + key : '',
        Number(key === '599')].join(',')).join('\n');
    const deltaPath = previewPath + '/' + draftId + '/delta';
    const compare = (snapshot, code, patch = {}) => postPipe(deltaPath, {
      sourceId:snapshot.importId, targetId:'PL_ok', revision:4, ...patch
    }, code);
    const [partial] = await pipeCommand(csv(changedCSV, 643), 200);
    const prepareMissing = (snapshot, code, patch = {}) => compare(snapshot, code, { missingOnly:true, ...patch });
    await prepareMissing(partial, 409);
    await compare(partial, 409);
    const [fresh] = await pipeCommand(csv(changedCSV, 642), 200);
    await compare(partial, 409);
    await prepareMissing(partial, 409);
    await compare(fresh, 409, { revision:3 });
    await compare(fresh, 409, { targetId:'PL_other' });
    await prepareMissing(fresh, 409, { revision:3 });
    await prepareMissing(fresh, 409, { targetId:'PL_other' });
    await writeFile(join(root, 'other-channel'), '');
    await compare(fresh, 403);
    await prepareMissing(fresh, 403);
    await unlink(join(root, 'other-channel'));
    const existing = JSON.stringify([...new Set(keys.filter(key => key !== '033').concat('600'))].map(key => 'rightvid' + key));
    await writeFile(join(root, 'accepted'), existing);
    await writeFile(join(root, 'stale-count'), '');
    await compare(fresh, 409);
    await prepareMissing(fresh, 409);
    await unlink(join(root, 'stale-count'));
    await writeFile(join(root, 'google-limit'), 'rateLimitExceeded');
    await compare(fresh, 429);
    await prepareMissing(fresh, 429);
    await unlink(join(root, 'google-limit'));
    await writeFile(meter, '');
    const { states, ...plan } = await compare(fresh, 200);
    assert.equal(states.length, updated.length);
    assert.deepEqual([1,34,598,599,600,633,642].map(i => states[i-1]),
      ['existing','unknown','skipped','unknown','repeated','new','repeated']);
    assert.deepEqual(plan, { readOnly:true, total:642, existing:597, repeated:33, skipped:1, rows:[
      { position:34, reason:'unknown' }, { position:599, reason:'unknown' },
      ...Array.from({ length:9 }, (_, i) => ({ position:633+i, reason:'new' }))
    ] });
    const missing = await prepareMissing(fresh, 200);
    assert.equal(missing.readOnly, true);
    assert.deepEqual(missing.missing, [{ position:34, id:'rightvid033' }]);
    assert.deepEqual(missing.rows.map(r => r.position), updated.map((_, i) => i + 1));
    assert.deepEqual([34,598,599,633,642].map(i => missing.rows[i-1].reason),
      ['missing','skipped','unknown','new','repeated']);
    const reserve = async () => {
      const result = await prepareMissing(fresh, 200, { syncAction:'prepare' });
      assert.deepEqual(result.missing, missing.missing);
      assert.ok(result.confirmation && result.expires > Date.now());
      return { syncAction:'confirm', confirmed:true, confirmation:result.confirmation, missing:result.missing };
    };
    const cancelled = await reserve();
    await prepareMissing(fresh, 200, { syncAction:'cancel', confirmation:cancelled.confirmation });
    await prepareMissing(fresh, 409, cancelled);
    const expired = await reserve();
    await writeFile(join(root, 'expire-consent'), '');
    await prepareMissing(fresh, 409, expired);
    await unlink(join(root, 'expire-consent'));
    await prepareMissing(fresh, 409, { ...await reserve(), confirmed:false });
    await prepareMissing(fresh, 409, { ...await reserve(), missing:[] });
    const checked = await reserve();
    assert.deepEqual(await prepareMissing(fresh, 200, checked),
      { readOnly:true, checked:true, missing:missing.missing });
    await prepareMissing(fresh, 409, checked);
    const changed = await reserve();
    await writeFile(join(root, 'accepted'), JSON.stringify([...JSON.parse(existing), 'rightvid033']));
    await prepareMissing(fresh, 409, changed);
    assert.deepEqual((await prepareMissing(fresh, 200)).missing, []);
    await writeFile(join(root, 'accepted'), existing);
    const lost = await reserve();
    // Lost response: intent is durable but the target still does not show the ID.
    const id = randomUUID(), run = randomUUID(), sourceId = randomUUID(), ids = ['rightvid033'];
    const journalPath = join(profile, 'write-' + id + '.json');
    const prior = { id, source:'csv', sourceId, dest:'youtube', targetId:'PL_ok', revision:1,
      accounts:{ youtube:'synthetic' }, positions:[1], choices:{ 0:ids[0] }, selectedIds:ids,
      writePlan:{ schema:1, run, account:'synthetic', targetId:'PL_ok', allowed:ids } };
    const context = JSON.stringify([id,'csv',sourceId,null,'youtube','PL_ok','synthetic',1,ids]);
    await writeFile(journalPath, JSON.stringify({ run, at:Date.now(), context, plan:prior,
      outcome:{ status:'unverified' }, attempted:ids, responded:[] }), { mode:0o600, flag:'wx' });
    await prepareMissing(fresh, 409, lost);
    await prepareMissing(fresh, 409, lost);
    const uncertain = await prepareMissing(fresh, 200);
    assert.deepEqual(uncertain.missing, []);
    assert.equal(uncertain.rows[33].reason, 'unknown');
    await writeFile(journalPath, '{');
    await prepareMissing(fresh, 409);
    await unlink(journalPath);
    const consent = { ...await reserve(), syncAction:'reserve' };
    const reserved = await prepareMissing(fresh, 200, consent);
    assert.equal(reserved.readOnly && reserved.reserved, true);
    const savedSync = JSON.parse(await readFile(join(profile, 'sync.json'), 'utf8'));
    assert.equal(savedSync.run, reserved.run);
    assert.equal(savedSync.plan.parentId, draftId);
    assert.equal(savedSync.plan.sourceId, fresh.importId);
    assert.deepEqual(savedSync.plan.missing, missing.missing);
    assert.deepEqual(savedSync.batches, []);
    const reference = { run:reserved.run, sourceId:fresh.importId, targetId:'PL_ok', revision:4,
      missingOnly:true, missing:missing.missing };
    const status = { ...reference, syncAction:'status' };
    const apply = { ...reference, syncAction:'apply', confirmation:reserved.confirmation, confirmed:true };
    assert.deepEqual((await postPipe(deltaPath, status, 200)).rows, [{ position:34, status:'notSent' }]);
    await postPipe(deltaPath, { ...status, revision:5 }, 409);
    await postPipe(deltaPath, { ...apply, confirmation:consent.confirmation }, 409);
    await prepareMissing(fresh, 409, consent);
    assert.deepEqual((await prepareMissing(fresh, 200)).missing, []);
    await assert.rejects(stat(join(root, 'unexpected-write')), { code:'ENOENT' });
    assert.equal((await readFile(meter, 'utf8')).includes('search'), false);
    await unlink(meter);
    assert.equal(await readFile(join(root, 'accepted'), 'utf8'), existing);
    await postPipe(previewPath + '/' + draftId + '/apply', { targetId:'PL_ok', revision:4, confirmed:true }, 409);
    await writeFile(join(root, 'sync-test'), '');
    const acceptedRows = [{ position:34, status:'accepted' }];
    assert.deepEqual((await postPipe(deltaPath, apply, 200)).rows, acceptedRows);
    await postPipe(deltaPath, apply, 409);
    const restart = async () => {
      previewOwner.child.stdin.end();
      await previewOwner.closed;
      await openPipe('bench');
    };
    await restart();
    assert.deepEqual((await postPipe(deltaPath, status, 200)).rows, acceptedRows);
    assert.deepEqual(JSON.parse(await readFile(join(root, 'accepted'))), [...JSON.parse(existing), 'rightvid033']);

    // Synthetic journal transitions model acknowledgements without calling a provider write API.
    const batchJournalPath = join(profile, 'sync.json');
    const originalJournalForBatches = await readFile(batchJournalPath);
    const originalAcceptedForBatches = await readFile(join(root, 'accepted'));
    const batchKeys = Array.from({ length:12 }, (_, i) => 610+i);
    const batchCSV = 'position,title,artist,spotify_id\n' + batchKeys.map((key, i) =>
      [i+1, 'Cut'+key, 'Artist'+key, String(key).padStart(22, 'X')].join(',')).join('\n');
    const [batchBase] = await pipeCommand(csv(batchCSV, 12), 200);
    let batchPath = previewPath + '/' + (await postPipe(previewPath, { ...benchInput, sourceId:batchBase.importId }, 202)).id;
    assert.equal((await poll(batchPath.split('/').pop())).data.status, 'ready');
    const batchRows = batchKeys.map((key,i) => ({ position:i+1, id:'rightvid'+key }));
    for (const row of batchRows)
      await postPipe(batchPath + '/review', { ...row, candidateId:row.id, revision:row.position-1, id:undefined }, 200);
    const [batchUpdate] = await pipeCommand(csv(batchCSV, 12), 200);
    let batchInput = { sourceId:batchUpdate.importId, targetId:'PL_ok', revision:12, missingOnly:true };
    const batchDelta = (body, code) => postPipe(batchPath + '/delta', { ...batchInput, ...body }, code);
    const makeBatch = async ids => {
      const plan = await batchDelta({ syncAction:'prepare' }, 200);
      const selection = { syncAction:'subset', confirmation:plan.confirmation, ids };
      assert.ok(Buffer.byteLength(batchPath + '/delta\t' + JSON.stringify({ ...batchInput, ...selection }) + '\n') <= 512);
      const subset = await batchDelta(selection, 200);
      const reserve = { syncAction:'subset-reserve', confirmation:subset.confirmation, confirmed:true };
      assert.ok(Buffer.byteLength(batchPath + '/delta\t' + JSON.stringify({ ...batchInput, ...reserve }) + '\n') <= 512);
      await batchDelta({ syncAction:'reserve', confirmation:subset.confirmation, confirmed:true, compact:true }, 409);
      const result = await batchDelta(reserve, 200);
      await batchDelta(reserve, 409);
      return result;
    };
    await unlink(batchJournalPath);
    const firstBatch = await makeBatch(batchRows.slice(0,10).map(row => row.id).reverse());
    const batchStart = {syncAction:'start', run:firstBatch.run, compact:true, confirmed:true, confirmation:firstBatch.confirmation};
    const batchStatus = {syncAction:'status', run:firstBatch.run, compact:true};
    assert.ok(Buffer.byteLength(batchPath + '/delta\t' + JSON.stringify({...batchInput,...batchStart}) + '\n') <= 512);
    await writeFile(join(root, 'subset-write'), '');
    const beforeBatchSent = await readFile(join(root, 'sync-sent'), 'utf8');
    await batchDelta({...batchStart, confirmation:randomUUID()}, 409);
    await writeFile(join(root, 'other-channel'), '');
    await batchDelta(batchStart, 403);
    await unlink(join(root, 'other-channel'));
    await batchDelta(batchStart, 409);
    await unlink(batchJournalPath);
    const staleBatch = await makeBatch(batchRows.slice(0,10).map(row => row.id).reverse());
    const staleStart = {...batchStart, run:staleBatch.run, confirmation:staleBatch.confirmation};
    await batchDelta({...staleStart, revision:11}, 409);
    await batchDelta(staleStart, 409);
    assert.equal(await readFile(join(root, 'sync-sent'), 'utf8'), beforeBatchSent);
    await unlink(batchJournalPath);
    // Stop while the second selected ID is in flight. The in-flight success is retained.
    const stopBatch = await makeBatch(batchRows.slice(0,10).map(row => row.id).reverse());
    const stopStart = {...batchStart, run:stopBatch.run, confirmation:stopBatch.confirmation};
    const stopStatus = {...batchStatus, run:stopBatch.run};
    const stopCommand = {...stopStatus, syncAction:'stop'};
    assert.ok(Buffer.byteLength(batchPath + '/delta\t' + JSON.stringify({...batchInput,...stopCommand}) + '\n') <= 512);
    await writeFile(join(root, 'subset-hold'), '');
    await writeFile(join(root, 'hold'), '');
    try {
      await batchDelta(stopStart, 200);
      await until(async () => (await readFile(join(root, 'sync-sent'), 'utf8')).endsWith('rightvid611'));
      const pending = await batchDelta(stopStatus, 200);
      assert.deepEqual(pending.rows.map(row => row.status), ['accepted','uncertain',...Array(8).fill('notSent')]);
      await batchDelta({...stopCommand,run:randomUUID()}, 409);
      await batchDelta({...stopCommand,run:staleBatch.run}, 409);
      for (let count = 0; count < 2; count++)
        assert.deepEqual(await batchDelta(stopCommand, 200), {run:stopBatch.run,stopRequested:true});
    } finally { await unlink(join(root, 'hold')); await unlink(join(root, 'subset-hold')); }
    await until(async () => (await batchDelta(stopStatus, 200)).running === false);
    assert.deepEqual((await batchDelta(stopStatus, 200)).rows.map(row => row.status),
      ['accepted','accepted',...Array(8).fill('notSent')]);
    assert.equal((await readFile(join(root, 'sync-sent'), 'utf8')).slice(beforeBatchSent.length),
      batchRows.slice(0,2).map(row => row.id).join(''));
    await batchDelta(stopStart, 409);
    await batchDelta(stopCommand, 409);
    await writeFile(join(root, 'accepted'), originalAcceptedForBatches);
    await writeFile(join(root, 'sync-sent'), beforeBatchSent);
    await unlink(batchJournalPath);
    // A 429 while stopping leaves the in-flight ID uncertain, including after restart.
    const lostBatch = await makeBatch(batchRows.slice(0,10).map(row => row.id).reverse());
    const lostStart = {...batchStart, run:lostBatch.run, confirmation:lostBatch.confirmation};
    const lostStatus = {...batchStatus, run:lostBatch.run};
    const lostStop = {...lostStatus, syncAction:'stop'};
    await writeFile(join(root, 'subset-hold'), '');
    await writeFile(join(root, 'subset-429'), '');
    await writeFile(join(root, 'hold'), '');
    try {
      await batchDelta(lostStart, 200);
      await until(async () => (await readFile(join(root, 'sync-sent'), 'utf8')).endsWith('rightvid611'));
      const occupied = {syncAction:'subset-cancel',run:lostBatch.run,parentSourceId:batchBase.importId,
        ids:batchRows.slice(0,10).map(row => row.id)};
      await batchDelta(occupied, 409);
      await batchDelta(lostStop, 200);
      await batchDelta(lostStop, 200);
    } finally { await unlink(join(root, 'hold')); await unlink(join(root, 'subset-hold')); }
    await until(async () => (await batchDelta(lostStatus, 200)).running === false);
    const lostRows = batchRows.slice(0,10).map(({position}, i) => ({position,
      status:i === 0 ? 'accepted' : i === 1 ? 'uncertain' : 'notSent'}));
    assert.equal((await batchDelta(lostStatus, 200)).code, 429);
    assert.deepEqual((await batchDelta(lostStatus, 200)).rows, lostRows);
    assert.equal((await readFile(join(root, 'sync-sent'), 'utf8')).slice(beforeBatchSent.length),
      batchRows.slice(0,2).map(row => row.id).join(''));
    await unlink(join(root, 'subset-429'));
    await restart();
    await batchDelta(lostStart, 409);
    await batchDelta(lostStop, 409);
    const lostLookup = {syncAction:'subset-lookup',run:lostBatch.run,parentSourceId:batchBase.importId,
      ids:batchRows.slice(0,10).map(row => row.id)};
    assert.deepEqual(await batchDelta(lostLookup, 200), {run:lostBatch.run,cancelled:false,started:true});
    await batchDelta({...lostLookup,syncAction:'subset-cancel'}, 409);
    assert.deepEqual((await batchDelta(lostStatus, 200)).rows, lostRows);
    assert.deepEqual((await pipeCommand('history', 200)).sync.rows, lostRows.map((row,i) => ({...row,id:batchRows[i].id})));
    assert.equal((await readFile(join(root, 'sync-sent'), 'utf8')).slice(beforeBatchSent.length),
      batchRows.slice(0,2).map(row => row.id).join(''));
    await unlink(batchJournalPath);
    await writeFile(join(root, 'accepted'), originalAcceptedForBatches);
    await writeFile(join(root, 'sync-sent'), beforeBatchSent);
    const [reopenedBase] = await pipeCommand(csv(batchCSV, 12), 200);
    batchPath = previewPath + '/' + (await postPipe(previewPath, {...benchInput, sourceId:reopenedBase.importId}, 202)).id;
    assert.equal((await poll(batchPath.split('/').pop())).data.status, 'ready');
    for (const row of batchRows)
      await postPipe(batchPath + '/review', {position:row.position, candidateId:row.id, revision:row.position-1}, 200);
    const [reopenedUpdate] = await pipeCommand(csv(batchCSV, 12), 200);
    batchInput = {sourceId:reopenedUpdate.importId, targetId:'PL_ok', revision:12, missingOnly:true};
    const liveBatch = await makeBatch(batchRows.slice(0,10).map(row => row.id).reverse());
    const liveStart = {...batchStart, run:liveBatch.run, confirmation:liveBatch.confirmation};
    const liveStatus = {...batchStatus, run:liveBatch.run};
    assert.deepEqual(await batchDelta(liveStart, 200), {run:liveBatch.run,running:true});
    await batchDelta(liveStart, 409);
    await until(async () => (await batchDelta(liveStatus, 200)).running === false);
    assert.deepEqual((await batchDelta(liveStatus, 200)).rows,
      batchRows.slice(0,10).map(({position}) => ({position,status:'accepted'})));
    assert.equal((await readFile(join(root, 'sync-sent'), 'utf8')).slice(beforeBatchSent.length),
      batchRows.slice(0,10).map(row => row.id).join(''));
    // The second party follows a fresh readback and its own explicit confirmation.
    const realFirstJournal = await readFile(batchJournalPath);
    const realFirstAccepted = await readFile(join(root, 'accepted'));
    const realFirstSent = await readFile(join(root, 'sync-sent'), 'utf8');
    const nextPlan = await batchDelta({syncAction:'prepare'}, 200);
    assert.deepEqual(nextPlan.missing, batchRows.slice(10));
    const picked = await batchDelta({syncAction:'subset',confirmation:nextPlan.confirmation,
      ids:batchRows.slice(10).map(row => row.id).reverse()}, 200);
    assert.deepEqual(picked.missing, batchRows.slice(10));
    const secondActual = await batchDelta({syncAction:'subset-reserve',confirmation:picked.confirmation,confirmed:true}, 200);
    assert.equal(await readFile(join(root, 'sync-sent'), 'utf8'), realFirstSent);
    const actualStart = {...batchStart,run:secondActual.run,confirmation:secondActual.confirmation};
    const actualStatus = {...batchStatus,run:secondActual.run};
    await batchDelta(actualStart, 200);
    await batchDelta(actualStart, 409);
    await until(async () => (await batchDelta(actualStatus, 200)).running === false);
    assert.deepEqual((await batchDelta(actualStatus, 200)).rows,
      batchRows.slice(10).map(({position}) => ({position,status:'accepted'})));
    assert.equal((await readFile(join(root, 'sync-sent'), 'utf8')).slice(beforeBatchSent.length),
      batchRows.map(row => row.id).join(''));
    assert.deepEqual(JSON.parse(await readFile(join(root, 'accepted'), 'utf8')),
      [...JSON.parse(originalAcceptedForBatches), ...batchRows.map(row => row.id)]);
    const realFinalJournal = await readFile(batchJournalPath);
    await writeFile(batchJournalPath, realFirstJournal);
    await writeFile(join(root, 'accepted'), realFirstAccepted);
    await unlink(join(root, 'subset-write'));
    await writeFile(join(root, 'accepted'), originalAcceptedForBatches);
    await writeFile(join(root, 'sync-sent'), beforeBatchSent);
    const seeded = JSON.parse(await readFile(batchJournalPath, 'utf8'));
    assert.deepEqual(seeded.plan.missing, batchRows.slice(0,10));
    seeded.batches = [{id:batchRows[0].id,state:'uncertain'}];
    await writeFile(batchJournalPath, JSON.stringify(seeded));
    await writeFile(join(root, 'accepted'), JSON.stringify([...JSON.parse(originalAcceptedForBatches), batchRows[0].id]));
    const wrongOwnerPlan = await batchDelta({syncAction:'prepare'}, 200);
    await writeFile(join(root, 'other-channel'), '');
    await batchDelta({syncAction:'subset',confirmation:wrongOwnerPlan.confirmation,ids:[batchRows[10].id]}, 403);
    await unlink(join(root, 'other-channel'));
    await batchDelta({syncAction:'subset',confirmation:wrongOwnerPlan.confirmation,ids:[batchRows[10].id]}, 409);
    const uncertainPlan = await batchDelta({syncAction:'prepare'}, 200);
    const uncertainSubset = await batchDelta({syncAction:'subset', confirmation:uncertainPlan.confirmation, ids:[batchRows[10].id]}, 200);
    await batchDelta({syncAction:'subset-reserve',confirmation:uncertainSubset.confirmation,confirmed:true}, 409);
    seeded.batches = batchRows.slice(0,10).map(({id}) => ({id,state:'accepted'}));
    await writeFile(batchJournalPath, JSON.stringify(seeded));
    await writeFile(join(root, 'accepted'), JSON.stringify([...JSON.parse(originalAcceptedForBatches), ...batchRows.slice(0,10).map(row => row.id)]));
    const finalPlan = await batchDelta({syncAction:'prepare'}, 200);
    assert.deepEqual(finalPlan.missing, batchRows.slice(10));
    const nextSubset = await batchDelta({syncAction:'subset',confirmation:finalPlan.confirmation,ids:batchRows.slice(10).map(row => row.id)}, 200);
    await batchDelta({syncAction:'subset-reserve',confirmation:nextSubset.confirmation,confirmed:true,revision:11}, 409);
    await batchDelta({syncAction:'subset-reserve',confirmation:nextSubset.confirmation,confirmed:true}, 409);
    const refreshedPlan = await batchDelta({syncAction:'prepare'}, 200);
    const refreshedSubset = await batchDelta({syncAction:'subset',confirmation:refreshedPlan.confirmation,ids:batchRows.slice(10).map(row => row.id)}, 200);
    const secondBatch = await batchDelta({syncAction:'subset-reserve',confirmation:refreshedSubset.confirmation,confirmed:true}, 200);
    assert.deepEqual(secondBatch.missing, batchRows.slice(10));
    const storedBatches = JSON.parse(await readFile(batchJournalPath, 'utf8'));
    assert.equal(storedBatches.archive.at(-1).run, liveBatch.run);
    assert.deepEqual(storedBatches.plan.missing, batchRows.slice(10));
    // Restore the genuine two-batch outcome before restarting the engine.
    await writeFile(batchJournalPath, realFinalJournal);
    await restart();
    const historyAfterRestart = await pipeCommand('history', 200);
    assert.equal(historyAfterRestart.sync.run, secondActual.run);
    assert.deepEqual(historyAfterRestart.sync.rows, batchRows.slice(10).map(({position,id}) => ({position,id,status:'accepted'})));
    const restoredJournal = JSON.parse(await readFile(batchJournalPath, 'utf8'));
    assert.equal(restoredJournal.archive.at(-1).run, liveBatch.run);
    assert.deepEqual(restoredJournal.archive.at(-1).batches.map(batch => batch.id), batchRows.slice(0,10).map(row => row.id));
    await writeFile(batchJournalPath, originalJournalForBatches);
    await writeFile(join(root, 'accepted'), originalAcceptedForBatches);

    // Fresh review after restart. Exercise rollover and a partial second queue.
    const syncKeys = Array.from({ length:10 }, (_, i) => 610+i);
    const small = 'position,title,artist,spotify_id\n' + syncKeys.map((key, i) =>
      [i+1, 'Cut'+key, 'Artist'+key, String(key).padStart(22, 'X')].join(',')).join('\n');
    const [base] = await pipeCommand(csv(small, syncKeys.length), 200);
    const next = previewPath + '/' + (await postPipe(previewPath, { ...benchInput, sourceId:base.importId }, 202)).id;
    assert.equal((await poll(next.split('/').pop())).data.status, 'ready');
    const exact = syncKeys.map((key,i) => ({ position:i+1, id:'rightvid'+key }));
    for (const { position, id } of exact)
      await postPipe(next + '/review', { position, revision:position-1, candidateId:id }, 200);
    const [update] = await pipeCommand(csv(small, syncKeys.length), 200);
    const deltaBase = { sourceId:update.importId, targetId:'PL_ok', revision:syncKeys.length, missingOnly:true };
    const delta = (body, code) => postPipe(next + '/delta', { ...deltaBase, ...body }, code);
    const chosen = [exact[8].id, exact[1].id];
    const initial = await delta({ syncAction:'prepare' }, 200);
    const command = { syncAction:'subset', confirmation:initial.confirmation, ids:chosen };
    assert.ok(Buffer.byteLength(next + '/delta\t' + JSON.stringify({ ...deltaBase, ...command }) + '\n') <= 512);
    const subset = await delta(command, 200);
    assert.deepEqual(subset.missing, [exact[1], exact[8]]);
    await delta(command, 409);
    await delta({ syncAction:'reserve', confirmed:true, confirmation:subset.confirmation, compact:true }, 409);
    const confirmed = await delta({ syncAction:'subset-confirm', confirmation:subset.confirmation, confirmed:true }, 200);
    assert.deepEqual(confirmed.missing, [exact[1], exact[8]]);
    await delta({ syncAction:'subset-confirm', confirmation:subset.confirmation, confirmed:true }, 409);
    for (const ids of [[], Array(11).fill(exact[0].id), [exact[0].id,exact[0].id], ['rightvid999']]) {
      const p = await delta({ syncAction:'prepare' }, 200);
      await delta({ syncAction:'subset', confirmation:p.confirmation, ids }, 400);
    }
    // The fixture already has a completed journal; restore it after testing the isolated reservation.
    const journalFile = join(profile, 'sync.json');
    const originalJournal = await readFile(journalFile);
    await unlink(journalFile);
    const initialReserve = await delta({ syncAction:'prepare' }, 200);
    const chosenReserve = await delta({ syncAction:'subset', confirmation:initialReserve.confirmation,
      ids:exact.slice(0,10).map(row => row.id).reverse() }, 200);
    const reserveSubset = { syncAction:'subset-reserve', confirmation:chosenReserve.confirmation, confirmed:true };
    assert.ok(Buffer.byteLength(next + '/delta\t' + JSON.stringify({ ...deltaBase, ...reserveSubset }) + '\n') <= 512);
    const reservedSubset = await delta(reserveSubset, 200);
    assert.deepEqual(reservedSubset.missing, exact);
    assert.deepEqual(JSON.parse(await readFile(journalFile)).plan.missing, exact);
    // Discard the reserve response and recover its exact plan through read-only lookup.
    const lookup = {syncAction:'subset-lookup', parentSourceId:base.importId, ids:exact.map(row => row.id)};
    assert.ok(Buffer.byteLength(next + '/delta\t' + JSON.stringify({...deltaBase,...lookup}) + '\n') <= 512);
    const found = await delta(lookup, 200);
    assert.deepEqual(found, {run:reservedSubset.run,cancelled:false,started:false});
    await delta({...lookup, ids:[...lookup.ids].reverse()}, 409);
    await delta({...lookup, parentSourceId:randomUUID()}, 409);
    await delta({...lookup, targetId:'PL_other'}, 409);
    await delta({...lookup, run:randomUUID()}, 403);
    await delta({...lookup, syncAction:'subset-cancel'}, 409);
    await writeFile(join(root, 'other-channel'), '');
    await delta(lookup, 403);
    await unlink(join(root, 'other-channel'));
    const cancel = {...lookup,syncAction:'subset-cancel',run:found.run};
    assert.ok(Buffer.byteLength(next + '/delta\t' + JSON.stringify({...deltaBase,...cancel}) + '\n') <= 512);
    assert.deepEqual(await delta(cancel, 200), {run:found.run,cancelled:true,started:false});
    assert.deepEqual(await delta(cancel, 200), {run:found.run,cancelled:true,started:false});
    await delta({...cancel,revision:9}, 409);
    await delta({syncAction:'start',run:found.run,compact:true,confirmed:true,confirmation:reservedSubset.confirmation}, 409);
    const freshAfterCancel = await delta({syncAction:'prepare'}, 200);
    assert.deepEqual(freshAfterCancel.missing, exact);
    const freshSelection = await delta({syncAction:'subset', confirmation:freshAfterCancel.confirmation,
      ids:exact.slice(0,2).map(row => row.id)}, 200);
    const freshReservation = await delta({syncAction:'subset-reserve', confirmation:freshSelection.confirmation, confirmed:true}, 200);
    assert.notEqual(freshReservation.run, found.run);
    assert.deepEqual(freshReservation.missing, exact.slice(0,2));
    await delta({...lookup, syncAction:'subset-cancel', run:freshReservation.run, ids:exact.slice(0,2).map(row => row.id)}, 200);
    await delta(reserveSubset, 409);
    await delta({ syncAction:'start', run:reservedSubset.run, compact:true, confirmed:true,
      confirmation:chosenReserve.confirmation }, 409);
    await writeFile(journalFile, originalJournal);
    const expiresPrepare = await delta({ syncAction:'prepare' }, 200);
    const expiresSubset = await delta({ syncAction:'subset', confirmation:expiresPrepare.confirmation, ids:[exact[0].id] }, 200);
    await writeFile(join(root, 'expire-consent'), '');
    await delta({ syncAction:'subset-reserve', confirmation:expiresSubset.confirmation, confirmed:true }, 409);
    await unlink(join(root, 'expire-consent'));
    await delta({ syncAction:'subset-reserve', confirmation:expiresSubset.confirmation, confirmed:true }, 409);
    const prepared = await delta({ syncAction:'prepare' }, 200);
    assert.deepEqual(prepared.missing, exact);
    const consentFor = plan => ({ syncAction:'reserve', confirmed:true, confirmation:plan.confirmation, compact:true });
    await delta({ ...consentFor(prepared), missing:exact.slice(0,3).reverse() }, 409);
    await delta(consentFor(prepared), 409);
    const renewed = await delta({ syncAction:'prepare' }, 200);
    assert.deepEqual(renewed.missing, exact);
    const ticket = await delta(consentFor(renewed), 200);
    const read = { run:ticket.run, compact:true, syncAction:'status' };
    await delta({ ...read, targetId:'PL_other' }, 409);
    await delta({ ...read, missing:exact.slice(0,3).reverse() }, 409);
    const send = { ...read, syncAction:'apply', confirmed:true, confirmation:ticket.confirmation };
    // Measure the exact owner command without sending oversized frames (the pipe would close).
    const frameBytes = body => Buffer.byteLength(next + '/delta\t' +
      JSON.stringify({ ...deltaBase, ...body }) + '\n');
    const { compact, ...legacy } = send;
    const ten = exact;
    const sizes = [exact.slice(0,3), ten, [...ten, { position:11, id:'rightvid620' }]].map(missing => frameBytes({ ...legacy, missing }));
    t.diagnostic('sync apply bytes (3/10/11): ' + sizes.join('/'));
    assert.ok(sizes[0] <= 512 && sizes[1] > 512 && sizes[2] > 512);
    const start = { ...send, syncAction:'start' };
    const stop = { ...read, syncAction:'stop' };
    const frames = [consentFor(renewed), start, read, stop].map(frameBytes);
    t.diagnostic('compact reserve/start/status/stop bytes: ' + frames.join('/'));
    assert.ok(frames.every(size => size < 320));
    const outcomes = ['accepted','uncertain',...Array(8).fill('notSent')].map((status,i) => ({ position:i+1, status }));
    await writeFile(join(root, 'hold'), '');
    try {
      // A synchronous start cannot return while this reply is gated.
      assert.deepEqual(await delta(start, 200), { run:ticket.run, running:true });
      await until(async () => (await readFile(join(root, 'sync-sent'), 'utf8')).endsWith('rightvid611'));
      const live = await delta(read, 200);
      assert.equal(live.running, true);
      assert.deepEqual(live.rows, outcomes);
      await delta({ ...read, run:randomUUID() }, 409);
      await delta({ ...read, revision:4 }, 409);
      await delta({ ...stop, run:randomUUID() }, 409);
      await delta({ ...stop, targetId:'other' }, 409);
      await delta({ ...stop, revision:4 }, 409);
      assert.equal((await delta(read, 200)).stopRequested, undefined);
      for (let i = 0; i < 2; i++)
        assert.deepEqual(await delta(stop, 200), { run:ticket.run, stopRequested:true });
      assert.equal((await delta(read, 200)).stopRequested, true);
      await delta(start, 409);
      await pipeCommand('/api/disconnect/youtube', 409);
    } finally { await unlink(join(root, 'hold')); }
    await until(async () => (await delta(read, 200)).running === false);
    assert.equal((await delta(read, 200)).code, 429);
    await delta(start, 409);
    await delta(stop, 409);
    await delta(send, 409);
    assert.deepEqual((await delta(read, 200)).rows, outcomes);
    await unlink(join(root, 'sync-test'));
    await restart();
    await delta(start, 409);
    await delta(stop, 409);
    await delta(send, 409);
    await postPipe(deltaPath, apply, 409);
    assert.deepEqual((await postPipe(deltaPath, status, 200)).rows, acceptedRows);
    assert.deepEqual((await delta(read, 200)).rows, outcomes);
    assert.deepEqual((await pipeCommand('history', 200)).sync, { targetId:'PL_ok', revision:syncKeys.length, rows:outcomes.map((row,i) => ({...row,id:exact[i].id})), run:ticket.run, parentId:next.split('/').pop(), parentSourceId:base.importId, sourceId:update.importId, subset:false });
    assert.equal(await readFile(join(root, 'sync-sent'), 'utf8'), 'rightvid033rightvid610rightvid611');
    await assert.rejects(stat(join(root, 'unexpected-write')), { code:'ENOENT' });
    await writeFile(join(root, 'accepted'), '[]');
  }
  const [blocked] = await pipeCommand(csv('title,artist\nCut999,Artist999\nCut001,Artist001', 2), 200);
  await writeFile(meter, '');
  const throttled = await poll((await postPipe(previewPath, { ...benchInput, sourceId:blocked.importId }, 202)).id);
  assert.equal(throttled.response.status, 429);
  assert.equal(throttled.data.retryAfter, 60);
  await postPipe(previewPath, { ...benchInput, sourceId:blocked.importId }, 429);
  assert.equal((await readFile(meter, 'utf8')).split(',').filter(x => x === 'search').length, 1);
  await unlink(meter);
  previewOwner.child.stdin.end();
  await previewOwner.closed;
  {
  // Real packaged owner channel: 632 positions, 598 possible IDs, one explicit skip.
  await openPipe('bench');
  await writeFile(join(root, 'accepted'), '[]');
  await writeFile(join(root, 'long-sent'), '');
  const [longSnapshot] = await pipeCommand(csv(catalog, 632), 200);
  const longId = (await postPipe(previewPath, { ...selection, source:'csv', sourceId:longSnapshot.importId }, 202)).id;
  const longPath = previewPath + '/' + longId;
  assert.equal((await poll(longId)).data.status, 'ready');
  await writeFile(join(root, 'draft'), longId);
  for (const [i, key] of keys.entries()) {
    const candidateId = ['010','598','599'].includes(key) ? null : 'rightvid' + key;
    await postPipe(longPath + '/review', { revision:i, position:i+1, candidateId }, 200);
  }
  await writeFile(join(root, 'long-quota'), '');
  const consent = { revision:632, targetId:'PL_ok', confirmed:true };
  const selected = [...new Set(keys.filter(key => !['010','598','599'].includes(key)).map(key => 'rightvid' + key))];
  assert.equal(selected.length, 597);
  await postPipe(longPath + '/preflight', consent, 200);
  await postPipe(longPath + '/apply', consent, 202);
  await until(async () => (await pipeCommand(longPath, 200)).transfer.status === 'unverified');
  assert.equal((await pipeCommand(longPath, 200)).transfer.code, 429); // upstream 403 quotaExceeded
  const sentLong = async () => (await readFile(join(root, 'long-sent'), 'utf8')).split(',').filter(Boolean);
  assert.deepEqual(await sentLong(), selected.slice(0, 200));
  previewOwner.child.stdin.end();
  await previewOwner.closed;
  await openPipe('bench');
  const longReport = await postPipe(longPath + '/verify', { targetId:'PL_ok' }, 200);
  assert.equal(longReport.saved.rows.length, 632);
  assert.deepEqual(longReport.saved.rows.map(row => row.position), Array.from({ length:632 }, (_, i) => i+1));
  assert.deepEqual(longReport.unverified, ['rightvid200']);
  assert.deepEqual(longReport.missing, selected.slice(199));
  assert.deepEqual(JSON.parse(await readFile(join(root, 'accepted'))), selected.slice(0, 199));
  assert.equal(longReport.saved.unverified, 200);
  assert.equal(longReport.saved.notSent, 397);
  const { ids: unsent, ...longTicket } = await postPipe('continuation/prepare', { id:longId, targetId:'PL_ok' }, 200);
  assert.deepEqual(unsent, selected.slice(200));
  assert.deepEqual(await sentLong(), selected.slice(0, 200));
  await postPipe('continuation/confirm', { ...longTicket, confirmed:true }, 202);
  for (let n = 0; n < 2000; n++) {
    const state = await postPipe('continuation/status', longTicket, 200);
    if (state.state === 'verify') break;
    if (n === 1999 || state.state === 'failed') assert.fail('Long continuation did not complete: ' + state.state);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await postPipe('continuation/confirm', { ...longTicket, confirmed:true }, 409);
  assert.deepEqual(await sentLong(), selected);
  assert.equal(new Set(await sentLong()).size, selected.length);
  const afterLong = await postPipe(longPath + '/verify', { targetId:'PL_ok' }, 200);
  assert.deepEqual(afterLong.missing, ['rightvid200']);
  assert.deepEqual(afterLong.unverified, ['rightvid200']);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'accepted'))), [...selected.slice(0, 199), ...selected.slice(200)]);
  await unlink(join(root, 'long-quota'));
  }
  previewOwner.child.stdin.end();
  await previewOwner.closed;
  for (const mode of ['changed', 'revoked', 'stop', 'cancel', 'resume', 'limited', 'quota', 'success', 'csv', 'chrome', 'csv-stop']) {
    const long = mode === 'csv-stop';
    const local = mode.startsWith('csv') || mode === 'chrome';
    if (local) await writeFile(file, JSON.stringify({ ...db, accounts: { youtube: db.accounts.youtube } }));
    await openPipe(mode);
    await writeFile(join(root, 'accepted'), '[]');
    await writeFile(join(root, 'sent'), '');
    let input = selection;
    if (mode.startsWith('csv')) {
      const [first] = await pipeCommand(long ? csv(longCSV, 632) : csv('position,title,artist\n1,Fixture,Artist\n2,Second,Artist\n3,Fixture,Artist', 3), 200);
      input = { ...selection, source: 'csv', sourceId: first.importId };
    } else if (mode === 'chrome') {
      const code = await pipeCommand('chrome/start\t' + extension, 200);
      assert.equal((await hello(extension, code.code.split('#')[1])).status, 200);
      const key = await pipeCommand('chrome/import', 200);
      const rows = ['Fixture', 'Second', 'Fixture'].map((title, i) => ({ ...entry, title, artist: 'Artist',
        id: (i === 1 ? 'B' : 'A').repeat(22), position: i + 1, duration: 180000 }));
      assert.equal((await upload(extension, seal(key, { id: 'P'.repeat(22), name: 'Stub', total: 3, rows }))).status, 200);
      input = { ...selection, source: 'chrome', sourceId: (await pipeCommand('chrome/status', 200)).playlist.importId };
    }
    const measure = join(root, 'measure');
    if (long) await writeFile(measure, '');
    const started = performance.now();
    const current = (await postPipe(previewPath, input, 202)).id;
    const { data: draft } = await poll(current);
    if (long) {
      const elapsed = Math.round(performance.now() - started);
      const calls = (await readFile(measure, 'utf8')).split(',').filter(Boolean);
      await unlink(measure);
      const searches = calls.filter(name => name === 'search').length;
      t.diagnostic(`632 CSV positions, 2 distinct tracks: ${calls.length} stub requests including ${searches} searches in ${elapsed} ms (preview to ready)`);
      assert.equal(searches, 2);
      assert.deepEqual(draft.rows.map(r => r.source.ids.spotify), ids);
      assert.equal(draft.sourceUnavailable, 1);
      assert.equal(draft.importPartial, false);
    }
    const path = previewPath + '/' + current;
    await writeFile(join(root, 'draft'), current);
    const remaining = mode === 'cancel' ? ['secondvideo','thirdvideo1'] : ['secondvideo'];
    const choices = long ? ids.map((_, i) => i === 2 || i === 500 ? null : i % 2 ? 'secondvideo' : 'abcdefghijk')
      : ['abcdefghijk', 'secondvideo', ['cancel','quota'].includes(mode) ? 'thirdvideo1' : mode === 'chrome' ? 'abcdefghijk' : null];
    const confirm = { revision: choices.length, targetId: selection.targetId, confirmed: true };
    for (const [revision, candidateId] of choices.entries()) {
      if (long && revision === 3) {
        await postPipe(path + '/preflight', { ...confirm, revision }, 409);
        await postPipe(path + '/review', { revision: 2, position: 3, candidateId: 'abcdefghijk' }, 409);
      }
      await postPipe(path + '/review', { revision, position: revision + 1, candidateId }, 200);
    }
    if (local) {
      const counts = await postPipe(path + '/preflight', confirm, 200);
      assert.equal(counts.unique, 2);
      assert.equal(counts.selected, long ? 630 : mode === 'chrome' ? 3 : 2);
      for (const flag of ['revoked', 'other-channel']) {
        await writeFile(join(root, flag), '');
        await postPipe(path + '/preflight', confirm, 403);
        await unlink(join(root, flag));
      }
    }
    const apply = path + '/apply';
    assert.equal((await call(apply, next.auth, confirm)).status, 403);
    await postPipe(apply, { ...confirm, confirmed:false }, 400);
    await postPipe(apply, { ...confirm, targetId:'PL_other' }, 400);
    await postPipe(apply, { ...confirm, revision:2 }, 409);
    if (mode === 'changed' || mode === 'revoked') {
      await writeFile(join(root, mode), '');
      await postPipe(apply, confirm, 202);
      await until(async () => (await pipeCommand(path, 200)).transfer.code === 403);
      assert.equal(await readFile(join(root, 'sent'), 'utf8'), '');
      await unlink(join(root, mode));
      previewOwner.child.stdin.end();
      await previewOwner.closed;
      continue;
    }
    await writeFile(join(root, 'hold'), '');
    await postPipe(apply, confirm, 202);
    const sent = () => readFile(join(root, 'sent'), 'utf8');
    await until(async () => (await sent()).length > 0);
    if (mode === 'csv') {
      const saved = JSON.parse(await readFile(join(profile, 'write-' + current + '.json'), 'utf8'));
      const bytes = 'position,title,artist\n1,Fixture,Artist\n2,Second,Artist\n3,Fixture,Artist';
      assert.deepEqual(saved.plan.csvProof, { version:1, digest:createHash('sha256').update(bytes).digest('hex') });
      assert.deepEqual(saved.plan.positions, [1,2,3]);
      csvJournalForReset = { name:'write-' + current + '.json', contents:JSON.stringify(saved) };
    }
    await postPipe(apply, confirm, 409);
    await pipeCommand('reset-profile\tconfirm', 409);
    await pipeCommand('history', 409);
    await postPipe(previewPath, selection, 409);
    await postPipe('/api/config/spotify', { clientId: first }, 409);
    await pipeCommand('/api/disconnect/spotify', 409);
    await postPipe(path + '/review', choice, 409);
    assert.equal((await pipeCommand(path, 200)).transfer.status, 'applying');
    if (local) {
      await pipeCommand(csv('title\nOther'), 409);
      await pipeCommand('chrome/disconnect', 409);
      await pipeCommand('/api/disconnect/youtube', 409);
    }
    if (mode === 'quota') {
      await unlink(join(root, 'hold'));
      await until(async () => (await pipeCommand(path, 200)).transfer.status === 'unverified');
      assert.equal((await pipeCommand(path, 200)).transfer.code, 429); // upstream 403 quotaExceeded
      assert.equal(await sent(), 'abcdefghijk,secondvideo,');
      previewOwner.child.stdin.end();
      await previewOwner.closed;
      await openPipe('quota');
      const report = await postPipe(path + '/verify', { targetId:'PL_ok' }, 200);
      assert.deepEqual(report.missing, ['secondvideo','thirdvideo1']);
      assert.deepEqual(report.unverified, ['secondvideo']);
      assert.deepEqual(report.saved.rows.map(row => row.outcome), ['unverified','unverified','notSent']);
      const { ids, ...ticket } = await postPipe('continuation/prepare', { id:current, targetId:'PL_ok' }, 200);
      assert.deepEqual(ids, ['thirdvideo1']);
      assert.equal(await sent(), 'abcdefghijk,secondvideo,');
      await postPipe('continuation/confirm', { ...ticket, confirmed:true }, 202);
      await until(async () => (await postPipe('continuation/status', ticket, 200)).state === 'verify');
      await postPipe('continuation/confirm', { ...ticket, confirmed:true }, 409);
      assert.equal(await sent(), 'abcdefghijk,secondvideo,thirdvideo1,');
      previewOwner.child.stdin.end();
      await previewOwner.closed;
      continue;
    }
    const stopped = ['stop','cancel','csv-stop','resume'].includes(mode);
    const stop = path + '/stop';
    const context = { targetId: selection.targetId, revision: confirm.revision };
    if (stopped && mode !== 'stop') {
      assert.equal((await call(stop, next.auth, context)).status, 403);
      await postPipe(reviewPath.replace('/review', '/stop'), context, 409);
      await postPipe(stop, { ...context, targetId: 'PL_other' }, 409);
      await postPipe(stop, { ...context, revision: 2 }, 409);
      assert.deepEqual(await postPipe(stop, context, 202), { id: current, stopRequested: true });
      await postPipe(stop, context, 409);
      await postPipe(apply, confirm, 409);
      await pipeCommand('/api/disconnect/spotify', 409);
      assert.equal((await pipeCommand(path, 200)).stopRequested, true);
    }
    if (mode === 'stop') previewOwner.child.stdin.end();
    await unlink(join(root, 'hold'));
    if (mode !== 'stop') {
      const limited = mode === 'limited';
      await until(async () => (await pipeCommand(path, 200)).transfer.status === (limited || stopped ? 'unverified' : 'done'));
      const { transfer } = await pipeCommand(path, 200);
      if (limited) {
        assert.equal(transfer.code, 429);
        assert.equal(transfer.retryAfter, 60);
      } else if (stopped) {
        await postPipe(stop, context, 409);
        const report = await postPipe(path + '/verify', { targetId: selection.targetId }, 200);
        assert.equal(report.saved.status, 'unverified');
        assert.deepEqual(report.missing, remaining);
        assert.deepEqual(report.unverified, []);
        await pipeCommand('/api/status', 200);
      } else assert.equal(transfer.added, 2);
      await postPipe(apply, confirm, limited ? 429 : 409);
      previewOwner.child.stdin.end();
    }
    await previewOwner.closed;
    await openPipe(mode);
    const history = await pipeCommand('history', 200);
    const summary = history.entries.find(item => item.id === current);
    assert.equal(summary.targetId, 'PL_ok');
    assert.equal(summary.status, stopped || mode === 'limited' ? 'unverified' : 'done');
    assert.equal(summary.added, summary.status === 'done' ? 2 : undefined);
    assert.ok(summary.at > 0 && history.entries.length <= 30);
    assert.ok(!JSON.stringify(history).includes('synthetic'));
    if (local) assert.ok(history.entries.every(entry => entry.source !== 'spotify'));
    if (mode === 'csv') {
      const original = 'position,title,artist\n1,Fixture,Artist\n2,Second,Artist\n3,Fixture,Artist';
      const command = (value, target = 'PL_ok', task = current) =>
        'report-csv\t' + task + ':' + target + ':' + Buffer.from(value).toString('base64');
      const [active] = await pipeCommand(csv('title,artist\nOther,Artist', 1), 200);
      const activeBefore = await pipeCommand('export-csv\t' + active.importId, 200);
      const code = await pipeCommand('chrome/start\t' + extension, 200);
      assert.equal((await hello(extension, code.code.split('#')[1])).status, 200);
      const key = await pipeCommand('chrome/import', 200);
      assert.equal((await upload(extension, seal(key, { id:'P'.repeat(22), name:'Fixture', total:1,
        rows:[{ ...entry, position:1 }] }))).status, 200);
      const chromeBefore = await pipeCommand('chrome/status', 200);
      assert.equal(chromeBefore.playlist.total, 1);
      const sentBefore = await sent();
      const meter = join(root, 'measure');
      await writeFile(meter, '');
      assert.deepEqual(await pipeCommand(command(original), 200), [
        { position:1, title:'Fixture', artist:'Artist' }, { position:2, title:'Second', artist:'Artist' },
        { position:3, title:'Fixture', artist:'Artist' }]);
      await pipeCommand(command(original.replace('Second', 'Changed')), 409);
      await pipeCommand(command(original, 'PL_other'), 409);
      await pipeCommand(command(original, 'PL_ok', randomUUID()), 400);
      await pipeCommand('report-csv\t' + current + ':PL_ok:@@', 400);
      const journalFile = join(profile, 'write-' + current + '.json');
      const journal = JSON.parse(await readFile(journalFile, 'utf8'));
      try {
        const corrupt = structuredClone(journal); corrupt.plan.csvProof.version = 2;
        await writeFile(journalFile, JSON.stringify(corrupt));
        await pipeCommand(command(original), 409);
        const old = structuredClone(journal); delete old.plan.csvProof; old.plan.writePlan.schema = 1;
        old.context = JSON.stringify(JSON.parse(old.context).slice(0, -1));
        await writeFile(journalFile, JSON.stringify(old));
        await pipeCommand(command(original), 409);
      } finally { await writeFile(journalFile, JSON.stringify(journal)); }
      assert.deepEqual(await pipeCommand('export-csv\t' + active.importId, 200), activeBefore);
      assert.deepEqual(await pipeCommand('chrome/status', 200), chromeBefore);
      assert.equal(await sent(), sentBefore);
      assert.equal(await readFile(meter, 'utf8'), '');
      await unlink(meter);
      await pipeCommand('chrome/disconnect', 200);
      previewOwner.child.stdin.end(); await previewOwner.closed;
      const savedState = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify({ ...savedState, accounts:{ ...savedState.accounts,
        youtube:{ ...savedState.accounts.youtube, userId:'other-owner' } } }));
      await openPipe(mode);
      await pipeCommand(command(original), 403);
      previewOwner.child.stdin.end(); await previewOwner.closed;
      await writeFile(file, JSON.stringify(savedState));
      await openPipe(mode);
    }
    if (mode === 'chrome') {
      const encoded = Buffer.from('position,title,artist\n1,Fixture,Artist').toString('base64');
      await pipeCommand('report-csv\t' + current + ':PL_ok:' + encoded, 409);
    }
    const verify = path + '/verify';
    if (local) {
      await writeFile(join(root, 'other-channel'), '');
      await postPipe(verify, { targetId:'PL_ok' }, 403);
      await unlink(join(root, 'other-channel'));
    }
    await postPipe(verify, { targetId:'PL_other' }, 409);
    const result = await postPipe(verify, { targetId:'PL_ok' }, mode === 'limited' ? 429 : 200);
    if (mode !== 'limited') {
      assert.equal(result.saved.status, stopped ? 'unverified' : 'done');
      assert.equal(result.selected, mode === 'cancel' ? 3 : 2);
      const positions = choices.map((_, i) => i + 1);
      assert.deepEqual(result.saved.rows.map(row => row.position), positions);
      assert.deepEqual(result.saved.rows.map(row => row.candidateId), choices);
      if (local) assert.deepEqual(result.saved.rows.map(row => row.originalPosition), positions);
      assert.deepEqual(result.saved.rows.map(row => row.outcome),
        long ? choices.map((id, i) => !id ? 'skipped' : i === 0 ? 'unverified' : i === 1 ? 'notSent' : 'duplicate') :
        stopped ? ['unverified', 'notSent', mode === 'cancel' ? 'notSent' : 'skipped'] : ['added', 'added', mode === 'chrome' ? 'duplicate' : 'skipped']);
      assert.equal(result.saved.skipped, long ? 2 : mode === 'cancel' || mode === 'chrome' ? 0 : 1);
      assert.equal(result.saved.failed, stopped ? undefined : 0);
      assert.equal(result.saved.added, stopped ? undefined : 2);
      assert.ok(!JSON.stringify(result).includes('synthetic'));
      assert.deepEqual(result.missing, stopped ? remaining : []);
    }
    await postPipe(apply, confirm, 404);
    assert.equal(await sent(), stopped ? 'abcdefghijk,' : 'abcdefghijk,secondvideo,');
    if (stopped) {
      const prepare = () => postPipe('continuation/prepare', { id:current, targetId:'PL_ok' }, 200);
      assert.equal((await call(path + '/continue', next.auth, confirm)).status, 403);
      await postPipe('continuation/prepare', { id:current, targetId:'PL_other' }, 409);
      const { ids, ...ticket } = await prepare();
      assert.deepEqual(ids, remaining);
      const run = (code, extra = {}) => postPipe('continuation/confirm', { ...ticket, confirmed:true, ...extra }, code);
      await run(409, { confirmed:false });
      await run(409, { confirmation:randomUUID() });
      await run(409, { revision:2 });
      await run(409, { targetId:'PL_other' });
      await writeFile(join(root,'other-channel'), '');
      const status = () => postPipe('continuation/status', ticket, 200);
      assert.equal((await run(202)).state, 'running');
      await until(async () => (await status()).state === 'failed');
      assert.equal((await status()).code, 403);
      await unlink(join(root,'other-channel'));
      await run(409);
      assert.equal(await sent(), 'abcdefghijk,');
      const { ids: refreshed, ...fresh } = await prepare();
      assert.deepEqual(refreshed, remaining);
      Object.assign(ticket, fresh);
      if (mode === 'cancel') await writeFile(join(root,'hold'), '');
      await run(202);
      await run(409);
      await until(async () => (await sent()) === 'abcdefghijk,secondvideo,');
      if (mode === 'cancel') {
        await pipeCommand('/api/disconnect/youtube', 409);
        await postPipe('continuation/stop', { ...ticket, targetId:'PL_other' }, 409);
        assert.equal((await postPipe('continuation/stop', ticket, 202)).state, 'stopping');
        await postPipe('continuation/stop', ticket, 409);
        await unlink(join(root,'hold'));
      }
      await until(async () => (await status()).state === (mode === 'resume' ? 'verify' : mode === 'cancel' ? 'stopped' : 'failed'));
      if (mode === 'stop') assert.equal((await status()).retryAfter, 60);
      previewOwner.child.stdin.end();
      await previewOwner.closed;
      await openPipe('recheck');
      await run(409);
      const after = await postPipe(verify, { targetId:'PL_ok' }, mode === 'stop' ? 429 : 200);
      if (mode !== 'stop') {
        assert.equal(after.saved.rows[1].continuation, mode === 'csv-stop' ? 'uncertain' : 'accepted');
        if (mode === 'cancel') assert.equal(after.saved.rows[2].continuation, 'notSent');
        else if (mode === 'resume') assert.deepEqual(after.missing, []);
        else assert.deepEqual(after.unverified, ['secondvideo']);
      }
      await postPipe('continuation/prepare', { id:current, targetId:'PL_ok' }, 409);
      assert.equal(await sent(), 'abcdefghijk,secondvideo,');
    }
    previewOwner.child.stdin.end();
    await previewOwner.closed;
  }
  // Reuse the actual Personal grant request and exercise the owner pipe in reverse.
  const targetId = selection.sourceId;
  const reverseSelection = { source: 'youtube', sourceId: 'PL_ok', dest: 'spotify', targetId };
  await writeFile(join(root, 'accepted'), JSON.stringify(['abcdefghijk']));
  await writeFile(join(root, 'sent'), '');
  const spotify = { ...db.accounts.spotify, grantedScope: url.searchParams.get('scope') };
  await writeFile(file, JSON.stringify({ ...db, accounts: { ...db.accounts, spotify } }));
  await openPipe('reverse');
  const reverseId = (await postPipe(previewPath, reverseSelection, 202)).id;
  const reversePath = previewPath + '/' + reverseId;
  assert.equal((await poll(reverseId)).data.status, 'ready');
  await postPipe(reversePath + '/review', { revision: 0, position: 1, candidateId: 'C'.repeat(22) }, 200);
  const approved = { confirmed: true, targetId, revision: 1 };
  await postPipe(reversePath + '/preflight', approved, 200);
  await postPipe(reversePath + '/apply', approved, 202);
  await until(async () => (await pipeCommand(reversePath, 200)).transfer.status === 'done');
  await postPipe(reversePath + '/apply', approved, 409);
  previewOwner.child.stdin.end();
  await previewOwner.closed;
  await openPipe('reverse');
  const verified = await postPipe(reversePath + '/verify', { targetId }, 200);
  assert.equal(verified.saved.added, 1);
  assert.deepEqual(verified.missing, []);
  assert.equal(await readFile(join(root, 'sent'), 'utf8'), 'spotify:track:' + 'C'.repeat(22));
  previewOwner.child.stdin.end();
  await previewOwner.closed;
  await writeFile(file, JSON.stringify(db));
  const reopened = launch();
  await once(reopened.child.stdout, 'data');
  assert.equal((await call(previewPath + '/' + id, reopened.auth)).status, 404);
  assert.deepEqual(await (await call(playlists, reopened.auth)).json(), [{ id: 'A'.repeat(22), name: 'Fixture', count: 3 }]);
  for (const status of [401, 403, 429]) {
    await writeFile(join(root, 'profile-denial'), String(status));
    const denied = await call(playlists, reopened.auth);
    assert.equal(denied.status, status);
    if (status === 429) assert.equal((await denied.json()).retryAfter, 60);
  }
  await unlink(join(root, 'profile-denial'));
  assert.equal((await call('/api/playlists?provider=youtube', reopened.auth)).status, 403);
  const tracks = '/api/tracks?provider=spotify&id=' + 'A'.repeat(22);
  for (const headers of [{}, next.auth]) assert.equal((await call(tracks, headers)).status, 403);
  for (const invalid of [tracks.replace('A'.repeat(22), 'B'.repeat(22)), tracks + '&demo=1']) {
    assert.equal((await call(invalid, reopened.auth)).status, 403);
  }
  assert.equal((await call(tracks, reopened.auth, true)).status, 403);
  const rows = await (await call(tracks, reopened.auth)).json();
  assert.deepEqual(rows.map(row => [row.position, row.title, row.unavailable]),
    [[1, 'Fixture', false], [2, '', true], [3, 'Fixture', false]]);
  const replace = { clientId: secondId, confirmReplace: true };
  assert.equal((await call(config, reopened.auth, replace)).status, 409);
  assert.equal((await call('/api/disconnect/spotify', reopened.auth, true)).status, 200);
  assert.equal((await call(tracks, reopened.auth)).status, 401);
  assert.equal((await submit(selection, reopened.auth)).status, 401);
  assert.equal((await call(config, reopened.auth, replace)).status, 200);
  const result = await (await call('/api/connect/spotify', reopened.auth, true)).json();
  const query = new URL(result.url).searchParams;
  assert.equal(query.get('client_id'), secondId);
  assert.equal(query.get('code_challenge_method'), 'S256');
  assert.ok(!query.has('client_secret'));
  reopened.child.stdin.end();
  await reopened.closed;
  const updated = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(updated.nativeSpotifyClientId, secondId);
  assert.equal(updated.accounts.spotify, undefined);
  for (const patch of [{ accessToken: 'free' }, { grantedScope: '' }, { userId: 'different' }, { clientId: secondId }]) {
    await writeFile(file, JSON.stringify({ ...db, accounts: { spotify: { ...db.accounts.spotify, ...patch } } }));
    const denied = launch();
    await once(denied.child.stdout, 'data');
    assert.equal((await call(playlists, denied.auth)).status, 403);
    denied.child.stdin.end();
    await denied.closed;
  }
  await unlink(file);
  const sentinel = join(root, 'foreign');
  await writeFile(sentinel, 'keep');
  const log = join(profile, 'write-' + id + '.json');
  for (const name of [log, log + '.tmp']) await writeFile(name, '{}', { mode: 0o600 });
  const interrupted = launch();
  await once(interrupted.child.stdout, 'data');
  interrupted.child.stdin.end();
  await interrupted.closed;
  for (const name of [log, log + '.tmp']) {
    assert.equal(await readFile(name, 'utf8'), '{}');
    await unlink(name);
    await symlink(sentinel, name);
    assert.notEqual((await launch().closed)[0], 0);
    await unlink(name);
  }
  await writeFile(file, JSON.stringify(db), { mode: 0o600 });
  await openPipe('reset');
  await pipeCommand('reset-profile\tcancel', 400);
  await writeFile(log, '{broken', { mode: 0o600 });
  assert.equal((await pipeCommand('history', 200)).incomplete, true);
  await unlink(log);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), db);
  await symlink(sentinel, log);
  await pipeCommand('reset-profile\tconfirm', 500);
  await previewOwner.closed;
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), db);
  await unlink(log);
  for (const name of [log, log + '.tmp', file + '.tmp']) await writeFile(name, '{}', { mode: 0o600 });
  assert.ok(csvJournalForReset);
  await writeFile(join(profile, csvJournalForReset.name), csvJournalForReset.contents, { mode: 0o600 });
  await openPipe('reset');
  await pipeCommand('chrome/start\t' + extension, 200);
  await pipeCommand('reset-profile\tconfirm', 200);
  assert.equal((await previewOwner.closed)[0], 0);
  assert.deepEqual(await readdir(profile), ['.native-accounts-v1']);
  await assert.rejects(stat(join(profile, 'csv-skips.json')), { code:'ENOENT' });
  await assert.rejects(stat(join(profile, csvJournalForReset.name)), { code:'ENOENT' });
  await openPipe('reset');
  assert.deepEqual(await pipeCommand('chrome/status', 200), {});
  assert.deepEqual(await pipeCommand('history', 200), { entries: [], incomplete: false });
  const oldTask = csvJournalForReset.name.slice(6, -5);
  await pipeCommand('report-csv\t' + oldTask + ':PL_ok:' + Buffer.from('title\nFixture').toString('base64'), 400);
  const empty = await pipeCommand('/api/status', 200);
  assert.ok(!empty.accounts.spotify && !empty.accounts.youtube && !empty.configured.spotify);
  const [afterResetCSV] = await pipeCommand(csv('title,artist\nCut001,Artist001', 1), 200);
  await postPipe(previewPath + '/csv-checkpoint', { sourceId:afterResetCSV.importId, targetId:'PL_ok' }, 401);
  previewOwner.child.stdin.write('report-csv\t' + randomUUID() + ':PL_ok:' + 'A'.repeat(349540) + '\n');
  assert.notEqual((await previewOwner.closed)[0], 0); // Same hard transport limit as CSV import.
  await symlink(sentinel, join(profile, 'state.json'));
  assert.notEqual((await launch().closed)[0], 0);
  assert.notEqual((await launch({ POTOK_DATA_DIR: root }).closed)[0], 0);
  assert.equal(await readFile(sentinel, 'utf8'), 'keep');
});
