import { isDeepStrictEqual } from 'node:util';
import { syncQueueLimit } from './write-checkpoint.mjs';
import { appendTracks } from './operations.mjs';
import { readPlaylist, reconcile } from './potok-engine.mjs';
import { AppError } from './tracks.mjs';

function reject(condition, message, status = 400) {
  if (condition) throw new AppError(message, status);
}

function isImport({ source, sourceId, dest }) {
  return (source === 'csv' || source === 'chrome') && dest === 'youtube' &&
    typeof sourceId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(sourceId);
}

function checkWriteScopes(dest, to) {
  // Spotify playlist summaries do not expose visibility. Require both write grants.
  const scopes = (to.current().grantedScope ?? '').split(' ');
  if (dest === 'youtube') reject(!scopes.includes('https://www.googleapis.com/auth/youtube.force-ssl'), 'Missing playlist permission', 403);
  if (dest === 'spotify') {
    reject(!['playlist-modify-private', 'playlist-modify-public'].every(scope => scopes.includes(scope)),
      'Missing playlist permission', 403);
  }
}

// Ephemeral only. Never persist the client or treat a preflight response as authority to write.
export function bindNativeWrite({ draft, from, to, imported }, body, checkRevision) {
  checkRevision();
  const { id, source, sourceId, dest, targetId } = draft;
  // Local sources are pinned by snapshot UUID and object identity, never a synthetic account.
  const local = isImport(draft);
  if (local) {
    reject(from || imported?.importId !== sourceId || imported.partial ||
      imported.tracks !== draft.tracks || imported.total !== draft.rows.length ||
      imported.tracks.length !== draft.rows.length ||
      draft.rows.some((row, i) => row.track !== imported.tracks[i] ||
        (source === 'chrome' && row.track.position !== i + 1)), 'Incomplete or stale import', 403);
  } else reject(!from || imported || !['spotify', 'youtube'].includes(source), 'Unsupported source', 403);
  const csvProof = local && source === 'csv' && imported.origin === 'csv'
    ? Object.freeze({ version: 1, digest: imported.sourceDigest }) : undefined;
  if (csvProof) reject(!/^[a-f0-9]{64}$/.test(csvProof.digest ?? '') ||
    imported.tracks.some((track, i) => track.position !== i + 1), 'Invalid CSV source', 409);
  const accounts = Object.freeze({ ...(local ? {} : { [source]: from.current().userId }), [dest]: to.current().userId });
  const official = to.official;
  const { revision } = body;
  reject(Object.keys(body).length !== 3 || body.confirmed !== true || body.targetId !== draft.targetId,
    'Confirm the selected target');
  checkWriteScopes(draft.dest, to);
  // YouTube force-ssl was required by nativeGrant. Never infer approval from an automatic match.
  const choices = draft.review?.choices ?? {};
  const ids = new Set();
  let skipped = 0;
  draft.rows.forEach((row, index) => {
    reject(!Object.hasOwn(choices, index), 'Review every position', 409);
    const selected = choices[index];
    if (selected === null) { skipped++; return; }
    reject((dest === 'spotify' && !/^[A-Za-z0-9]{22}$/.test(selected)) || row.track.unavailable || !row.options.some(option => option.id === selected && !option.unavailable),
      'Review unavailable position', 409);
    ids.add(selected);
  });
  reject(!ids.size, 'No selected tracks', 409);
  const selectedIds = Object.freeze([...ids]);
  const summary = { revision, selected: draft.rows.length - skipped, unique: ids.size, skipped };
  function check() {
    checkRevision();
    reject((csvProof && (imported.origin !== 'csv' || imported.sourceDigest !== csvProof.digest ||
      imported.importId !== sourceId || imported.partial || imported.total !== draft.rows.length ||
      imported.tracks !== draft.tracks || imported.tracks.length !== draft.rows.length || draft.rows.some((row, i) => row.track !== imported.tracks[i] || row.track.position !== i + 1))) ||
      draft.id !== id || draft.source !== source || draft.sourceId !== sourceId ||
      draft.dest !== dest || draft.targetId !== targetId || draft.review?.sequence !== revision ||
      (!local && from.current().userId !== accounts[source]) || to.current().userId !== accounts[dest] ||
      to.official !== official, 'Native write context changed', 409);
  }
  check();
  // Compatible with appendTracks. The engine must supply its durable beforeWrite hook.
  let submitted = false;
  const client = Object.freeze({
    async add(target, batch, added, unverified, context) {
      check();
      const requested = new Set(batch);
      const ordered = selectedIds.filter(value => requested.has(value));
      reject(submitted || target !== targetId || typeof context?.beforeWrite !== 'function' ||
        !batch.length || ordered.length !== batch.length || batch.some((value, i) => ordered[i] !== value), 'Invalid native submission', 409);
      submitted = true;
      const previous = [];
      await official.add(target, batch, added, unverified, {
        async checkSpotifyBatch(values) {
          check();
          if (previous.length) {
            const current = await readOwnedTarget(from, to, sourceId, targetId, check);
            reject(reconcile(previous, current).length || reconcile(values, current).length !== values.length,
              'Target changed', 409);
          }
          previous.push(...values);
        },
        beforeWrite(...values) {
          check();
          context.beforeWrite(...values);
        },
      });
    },
  });
  return Object.freeze({ draftId: id, source, sourceId, dest, accounts, targetId, revision, selectedIds, summary, check, client,
    ...(csvProof && { csvProof }) });
}

