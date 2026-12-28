import { AppError } from './tracks.mjs';

export function spotifyFailure(method, message, code) {
  const local = method === 'search' && (code === 'search-page' ||
    /^(Spotify не (открыл поиск|показал результаты поиска)|В результатах поиска Spotify не удалось прочитать|Веб-плеер Spotify не открыл страницу)/.test(message));
  const error = new AppError(message.slice(0,400), local ? 502 : 409);
  if (method === 'add' && code === 'before-write') error.notDelivered = true;
  if (local) error.code = 'search-page';
  return error;
}

export function checkStop(draft) {
  if (draft.stopRequested) throw new AppError('Проверка остановлена. Прогресс сохранён.',409);
}

// Only retry reads. Authentication, quotas and disconnects pause immediately.
export async function resolvePosition(read, checkpoint, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  for (let attempt = 1; ; attempt++) {
    checkpoint(attempt);
    try { return await read(); }
    catch (error) {
      if (!(error instanceof AppError) || ![502,504].includes(error.status)) throw error;
      if (attempt === 3) return { status:'searchFailed', options:[], match:null, error:error.message, attempts:attempt };
      await wait(600 * attempt);
    }
  }
}

export function searchQueue(draft, retry, choices = {}) {
  const positions = [];
  if (retry) draft.rows.forEach((row,i) => {
    if (row.status === 'searchFailed' && !Object.hasOwn(choices,i) && !Object.hasOwn(draft.choices || {},i)) positions.push(i);
  });
  for (let i=draft.rows.length; i<draft.tracks.length; i++) positions.push(i);
  return positions;
}

// Scope timing to this queue. A resumed job gets a fresh clock and denominator.
export function timedSearch(provider, stats, now = Date.now) {
  const client = {};
  for (const method of ['search', 'searchBatch', 'searchGroup', 'lookup']) {
    if (!provider[method]) continue;
    client[method] = async (...args) => {
      const result = await provider[method](...args);
      stats.lastSearchAt = now();
      return result;
    };
  }
  return client;
}

export function matchingProgress(progress, stats, now = Date.now()) {
  if (progress?.phase !== 'matching' || !stats?.queued) return progress;
  const { completed: done, queued: total, startedAt, lastSearchAt } = stats;
  const elapsed = now - startedAt;
  const current = { ...progress, done, total, lastSearchAt };
  if (!done || elapsed < 1000) return current;
  current.perMinute = Math.round(done * 600000 / elapsed) / 10;
  current.etaSeconds = estimateSeconds(done, total - done, elapsed);
  return current;
}

function estimateSeconds(completed, remaining, elapsed) {
  if (completed > 0 && remaining >= 0 && elapsed >= 1000)
    return Math.ceil(remaining * elapsed / completed / 1000);
}

export function writingProgress(progress, now = Date.now()) {
  if (progress?.phase !== 'writing' || !progress.writeStartedAt) return progress;
  const remaining = progress.total - progress.done;
  return { ...progress, remaining,
    etaSeconds: estimateSeconds(progress.accepted, remaining, now - progress.writeStartedAt) };
}
