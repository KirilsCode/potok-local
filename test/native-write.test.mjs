import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, symlinkSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { reconcile } from '../lib/potok-engine.mjs';
import { priorNativeAttemptsForRecheck, checkSyncSubsetStart, reserveSyncSubset, bindSyncSubset, previewSyncSubset, priorNativeAttempts, appendSyncOne, appendSyncQueue, applyNativePlan, bindNativeWrite, nativeHistory, reserveNativeSuccessor, verifyNativePlan, matchesNativeCsvSource } from '../lib/native-write.mjs';
import { appendTracks } from '../lib/operations.mjs';
import { writeCheckpoints } from '../lib/write-checkpoint.mjs';

test('native binding pins both accounts and journals only missing IDs until a grant changes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'potok-binding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const journal = writeCheckpoints(dir, true);
  const source = { userId: 'source' };
  const dest = { userId: 'owner', grantedScope: 'https://www.googleapis.com/auth/youtube.force-ssl' };
  const draft = { id: randomUUID(), source: 'spotify', sourceId: 'list', dest: 'youtube',
    targetId: 'target', target: { id: 'target' },
    rows: ['A', 'B', 'A', 'C'].map(id => ({ track: {}, options: [{ id }] })),
    review: { sequence: 4, choices: { 0: 'A', 1: 'B', 2: 'A', 3: 'C' } } };
  const sent = [];
  const official = {
    async add(target, ids, added, _, context) {
      assert.equal(target, 'target');
      for (const id of ids) {
        context.beforeWrite(id);
        assert.ok(journal.load(draft, binding).attempted.includes(id));
        sent.push(id);
        added(id);
        source.userId = 'changed';
      }
    },
  };
  const job = { draft, from: { current: () => source }, to: { current: () => dest, official } };
  const binding = bindNativeWrite(job, { targetId: 'target', revision: 4, confirmed: true }, () => {});
  draft.accounts = binding.accounts;
  assert.deepEqual(draft.accounts, { spotify: 'source', youtube: 'owner' });
  assert.deepEqual(binding.selectedIds, ['A', 'B', 'C']);
  const checkpoint = journal.begin(draft, new Set(binding.selectedIds), null, binding);
  const file = join(dir, 'write-' + draft.id + '.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const again = () => bindNativeWrite(job, { targetId: 'target', revision: 4, confirmed: true }, () => {});
  const begin = (store, copy) => store.begin(copy, new Set(binding.selectedIds), null, again());
  assert.throws(() => begin(journal, draft), { code: 'EEXIST' });
  assert.throws(() => begin(journal, { ...draft, id: '../escape' }), /Invalid native/);
  const submit = target => appendTracks(binding.client, target, [{ id: 'A' }], binding.selectedIds,
    checkpoint.received, undefined, undefined, { beforeWrite: (...batch) => checkpoint.sending(batch) });
  await assert.rejects(submit('other'), { status: 409 });
  for (const [object, key] of [[dest, 'userId'], [draft.review, 'sequence'], [draft, 'targetId']]) {
    const previous = object[key];
    object[key] = 'changed';
    await assert.rejects(submit('target'), { status: 409 });
    object[key] = previous;
  }
  await assert.rejects(submit('target'), { status: 409 });
  source.userId = 'source';
  await assert.rejects(submit('target'), { status: 409 });
  assert.deepEqual(sent, ['B']);
  assert.deepEqual(journal.load(draft, binding).attempted, ['B']);
  assert.deepEqual(journal.load(draft, binding).responded, ['B']);

  const restart = writeCheckpoints(dir, true);
  const saved = JSON.parse(JSON.stringify(draft));
  journal.clear(draft);
  assert.throws(() => begin(restart, saved), { code: 'EEXIST' });
  const reopened = bindNativeWrite({ ...job, draft: saved },
    { targetId: 'target', revision: 4, confirmed: true }, () => {});
  const snapshot = restart.load(saved, reopened);
  assert.deepEqual(snapshot.responded, ['B']);
  const readTarget = async id => {
    assert.equal(id, 'target');
    return [{ id: 'A' }, { id: 'B' }];
  };
  const observed = await readTarget(reopened.targetId);
  assert.deepEqual(reconcile(snapshot.attempted, observed), []);
  assert.deepEqual(reconcile(reopened.selectedIds, observed), ['C']);
  assert.deepEqual(sent, ['B']);
  for (const patch of [{ review: { sequence: 5 } }, { accounts: { ...saved.accounts, spotify: 'other' } }, { targetId: 'other' }]) {
    assert.equal(restart.load({ ...saved, ...patch }, again()), undefined);
  }
  draft.review.sequence++;
  assert.equal(restart.load(saved, binding), undefined);
  draft.review.sequence--;
  const outside = join(dir, 'sentinel');
  writeFileSync(outside, 'keep');
  unlinkSync(file);
  symlinkSync(outside, file);
  assert.equal(restart.load(saved, binding), undefined);
  assert.throws(() => begin(restart, saved), { code: 'EEXIST' });
  unlinkSync(file);
  symlinkSync(outside, file + '.tmp');
  assert.throws(() => begin(restart, saved), { code: 'EEXIST' });
  assert.equal(readFileSync(outside, 'utf8'), 'keep');
});