// Internal only. The caller must own the active job throughout both reads and the write.
export async function applyNativePlan(job, body, journal, isCurrent) {
  const { draft, from, to, profile } = job;
  let phase = 'ready';
  const check = () => {
    job.check();
    reject(!profile || profile !== journal.nativeProfile || job.profile !== profile ||
      !isCurrent(job) || draft.status !== phase || draft.stopRequested ||
      !(draft.expiresAt > Date.now()), 'Inactive native draft', 409);
  };
  const binding = bindNativeWrite(job, body, check);
  reject((!isImport(draft) && !binding.accounts[draft.source]) || !binding.accounts[draft.dest], 'Missing account', 403);
  const { targetId, selectedIds } = binding;
  const readTarget = () => readOwnedTarget(from, to, binding.sourceId, targetId, binding.check);
  const existing = await readTarget();
  binding.check();
  draft.accounts = binding.accounts;
  draft.target = { id: targetId };
  const missing = reconcile(selectedIds, existing);
  const checkpoint = journal.begin(draft, new Set(missing), null, binding);
  phase = draft.status = 'applying';
  try {
    // A failed response may still mean the provider accepted the request. Never replay it.
    try {
      await appendTracks(binding.client, targetId, existing, missing, checkpoint.received,
        undefined, undefined, { beforeWrite: (...ids) => checkpoint.sending(ids) });
    } catch (error) {
      if (!checkpoint.attempted.size || error.retryAfter || [401, 403, 429].includes(error.status)) throw error;
    }
    const observed = await readTarget();
    binding.check();
    const absent = reconcile(selectedIds, observed);
    draft.pendingIds = reconcile(checkpoint.attempted, observed);
    draft.added = checkpoint.attempted.size - draft.pendingIds.length;
    draft.status = absent.length ? 'partial' : 'done';
    const result = { status: draft.status, added: draft.added, missing: absent, unverified: draft.pendingIds };
    checkpoint.finish(result);
    return result;
  } catch (error) {
    draft.status = 'partial';
    draft.pendingIds = [...checkpoint.attempted];
    if (error.retryAfter) checkpoint.finish({ status: 'unverified', retryAt: Date.now() + error.retryAfter * 1000 });
    throw error;
  }
}

async function readOwnedTarget(from, to, sourceId, targetId, check) {
  const official = to.official;
  check();
  if (from) {
    const sources = await from.playlists();
    check();
    reject(!sources.some(item => item.id === sourceId), 'Source unavailable', 403);
  }
  const target = (await to.playlists()).find(item => item.id === targetId);
  check();
  reject(!target, 'Target unavailable', 403);
  const tracks = await readPlaylist(official, target);
  reject(tracks.some(track => !track.id), 'Incomplete target', 409);
  check();
  return tracks;
}

