import { makeTrack } from './track-model.mjs';
import { AppError } from './tracks.mjs';
export function parseAppleTrack(item, position) {
  const id = item.contentDescriptor?.identifiers?.storeAdamID ?? item.id;
  const artist = item.subtitleLinks?.map(link => link.title).filter(Boolean).join('; ') || item.artistName || item.artist;
  if (!item.title || !artist || !/^\d+$/.test(id)) throw new AppError('Не удалось прочитать трек №' + position + ' в Apple Music.');
  return makeTrack('apple', { id, title:item.title, artist, duration:item.duration,
    album:item.tertiaryLinks?.[0]?.title || item.album, isrc:item.isrc, explicit:item.explicit },position);
}