test('CSV source proof is journaled before write and requires the same trusted source after restart', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'potok-csv-proof-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const open = () => writeCheckpoints(profile, true);
  const sourceId = randomUUID(), id = randomUUID();
  const tracks = [{ position:1 }, { position:2 }];
  const imported = { origin:'csv', sourceDigest:'a'.repeat(64), importId:sourceId, total:2, partial:false, tracks };
  const draft = { id, source:'csv', sourceId, dest:'youtube', targetId:'target', tracks,
    status:'ready', expiresAt:Date.now() + 60000,
    rows:tracks.map((track, i) => ({ track, options:[{ id:['A','B'][i] }] })),
    review:{ sequence:2, choices:{ 0:'A', 1:'B' } } };
  const target = [], sent = [], file = join(profile, 'write-' + id + '.json');
  const to = { current:() => ({ userId:'owner', grantedScope:'https://www.googleapis.com/auth/youtube.force-ssl' }),
    playlists:async () => [{ id:'target', count:target.length }], official:{
      tracks:async () => target.slice(),
      async add(_, ids, added, unverified, context) {
        const before = JSON.parse(readFileSync(file));
        assert.deepEqual(before.plan.csvProof, { version:1, digest:'a'.repeat(64) });
        assert.equal(before.plan.writePlan.schema, 2);
        assert.deepEqual(before.plan.positions, [1,2]);
        assert.deepEqual(before.attempted, []);
        context.beforeWrite(...ids);
        sent.push(...ids); target.push(...ids.map(id => ({ id })));
        ids.forEach(id => added(id));
      } } };
  const job = { profile, draft, imported, to, check() {} };
  const body = { targetId:'target', revision:2, confirmed:true };
  const apple = bindNativeWrite({ ...job, imported:{ ...imported, origin:'apple', sourceDigest:undefined } }, body, () => {});
  assert.equal(apple.csvProof, undefined);
  const bound = bindNativeWrite(job, body, () => {});
  imported.sourceDigest = 'b'.repeat(64);
  assert.throws(() => bound.check(), { status:409 });
  imported.sourceDigest = 'a'.repeat(64);
  await applyNativePlan(job, body, open(), value => value === job);
  assert.deepEqual(sent, ['A','B']);
  const grant = () => to;
  const check = (snapshot = imported, targetId = 'target', account = grant) =>
    matchesNativeCsvSource(open(), profile, id, targetId, account, snapshot);
  assert.equal(check(), true);
  const publicReport = await verifyNativePlan(open(), profile, id, 'target', grant);
  assert.equal(JSON.stringify(publicReport).includes('a'.repeat(64)), false);
  assert.equal(check({ ...imported, sourceDigest:'b'.repeat(64) }), false);
  assert.equal(check({ ...imported, tracks:[tracks[1], tracks[0]] }), false);
  assert.equal(check({ ...imported, origin:'apple' }), false);
  assert.equal(check({ ...imported, partial:true }), false);
  assert.throws(() => check(imported, 'other'), { status:409 });
  assert.throws(() => matchesNativeCsvSource(open(), profile + '-foreign', id, 'target', grant, imported), { status:403 });
  assert.throws(() => check(imported, 'target', () => ({ current:() => ({ userId:'other' }) })), { status:403 });
  const saved = JSON.parse(readFileSync(file));
  const tampered = structuredClone(saved); tampered.plan.csvProof.digest = 'b'.repeat(64);
  writeFileSync(file, JSON.stringify(tampered));
  assert.throws(() => check(), { status:409 });
  const badVersion = structuredClone(saved); badVersion.plan.csvProof.version = 2;
  writeFileSync(file, JSON.stringify(badVersion));
  assert.throws(() => check(), { status:409 });
  const badPositions = structuredClone(saved); badPositions.plan.positions.reverse();
  writeFileSync(file, JSON.stringify(badPositions));
  assert.throws(() => check(), { status:409 });
  const missing = structuredClone(saved); delete missing.plan.csvProof;
  writeFileSync(file, JSON.stringify(missing));
  assert.throws(() => check(), { status:409 });
  const legacy = structuredClone(saved); delete legacy.plan.csvProof; legacy.plan.writePlan.schema = 1;
  legacy.context = JSON.stringify(JSON.parse(legacy.context).slice(0, -1));
  writeFileSync(file, JSON.stringify(legacy));
  assert.equal(check(), false); // An old journal stays readable but proves no source.
  unlinkSync(file); // Equivalent journal removal during an explicit profile reset.
  assert.throws(() => check());
});

test('native plan precedes the first packet and reconciles a lost response without replay', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'potok-plan-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const journal = writeCheckpoints(profile, true);
  const draft = { id: randomUUID(), source: 'spotify', sourceId: 'list', dest: 'youtube',
    targetId: 'target', status: 'ready', expiresAt: Date.now() + 60000,
    rows: ['A', 'B', 'C'].map(id => ({ track: {}, options: [{ id }] })),
    review: { sequence: 3, choices: { 0: 'A', 1: 'B', 2: 'C' } } };
  const body = { targetId: 'target', revision: 3, confirmed: true };
  const tracks = [{ id: 'A' }];
  const sent = [];
  const file = join(profile, 'write-' + draft.id + '.json');
  const official = {
    async tracks(id) { assert.equal(id, 'target'); return tracks.slice(); },
    async add(target, ids, added, _, context) {
      assert.equal(draft.status, 'applying');
      assert.deepEqual(ids, ['B', 'C']);
      context.beforeWrite(...ids);
      const { plan, attempted } = JSON.parse(readFileSync(file));
      assert.deepEqual(attempted, ids);
      assert.deepEqual(plan.accounts, { spotify: 'source', youtube: 'owner' });
      assert.equal(plan.id, draft.id);
      assert.equal(plan.revision, 3);
      assert.equal(plan.targetId, target);
      assert.deepEqual(plan.choices, draft.review.choices);
      assert.deepEqual(plan.writePlan.allowed, ids);
      sent.push(...ids);
      tracks.push({ id: 'B' });
      throw new Error('Response lost');
    },
  };
  let owned = false;
  const job = { profile, draft, check() {},
    from: { current: () => ({ userId: 'source' }), playlists: async () => [{ id: 'list' }] },
    to: { official, current: () => ({ userId: 'owner', grantedScope: 'https://www.googleapis.com/auth/youtube.force-ssl' }),
      playlists: async () => owned ? [{ id: 'target', count: tracks.length }] : [] } };
  const submit = () => applyNativePlan(job, body, journal, current => current === job);
  await assert.rejects(submit(), { status: 403 });
  owned = true;
  job.profile = 'foreign';
  await assert.rejects(submit(), { status: 409 });
  job.profile = profile;
  const [first, duplicate] = await Promise.allSettled([submit(), submit()]);
  assert.deepEqual(first.value, { status: 'partial', added: 1, missing: ['C'], unverified: ['C'] });
  assert.deepEqual(journal.readNative(draft.id).outcome, first.value);
  assert.equal(duplicate.reason.status, 409);
  await assert.rejects(submit(), { status: 409 });
  assert.deepEqual(sent, ['B', 'C']);
});

