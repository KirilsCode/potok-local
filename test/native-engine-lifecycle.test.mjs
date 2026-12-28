import { defaultDemo } from '../lib/demo.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const host = '127.0.0.1';

async function bind(port) {
  const socket = createServer().listen(port, host);
  await once(socket, 'listening');
  const assigned = socket.address().port;
  socket.close();
  await once(socket, 'close');
  return assigned;
}

async function fixture(t) {
  const port = await bind(0);
  const origin = `http://${host}:${port}`;
  const ready = `Поток · ${origin}`;
  const children = [];
  const root = await mkdtemp(join(tmpdir(), 'potok-lifecycle-'));
  t.after(async () => {
    for (const { child, closed } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    }
    await rm(root, { recursive: true, force: true });
  });

  function launch(dir) {
    const child = spawn(process.execPath, ['server.mjs'], {
      cwd: new URL('../', import.meta.url),
      env: { PORT: String(port), POTOK_DATA_DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = once(child, 'close');
    children.push({ child, closed });
    const output = [];
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => output.push(line));
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
    return { child, closed, output, lines, get errors() { return errors; } };
  }

  return { port, origin, ready, root, launch };
}

test('demo engine owns its listener, rejects a port conflict and releases the port', {
  timeout: 15000, skip: process.platform === 'win32',
}, async t => {
  const { port, origin, ready, root, launch } = await fixture(t);
  const profile = await mkdtemp(join(root, 'owner-'));
  await writeFile(join(profile, 'marker'), 'owner');
  const snapshot = async () => Promise.all((await readdir(profile)).sort().map(async file =>
    [file, await readFile(join(profile, file))]));
  const owner = launch(profile);
  const [line] = await Promise.race([once(owner.lines, 'line'), owner.closed]);
  assert.equal(line, ready, owner.errors);
  async function status() {
    const response = await fetch(origin + '/api/status?demo=1', {
      redirect: 'error', signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const initial = await status();
  assert.equal(initial.accounts.spotify.name, 'Демо-библиотека');
  const before = await snapshot();
  const other = launch(await mkdtemp(join(root, 'other-')));
  const [code, signal] = await other.closed;
  assert.equal(signal, null);
  assert.equal(code, 1);
  assert.match(other.errors, /EADDRINUSE/);
  assert.ok(!other.output.includes(ready));
  assert.equal(owner.child.exitCode, null);
  assert.deepEqual(await status(), initial);
  assert.deepEqual(await snapshot(), before);

  owner.child.kill('SIGTERM');
  assert.deepEqual(await owner.closed, [null, 'SIGTERM']);
  assert.equal(await bind(port), port);
});

test('demo review preserves separate decisions for repeated source IDs over HTTP', { timeout: 15000 }, async t => {
  const { origin, ready, root, launch } = await fixture(t);
  const demo = defaultDemo();
  const source = demo.youtube[0];
  const [first, second] = source.ids;
  source.ids = [first, second, first];
  const target = demo.spotify[1];
  target.ids = [demo.spotify[0].ids[1]];
  await writeFile(join(root, 'state.json'), JSON.stringify({ accounts: {}, pairs: [], demo }));
  const owner = launch(root);
  const [line] = await Promise.race([once(owner.lines, 'line'), owner.closed]);
  assert.equal(line, ready, owner.errors);

  async function request(path, body, status = 200) {
    const response = await fetch(origin + '/api/drafts' + path + '?demo=1', {
      method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, status, path);
    return response.json();
  }
  const draft = await request('', {
    source: 'youtube', sourceId: source.id, dest: 'spotify', targetId: target.id,
  }, 202);
  const path = '/' + draft.id;
  let preview = draft;
  while (preview.status === 'preparing') {
    await new Promise(resolve => setTimeout(resolve, 30));
    preview = await request(path);
  }
  assert.equal(preview.status, 'ready');
  const positions = data => data.rows.map(row => [row.source.id, row.status]);
  assert.deepEqual(positions(preview), [[first, 'matched'], [second, 'existing'], [first, 'matched']]);
  const [option] = await request(path + '/search', { index: 0, query: preview.rows[1].source.title });
  assert.equal(option.id, target.ids[0]);
  assert.ok(!preview.rows[2].options.some(item => item.id === option.id));
  const review = { generation: preview.reviewGeneration, sequence: 1, choices: { 0: option.id, 2: null },
    reviewed: [], bulk: [], position: 2 };
  assert.deepEqual(await request(path + '/review', review), { sequence: 1 });
  await request(path + '/review', review, 409);
  await request(path + '/review', { ...review, sequence: 2, choices: { 2: option.id } }, 409);
  const saved = await request(path);
  assert.deepEqual(positions(saved), positions(preview));
  assert.deepEqual(saved.review.choices, review.choices);
  assert.equal(saved.review.position, 2);
  assert.equal(saved.review.sequence, 1);
  owner.child.kill('SIGTERM');
  await owner.closed;
});
