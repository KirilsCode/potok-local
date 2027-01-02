import { closeSync, fsyncSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';

// state.json contains the immutable selection and scope. Keep the much smaller
// write-ahead snapshot separate so a click doesn't rewrite the entire library.
export const syncQueueLimit = 10;
export const nativeJournalName = /^write-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json(?:\.tmp)?$/;

function nativeContext(draft, binding) {
  binding.check();
  if (!nativeJournalName.test('write-' + draft.id + '.json') ||
      draft.source !== binding.source || draft.sourceId !== binding.sourceId || draft.dest !== binding.dest ||
      draft.id !== binding.draftId || draft.review?.sequence !== binding.revision || draft.target?.id !== binding.targetId ||
      draft.targetId !== binding.targetId || draft.accounts?.[draft.source] !== binding.accounts[draft.source] ||
      draft.accounts?.[draft.dest] !== binding.accounts[draft.dest]) throw new Error('Invalid native journal context');
  const fields = [draft.id, draft.source, draft.sourceId, draft.accounts[draft.source],
    draft.dest, draft.targetId, draft.accounts[draft.dest], binding.revision, binding.selectedIds];
  if (binding.csvProof !== undefined) {
    const proof = binding.csvProof;
    const positions = draft.rows ? draft.rows.map(row => row.track.position) : draft.positions;
    if (draft.source !== 'csv' || !proof || Object.keys(proof).sort().join(',') !== 'digest,version' ||
        proof.version !== 1 || !/^[a-f0-9]{64}$/.test(proof.digest ?? '') ||
        !Array.isArray(positions) || !positions.length || positions.some((position, i) => position !== i + 1) ||
        (draft.csvProof !== undefined && !isDeepStrictEqual(draft.csvProof, proof)))
      throw new Error('Invalid CSV journal proof');
    fields.push(['csv-source-v1', proof.digest, positions]);
  }
  return JSON.stringify(fields);
}

export function writeCheckpoints(directory, native = false) {
  const profile = native && lstatSync(directory);
  function checkProfile() {
    if (!native) return;
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) ||
        info.dev !== profile.dev || info.ino !== profile.ino) throw new Error('Invalid native profile');
  }
  const path = draft => join(directory, 'write-' + encodeURIComponent(draft.id) + '.json');
  function clear(draft) {
    if (native) return; // Retain the submit barrier until explicit recovery is supported.
    for (const file of [path(draft), path(draft) + '.tmp']) {
      try { unlinkSync(file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  // Planning cannot use the truncated history list or silently skip a damaged file.
  function allNative() {
    if (!native) throw new Error('Native profile required');
    checkProfile();
    return readdirSync(directory).filter(name => nativeJournalName.test(name)).map(name => {
      const info = lstatSync(join(directory, name));
      if (!name.endsWith('.json') || !info.isFile() || info.size > 4 * 1024 * 1024)
        throw new Error('Incomplete journal');
      return name.slice(6, -5);
    });
  }
  function recentNative() {
    if (!native) return [];
    checkProfile();
    return readdirSync(directory).filter(name => name.endsWith('.json') && nativeJournalName.test(name))
      .map(name => ({ id: name.slice(6, -5), info: lstatSync(join(directory, name)) }))
      .filter(({ info }) => info.isFile() && info.size <= 4 * 1024 * 1024)
      .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs).slice(0, 30).map(item => item.id);
  }
  function readNative(id) {
    if (!native || typeof id !== 'string' || !nativeJournalName.test('write-' + id + '.json')) return;
    checkProfile();
    return readOwned(path({ id }));
  }
  function readOwned(file) {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077)) return;
      return JSON.parse(readFileSync(fd, 'utf8'));
    } finally { closeSync(fd); }
  }
  // One profile-wide slot under session.lock. Recovery is evidence only, never a send permit.
  const syncFile = join(directory, 'sync.json');
  function validateSync(record) {
    const { plan, batches } = record;
    const { parentId, parentSourceId, sourceId, targetId, account, revision, missing } = plan;
    if (record.schema !== 1 || record.context !== JSON.stringify(plan) ||
        ![record.run, parentId, parentSourceId, sourceId].every(id => typeof id === 'string' && nativeJournalName.test('write-' + id + '.json')) ||
        parentSourceId === sourceId || typeof targetId !== 'string' || !targetId || typeof account !== 'string' || !account ||
        !Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(batches) ||
        !Array.isArray(missing) || !missing.length || new Set(missing.map(row => row.id)).size !== missing.length ||
        missing.some(({ position, id }, i) => !Number.isSafeInteger(position) || position <= (missing[i-1]?.position ?? 0) ||
          typeof id !== 'string' || !/^[\w-]{11}$/.test(id))) throw Error('Invalid sync plan');
    if ((record.subset !== undefined && record.subset !== true) ||
        (record.cancelled !== undefined && (record.cancelled !== true || record.subset !== true || batches.length)))
      throw Error('Invalid sync cancellation');
    // YouTube inserts one ID per request. Only accepted batches may have a successor.
    batches.forEach(({ id, state }, i) => {
      if (i >= missing.length || missing[i].id !== id || !['intent','accepted','uncertain'].includes(state) ||
          (i < batches.length - 1 && state !== 'accepted')) throw Error('Invalid sync batch');
    });
    return record;
  }
  function completed(record) {
    return record.cancelled === true || (record.batches.length === record.plan.missing.length &&
      record.batches.every(batch => batch.state === 'accepted'));
  }
  function readSync(run) {
    if (!native) throw Error('Native profile required');
    checkProfile();
    const names = readdirSync(directory);
    if (names.includes('sync.json.tmp')) throw Error('Interrupted sync reservation');
    if (!names.includes('sync.json')) return;
    const saved = validateSync(readOwned(syncFile));
    const archive = saved.archive === undefined ? [] : saved.archive;
    if (!Array.isArray(archive)) throw Error('Invalid sync archive');
    const runs = new Set([saved.run]);
    for (const past of archive) {
      if (!completed(validateSync(past)) || Object.hasOwn(past, 'archive') || runs.has(past.run) ||
          past.plan.account !== saved.plan.account || past.plan.targetId !== saved.plan.targetId)
        throw Error('Invalid sync archive');
      runs.add(past.run);
    }
    return run === undefined || run === saved.run ? saved : archive.find(entry => entry.run === run);
  }
  function syncStatus(run, expectedPlan) {
    const saved = readSync(run);
    if (!saved || saved.run !== run || !isDeepStrictEqual(saved.plan, expectedPlan))
      throw Error('Stale sync status');
    const { targetId, revision, missing } = saved.plan;
    const rows = missing.map(({ position }, i) => {
      const state = saved.batches[i]?.state;
      return { position, status:state === 'intent' ? 'uncertain' : state ?? 'notSent' };
    });
    return { targetId, revision, rows };
  }
  let liveSync; // Never restored from disk. A failed transition consumes the local capability.
  function reserveSync(plan, current, targetIDs, { subsetContinuation = false } = {}) {
    const previous = readSync();
    if (!isDeepStrictEqual(plan, current())) throw Error('Stale or reserved sync');
    const record = validateSync({ schema:1, run:randomUUID(), plan, context:JSON.stringify(plan), batches:[],
      ...(subsetContinuation ? { subset:true } : {}) });
    // Roll over only on fresh consent after the owner channel has re-read the complete target.
    if (previous) {
      const { archive = [], ...last } = previous;
      const visible = new Set(targetIDs);
      const sameContext = ['parentId','parentSourceId','sourceId','revision'].every(key => last.plan[key] === plan[key]);
      if (!completed(last) || last.plan.account !== plan.account || last.plan.targetId !== plan.targetId ||
          (subsetContinuation ? !sameContext : last.plan.sourceId === plan.sourceId) ||
          last.batches.some(batch => !visible.has(batch.id)))
        throw Error('Unverified previous sync');
      record.archive = [...archive, last];
      const attempted = new Set(record.archive.flatMap(item => item.batches.map(batch => batch.id)));
      if (plan.missing.some(row => visible.has(row.id) || attempted.has(row.id))) throw Error('Repeated sync ID');
    }
    const file = syncFile;
    const fd = openSync(file + '.tmp', 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(record));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    const existing = readdirSync(directory).includes('sync.json') ? readOwned(file) : undefined;
    if (!isDeepStrictEqual(existing, previous)) throw Error('Changed sync reservation');
    commitFile(file);
    if (!isDeepStrictEqual(record, readSync())) throw Error('Sync reservation failed');
    liveSync = structuredClone(record);
    return record.run;
  }
  // Internal operations require a trusted owner/session lock and the exact saved plan.
  function lookupSyncSubset(run, plan) {
    const saved = readSync(run);
    if (!saved || saved.subset !== true || !isDeepStrictEqual(saved.plan, plan))
      throw Error('Stale sync reservation');
    return { run:saved.run, cancelled:saved.cancelled === true, started:saved.batches.length > 0 };
  }
  function cancelSyncSubset(run, plan) {
    const saved = readSync();
    if (!saved || saved.run !== run || saved.subset !== true || !isDeepStrictEqual(saved.plan, plan)) {
      const past = readSync(run);
      if (past?.cancelled && past.subset === true && isDeepStrictEqual(past.plan, plan)) return;
      throw Error('Stale sync reservation');
    }
    if (saved.cancelled) return;
    if (saved.batches.length) throw Error('Sync already started');
    const next = { ...saved, cancelled:true };
    validateSync(next);
    const fd = openSync(syncFile + '.tmp', 'wx', 0o600);
    try {
      if (!isDeepStrictEqual(saved, readOwned(syncFile))) throw Error('Changed sync journal');
      writeFileSync(fd, JSON.stringify(next));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    commitFile(syncFile);
    liveSync = undefined;
    if (!isDeepStrictEqual(next, readSync())) throw Error('Sync cancellation failed');
  }
  // Stop gates only the next intent. The current request still owns its acknowledgement.
  let stoppedRun;
  function syncCanStart(run) {
    return Boolean(liveSync && liveSync.run === run && stoppedRun !== run &&
      liveSync.batches.at(-1)?.state !== 'intent');
  }
  function stopSync(run, expectedPlan) {
    if (!liveSync || liveSync.run !== run || stoppedRun === run ||
        !isDeepStrictEqual(liveSync.plan, expectedPlan) || !isDeepStrictEqual(liveSync, readSync()))
      throw Error('Stale sync stop');
    stoppedRun = run;
  }
  function recordSyncBatch(run, id, state, current) {
    if (state === 'intent' && !syncCanStart(run)) throw Error('Inactive sync');
    const before = liveSync;
    liveSync = undefined;
    if (!before || before.run !== run || !isDeepStrictEqual(before.plan, current()) ||
        !isDeepStrictEqual(before, readSync())) throw Error('Stale sync attempt');
    const next = structuredClone(before);
    const last = next.batches.at(-1);
    if (state === 'intent') {
      if (last && last.state !== 'accepted') throw Error('Unresolved sync attempt');
      next.batches.push({ id, state });
    } else {
      if (last?.state !== 'intent' || last.id !== id || !['accepted','uncertain'].includes(state))
        throw Error('Unexpected sync acknowledgement');
      last.state = state;
    }
    validateSync(next);
    const fd = openSync(syncFile + '.tmp', 'wx', 0o600);
    try {
      if (!isDeepStrictEqual(before, readOwned(syncFile))) throw Error('Changed sync journal');
      writeFileSync(fd, JSON.stringify(next));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    commitFile(syncFile);
    if (!isDeepStrictEqual(next, readSync())) throw Error('Sync transition failed');
    if (state === 'intent' || (state === 'accepted' && next.batches.length < next.plan.missing.length))
      liveSync = next;
  }
  function load(draft, binding) {
    const plan = draft.writePlan;
    if (!plan || (native ? ![1, 2].includes(plan.schema) || (plan.schema === 2) !== (binding?.csvProof !== undefined)
                         : plan.schema !== 1) || !plan.targetId || plan.targetId !== draft.target?.id ||
        draft.targetId !== plan.targetId || plan.account !== draft.accounts?.[draft.dest]) return;
    let snapshot;
    try {
      if (native) {
        const context = nativeContext(draft, binding);
        snapshot = readNative(draft.id);
        if (snapshot?.context !== context) return;
      } else snapshot = JSON.parse(readFileSync(path(draft),'utf8'));
    } catch { return; } // A missing/unreadable journal must never mean "nothing was sent".
    if (!snapshot || typeof plan.run !== 'string' || !Number.isSafeInteger(snapshot.at) ||
        snapshot.run !== plan.run || !Array.isArray(snapshot.attempted) ||
        !Array.isArray(snapshot.responded) || !Array.isArray(plan.allowed)) return;
    const allowed = new Set(plan.allowed);
    if (native && [...allowed].some(id => !binding.selectedIds.includes(id))) return;
    const sent = new Set(snapshot.attempted);
    if (snapshot.attempted.some(id => !allowed.has(id)) || snapshot.responded.some(id => !sent.has(id))) return;
    return snapshot;
  }
  // Caller holds the native session lock. A stale .tmp blocks recovery, never implies permission.
  function reserveSuccessor(snapshot, ids) {
    if (!native || !snapshot?.plan || Object.hasOwn(snapshot, 'successor')) return;
    const { id, targetId, revision, writePlan } = snapshot.plan;
    const attempted = new Set(snapshot.attempted);
    const requested = new Set(ids);
    const ordered = writePlan.allowed.filter(key => requested.has(key) && !attempted.has(key));
    if (!requested.size || requested.size !== ids.length || !isDeepStrictEqual(ids, ordered)) return;
    const successor = { id: randomUUID(), parentId: id, parentRun: snapshot.run, targetId, revision, ids };
    return saveSuccessor(snapshot, successor);
  }
  function saveSuccessor(snapshot, successor) {
    checkProfile();
    const id = snapshot.plan.id;
    if (!nativeJournalName.test('write-' + id + '.json')) return;
    const file = path({ id });
    let fd;
    try { fd = openSync(file + '.tmp', 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') return; throw error; }
    try {
      if (!isDeepStrictEqual(readNative(id), snapshot)) {
        unlinkSync(file + '.tmp');
        return;
      }
      writeFileSync(fd, JSON.stringify({ ...snapshot, successor }));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    commitFile(file);
    return successor;
  }
  function commitFile(file) {
    renameSync(file + '.tmp', file);
    const dir = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { fsyncSync(dir); } finally { closeSync(dir); }
  }
  function recordBatch(snapshot, batch, state, retryAt) {
    const child = snapshot.successor;
    if (!native || !child || child.parentId !== snapshot.plan.id || child.parentRun !== snapshot.run) return;
    const batches = [...(child.batches ?? [])];
    const last = batches.at(-1);
    if (state === 'intent') {
      const offset = batches.reduce((n, entry) => n + entry.ids.length, 0);
      if (!batch.length || batches.some(entry => entry.state !== 'accepted') ||
          !isDeepStrictEqual(batch, child.ids.slice(offset, offset + batch.length))) return;
      batches.push({ ids: [...batch], state });
    } else {
      if (!['accepted', 'uncertain'].includes(state) || last?.state !== 'intent' ||
          !isDeepStrictEqual(batch, last.ids)) return;
      batches[batches.length - 1] = { ...last, state, ...(retryAt && { retryAt }) };
    }
    return saveSuccessor(snapshot, { ...child, batches });
  }
  function begin(draft, allowed, previous, binding) {
    const context = native ? nativeContext(draft, binding) : undefined;
    const file = path(draft);
    checkProfile();
    if (native) {
      if (previous || [...allowed].some(id => !binding.selectedIds.includes(id)))
        throw new Error('Invalid native write plan');
      // Exclusive creation also blocks independent bindings and restarts. Fail closed on interruption.
      writeFileSync(file, '', { flag: 'wx', mode: 0o600, flush: true });
    }
    const run = randomUUID();
    const attempted = new Set(previous?.attempted);
    const responded = new Set(previous?.responded);
    draft.writePlan = { schema: native && binding.csvProof ? 2 : 1, run, targetId: draft.target.id, account: draft.accounts[draft.dest],
      allowed: [...allowed], resumed: Boolean(previous) };
    const plan = native ? structuredClone({
      id: draft.id, source: draft.source, sourceId: draft.sourceId, dest: draft.dest,
      targetId: draft.targetId, accounts: binding.accounts, revision: binding.revision,
      ...(['csv', 'chrome'].includes(draft.source) && { positions: draft.rows.map(row => row.track.position) }),
      ...(binding.csvProof && { csvProof: binding.csvProof }),
      choices: draft.review.choices, selectedIds: binding.selectedIds, writePlan: draft.writePlan,
    }) : undefined;
    let outcome = native ? { status: 'unverified' } : undefined;
    function persist() {
      checkProfile();
      const at = Date.now();
      writeFileSync(file + '.tmp', JSON.stringify({ run, at, context, plan, outcome, attempted: [...attempted], responded: [...responded] }),
        { mode: 0o600, flush: true, flag: native ? 'wx' : 'w' });
      renameSync(file + '.tmp', file);
      draft.writeProgress = { at, attempted: attempted.size, responded: responded.size, total: allowed.size };
    }
    persist();
    return {
      attempted,
      finish(result) {
        if (!native) throw new Error('Expected native journal');
        outcome = result;
        persist();
      },
      sending(ids) {
        if (native && nativeContext(draft, binding) !== context) throw new Error('Native write changed');
        if (ids.some(id => !allowed.has(id) || attempted.has(id))) throw new Error('Invalid write sequence');
        for (const id of ids) attempted.add(id);
        persist();
      },
      unsent(id) { attempted.delete(id); persist(); },
      received(id) {
        if (!attempted.has(id)) return;
        responded.add(id);
        persist();
      }
    };
  }
  return { reserveSync, readSync, syncStatus, syncCanStart, stopSync, recordSyncBatch, lookupSyncSubset, cancelSyncSubset, begin, load, clear, reserveSuccessor, recordBatch, readNative, recentNative, allNative, nativeProfile: native ? directory : undefined };
}
