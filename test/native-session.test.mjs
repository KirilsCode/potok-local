import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readdir, rm, stat, symlink, unlink, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('native account owner pipe, private profile, loopback and OAuth boundaries', { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'potok-accounts-'));
  const profile = join(root, 'PotokNativeAccounts-v1');
  const foreign = createServer().listen(0, '127.0.0.1');
  await once(foreign, 'listening');
  const port = foreign.address().port;
  const children = [];
  t.after(async () => {
    foreign.close();
    for (const { child, closed } of children) {
      if (child.exitCode === null) child.kill();
      await closed;
    }
    await rm(root, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + port;
  function launch(extra = {}) {
    const key = randomBytes(32);
    const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), '--native-accounts'], {
      cwd: root, env: { PORT: String(port), POTOK_NATIVE_ROOT: root, ...extra },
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
  db.accounts.spotify = { name: 'Fixture', clientId: first, userId: 'synthetic' };
  await writeFile(file, JSON.stringify(db));
  const reopened = launch();
  await once(reopened.child.stdout, 'data');
  const replace = { clientId: secondId, confirmReplace: true };
  assert.equal((await call(config, reopened.auth, replace)).status, 409);
  assert.equal((await call('/api/disconnect/spotify', reopened.auth, true)).status, 200);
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
  await unlink(file);
  const sentinel = join(root, 'foreign');
  await writeFile(sentinel, 'keep');
  await symlink(sentinel, join(profile, 'state.json'));
  assert.notEqual((await launch().closed)[0], 0);
  assert.notEqual((await launch({ POTOK_DATA_DIR: root }).closed)[0], 0);
  assert.equal(await readFile(sentinel, 'utf8'), 'keep');
});