test('closing owner pipe drains one batch, restart verifies without resending', async t => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const root = mkdtempSync(join(tmpdir(), 'potok-close-'));
  const profile = join(root, 'PotokNativeAccounts-v1');
  const id = randomUUID();
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { nativeSession } from './lib/native-session.mjs';
    import { writeCheckpoints } from './lib/write-checkpoint.mjs';
    import { createServer } from 'node:http';
    import assert from 'node:assert/strict';
    process.argv.push('--native-pipe');
    const session = await nativeSession();
    const server = createServer((req, res) => {
      try {
        res.statusCode = session.allows(req, new URL(req.url, origin)) ? 200 : 403;
      } catch (error) { res.statusCode = error.status; }
      res.end('{}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    session.start(server, origin);
    const draft = { id: '${id}', status: 'ready', expiresAt: Date.now()+60000,
      source: 'spotify', dest: 'youtube', sourceId: 'list', targetId: 'target',
      rows: ['A','B'].map(id => ({track:{}, options:[{id}]})),
      review: { sequence: 2, choices: {0:'A',1:'B'} } };
    const official = {
      tracks: async () => [],
      async add(target, ids, added, _, ctx) {
        ctx.beforeWrite('A');
        await assert.rejects(submit(), { status:409, message:'Concurrent native submission' });
        assert.equal(draft.status, 'applying');
        console.log('sending');
        await new Promise(resolve => process.stdin.once('end', resolve));
        added('A');
        ctx.beforeWrite('B');
        throw Error('unexpected second packet');
      }
    };
    const job = { profile: session.profile, draft, check() {},
      from: { current: () => ({userId:'source'}), playlists: async () => [{id:'list'}] },
      to: { official, current: () => ({userId:'owner', grantedScope:'https://www.googleapis.com/auth/youtube.force-ssl'}),
        playlists: async () => [{id:'target',count:0}] } };
    const submit = () => session.apply(job, { revision:2, confirmed:true, targetId:'target' },
      writeCheckpoints(session.profile,true), () => true);
    const parent = { ...structuredClone(draft), id: crypto.randomUUID(), target: { id:'target' } };
    const journal = writeCheckpoints(session.profile, true);
    const confirm = { revision:2, confirmed:true, targetId:'target' };
    const binding = session.bindNativeWrite({ ...job, draft:parent }, confirm, () => {});
    parent.accounts = binding.accounts;
    journal.begin(parent, new Set(['A','B']), null, binding).sending(['A']);
    let cancel = new AbortController(), mode = 'cancel';
    const reserve = () => session.reserve(parent.id, { ...confirm, ids:['B'] }, journal,
      service => service === 'spotify' ? job.from : { ...job.to, official: { async tracks() {
        assert.throws(session.assertMutable, { status:409 });
        await assert.rejects(submit(), { status:409 });
        await assert.rejects(reserve(), { status:409 });
        if (mode === 'cancel') cancel.abort();
        if (mode === 'limit') throw Object.assign(Error('Limited'), { status:429 });
        return [];
      } } }, cancel.signal);
    await assert.rejects(reserve(), { status:409 });
    cancel = new AbortController();
    mode = 'limit';
    await assert.rejects(reserve(), { status:429 });
    assert.equal(journal.readNative(parent.id).successor, undefined);
    mode = 'ready';
    assert.deepEqual((await reserve()).ids, ['B']);
    await assert.rejects(reserve(), { status:409 });
    session.assertMutable();
    for (const scenario of ['ok', 'timeout', '429', 'stop', 'permissions', 'foreign', 'removed', 'delayed']) {
      const ids = ['A', 'B', 'C'];
      const copy = { ...structuredClone(draft), id: crypto.randomUUID(), target:{id:'target'},
        rows: ids.map(id => ({ track:{}, options:[{id}] })),
        review:{sequence:2, choices:{0:'A',1:'B',2:'C'}} };
      const bound = session.bindNativeWrite({ ...job, draft:copy }, confirm, () => {});
      copy.accounts = bound.accounts;
      journal.begin(copy, new Set(ids), null, bound).sending(['A']);
      const controller = new AbortController(), sent = [], tracks = [];
      const account = job.to.current();
      const to = { current: () => account,
        playlists: async () => scenario === 'removed' && sent.length ? [] : [{id:'target',count:tracks.length}],
        official: {
          tracks: async () => tracks.slice(),
          async add(target, batch, added, _, ctx) {
            assert.throws(session.assertMutable, { status:409 });
            assert.equal(target, 'target');
            ctx.beforeWrite(...batch);
            const last = writeCheckpoints(session.profile, true).readNative(copy.id).successor.batches.at(-1);
            assert.deepEqual(last, { ids:batch, state:'intent' });
            sent.push(...batch);
            if (scenario === 'timeout') throw Error('Lost response');
            if (scenario === '429') throw Object.assign(Error('Limited'), { status:429, retryAfter:30 });
            if (scenario === 'stop') controller.abort();
            if (scenario === 'foreign') account.userId = 'other';
            if (scenario === 'permissions') account.grantedScope = '';
            if (scenario !== 'delayed') tracks.push({ id:batch[0] });
            added(batch[0]);
          }
        }
      };
      const run = signal => session.applySuccessor(copy.id, { ...confirm, ids:['B','C'] },
        journal, service => service === 'spotify' ? job.from : to, signal);
      if (scenario === 'ok') await run(controller.signal);
      else await assert.rejects(run(controller.signal), scenario === 'timeout' ? /Lost response/ :
        { status: scenario === '429' ? 429 : ['foreign','permissions','removed'].includes(scenario) ? 403 : 409 });
      Object.assign(account, job.to.current());
      await assert.rejects(run(new AbortController().signal), {status:409});
      const batches = writeCheckpoints(session.profile, true).readNative(copy.id).successor.batches;
      assert.deepEqual(sent, scenario === 'ok' ? ['B','C'] : ['B']);
      assert.deepEqual(batches.map(b => b.state), sent.map(() =>
        ['429','timeout'].includes(scenario) ? 'uncertain' : 'accepted'));
      if (scenario === '429') assert.ok(batches[0].retryAt > Date.now());
      session.assertMutable();
    }
    await submit().catch(() => {});
  `], { env: { POTOK_NATIVE_ROOT: root, PORT: '4317' }, stdio: ['pipe', 'pipe', 'inherit'], timeout: 10000 });
  t.after(() => { if (child.exitCode === null) child.kill(); rmSync(root, { recursive:true, force:true }); });
  const exited = once(child, 'exit');
  child.stdin.write(Buffer.alloc(32, 1));
  assert.equal(String((await Promise.race([once(child.stdout, 'data'), exited]))[0]).trim(), 'sending');
  for (const path of ['/api/status', '/api/config/spotify', '/api/connect/youtube',
    '/api/disconnect/spotify', '/api/preview', '/api/preview/' + id + '/review']) {
    const read = path === '/api/status';
    child.stdin.write(path + (path.includes('preview') || path.includes('config') ? '\t{}' : '') + '\n');
    const [line] = await once(child.stdout, 'data');
    assert.equal(JSON.parse(line).status, read ? 200 : 409, path);
  }
  child.stdin.end();
  assert.equal((await exited)[0], 0);
  const journal = writeCheckpoints(profile, true);
  const saved = journal.readNative(id);
  assert.deepEqual(saved.attempted, ['A']);
  assert.deepEqual(saved.responded, ['A']);
  assert.equal(saved.outcome.status, 'unverified');
  let owner = 'foreign', failed = true;
  const grant = service => service === 'spotify'
    ? { current: () => ({ userId:'source' }), playlists: async () => [{ id:'list' }] }
    : { current: () => ({ userId:owner }), playlists: async () => [{ id:'target', count:1 }],
      official: { async tracks() {
        if (failed) throw Object.assign(new Error('Denied'), { status:403 });
        return [{ id:'A' }];
      } } };
  const verify = target => verifyNativePlan(journal, profile, id, target, grant);
  await assert.rejects(verify('other'), { status:409 });
  await assert.rejects(verify('target'), { status:403 });
  owner = 'owner';
  await assert.rejects(verify('target'), /Denied/);
  failed = false;
  const result = await verify('target');
  assert.deepEqual(result.missing, ['B']);
  assert.deepEqual(result.unverified, []);
  assert.equal(result.saved.added, undefined);
  assert.equal(result.saved.failed, undefined);
  assert.deepEqual(result.saved.rows.map(row => row.outcome), ['unverified', 'notSent']);
  assert.deepEqual(journal.readNative(id), saved);

  // Simulate delayed visibility of A after interruption. Only B was never sent.
  let visible = [], limited = false;
  const currentGrant = service => service === 'spotify' ? grant(service) : {
    current: () => ({ userId:owner, grantedScope:'https://www.googleapis.com/auth/youtube.force-ssl' }), playlists: async () => [{ id:'target', count:visible.length }],
    official: { tracks: async () => {
      if (limited) throw Object.assign(new Error('Retry later'), { status:429 });
      return visible;
    } }
  };
  const reserve = (changes = {}) => reserveNativeSuccessor(writeCheckpoints(profile, true), profile, id,
    { confirmed:true, revision:2, targetId:'target', ids:['B'], ...changes }, currentGrant, () => {});
  await assert.rejects(reserve({ confirmed:false }), { status:400 });
  await assert.rejects(reserve({ targetId:'other' }), { status:409 });
  await assert.rejects(reserve({ revision:1 }), { status:409 });
  owner = 'foreign';
  await assert.rejects(reserve(), { status:403 });
  owner = 'owner';
  limited = true;
  await assert.rejects(reserve(), { status:429 });
  limited = false;
  await assert.rejects(reserve({ ids:['A','B'] }), { status:409 });
  await assert.rejects(reserve({ ids:['B','B'] }), { status:409 });
  visible = [{ id:'B' }];
  await assert.rejects(reserve(), { status:409 });
  visible = [];
  assert.deepEqual(journal.readNative(id), saved);
  const results = await Promise.allSettled([reserve(), reserve()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  const childPlan = results.find(r => r.status === 'fulfilled').value;
  assert.notEqual(childPlan.id, id);
  assert.deepEqual(childPlan.ids, ['B']);
  assert.equal(childPlan.parentId, id);
  assert.equal(childPlan.parentRun, saved.run);
  await assert.rejects(reserve(), { status:409 });
  assert.deepEqual(writeCheckpoints(profile, true).readNative(id), { ...saved, successor:childPlan });
  const reopen = () => verifyNativePlan(writeCheckpoints(profile, true), profile, id, 'target', currentGrant);
  const reserved = journal.readNative(id);
  const before = await reopen();
  assert.equal(before.saved.successor.notSent, 1);
  journal.recordBatch(reserved, ['B'], 'intent');
  const interrupted = journal.readNative(id);
  const pending = await reopen();
  assert.deepEqual(pending.saved.rows.map(r => r.outcome), ['unverified', 'notSent']);
  assert.equal(pending.saved.rows[1].continuation, 'intent');
  assert.deepEqual(pending.unverified, ['A','B']);
  assert.equal(nativeHistory(journal, profile, currentGrant).entries.find(e => e.id === id).successor.intent, 1);
  await assert.rejects(reserve(), { status:409 });
  assert.deepEqual(journal.readNative(id), interrupted);
  journal.recordBatch(interrupted, ['B'], 'uncertain', Date.now() + 30000);
  await assert.rejects(reopen(), { status:429 });
  const file = join(profile, 'write-' + id + '.json');
  const changed = journal.readNative(id);
  changed.successor.batches[0].retryAt = Date.now() - 1;
  writeFileSync(file, JSON.stringify(changed));
  visible = [{ id:'B' }];
  const observed = await reopen();
  assert.deepEqual(observed.missing, ['A']);
  assert.equal(observed.saved.successor.uncertain, 1);
  assert.equal(observed.saved.added, undefined);
  const stale = reopen();
  changed.successor.batches[0].ids = ['A'];
  writeFileSync(file, JSON.stringify(changed));
  await assert.rejects(stale, { status:409 });
  await assert.rejects(reopen(), { status:409 });
  assert.equal(nativeHistory(journal, profile, currentGrant).incomplete, true);

});

test('sync reservation binds the updated CSV and fails closed on interrupted recovery', t => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const open = () => writeCheckpoints(dir, true);
  const plan = { parentId:randomUUID(), parentSourceId:randomUUID(), sourceId:randomUUID(),
    account:'owner', targetId:'PL_ok', revision:3, missing:[
      { position:2, id:'rightvid001' }, { position:5, id:'rightvid002' }
    ] };
  const file = join(dir, 'sync.json');
  for (const patch of [{ account:'other' }, { revision:4 }, { targetId:'PL_other' }])
    assert.throws(() => open().reserveSync(plan, () => ({ ...plan, ...patch })));
  writeFileSync(file + '.tmp', '', { mode:0o600 });
  assert.throws(() => open().reserveSync(plan, () => plan));
  assert.throws(() => open().readSync());
  unlinkSync(file + '.tmp');
  const run = open().reserveSync(plan, () => plan);
  const saved = open().readSync();
  assert.equal(saved.run, run);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const state of ['intent','accepted','uncertain']) {
    const batches = [{ id:plan.missing[0].id, state }];
    writeFileSync(file, JSON.stringify({ ...saved, batches }));
    assert.deepEqual(open().readSync().batches, batches);
    assert.throws(() => open().reserveSync(plan, () => plan));
  }
  for (const patch of [{ plan:{ ...plan, revision:4 } }, { batches:[{ id:'other', state:'accepted' }] },
    { batches:plan.missing.map(({ id }) => ({ id, state:'uncertain' })) }]) {
    writeFileSync(file, JSON.stringify({ ...saved, ...patch }));
    assert.throws(() => open().readSync());
  }
});

test('sync transitions are ordered, durable and never replayed on recovery', t => {
  const [a, b] = ['rightvid001', 'rightvid002'];
  const plan = { parentId:randomUUID(), parentSourceId:randomUUID(), sourceId:randomUUID(),
    account:'owner', targetId:'PL_ok', revision:3, missing:[{ position:2, id:a }, { position:5, id:b }] };
  for (const mode of ['complete','lost','interrupted','stale','limit','wrong-id','disk']) {
    const dir = mkdtempSync(join(tmpdir(), 'sync-transition-'));
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    const open = () => writeCheckpoints(dir, true);
    const journal = open();
    const run = journal.reserveSync(plan, () => plan);
    const record = (id, state, current = () => plan) => journal.recordSyncBatch(run, id, state, current);
    record(a, 'intent');
    assert.equal(open().readSync().batches[0].state, 'intent');
    record(a, 'accepted');
    const expected = [{ id:a, state:'accepted' }];
    if (mode === 'stale') assert.throws(() => record(b, 'intent', () => ({ ...plan, revision:4 })));
    else if (mode === 'limit') assert.throws(() => record(b, 'intent', () => { throw Error('429'); }), /429/);
    else if (mode === 'wrong-id') assert.throws(() => record(a, 'intent'));
    else {
      record(b, 'intent');
      if (mode === 'disk') {
        writeFileSync(join(dir, 'sync.json.tmp'), '', { mode:0o600 });
        assert.throws(() => record(b, 'accepted'));
        assert.throws(() => open().readSync());
        continue;
      }
      const state = mode === 'complete' ? 'accepted' : mode === 'lost' ? 'uncertain' : 'intent';
      if (state !== 'intent') record(b, state);
      expected.push({ id:b, state });
    }
    assert.throws(() => record(b, 'intent'));
    assert.throws(() => open().recordSyncBatch(run, b, 'intent', () => plan));
    assert.deepEqual(open().readSync().batches, expected);
  }
});

test('single sync append requires a live reservation and never replays a lost acknowledgement', async t => {
  for (const mode of ['ok','lost','limit','present','stale','account','disk']) {
    const dir = mkdtempSync(join(tmpdir(), 'sync-one-'));
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    const id = 'rightvid001', targetId = 'PL_ok';
    const plan = { parentId:randomUUID(), parentSourceId:randomUUID(), sourceId:randomUUID(),
      account:'owner', targetId, revision:3, missing:[{ position:2, id }] };
    const journal = writeCheckpoints(dir, true);
    const run = journal.reserveSync(plan, () => plan);
    let sent = 0, revision = 3;
    const grant = () => ({
      current:() => ({ userId:mode === 'account' ? 'other' : 'owner',
        grantedScope:'https://www.googleapis.com/auth/youtube.force-ssl' }),
      playlists:async () => [{ id:targetId, count:mode === 'present' ? 1 : 0 }],
      official:{
        async tracks() {
          if (mode === 'stale') revision++;
          if (mode === 'limit') throw Object.assign(Error('429'), { status:429 });
          return mode === 'present' ? [{ id }] : [];
        },
        async add(target, ids, added, _, context) {
          context.beforeWrite(...ids);
          assert.deepEqual(journal.readSync().batches, [{ id, state:'intent' }]);
          assert.equal(target, targetId);
          sent++;
          if (mode === 'lost') throw Error('lost');
          if (mode === 'disk') writeFileSync(join(dir, 'sync.json.tmp'), '');
          added(id);
        }
      }
    });
    const apply = store => appendSyncOne(store, dir, run, () => ({ ...plan, revision }), grant);
    if (mode === 'ok') await apply(journal);
    else await assert.rejects(apply(journal));
    if (mode !== 'disk') assert.deepEqual(journal.readSync().batches,
      sent ? [{ id, state:mode === 'ok' ? 'accepted' : 'uncertain' }] : []);
    await assert.rejects(apply(writeCheckpoints(dir, true)));
    assert.equal(sent, ['ok','lost','disk'].includes(mode) ? 1 : 0);
  }
});

test('ten-ID sync queue stops on request, drift, throttling or a lost reply without replay', async t => {
  const ids = Array.from({ length:10 }, (_, i) => 'rightvid' + String(i+1).padStart(3,'0'));
  for (const mode of ['ok','stop','lost','changed','limit','revision','over-limit']) {
    const dir = mkdtempSync(join(tmpdir(), 'sync-queue-'));
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    const plan = { parentId:randomUUID(), parentSourceId:randomUUID(), sourceId:randomUUID(),
      account:'owner', targetId:'PL_ok', revision:3, missing:ids.map((id,i) => ({ position:2*i+1, id })) };
    if (mode === 'over-limit') plan.missing.push({ position:21, id:'rightvid011' });
    const journal = writeCheckpoints(dir, true);
    const run = journal.reserveSync(plan, () => plan);
    const sent = [], visible = [];
    const grant = () => ({
      current:() => ({ userId:'owner', grantedScope:'https://www.googleapis.com/auth/youtube.force-ssl' }),
      playlists:async () => [{ id:plan.targetId, count:visible.length }],
      official:{
        async tracks() {
          if (mode === 'limit' && sent.length === 5) throw Object.assign(Error('429'), { status:429 });
          return visible.map(id => ({ id }));
        },
        async add(target, batch, added, _, context) {
          context.beforeWrite(...batch);
          const [id] = batch;
          assert.deepEqual(journal.readSync().batches.at(-1), { id, state:'intent' });
          sent.push(id);
          visible.push(id);
          if (mode === 'stop' && sent.length === 5) journal.stopSync(run, plan);
          if (mode === 'lost' && sent.length === 5) throw Error('lost');
          if (mode === 'changed') visible.push(ids[1]);
          added(id);
        }
      }
    });
    const apply = store => appendSyncQueue(store, dir, run,
      () => mode === 'revision' && visible.length ? { ...plan, revision:4 } : plan, grant);
    if (mode === 'ok') await apply(journal);
    else await assert.rejects(apply(journal));
    await assert.rejects(apply(journal));
    await assert.rejects(apply(writeCheckpoints(dir, true)));
    if (mode === 'lost' || mode === 'revision') {
      const reopened = writeCheckpoints(dir, true);
      const history = account => nativeHistory(reopened, dir, () => ({ current:() => ({ userId:account }) }));
      assert.deepEqual(history('owner').sync, { ...reopened.syncStatus(run, plan), rows:reopened.syncStatus(run, plan).rows.map((row,i) => ({...row,id:plan.missing[i].id})), run, parentId:plan.parentId, parentSourceId:plan.parentSourceId, sourceId:plan.sourceId, subset:reopened.readSync(run).subset === true });
      assert.equal(history('other').sync, undefined);
      assert.deepEqual(reopened.syncStatus(run, plan), { targetId:'PL_ok', revision:3, rows:
        plan.missing.map(({ position }, i) => ({ position, status:journal.readSync().batches[i]?.state === 'accepted'
          ? 'accepted' : i === (mode === 'lost' ? 4 : 0) ? 'uncertain' : 'notSent' })) });
      for (const patch of [{ account:'other' }, { targetId:'other' }, { revision:4 }])
        assert.throws(() => reopened.syncStatus(run, { ...plan, ...patch }));
      assert.throws(() => reopened.syncStatus(randomUUID(), plan));
    }
    assert.deepEqual(sent, ids.slice(0, mode === 'ok' ? 10 : ['lost','limit','stop'].includes(mode) ? 5 : mode === 'over-limit' ? 0 : 1));
    assert.deepEqual(journal.readSync().batches, sent.map((id,i) => ({ id,
      state:mode === 'revision' ? 'intent' : mode === 'lost' && i === 4 ? 'uncertain' : 'accepted' })));
  }
});

test('sync rollover requires fully accepted, visible IDs and preserves old status across restart', t => {
  for (const state of ['accepted', 'uncertain']) {
    const dir = mkdtempSync(join(tmpdir(), 'sync-roll-'));
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    const open = () => writeCheckpoints(dir, true);
    const journal = open();
    const id = 'rightvid001';
    const first = { parentId:randomUUID(), parentSourceId:randomUUID(), sourceId:randomUUID(),
      account:'owner', targetId:'PL_ok', revision:3, missing:[{ position:2, id }] };
    const run = journal.reserveSync(first, () => first);
    journal.recordSyncBatch(run, id, 'intent', () => first);
    journal.recordSyncBatch(run, id, state, () => first);
    const next = { ...first, sourceId:randomUUID(), missing:[{ position:4, id:'rightvid002' }] };
    const reserve = (plan, visible) => open().reserveSync(plan, () => plan, visible);
    assert.throws(() => reserve(next, []));
    assert.throws(() => reserve({ ...next, account:'other' }, [id]));
    assert.throws(() => reserve({ ...next, targetId:'other' }, [id]));
    if (state === 'uncertain') assert.throws(() => reserve(next, [id]));
    else {
      const nextRun = reserve(next, [id]);
      assert.notEqual(nextRun, run);
      assert.equal(open().syncStatus(nextRun, next).rows[0].status, 'notSent');
      assert.throws(() => journal.recordSyncBatch(run, id, 'intent', () => first));
      assert.ok(priorNativeAttempts(open(), dir, 'PL_ok', 'owner').has(id));
    }
    assert.equal(open().syncStatus(run, first).rows[0].status, state);
  }
});

test('bound sync stop prevents the next intent but drains an outstanding request', async t => {
  for (const mode of ['before', 'between', 'in-flight', 'lost']) {
    const dir = mkdtempSync(join(tmpdir(), 'sync-stop-'));
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    const journal = writeCheckpoints(dir, true);
    const plan = { parentId:randomUUID(), parentSourceId:randomUUID(), sourceId:randomUUID(),
      account:'owner', targetId:'PL_ok', revision:3, missing:[1,2,3].map(position =>
        ({ position, id:'rightvid00' + position })) };
    const run = journal.reserveSync(plan, () => plan);
    const stop = () => journal.stopSync(run, plan);
    assert.throws(() => journal.stopSync(randomUUID(), plan));
    assert.throws(() => journal.stopSync(run, { ...plan, account:'foreign' }));
    if (mode === 'before') stop();
    const sent = [];
    const grant = () => ({
      current:() => ({ userId:'owner', grantedScope:'https://www.googleapis.com/auth/youtube.force-ssl' }),
      playlists:async () => {
        if (mode === 'between' && sent.length) stop();
        return [{ id:plan.targetId, count:sent.length }];
      },
      official:{
        tracks:async () => sent.map(id => ({ id })),
        async add(target, [id], added, _, context) {
          context.beforeWrite(id);
          sent.push(id);
          if (mode !== 'between') stop();
          if (mode === 'lost') throw Error('lost');
          added(id);
        }
      }
    });
    const apply = store => appendSyncQueue(store, dir, run, () => plan, grant);
    await assert.rejects(apply(journal), mode === 'lost' ? /lost/ : /Inactive sync/);
    assert.throws(stop);
    await assert.rejects(apply(journal));
    const restarted = writeCheckpoints(dir, true);
    assert.throws(() => restarted.stopSync(run, plan));
    await assert.rejects(apply(restarted));
    assert.deepEqual(sent, mode === 'before' ? [] : ['rightvid001']);
    assert.deepEqual(restarted.syncStatus(run, plan).rows.map(row => row.status),
      [mode === 'before' ? 'notSent' : mode === 'lost' ? 'uncertain' : 'accepted', 'notSent', 'notSent']);
  }
});

test('sync subset previews only explicit current IDs in source order without truncation', () => {
  const missing = Array.from({ length:12 }, (_, i) => ({ position:2*i+1, id:'rightvid' + (100+i) }));
  const snapshot = { account:'owner', plan:{ sourceId:randomUUID(), targetId:'PL_ok', revision:2, missing } };
  const ids = missing.map(row => row.id);
  const preview = (selection, current = structuredClone(snapshot)) => previewSyncSubset(snapshot, current, selection);
  assert.deepEqual(preview(ids.slice(2).reverse()), { readOnly:true, missing:missing.slice(2) });
  assert.deepEqual(preview([ids[9], ids[1]]).missing, [missing[1], missing[9]]);
  for (const bad of [[], ids.slice(1), [ids[0], ids[0]], ['rightvid999']])
    assert.throws(() => preview(bad), /Invalid sync selection/);
  for (const patch of [{ revision:3 }, { targetId:'other' }, { sourceId:randomUUID() }, { missing:missing.slice(1) }])
    assert.throws(() => preview([ids[9]], { ...snapshot, plan:{ ...snapshot.plan, ...patch } }), /Refresh plan/);
  assert.throws(() => preview([ids[9]], { ...snapshot, account:'other' }), /Refresh plan/);
});

test('subset confirmation binds the full snapshot and profile once for 120 seconds', () => {
  const missing = Array.from({length:12}, (_, i) => ({position:i+1, id:'rightvid'+(100+i)}));
  const current = {account:'owner', plan:{sourceId:'source', targetId:'target', revision:1, missing}};
  const ids = missing.slice(1,11).map(row => row.id).reverse();
  const make = () => bindSyncSubset(current, structuredClone(current), ids, 'profile', 1000);
  const ticket = make();
  assert.deepEqual(ticket.missing, missing.slice(1,11));
  assert.throws(() => { ticket.missing[0].id = 'rightvid999'; });
  assert.deepEqual(ticket.consume(structuredClone(current), 'profile', 120999), missing.slice(1,11));
  assert.throws(() => ticket.consume(current, 'profile', 120999), /already used/);
  for (const bad of [[], missing.slice(0,11).map(row => row.id), [ids[0],ids[0]], ['rightvid999']])
    assert.throws(() => bindSyncSubset(current, current, bad, 'profile', 1000));
  for (const fresh of [{...current, account:'other'}, {...current, plan:{...current.plan,targetId:'other'}},
    {...current, plan:{...current.plan,revision:2}}]) {
    const attempt = make();
    assert.throws(() => attempt.consume(fresh, 'profile', 2000), /Refresh/);
    assert.throws(() => attempt.consume(current, 'profile', 2000), /already used/);
  }
  assert.throws(() => make().consume(current, 'other', 2000), /Refresh/);
  assert.throws(() => make().consume(current, 'profile', 121000), /Refresh/);
});

test('subset reservation durably binds ten selected IDs and consumes consent', t => {
  const dir = mkdtempSync(join(tmpdir(), 'subset-reserve-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const journal = writeCheckpoints(dir, true);
  const missing = Array.from({ length:12 }, (_, i) => ({ position:i+1, id:'rightvid'+(100+i) }));
  const snapshot = { account:'owner', targetIDs:[], plan:{ sourceId:randomUUID(), targetId:'PL_ok', revision:7, missing } };
  const parentId = randomUUID(), parentSourceId = randomUUID();
  const make = () => bindSyncSubset(snapshot, structuredClone(snapshot), missing.slice(1,11).map(row => row.id).reverse(), dir, 1000);
  const reserve = (ticket, current = () => structuredClone(snapshot), at = 2000, profile = dir) =>
    reserveSyncSubset(journal, profile, ticket, parentId, parentSourceId, current, at);
  const expired = make();
  assert.throws(() => reserve(expired, undefined, 121000), /Refresh/);
  assert.throws(() => reserve(expired), /already used/);
  const stale = make();
  assert.throws(() => reserve(stale, () => ({ ...snapshot, account:'other' })), /Refresh/);
  assert.throws(() => reserve(stale), /already used/);
  assert.throws(() => reserve(make(), undefined, 2000, dir + '-other'), /profile/);
  const ticket = make();
  const run = reserve(ticket);
  const saved = writeCheckpoints(dir, true).readSync(run);
  assert.deepEqual(saved.plan.missing, missing.slice(1,11));
  assert.equal(saved.plan.account, snapshot.account);
  assert.equal(saved.plan.sourceId, snapshot.plan.sourceId);
  assert.equal(saved.plan.targetId, snapshot.plan.targetId);
  assert.equal(saved.plan.revision, snapshot.plan.revision);
  assert.deepEqual(saved.batches, []);
  assert.throws(() => reserve(ticket), /already used/);
  assert.throws(() => reserve(make()), /reserved|Unverified/);
});

test('same-source subset rollover requires completed visible prior batch and fresh selection', t => {
  for (const state of ['accepted', 'uncertain']) {
    const dir = mkdtempSync(join(tmpdir(), 'subset-roll-'));
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    const journal = writeCheckpoints(dir, true);
    const rows = Array.from({length:12}, (_, i) => ({position:i+1,id:'rightvid'+(100+i)}));
    const snapshot = {account:'owner', targetIDs:[], plan:{sourceId:randomUUID(),targetId:'PL_ok',revision:7,missing:rows}};
    const parent = randomUUID(), source = randomUUID();
    const ticket = (snap, ids) => bindSyncSubset(snap, structuredClone(snap), ids, dir, 1000);
    const reserve = (snap, ids, p = parent, s = source) => reserveSyncSubset(journal, dir,
      ticket(snap, ids), p, s, () => structuredClone(snap), 2000);
    const first = reserve(snapshot, rows.slice(0,10).map(row => row.id));
    const plan = journal.readSync(first).plan;
    for (const [i, row] of rows.slice(0,10).entries()) {
      journal.recordSyncBatch(first, row.id, 'intent', () => plan);
      journal.recordSyncBatch(first, row.id, state === 'uncertain' && i === 0 ? 'uncertain' : 'accepted', () => plan);
      if (state === 'uncertain') break;
    }
    const refreshed = {...snapshot, targetIDs:rows.slice(0,10).map(row => row.id),
      plan:{...snapshot.plan, missing:rows.slice(10)}};
    const ids = refreshed.plan.missing.map(row => row.id);
    assert.throws(() => reserve({...refreshed,targetIDs:[]}, ids), /Unverified/);
    assert.throws(() => reserve({...refreshed,account:'other'}, ids), /Unverified/);
    for (const patch of [{targetId:'other'}, {revision:8}, {sourceId:randomUUID()}])
      assert.throws(() => reserve({...refreshed,plan:{...refreshed.plan,...patch}}, ids), /Unverified/);
    assert.throws(() => reserve(refreshed, ids, randomUUID()), /Unverified/);
    if (state === 'uncertain') assert.throws(() => reserve(refreshed, ids), /Unverified/);
    else {
      const second = reserve(refreshed, ids);
      const reopened = writeCheckpoints(dir, true);
      assert.deepEqual(reopened.readSync(second).plan.missing, rows.slice(10));
      const secondPlan = journal.readSync(second).plan;
      const excluded = priorNativeAttemptsForRecheck(journal, dir, 'PL_ok', 'owner',
        () => ({current:() => ({userId:'owner'})}), second, secondPlan);
      assert.deepEqual([...excluded], rows.slice(0,10).map(row => row.id));
      assert.ok(rows.slice(10).every(row => !excluded.has(row.id)));
      assert.deepEqual(reopened.readSync(first).batches.map(batch => batch.id), rows.slice(0,10).map(row => row.id));
      assert.throws(() => reserve(refreshed, ids), /Unverified/);
      assert.throws(() => journal.recordSyncBatch(first, rows[0].id, 'intent', () => plan));
    }
  }
});

test('unstarted subset guard rejects drift, expiry and a modified journal', t => {
  const dir = mkdtempSync(join(tmpdir(), 'subset-start-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const journal = writeCheckpoints(dir, true);
  const missing = Array.from({length:12}, (_, i) => ({position:i+1,id:'rightvid'+(100+i)}));
  const original = {account:'owner',targetIDs:[],plan:{sourceId:randomUUID(),targetId:'PL_ok',revision:3,missing}};
  const consent = bindSyncSubset(original, structuredClone(original), missing.slice(0,10).map(row => row.id), dir, 1000);
  const run = reserveSyncSubset(journal, dir, consent, randomUUID(), randomUUID(), () => structuredClone(original), 2000);
  const plan = journal.readSync(run).plan;
  const check = (fresh = structuredClone(original), binding = plan, profile = dir, time = 2000) =>
    checkSyncSubsetStart(journal, profile, run, original, fresh, binding, 121000, time);
  assert.equal(check(), true);
  for (const patch of [{account:'other'}, {targetIDs:['rightvid999']}])
    assert.throws(() => check({...original,...patch}), /Stale/);
  for (const patch of [{sourceId:randomUUID()}, {targetId:'other'}, {revision:4}, {missing:missing.slice(1)}])
    assert.throws(() => check({...original,plan:{...original.plan,...patch}}), /Stale/);
  assert.throws(() => check(original, {...plan,missing:[...plan.missing].reverse()}), /Stale/);
  assert.throws(() => check(original, plan, dir+'-other'), /Stale/);
  assert.throws(() => check(original, plan, dir, 121000), /Stale/);
  journal.recordSyncBatch(run, missing[0].id, 'intent', () => plan);
  assert.throws(() => check(), /Stale/);
});

test('recheck excludes only an exact live unstarted subset reservation', t => {
  const dir = mkdtempSync(join(tmpdir(), 'subset-recheck-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const journal = writeCheckpoints(dir, true);
  const missing = Array.from({length:12}, (_, i) => ({position:i+1,id:'rightvid'+(100+i)}));
  const original = {account:'owner',targetIDs:[],plan:{sourceId:randomUUID(),targetId:'PL_ok',revision:3,missing}};
  const consent = bindSyncSubset(original, structuredClone(original), missing.slice(0,10).map(row => row.id), dir, 1000);
  const run = reserveSyncSubset(journal, dir, consent, randomUUID(), randomUUID(), () => structuredClone(original), 2000);
  const binding = journal.readSync(run).plan;
  const grant = () => ({current:() => ({userId:'owner'})});
  const check = (store = journal, profile = dir, id = run, plan = binding, target = 'PL_ok', account = 'owner') =>
    priorNativeAttemptsForRecheck(store, profile, target, account, grant, id, plan);
  assert.deepEqual([...check()], []);
  assert.equal(priorNativeAttempts(journal, dir, 'PL_ok', 'owner', grant).size, 10);
  assert.throws(() => check(journal, dir, randomUUID()), /Stale/);
  assert.throws(() => check(journal, dir+'-other'), /Stale/);
  for (const patch of [{account:'other'}, {targetId:'other'}, {sourceId:randomUUID()}, {revision:4},
    {missing:[...binding.missing].reverse()}]) assert.throws(() => check(journal, dir, run, {...binding,...patch}), /Stale/);
  assert.throws(() => check(journal, dir, run, binding, 'other'), /Stale/);
  assert.throws(() => check(journal, dir, run, binding, 'PL_ok', 'other'), /Stale/);
  assert.throws(() => check(writeCheckpoints(dir, true)), /Stale/);
  journal.recordSyncBatch(run, missing[0].id, 'intent', () => binding);
  assert.throws(() => check(), /Stale/);
  assert.equal(priorNativeAttempts(journal, dir, 'PL_ok', 'owner', grant).size, 10);
  journal.recordSyncBatch(run, missing[0].id, 'uncertain', () => binding);
  assert.throws(() => check(), /Stale/);
  assert.equal(priorNativeAttempts(journal, dir, 'PL_ok', 'owner', grant).size, 10);
});

test('unstarted subset reservation survives restart and blocks replacement without sending', t => {
  const dir = mkdtempSync(join(tmpdir(), 'subset-stranded-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const journal = writeCheckpoints(dir, true);
  const missing = Array.from({length:12}, (_, i) => ({position:i+1,id:'rightvid'+(100+i)}));
  const snapshot = {account:'owner',targetIDs:[],plan:{sourceId:randomUUID(),targetId:'PL_ok',revision:3,missing}};
  const parent = randomUUID(), source = randomUUID();
  const reserve = (store, ids) => reserveSyncSubset(store, dir,
    bindSyncSubset(snapshot, structuredClone(snapshot), ids, dir, 1000), parent, source,
    () => structuredClone(snapshot), 2000);
  const run = reserve(journal, missing.slice(0,10).map(row => row.id));
  const restarted = writeCheckpoints(dir, true);
  const saved = restarted.readSync(run);
  assert.deepEqual(saved.batches, []);
  assert.equal(restarted.syncCanStart(run), false);
  assert.deepEqual(restarted.syncStatus(run, saved.plan).rows.map(row => row.status), Array(10).fill('notSent'));
  assert.throws(() => reserve(restarted, missing.slice(10).map(row => row.id)), /Unverified/);
  assert.throws(() => reserve(restarted, missing.slice(0,10).map(row => row.id)), /Unverified/);
  assert.deepEqual(restarted.readSync(run).batches, []);
});

test('cancel only exact unstarted subset with durable lookup and no replay', t => {
  for (const mode of ['cancel-first','start-first','uncertain']) {
    const dir = mkdtempSync(join(tmpdir(), 'subset-cancel-'));
    t.after(() => rmSync(dir, { recursive:true, force:true }));
    const journal = writeCheckpoints(dir, true);
    const missing = Array.from({length:12}, (_, i) => ({position:i+1,id:'rightvid'+(100+i)}));
    const snapshot = {account:'owner',targetIDs:[],plan:{sourceId:randomUUID(),targetId:'PL_ok',revision:3,missing}};
    const parent = randomUUID(), source = randomUUID();
    const reserve = (store, ids) => reserveSyncSubset(store, dir,
      bindSyncSubset(snapshot, structuredClone(snapshot), ids, dir, 1000), parent, source,
      () => structuredClone(snapshot), 2000);
    const run = reserve(journal, missing.slice(0,10).map(row => row.id));
    const plan = journal.readSync(run).plan;
    const restarted = writeCheckpoints(dir, true);
    assert.deepEqual(restarted.lookupSyncSubset(undefined, plan), {run, cancelled:false, started:false});
    for (const patch of [{account:'other'}, {targetId:'other'}, {sourceId:randomUUID()}, {revision:4},
      {missing:[...plan.missing].reverse()}]) {
      assert.throws(() => restarted.lookupSyncSubset(undefined, {...plan,...patch}), /Stale/);
      assert.throws(() => restarted.cancelSyncSubset(run, {...plan,...patch}), /Stale/);
    }
    if (mode !== 'cancel-first') {
      journal.recordSyncBatch(run, missing[0].id, 'intent', () => plan);
      if (mode === 'uncertain') journal.recordSyncBatch(run, missing[0].id, 'uncertain', () => plan);
      assert.throws(() => restarted.cancelSyncSubset(run, plan), /already started/);
      assert.throws(() => reserve(restarted, missing.slice(10).map(row => row.id)), /Unverified/);
      continue;
    }
    writeFileSync(join(dir, 'sync.json.tmp'), '', {mode:0o600});
    assert.throws(() => restarted.cancelSyncSubset(run, plan));
    unlinkSync(join(dir, 'sync.json.tmp'));
    assert.equal(restarted.lookupSyncSubset(run, plan).cancelled, false);
    restarted.cancelSyncSubset(run, plan);
    restarted.cancelSyncSubset(run, plan);
    assert.deepEqual(writeCheckpoints(dir, true).lookupSyncSubset(undefined, plan), {run, cancelled:true, started:false});
    assert.throws(() => journal.recordSyncBatch(run, missing[0].id, 'intent', () => plan));
    assert.equal(priorNativeAttempts(restarted, dir, 'PL_ok', 'owner', () => {}).size, 0);
    const next = reserve(restarted, missing.slice(0,10).map(row => row.id));
    assert.notEqual(next, run);
    assert.equal(restarted.lookupSyncSubset(run, plan).cancelled, true);
    restarted.cancelSyncSubset(run, plan);
    assert.throws(() => restarted.cancelSyncSubset(run, {...plan,revision:4}), /Stale/);
  }
});
