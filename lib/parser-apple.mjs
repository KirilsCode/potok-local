import { makeTrack } from './track-model.mjs';
import { AppError } from './tracks.mjs';
export function parseAppleTrack(item, position) {
  const id = item?.contentDescriptor?.identifiers?.storeAdamID ?? item?.id;
  const credits = Array.isArray(item?.subtitleLinks) ? item.subtitleLinks
    .map(link => typeof link?.title === 'string' ? link.title.trim() : '').filter(Boolean) : [];
  const artist = credits.join('; ') || item?.artistName || item?.artist;
  if (typeof item?.title !== 'string' || !item.title.trim() || typeof artist !== 'string' || !artist.trim() || !/^\d+$/.test(id)) {
    throw new AppError('Не удалось прочитать трек №' + position + ' в Apple Music.');
  }
  return makeTrack('apple', { id, title:item.title, artist, duration:item.duration,
    album:item.tertiaryLinks?.[0]?.title || item.album, isrc:item.isrc, explicit:item.explicit },position);
}
