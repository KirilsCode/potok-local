import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import reset from '../desktop/reset.cjs';

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'potok-reset-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'Library', 'Application Support', 'Potok');
  const external = join(home, 'external');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(external);
  fs.writeFileSync(join(external, 'state.json'), 'keep');
  const app = {
    getPath: key => key === 'home' ? home : dir,
    relaunch({ args }) { this.args = args; },
    exit(code) { assert.equal(code, 0); }
  };
  const run = () => {
    reset.requestReset(app, () => false, () => 1);
    reset.finishReset(app, app.args);
    assert.equal(fs.readFileSync(join(external, 'state.json'), 'utf8'), 'keep');
  };
  return { dir, external, app, run };
}

test('cancel, busy, or operation starting during confirmation leaves profile untouched', t => {
  const { app, dir } = fixture(t);
  fs.writeFileSync(join(dir, '.env'), 'keep');
  assert.equal(reset.requestReset(app, () => true, assert.fail), 'busy');
  assert.equal(reset.requestReset(app, () => false, () => 0), 'cancel');
  let checks = 0;
  assert.equal(reset.requestReset(app, () => ++checks > 1, () => 1), 'busy');
  assert.deepEqual(fs.readdirSync(dir), ['.env']);
  assert.equal(app.args, undefined);
});

test('confirmed reset clears owned storage once, preserves exports and ignores workspace and links', t => {
  const { app, dir, external, run } = fixture(t);
  for (const name of ['.data', 'Local Storage', 'Cache']) fs.mkdirSync(join(dir, name));
  fs.writeFileSync(join(dir, 'workspace.txt'), external);
  fs.symlinkSync(external, join(dir, 'Cache', 'link'));
  fs.symlinkSync(external, join(dir, 'IndexedDB'));
  for (const name of ['.env', 'Cookies', 'Preferences', 'Local Storage/token', '.data/state.json',
    '.data/state.json.tmp', '.data/rows-job.ndjson', '.data/write-job.json', '.data/drafts-before-v1-id.json',
    '.data/drafts-before-v1-id.json.tmp', '.data/export.csv', 'playlist.csv']) fs.writeFileSync(join(dir, name), 'fixture');
  run();
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.data', 'playlist.csv']);
  assert.deepEqual(fs.readdirSync(join(dir, '.data')), ['export.csv']);
  assert.throws(() => reset.finishReset(app, app.args), { code: 'ENOENT' });
  run();
});

test('empty first launch, linked data and invalid paths cannot erase external files', t => {
  const { app, dir, external, run } = fixture(t);
  reset.finishReset(app, []);
  run();
  fs.symlinkSync(external, join(dir, '.data'));
  run();
  assert.equal(fs.existsSync(join(dir, '.data')), false);
  assert.throws(() => reset.finishReset(app, ['--potok-reset=../../external']), /Invalid/);
  reset.requestReset(app, () => false, () => 1);
  fs.renameSync(dir, dir + '-old');
  reset.finishReset(app, []);
  assert.throws(() => reset.finishReset(app, app.args), { code: 'ENOENT' });
  fs.symlinkSync(external, dir);
  assert.throws(run, /Unsafe/);
  assert.deepEqual(fs.readdirSync(external), ['state.json']);
});

test('cleanup failure stops startup and never removes an unexpected directory', t => {
  const { dir, external, run } = fixture(t);
  const path = join(dir, '.data', 'state.json');
  fs.mkdirSync(path, { recursive: true });
  assert.throws(run, { syscall: 'unlink', path, code: process.platform === 'darwin' ? 'EPERM' : 'EISDIR' });
  assert.ok(fs.statSync(path).isDirectory());
  assert.equal(fs.readFileSync(join(external, 'state.json'), 'utf8'), 'keep');
});
