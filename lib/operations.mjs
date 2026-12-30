import { keyFor, queryKey } from './spotify-search.mjs';
import { AppError, exactMetadataKey, normalize, rankCandidates, recordingConflict, recordingTitleKey, sameRecording } from './tracks.mjs';

export const searchKey = track => `${normalize(track.title)}\0${normalize(track.artist)}`;
const groupedSearchKey = track => `${searchKey(track)}\0${track.duration || 0}`;
function destinationKeys(track) {
  const keys = new Set();
  const exact = exactMetadataKey(track.title);
  if (exact) keys.add('exact:' + exact);
  for (const { title } of [track, track.alternative].filter(Boolean)) {
    const name = recordingTitleKey(title);
    if (name) keys.add('title:' + name);
  }
  if (track.isrc) keys.add('isrc:' + track.isrc.toUpperCase());
  return keys;
}

export function indexDestination(tracks) {
  const byId = new Map();
  const byKey = new Map();
  let position = 0;
  function add(track) {
    if (!track.id) return;
    const entry = { track, position: position++ };
    if (!byId.has(track.id)) byId.set(track.id, entry);
    for (const key of destinationKeys(track)) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(entry);
    }
  }
  for (const track of tracks) add(track);
  return {
    add,
    get: id => byId.get(id)?.track,
    find(track, known) {
      // The first eligible destination row wins, even when a later row has a known ID.
      let first = byId.get(known);
      for (const key of destinationKeys(track)) {
        for (const entry of byKey.get(key) || []) {
          if (first && entry.position >= first.position) break;
          if (!recordingConflict(track, entry.track) && sameRecording(track, entry.track)) {
            first = entry;
            break;
          }
        }
      }
      return first?.track;
    },
  };
}

export async function primeSearches(tracks, client, provider, destination, searches) {
  const pending = new Map();
  for (const track of tracks) {
    if (track.unavailable || !track.title || !track.artist || track.ids?.[provider]) continue;
    const key = groupedSearchKey(track);
    if (!pending.has(key) && !searches.has(key) && !searches.has(searchKey(track))
      && !destination.find(track)) pending.set(key, track);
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

export async function resolveTrack(track, client, provider, destination, known, searches, cache, stats) {
  if (track.unavailable && track.title === 'Недоступный трек') {
    return { status: 'unavailable', match: null, options: [] };
  }
  if ((track.unavailable && !(track.title && track.artist)) || (!track.title && !track.ids?.[provider])) {
    return { status: 'unavailable', match: null, options: [] };
  }
  const direct = track.unavailable ? undefined : track.ids?.[provider];
  if (direct) {
    const isThere = destination.get(direct);
    if (isThere) return { status: 'existing', match: isThere, options: [isThere] };
  }
  const existing = destination.find(track, known);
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
    // A cached group may belong to another edition. Fall through to individual search.
    if (match) return { status: 'matched', match, options };
  }
  const key = provider === 'spotify' ? keyFor(track) : searchKey(track);
  let candidates = searches.get(key);
  if (!candidates && cache) {
    candidates = cache.get(key) ?? (provider === 'spotify' && cache.get(queryKey(track)));
    if (candidates && stats) stats.reused++;
  }
  if (!candidates) {
    if (stats) stats.individual++;
    candidates = await client.search(track);
    if (cache && provider === 'spotify' && candidates?.length) cache.set(queryKey(track), candidates);
    searches.set(key, candidates);
  }
  const { match, options } = rankCandidates(track, candidates, provider);
  return { status: match ? 'matched' : options.length ? 'review' : 'missing', match, options };
}

export function summarize(rows) {
  const counts = {};
  for (const { status } of rows) counts[status] = (counts[status] || 0) + 1;
  return counts;
}

export async function appendTracks(client, target, existing, ids, onAdded, onTotal, onUnverified, context) {
  const present = new Set(existing.map(track => track.id));
  const candidates = [...new Set(ids)].filter(id => !present.has(id));
  onTotal?.(candidates.length);
  if (candidates.length) await client.add(target, candidates, onAdded, onUnverified, context);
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
export async function readWithRetry(read, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), onRetry) {
  try { return await read(); }
  catch (error) {
    if (![502,503,504].includes(error.status)) throw error;
    onRetry?.();
    await wait(1200);
    return read();
  }
}
