import { exactMetadata, AppError, encodeCsv, matchReason, normalize, parseCsv, recordingTitleKey } from './tracks.mjs';
import { readWithRetry } from './operations.mjs';

const validCount = n => Number.isSafeInteger(n) && n >= 0;
export async function readPlaylist(client, playlist, progress = () => {}, wait, verifyOnly = false) {
  let best;
  let firstCount;
  try {
    return await readWithRetry(async () => {
      let expected = validCount(playlist.count) ? playlist.count : firstCount;
      let conflict = false;
      let via;
      const update = (done, total, method) => {
        if (validCount(total)) {
          if (expected !== undefined && expected !== total) conflict = true;
          expected = Math.max(expected ?? 0, total);
        }
        via = method || via;
        progress(done, expected, via, true);
      };
      progress(0, expected);
      const tracks = await client.tracks(playlist.id, { onProgress: update, verifyOnly });
      if (!Array.isArray(tracks)) throw new AppError('Не удалось прочитать плейлист.', 502);
      if (firstCount !== undefined && expected !== undefined && firstCount !== expected) conflict = true;
      firstCount ??= expected;
      // Repeated IDs are valid. Compare positions before replacing a partial read.
      if (best && tracks.some((track, i) => {
        const previous = best.tracks[i];
        if (!previous) return false;
        if (previous.id && track.id) return previous.id !== track.id;
        return previous.title !== track.title || previous.artist !== track.artist;
      })) {
        throw new AppError('Состав плейлиста изменился во время чтения. Повторите чтение.', 409);
      }
      if (conflict || (expected !== undefined && expected !== tracks.length)) {
        if (!conflict && tracks.length && tracks.length < expected && tracks.length > (best?.tracks.length || 0))
          best = { tracks, expected };
        if (conflict || tracks.length > expected) throw new AppError('Размер плейлиста изменился. Обновите список.', 409);
        progress(tracks.length, expected, via, true);
        throw new AppError('Получено ' + tracks.length + ' из ' + expected + ' треков. Повторите чтение.', 502);
      }
      progress(tracks.length, expected, via, true);
      return tracks;
    }, wait, () => progress(0, undefined, undefined, false, true));
  } catch (error) {
    if (best && [502,503,504].includes(error.status)) error.partial = best;
    throw error;
  }
}

export function snapshotRows(csv, original) {
  if (!original.length) return [];
  const rows = parseCsv(csv);
  if (rows.length !== original.length) throw new AppError('Число строк в CSV не совпадает с плейлистом.');
  return rows.map((row, i) => ({
    ...original[i], ...row, ids: { ...original[i].ids, ...row.ids }, position: i + 1, id: original[i].id, unavailable: original[i].unavailable,
    alternative: original[i].alternative,
  }));
}

// Only a fresh destination read can confirm a write. Never retry a write here.
export function reconcile(ids, tracks) {
  const present = new Set(tracks.map(track => track.id).filter(Boolean));
  return [...new Set(ids)].filter(id => !present.has(id));
}

export function transferReport(rows, choices, existing, added, missing, total) {
  const seen = new Set();
  return Array.from({length: total}, (_,i) => {
    const row = rows[i];
    if (!row) return 'pending';
    const id = choices[i] === undefined ? row.match?.id : choices[i];
    if (!id) return choices[i] === null ? 'skipped' : row.status;
    if (seen.has(id)) return 'duplicate';
    seen.add(id);
    if (missing.has(id)) return 'unverified';
    if (added.has(id)) return 'added';
    return existing.has(id) ? 'existing' : 'unverified';
  });
}

export function diagnosticSummary(version, demo, online, extension, checks) {
  const probe = [{title:'A, B',artist:'Test'}];
  return { version, demo: Boolean(demo), chromeOnline: Boolean(online),
    extension: /^\d+\.\d+\.\d+$/.test(extension) ? extension : null,
    csv: parseCsv(encodeCsv(probe,'spotify'))[0]?.title === probe[0].title,
    ...Object.fromEntries(['spotify','youtube'].map(key => [key,
      ['ok','offline','failed','busy'].includes(checks[key]) ? checks[key] : 'offline'])) };
}

// Reserve direct IDs first. Each alternate ID can confirm only one selection.
export function reconcileSelections(selections, tracks) {
  const missing = new Set(reconcile([...selections.keys()], tracks));
  const alternatives = new Map();
  const reserved = new Set();
  const free = tracks.filter(t => t.id && !t.unavailable && !selections.has(t.id));
  for (const id of missing) {
    const pick = selections.get(id);
    const original = pick.original;
    const sameTitle = original && recordingTitleKey(original.title) === recordingTitleKey(pick.alternative?.title || pick.title);
    let track = free.find(t => !reserved.has(t.id) &&
      (exactMetadata(pick, t) || sameTitle && exactMetadata(original, t)));
    if (!track && pick.duration) {
      // Some services return a different ID and move the guest credits between fields.
      const candidates = new Map(free.filter(t => !reserved.has(t.id) && t.duration &&
        Math.abs(pick.duration - t.duration) <= 2000 &&
        (!pick.album || !t.album || normalize(pick.album) === normalize(t.album)) &&
        matchReason(pick, t) === 'credits').map(t => [t.id, t]));
      if (candidates.size === 1) track = candidates.values().next().value;
    }
    if (!track) continue;
    reserved.add(track.id);
    alternatives.set(id, track.id);
    missing.delete(id);
  }
  return { missing:[...missing], alternatives:Object.fromEntries(alternatives) };
}

// A destination counter can lag behind a successful write. Only positive
// evidence is useful here. Never use this read to decide what to insert.
export async function verifyDestination(client, playlist, ids, progress, wait) {
  const check = async () => {
    const tracks = await readPlaylist(client, { id: playlist.id }, progress, wait, true);
    const result = ids instanceof Map ? reconcileSelections(ids, tracks) : {missing:reconcile(ids,tracks)};
    return { ...result, reported: playlist.count ?? null, observed: tracks.length };
  };
  const first = await check();
  if (!first.missing.length) return first;
  // Give the service one chance to publish the write, without sending it again.
  await (wait || (ms => new Promise(resolve => setTimeout(resolve, ms))))(1200);
  return { ...await check(), firstObserved: first.observed, firstMissing: first.missing.length };
}