// Internal: imported must be the current owner-channel CSV snapshot, never a client-provided digest.
export function matchesNativeCsvSource(journal, profile, id, targetId, grant, imported) {
  reject(typeof targetId !== 'string' || !targetId, 'Missing target', 409);
  const { plan } = loadReport(journal, profile, id, targetId, grant);
  if (!plan.csvProof) return false; // Legacy and non-CSV journals have no proof.
  return imported?.origin === 'csv' && imported.partial === false &&
    imported.sourceDigest === plan.csvProof.digest && Array.isArray(imported.tracks) &&
    imported.total === imported.tracks.length &&
    isDeepStrictEqual(imported.tracks.map(track => track.position), plan.positions);
}

// Keep original outcomes intact. Only the first selected position owns an attempt.
function continuationReport(snapshot, rows) {
  const { successor: child, plan } = snapshot;
  const invalid = condition => reject(condition, 'Invalid continuation journal', 409);
  invalid(!child || typeof child.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(child.id) ||
    child.id === plan.id || child.parentId !== plan.id || child.parentRun !== snapshot.run ||
    child.targetId !== plan.targetId || child.revision !== plan.revision ||
    !Array.isArray(child.ids) || !child.ids.length);
  const selected = new Set(child.ids);
  const positions = rows.filter(row => row.outcome === 'notSent' && selected.has(row.candidateId));
  invalid(!isDeepStrictEqual(positions.map(row => row.candidateId), child.ids));
  const { batches = [] } = child;
  invalid(!Array.isArray(batches));
  const counts = { id: child.id, accepted: 0, uncertain: 0, intent: 0, notSent: positions.length };
  for (const row of positions) row.continuation = 'notSent';
  let offset = 0;
  for (const batch of batches) {
    const size = Math.min(plan.dest === 'spotify' ? 100 : 1, positions.length - offset);
    invalid(!batch || !size || !['accepted', 'intent', 'uncertain'].includes(batch.state) ||
      (batch.state !== 'accepted' && batch !== batches.at(-1)) ||
      (Object.hasOwn(batch, 'retryAt') && (batch.state !== 'uncertain' || !Number.isSafeInteger(batch.retryAt))) ||
      !isDeepStrictEqual(batch.ids, child.ids.slice(offset, offset + size)));
    for (let n = 0; n < size; n++) positions[offset++].continuation = batch.state;
    counts[batch.state] += size;
    counts.notSent -= size;
  }
  return counts;
}

