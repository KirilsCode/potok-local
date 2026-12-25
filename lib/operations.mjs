import { AppError, normalize, rankCandidates, sameRecording } from './tracks.mjs';

const searchKey = track => `${normalize(track.title)}\0${normalize(track.artist)}`;
const groupedSearchKey = track => `${searchKey(track)}\0${track.duration || 0}`;
const existingRecording = (track, targetTracks, known) => targetTracks
  .find(item => item.id && (item.id === known || sameRecording(track, item)));

export async function primeSearches(tracks, client, provider, targetTracks, searches) {
  const pending = new Map();
  for (const track of tracks) {
    if (track.unavailable || !track.title || !track.artist || track.ids?.[provider]) continue;
    const key = groupedSearchKey(track);
    if (!pending.has(key) && !searches.has(key) && !searches.has(searchKey(track))
      && !existingRecording(track, targetTracks)) pending.set(key, track);
  }
  if (pending.size < 3) return;

  const results = await client.searchGroup([...pending.values()]);
  let matched = 0;
  for (const [key, track] of pending) {
    const candidates = results.filter(result => sameRecording(track, result));
    if (!rankCandidates(track, candidates).match) continue;
    searches.set(key, candidates);
    matched++;
  }
  return matched;
}

export async function resolveTrack(track, client, provider, targetTracks, known, searches) {
  if (track.unavailable || !track.title && !track.ids?.[provider]) {
    return { status: 'unavailable', match: null, options: [] };
  }
  const direct = track.ids?.[provider];
  if (direct) {
    const isThere = targetTracks.find(item => item.id === direct);
    if (isThere) return { status: 'existing', match: isThere, options: [isThere] };
  }
  const existing = existingRecording(track, targetTracks, known);
  if (existing) return { status: 'existing', match: existing, options: [existing] };
  if (direct) {
    let match;
    try { match = await client.lookup(direct); }
    catch (error) { if (error.status !== 404) throw error; }
    if (match) return { status: 'matched', match, options: [match] };
  }
  if (!track.title) return { status: 'unavailable', match: null, options: [] };
  const grouped = searches.get(groupedSearchKey(track));
  if (grouped) {
    const { match, options } = rankCandidates(track, grouped, provider);
    return { status: 'matched', match, options };
  }
  const key = searchKey(track);
  if (!searches.has(key)) searches.set(key, await client.search(track));
  const { match, options } = rankCandidates(track, searches.get(key), provider);
  return { status: match ? 'matched' : options.length ? 'review' : 'missing', match, options };
}

export function summarize(rows) {
  const counts = {};
  for (const { status } of rows) counts[status] = (counts[status] || 0) + 1;
  return counts;
}

export async function appendTracks(client, target, existing, ids, onAdded, onTotal, onUnverified) {
  const present = new Set(existing.map(track => track.id));
  const candidates = [...new Set(ids)].filter(id => !present.has(id));
  onTotal?.(candidates.length);
  if (candidates.length) await client.add(target, candidates, onAdded, onUnverified);
  return ids.length - candidates.length;
}

export function validateName(value, provider) {
  const name = typeof value === 'string' ? value.trim() : '';
  const max = provider === 'youtube' ? 150 : 100;
  if (!name || [...name].length > max) throw new AppError(`Укажите название плейлиста длиной от 1 до ${max} символов.`);
  return name;
}

// Retry only idempotent reads. Quotas, authorization failures and writes must
// never be retried by this helper.
export async function readWithRetry(read, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  try { return await read(); }
  catch (error) {
    if (![502,503,504].includes(error.status)) throw error;
    await wait(1200);
    return read();
  }
}
