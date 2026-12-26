import { makeTrack } from './track-model.mjs';
export function parseSpotifyTrack(item, position = null) {
  return makeTrack('spotify', {
    id: item?.id, title: item?.name,
    artists: Array.isArray(item?.artists) ? item.artists.map(artist => artist?.name) : undefined,
    album: item?.album?.name, duration: item?.duration_ms, isrc: item?.external_ids?.isrc,
    year: item?.album?.release_date, explicit: item?.explicit,
    unavailable: item?.is_playable === false || item?.restrictions?.reason || item?.is_local || item?.type !== 'track',
  }, position);
}
export function parseSpotifyBrowserTrack(entry, position = null) {
  const text = value => typeof value === 'string' ? value.slice(0,500) : '';
  const valid = /^[a-zA-Z0-9]{22}$/.test(entry?.id ?? '');
  return makeTrack('spotify', { id: valid ? entry.id : null, title: text(entry?.title),
    artist: text(entry?.artist), album: text(entry?.album), duration: entry?.duration,
    unavailable: !valid || entry?.unavailable === true },position);
}