function loadReport(journal, profile, id, targetId, grant) {
  reject(!profile || profile !== journal.nativeProfile, 'Wrong profile', 403);
  const plan = journal.readNative(id)?.plan;
  reject(!plan || plan.id !== id || (targetId !== undefined && plan.targetId !== targetId) ||
    !(isImport(plan) || (plan.source === 'spotify' && plan.dest === 'youtube') ||
      (plan.source === 'youtube' && plan.dest === 'spotify')), 'Wrong plan', 409);
  const from = isImport(plan) ? null : grant(plan.source);
  const to = grant(plan.dest);
  const check = () => {
    reject((from && from.current().userId !== plan.accounts[plan.source]) ||
      to.current().userId !== plan.accounts[plan.dest], 'Wrong account', 403);
  };
  check();
  const snapshot = journal.load({ ...plan, target: { id: plan.targetId }, review: { sequence: plan.revision } },
    { ...plan, draftId: id, check });
  reject(!snapshot, 'Invalid journal', 409);
  // Historical decisions are positional. A later target edit cannot change their outcomes.
  const { status, added, missing } = snapshot.outcome;
  const planned = new Set(plan.writePlan.allowed);
  const attempted = new Set(snapshot.attempted);
  const absent = new Set(missing);
  const seen = new Set();
  const counts = { skipped: 0, already: 0, duplicate: 0, notSent: 0, unverified: 0 };
  const rows = Object.keys(plan.choices).map((key, index) => {
    reject(key !== String(index), 'Invalid decision order', 409);
    const candidateId = plan.choices[key];
    let outcome;
    if (candidateId === null) outcome = 'skipped';
    else if (seen.has(candidateId)) outcome = 'duplicate';
    else {
      reject(candidateId !== plan.selectedIds[seen.size], 'Invalid selection', 409);
      seen.add(candidateId);
      if (!planned.has(candidateId)) outcome = 'already';
      else if (!attempted.has(candidateId)) outcome = 'notSent';
      else if (status === 'unverified' || !Array.isArray(missing) || absent.has(candidateId)) outcome = 'unverified';
      else outcome = 'added';
    }
    if (outcome !== 'added') counts[outcome]++;
    return { position: index + 1, ...(isImport(plan) && { originalPosition: plan.positions[index] }), candidateId, outcome };
  });
  reject(seen.size !== plan.selectedIds.length, 'Incomplete decisions', 409);
  const saved = { status, added, ...counts, rows };
  if (status === 'done') saved.failed = 0;
  reject(!['done', 'partial', 'unverified'].includes(status) ||
    (status === 'unverified' ? added !== undefined :
      !Array.isArray(missing) || added !== rows.filter(row => row.outcome === 'added').length ||
      (status === 'done' && (missing.length || counts.unverified || counts.notSent))), 'Invalid outcome', 409);
  if (Object.hasOwn(snapshot, 'successor')) saved.successor = continuationReport(snapshot, rows);
  return { plan, snapshot, saved, from, to, check };
}

// Read-only sync must respect even a lost reply or a pending successor intent.
export function priorNativeAttempts(journal, profile, targetId, account, grant) {
  return attemptedIDs(journal, profile, targetId, account, grant);
}

// Private recheck capability. Never accept a run or plan directly from an IPC body.
export function priorNativeAttemptsForRecheck(journal, profile, targetId, account, grant, run, binding) {
  const saved = journal.readSync();
  reject(journal.nativeProfile !== profile || !saved || saved.run !== run || saved.batches.length ||
    !journal.syncCanStart(run) || !isDeepStrictEqual(saved.plan, binding) ||
    binding.account !== account || binding.targetId !== targetId, 'Stale sync recheck', 409);
  return attemptedIDs(journal, profile, targetId, account, grant, run);
}

function attemptedIDs(journal, profile, targetId, account, grant, ownRun) {
  const excluded = new Set();
  try {
    const sync = journal.readSync();
    if (sync?.plan.targetId === targetId) {
      reject(sync.plan.account !== account, 'Account changed', 409);
      for (const past of sync.archive ?? []) for (const batch of past.batches) excluded.add(batch.id);
      if (sync.run !== ownRun && !sync.cancelled) for (const row of sync.plan.missing) excluded.add(row.id);
    }
    for (const id of journal.allNative()) {
      const { plan } = journal.readNative(id);
      if (plan.dest !== 'youtube' || plan.targetId !== targetId) continue;
      reject(plan.accounts.youtube !== account, 'Account changed', 409);
      const { snapshot } = loadReport(journal, profile, id, targetId, grant);
      for (const candidate of snapshot.attempted) excluded.add(candidate);
      for (const candidate of snapshot.successor?.ids ?? []) excluded.add(candidate);
    }
  } catch { throw new AppError('Cannot verify prior attempts', 409); }
  return excluded;
}

