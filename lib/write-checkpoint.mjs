import { closeSync, fsyncSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';

// state.json contains the immutable selection and scope. Keep the much smaller
// write-ahead snapshot separate so a click doesn't rewrite the entire library.
export const nativeJournalName = /^write-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json(?:\.tmp)?$/;

function nativeContext(draft, binding) {
  binding.check();
  if (!nativeJournalName.test('write-' + draft.id + '.json') ||
      draft.source !== binding.source || draft.sourceId !== binding.sourceId || draft.dest !== binding.dest ||
      draft.id !== binding.draftId || draft.review?.sequence !== binding.revision || draft.target?.id !== binding.targetId ||
      draft.targetId !== binding.targetId || draft.accounts?.[draft.source] !== binding.accounts[draft.source] ||
      draft.accounts?.[draft.dest] !== binding.accounts[draft.dest]) throw new Error('Invalid native journal context');
  return JSON.stringify([draft.id, draft.source, draft.sourceId, draft.accounts[draft.source],
    draft.dest, draft.targetId, draft.accounts[draft.dest], binding.revision, binding.selectedIds]);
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
    const fd = openSync(path({ id }), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077)) return;
      return JSON.parse(readFileSync(fd, 'utf8'));
    } finally { closeSync(fd); }
  }
  function load(draft, binding) {
    const plan = draft.writePlan;
    if (plan?.schema !== 1 || !plan.targetId || plan.targetId !== draft.target?.id ||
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
    renameSync(file + '.tmp', file);
    const dir = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { fsyncSync(dir); } finally { closeSync(dir); }
    return successor;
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
    draft.writePlan = { schema: 1, run, targetId: draft.target.id, account: draft.accounts[draft.dest],
      allowed: [...allowed], resumed: Boolean(previous) };
    const plan = native ? structuredClone({
      id: draft.id, source: draft.source, sourceId: draft.sourceId, dest: draft.dest,
      targetId: draft.targetId, accounts: binding.accounts, revision: binding.revision,
      ...(['csv', 'chrome'].includes(draft.source) && { positions: draft.rows.map(row => row.track.position) }),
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
  return { begin, load, clear, reserveSuccessor, recordBatch, readNative, recentNative, allNative, nativeProfile: native ? directory : undefined };
}
