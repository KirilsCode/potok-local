import {normalize,exactMetadataKey,rankCandidates} from './tracks.mjs';

const artistFor = track => track.provider==='youtube'
  ? track.artist?.replace(/\s+- Topic(?=;|$)/gi,'') : track.artist;
export const spotifyQuery = track => {
  const input = track.alternative || track;
  return [input.title,artistFor(input)?.split(';')[0]].filter(Boolean).join(' ').slice(0,220);
};
export const keyFor = track => JSON.stringify([exactMetadataKey(spotifyQuery(track)),
  exactMetadataKey(track.title),exactMetadataKey(artistFor(track)),track.duration || 0,
  track.isrc || '',track.explicit ?? null]);
export const supportsBatch = version => {
  const [major,minor,patch] = String(version).split('.').map(Number);
  return major>1 || major===1 && (minor>9 || minor===9 && patch>=12);
};

// Reuse raw candidates only. Never copy a decision, a write receipt or a miss.
export function priorSearches(draft, history, now=Date.now()) {
  const cache = new Map();
  if (draft.demo || draft.dest!=='spotify' || !draft.accounts?.spotify) return cache;
  for (const old of history) {
    if (old.id===draft.id || old.demo || old.dest!==draft.dest || old.accounts?.spotify!==draft.accounts.spotify ||
        old.matchingRevision!==draft.matchingRevision || !old.tracks || old.events?.[0]?.at < now-7*86400000 ||
        !old.events?.[0]?.at || !(old.searches instanceof Map)) continue;
    const seen = new Map();
    for (const track of old.tracks) {
      const key=keyFor(track);
      // Before 1.9.12 Spotify stored raw results by normalized title/artist.
      // Only migrate the first query for each legacy key.
      const legacy=normalize(track.title)+'\0'+normalize(track.artist);
      const query=spotifyQuery(track);
      if (!seen.has(legacy)) seen.set(legacy,query);
      const candidates=old.searches.get(key) ?? (seen.get(legacy)===query && old.searches.get(legacy));
      if (candidates?.length) cache.set(key,candidates);
    }
  }
  return cache;
}

// Exact query aliases live only in this browser search pass, never in saved history.
export const queryKey = track => 'query:' + spotifyQuery(track);

export async function fillBatch(tracks,client,searches,cache,destination,stats) {
  const pending=new Map();
  for (const track of tracks) {
    if (track.unavailable && track.title === 'Недоступный трек') continue;
    if (!track.title || track.ids?.spotify || (track.unavailable && !track.artist) || destination.find(track)) continue;
    const key=keyFor(track);
    if (searches.has(key)) continue;
    if (cache.has(key) || cache.has(queryKey(track))) continue;
    const query=spotifyQuery(track);
    if (!pending.has(query)) pending.set(query,{track,keys:new Set()});
    pending.get(query).keys.add(key);
  }
  if (!client.searchBatch || pending.size<2) return;
  stats.batchAttempted=true;
  const results=await client.searchBatch([...pending.values()].map(item=>item.track));
  let i=0;
  for (const {track,keys} of pending.values()) {
    const candidates=results?.[i++];
    if (candidates?.length) {
      cache.set(queryKey(track), candidates);
      for (const key of keys) searches.set(key,candidates);
      stats.network++;
    }
  }
}

export async function manualSearch(client, source, query, provider) {
  const tracks = await client.search({ title:query, artist:'' });
  if (provider !== 'spotify' || query !== [source.title, source.artist].filter(Boolean).join(' ').trim()) return tracks;
  const { match } = rankCandidates(source, tracks, provider);
  if (match?.id && match !== tracks[0]) return [match, ...tracks.filter(t => t !== match)];
  return tracks;
}