// Local summaries only. The existing verify action rechecks ownership against the provider.
export function nativeHistory(journal, profile, grant) {
  const entries = [];
  let incomplete = false;
  for (const id of journal.recentNative()) {
    try {
      const { plan, snapshot, saved } = loadReport(journal, profile, id, undefined, grant);
      if (!/^[\w-]{2,100}$/.test(plan.targetId)) throw Error();
      entries.push({ id, at: snapshot.at, source: plan.source, dest: plan.dest, targetId: plan.targetId,
        status: saved.status, added: saved.added, already: saved.already, skipped: saved.skipped,
        unverified: saved.unverified, notSent: saved.notSent, successor: saved.successor });
    } catch (error) {
      if (![401, 403].includes(error.status)) incomplete = true;
    }
  }
  const history = { entries: entries.sort((a, b) => b.at - a.at), incomplete };
  try {
    const saved = journal.readSync();
    if (saved && saved.plan.account === grant('youtube').current().userId) {
      reject(journal.nativeProfile !== profile || saved.plan.missing.length > syncQueueLimit ||
        !/^[\w-]{2,100}$/.test(saved.plan.targetId), 'Invalid sync history', 409);
      const status = journal.syncStatus(saved.run, saved.plan);
      history.sync = { ...status,
        rows:status.rows.map((row, i) => ({ ...row, id:saved.plan.missing[i].id })), run:saved.run,
        parentId:saved.plan.parentId, parentSourceId:saved.plan.parentSourceId,
        sourceId:saved.plan.sourceId, subset:saved.subset === true };
    }
  } catch (error) {
    if (![401, 403].includes(error.status)) history.incomplete = true;
  }
  return history;
}

// Explicit read-only verification after restart. Never construct a writable client here.
export async function verifyNativePlan(journal, profile, id, targetId, grant) {
  reject(!targetId, 'Missing target', 409);
  const { plan, snapshot, saved, from, to, check } = loadReport(journal, profile, id, targetId, grant);
  const packets = snapshot.successor?.batches ?? [];
  const delay = Math.max(snapshot.outcome?.retryAt ?? 0, packets.at(-1)?.retryAt ?? 0) - Date.now();
  if (delay > 0) throw Object.assign(new AppError('Retry later', 429), { retryAfter: Math.ceil(delay / 1000) });
  const tracks = await readOwnedTarget(from, to, plan.sourceId, targetId, check);
  check();
  reject(!isDeepStrictEqual(snapshot, journal.readNative(id)), 'Journal changed during verification', 409);
  const attempted = [...snapshot.attempted, ...packets.flatMap(batch => batch.ids)];
  return { id, targetId, saved, selected: plan.selectedIds.length,
    missing: reconcile(plan.selectedIds, tracks), unverified: reconcile(attempted, tracks) };
}

// Internal reservation only. No writable client, route or automatic dispatch.
export async function reserveNativeSuccessor(journal, profile, id, body, grant, assertCurrent) {
  assertCurrent();
  reject(body?.confirmed !== true || !body.targetId || !Array.isArray(body.ids), 'Confirmation required');
  const { plan, snapshot, saved, check, to } = loadReport(journal, profile, id, body.targetId, grant);
  reject(Object.hasOwn(snapshot, 'successor') || saved.status === 'done' ||
    plan.revision !== body.revision, 'Stale continuation', 409);
  checkWriteScopes(plan.dest, to);
  const report = await verifyNativePlan(journal, profile, id, body.targetId, grant);
  assertCurrent();
  check();
  checkWriteScopes(plan.dest, to);
  const absent = new Set(report.missing);
  const ids = saved.rows.filter(row => row.outcome === 'notSent' && absent.has(row.candidateId))
    .map(row => row.candidateId);
  reject(!ids.length || ids.length !== body.ids.length || ids.some((value, i) => value !== body.ids[i]),
    'Review missing tracks again', 409);
  const successor = journal.reserveSuccessor(snapshot, ids);
  reject(!successor, 'Continuation already claimed or journal changed', 409);
  return successor;
}

// Only a fresh reservation in this locked call may dispatch. An interrupted intent is never replayed.
export async function applyNativeSuccessor(journal, profile, id, body, grant, assertCurrent) {
  const child = await reserveNativeSuccessor(journal, profile, id, body, grant, assertCurrent);
  const { snapshot, plan, from, to, check } = loadReport(journal, profile, id, child.targetId, grant);
  reject(!isDeepStrictEqual(snapshot.successor, child) ||
    snapshot.run !== child.parentRun || plan.revision !== child.revision, 'Stale reservation', 409);
  const official = to.official;
  const guard = () => {
    assertCurrent();
    check();
    checkWriteScopes(plan.dest, to);
    reject(to.official !== official, 'Client changed', 409);
  };
  const size = plan.dest === 'spotify' ? 100 : 1;
  for (let offset = 0; offset < child.ids.length; offset += size) {
    const batch = child.ids.slice(offset, offset + size);
    const existing = await readOwnedTarget(from, to, plan.sourceId, child.targetId, guard);
    guard();
    reject(reconcile(batch, existing).length !== batch.length ||
      reconcile(child.ids.slice(0, offset), existing).length, 'Target changed', 409);
    const record = (state, retryAt) => {
      const next = journal.recordBatch(snapshot, batch, state, retryAt);
      reject(!next, 'Stale attempt journal', 409);
      snapshot.successor = next;
    };
    let started = false, received = 0;
    try {
      await appendTracks(official, child.targetId, existing, batch, value => {
        reject(!started || value !== batch[received++], 'Invalid acknowledgement', 409);
      }, undefined, undefined, { beforeWrite(...ids) {
        guard();
        reject(started || ids.length !== batch.length || ids.some((v, i) => v !== batch[i]),
          'Unexpected packet', 409);
        record('intent');
        started = true;
      } });
      reject(!started || received !== batch.length, 'Missing acknowledgement', 409);
    } catch (error) {
      if (started) record('uncertain', error.retryAfter && Date.now() + error.retryAfter * 1000);
      throw error;
    }
    record('accepted');
  }
  return snapshot.successor;
}

// Both snapshots come from compareImports. Only the explicit ID selection comes from the caller.
export function previewSyncSubset(previous, current, ids) {
  reject(!current?.account || !Array.isArray(current.plan?.missing) ||
    !isDeepStrictEqual(previous, current), 'Refresh plan', 409);
  reject(!Array.isArray(ids) || !ids.length || ids.length > syncQueueLimit ||
    new Set(ids).size !== ids.length, 'Invalid sync selection');
  const missing = current.plan.missing.filter(row => ids.includes(row.id));
  reject(missing.length !== ids.length || new Set(missing.map(row => row.id)).size !== ids.length ||
    missing.some(({ position, id }, i) => !Number.isSafeInteger(position) ||
      position <= (missing[i-1]?.position ?? 0) || typeof id !== 'string' || !/^[\w-]{11}$/.test(id)),
    'Invalid sync selection');
  return { readOnly:true, missing:missing.map(({ position, id }) => ({ position, id })) };
}

// Internal capability. The caller must supply freshly revalidated trusted snapshots and profile.
export function bindSyncSubset(previous, current, ids, profile, now = Date.now()) {
  reject(typeof profile !== 'string' || !profile || !Number.isFinite(now), 'Invalid sync context', 409);
  const selection = previewSyncSubset(previous, current, ids);
  const snapshot = structuredClone(current);
  const bound = structuredClone(selection.missing);
  const expires = now + 120000;
  let consumed = false;
  return Object.freeze({ expires, missing: Object.freeze(bound.map(row => Object.freeze(row))),
    consume(fresh, freshProfile, at = Date.now()) {
      reject(consumed, 'Confirmation already used', 409);
      consumed = true;
      reject(freshProfile !== profile || !Number.isFinite(at) || at >= expires || at < now,
        'Refresh plan', 409);
      const checked = previewSyncSubset(snapshot, fresh, bound.map(row => row.id));
      reject(!isDeepStrictEqual(checked.missing, bound), 'Refresh plan', 409);
      return structuredClone(bound);
    }
  });
}

// Internal only. The caller owns the session lock and provides a fresh trusted snapshot.
export function reserveSyncSubset(journal, profile, capability, parentId, parentSourceId, current, now = Date.now()) {
  reject(journal.nativeProfile !== profile, 'Stale sync profile', 409);
  const snapshot = current();
  const missing = capability.consume(snapshot, profile, now);
  const bind = value => ({ parentId, parentSourceId, sourceId:value.plan.sourceId,
    targetId:value.plan.targetId, account:value.account, revision:value.plan.revision, missing });
  const plan = bind(snapshot);
  const live = () => {
    reject(!isDeepStrictEqual(snapshot, current()), 'Refresh plan', 409);
    return bind(snapshot);
  };
  return journal.reserveSync(plan, live, snapshot.targetIDs, { subsetContinuation:true });
}

// Internal guard only. The caller must independently rebuild the full snapshot, including
// this unstarted reservation, while retaining exclusions for all other attempts.
export function checkSyncSubsetStart(journal, profile, run, original, fresh, binding, expires, now = Date.now()) {
  reject(journal.nativeProfile !== profile || !Number.isFinite(now) || !Number.isFinite(expires) ||
    now >= expires, 'Stale sync start', 409);
  const saved = journal.readSync(run);
  reject(!saved || saved.run !== run || saved.batches.length ||
    !isDeepStrictEqual(saved.plan, binding) || !isDeepStrictEqual(original, fresh) ||
    fresh.account !== binding.account || fresh.plan.sourceId !== binding.sourceId ||
    fresh.plan.targetId !== binding.targetId || fresh.plan.revision !== binding.revision,
    'Stale sync start', 409);
  const selected = previewSyncSubset(original, fresh, binding.missing.map(row => row.id));
  reject(!isDeepStrictEqual(selected.missing, binding.missing), 'Stale sync start', 409);
  return true;
}

// Internal only. Caller holds the session lock and supplies the live CSV/review binding.
// Single-item entry point retains its original limit.
export async function appendSyncOne(journal, profile, run, current, grant) {
  return appendSyncQueue(journal, profile, run, current, grant, 1);
}

export async function appendSyncQueue(journal, profile, run, current, grant, limit = syncQueueLimit, expected) {
  const saved = journal.readSync();
  reject(!saved || saved.run !== run || saved.batches.length || saved.plan.missing.length > syncQueueLimit ||
    saved.plan.missing.length > limit ||
    journal.nativeProfile !== profile, 'Stale sync reservation', 409);
  for (const { id } of saved.plan.missing) {
    expected = await appendReservedID(journal, profile, run, current, grant, saved, id, expected);
  }
}

async function appendReservedID(journal, profile, run, current, grant, saved, id, expected) {
  const { targetId, account } = saved.plan;
  const to = grant('youtube'), client = to.official;
  const guard = () => {
    reject(!journal.syncCanStart(run), 'Inactive sync', 409);
    reject(!isDeepStrictEqual(current(), saved.plan) || to.current().userId !== account ||
      to.official !== client, 'Sync context changed', 409);
    checkWriteScopes('youtube', to);
  };
  guard();
  const target = (await to.playlists()).find(item => item.id === targetId);
  guard();
  reject(!target || !Number.isSafeInteger(target.count), 'Target unavailable', 409);
  const tracks = await readPlaylist(client, target, undefined, undefined, true);
  guard();
  const actual = tracks.map(t => t.id);
  reject((expected && !isDeepStrictEqual(actual, expected)) ||
    tracks.length !== target.count || tracks.some(t => !t.id || t.unavailable || t.id === id),
    'Refresh sync plan', 409);
  let started = false, received = false;
  try {
    await appendTracks(client, targetId, tracks, [id], value => {
      reject(!started || received || value !== id, 'Invalid sync acknowledgement', 409);
      received = true;
    }, undefined, undefined, { beforeWrite(...ids) {
      guard();
      reject(started || !isDeepStrictEqual(ids, [id]) ||
        attemptedIDs(journal, profile, targetId, account, grant, run).has(id), 'Refresh sync plan', 409);
      journal.recordSyncBatch(run, id, 'intent', current);
      started = true;
    } });
    reject(!received, 'Missing sync acknowledgement', 409);
  } catch (error) {
    if (started) journal.recordSyncBatch(run, id, 'uncertain', current);
    throw error;
  }
  journal.recordSyncBatch(run, id, 'accepted', current);
  return [...actual, id];
}
