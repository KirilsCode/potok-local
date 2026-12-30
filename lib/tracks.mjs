export const providers = ['spotify', 'youtube'];
export const serviceNames = { apple: 'Apple Music', spotify: 'Spotify', youtube: 'YouTube Music' };
export const other = provider => provider === 'spotify' ? 'youtube' : 'spotify';

export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function trackUrl(provider, id) {
  if (!id) return '';
  if (provider === 'apple') return 'https://music.apple.com/song/' + encodeURIComponent(id);
  return provider === 'spotify'
    ? `https://open.spotify.com/track/${encodeURIComponent(id)}`
    : `https://music.youtube.com/watch?v=${encodeURIComponent(id)}`;
}

export function playlistUrl(provider, id) {
  return provider === 'spotify'
    ? `https://open.spotify.com/playlist/${encodeURIComponent(id)}`
    : `https://music.youtube.com/playlist?list=${encodeURIComponent(id)}`;
}

export function normalize(value = '') {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const removePresentation = value => value.replace(/\s*[([]\s*(?:official(?: music)? video|official audio|lyric(?:s| video)|audio only|visuali[sz]er|hd|4k)\s*[\])]/gi, '')
  .replace(/\s+[-–|]\s+(?:official(?: music)? video|official audio|lyrics|music video)$/i, '').trim();
const cleanArtist = value => value.replace(/\s+- Topic$|VEVO$/i, '').trim();
const titleCredits = /\s*[([]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^\])]+)[\])]|\s+(?:feat\.?|ft\.?|featuring)\s+([^([]+?)(?=\s+[-–—]\s+|\s*[([]|$)/gi;
const cleanTitle = value => removePresentation(value || '').replace(titleCredits, '').trim();
export const recordingTitleKey = title => normalize(cleanTitle(title));

function artistKeys({ title, artist, artists }, splitGuests = false) {
  const credits = [...removePresentation(title || '').matchAll(titleCredits)].map(match => match[1] || match[2]);
  // Only split separators inside title credits. An artist field can name a single band with "&".
  const guests = splitGuests ? credits.flatMap(credit => credit.split(/\s+[&＆]\s+/u)) : credits;
  const names = [...(artists?.length ? artists : [artist || '']), ...guests];
  return [...new Set(names.flatMap(name => name.split(/\s*[;,]\s*|\s+(?:feat\.?|ft\.?|featuring|with)\s+/i))
    .map(name => normalize(cleanArtist(name)).replaceAll(' ', '')).filter(Boolean))].sort();
}

function overlappingCredit(left, right) {
  const versions = track => [track, track.alternative].filter(Boolean).map(item => {
    const artists = artistKeys(item);
    const separateGuests = /[&＆]/u.test(item.title || '') ? artistKeys(item, true) : artists;
    return { title: recordingTitleKey(item.title), artists, separateGuests };
  });
  const equal = (a, b) => a.length === b.length && a.every((artist, i) => artist === b[i]);
  const targets = versions(right);
  return versions(left).some(a => a.title && a.artists.length && targets.some(b =>
    a.title === b.title && (equal(a.artists, b.artists)
      || equal(a.artists, b.separateGuests) || equal(a.separateGuests, b.artists))));
}

function versionKey(title) {
  const text = cleanTitle(title);
  const qualifiers = [...text.matchAll(/[([]([^\])]+)[\])]|\s[-–—]\s(.+)$/g)].map(match => normalize(match[1] || match[2]));
  return [...new Set(qualifiers.flatMap(qualifier =>
    qualifier.match(/\b(?:remix|instrumental|radio edit|acoustic|live|edit|cover|karaoke|slowed|sped up|nightcore|demo|reverb|extended|unplugged)\b/g) || []))].sort().join(';');
}

export function matchReason(left, right) {
  if (versionKey(left.alternative?.title || left.title) !== versionKey(right.alternative?.title || right.title)) return null;
  if (exactMetadata(left, right)) return 'metadata';
  if (left.isrc && right.isrc) return left.isrc.toUpperCase() === right.isrc.toUpperCase() ? 'isrc' : null;
  if (left.duration && right.duration && Math.abs(left.duration - right.duration) > 12000) return null;
  if (!overlappingCredit(left, right)) return null;
  return artistKeys(left).length > 1 || artistKeys(right.alternative || right).length > 1 ? 'credits' : 'metadata';
}

export function youtubeTrack(video) {
  const snippet = video.snippet || {};
  const channel = cleanArtist(snippet.channelTitle || '');
  let title = removePresentation(snippet.title || '');
  let artist = channel;
  let alternative;
  const parts = title.split(/\s+[-–—]\s+/);
  if (parts.length > 1) {
    const name = normalize(parts[0]).replace(/ /g, '');
    const owner = normalize(channel).replace(/ /g, '');
    if (name && (owner === name || owner === name + 'official' || owner === name + 'officialchannel')) {
      artist = parts.shift();
      title = parts.join(' - ');
    } else {
      alternative = { artist: parts[0], title: parts.slice(1).join(' - ') };
    }
  }
  const duration = video.contentDetails?.duration?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  return {
    id: video.id, title, artist, album: '', alternative,
    duration: duration ? (Number(duration[1] || 0) * 3600 + Number(duration[2] || 0) * 60 + Number(duration[3] || 0)) * 1000 : 0,
    officialAudio: / - Topic$/i.test(snippet.channelTitle || ''),
  };
}

export const exactMetadataKey = value => String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
export function exactMetadata(left, right) {
  const title = exactMetadataKey(left.title);
  const artist = exactMetadataKey(left.artist);
  return Boolean(title && artist && title === exactMetadataKey(right.title) && artist === exactMetadataKey(right.artist));
}

export function sameRecording(left, right) {
  return Boolean(matchReason(left, right));
}

export function recordingConflict(source, track) {
  const codeConflict = source.isrc && track.isrc && source.isrc.toUpperCase() !== track.isrc.toUpperCase();
  const explicitConflict = source.explicit != null && track.explicit != null && source.explicit !== track.explicit;
  const durationConflict = source.duration && track.duration && Math.abs(source.duration - track.duration) > 12000;
  return Boolean(codeConflict || explicitConflict || durationConflict);
}

export function rankCandidates(source, candidates, provider) {
  const seen = new Set();
  const ranked = candidates.filter(track => track && !track.unavailable).map(track => {
    // Keep conflicting editions available for review without auto-selecting them.
    const reason = recordingConflict(source, track) ? null : matchReason(source, track);
    const delta = source.duration && track.duration ? Math.abs(source.duration - track.duration) : Infinity;
    const sameArtists = reason === 'credits' && delta <= 1000 &&
      !/[&＆]/u.test(track.title) &&
      (source.explicit == null || track.explicit == null || source.explicit === track.explicit);
    const exact = Boolean(reason && (exactMetadata(source, track) || sameArtists));
    let score = reason ? 70 : 0;
    if (reason && source.isrc && track.isrc && source.isrc.toUpperCase() === track.isrc.toUpperCase()) score += 100;
    if (normalize(cleanTitle(source.title)) === normalize(cleanTitle(track.title))) score += 12;
    if (source.album && normalize(source.album) === normalize(track.album)) score += 9;
    if (source.duration && track.duration && Math.abs(source.duration - track.duration) < 4000) score += 7;
    if (track.officialAudio) score += 5;
    const sameCode = reason && source.isrc && track.isrc &&
      source.isrc.toUpperCase() === track.isrc.toUpperCase();
    return { track, score, exact, delta, sameCode: Boolean(sameCode) };
  }).sort((a, b) => Number(b.sameCode) - Number(a.sameCode) ||
    Number(b.exact) - Number(a.exact) || (a.exact && a.delta - b.delta) ||
    b.score - a.score || a.delta - b.delta).filter(({track}) => {
      if (!track.id) return true;
      if (seen.has(track.id)) return false;
      seen.add(track.id);
      return true;
    });
  const first = ranked[0];
  const second = ranked[1];
  const decisive = !second || second.score < 70 || first.score - second.score >= 5;
  const release = first?.track;
  const album = normalize(source.album || '');
  // Spotify can return several IDs for the same recording and album release.
  const sameRelease = provider === 'spotify' && album && release?.duration && source.duration
    && normalize(release.album) === album && Math.abs(release.duration - source.duration) < 4000
    && ranked.slice(1).filter(entry => entry.score >= 70 && first.score - entry.score < 5).every(({ track }) =>
      normalize(track.album) === album && normalize(track.title) === normalize(release.title)
      && normalize(track.artist) === normalize(release.artist) && track.duration === release.duration);
  // Equal guest credits on equivalent releases may appear under several IDs.
  const albumEdition = name => normalize((name || '').replace(/\s*[(\[]\s*(?:digital\s+)?deluxe(?:\s+edition)?\s*[)\]]\s*$/i, ''));
  const sameCredits = first && first.delta <= 2000 && !/[&＆]/u.test(release.title) && matchReason(source, release) === 'credits'
    && ranked.slice(1).filter(item => item.score >= 70 && first.score - item.score < 5).every(({track,delta}) =>
      delta <= 2000 && matchReason(source, track) === 'credits' && overlappingCredit(release,track)
      && release.explicit === track.explicit && (!release.isrc || !track.isrc || release.isrc === track.isrc)
      && albumEdition(release.album) === albumEdition(track.album));
  // A close duration alone cannot distinguish guest editions during recovery.
  const ambiguousLabel = source.unavailable && source.explicit == null && first?.score >= 70 &&
    matchReason(source, release) === 'credits' && ranked.slice(1).some(({ track, score }) =>
      score >= 70 && first.score - score < 5 && matchReason(source, track) === 'credits' &&
      (release.explicit ?? null) !== (track.explicit ?? null));
  const clear = first && first.score >= 70 && !ambiguousLabel &&
    (first.exact || decisive || sameRelease || sameCredits);
  return { match: clear ? first.track : null, options: ranked.slice(0, 6).map(entry => entry.track) };
}

export const spotifyId = value => value.match(/^(?:spotify:track:|https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/)?([a-zA-Z0-9]{22})(?:[/?#].*)?$/)?.[1];
export const youtubeId = value => value.match(/^(?:https:\/\/youtu\.be\/)?([\w-]{11})(?:[?&#].*)?$/)?.[1]
  || value.match(/^https:\/\/(?:music\.|www\.)?youtube\.com\/watch\?[^#\s]*?\bv=([\w-]{11})(?:[&#]|$)/)?.[1];

export function parseSpotifyArchive(text) {
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new AppError('Файл не удалось прочитать как JSON.'); }
  if (!Array.isArray(data?.playlists)) throw new AppError('Выберите файл Playlist1.json или другой Playlist*.json из архива Spotify.');
  const field = value => typeof value === 'string' ? value.trim() : '';
  return data.playlists.flatMap(playlist => {
    if (!Array.isArray(playlist?.items)) return [];
    const tracks = playlist.items.flatMap(item => {
      const { track: trackData, localTrack } = item ?? {};
      const local = field(typeof localTrack === 'string' ? localTrack : localTrack?.uri || localTrack?.trackUri);
      const uri = field(trackData?.trackUri) || local;
      const id = spotifyId(uri);
      let title = field(trackData?.trackName) || field(localTrack?.trackName);
      let artist = field(trackData?.artistName) || field(localTrack?.artistName);
      let album = field(trackData?.albumName) || field(localTrack?.albumName);
      if (uri.startsWith('spotify:local:')) {
        const [localArtist, localAlbum, localTitle] = uri.slice(14).split(':').map(part => {
          try { return decodeURIComponent(part.replaceAll('+', ' ')); }
          catch { return part; }
        });
        title ||= localTitle;
        artist ||= localArtist;
        album ||= localAlbum;
      }
      return title || id ? [{ id, title, artist, album }] : [];
    });
    return [{ name: field(playlist.name) || 'Плейлист Spotify', tracks, skipped: playlist.items.length - tracks.length }];
  });
}

function parseTable(input) {
  const content = input.replace(/^\uFEFF/, '').replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/, '');
  const directive = content.match(/^sep=([,;\t])[ \t]*(?:\r\n|\r|\n)/i);
  const text = directive ? content.slice(directive[0].length) : content;
  // Delimiters in quoted header cells are part of the column name.
  const header = text.match(/^(?:"(?:[^"]|"")*"|[^"\r\n])*/)?.[0] || '';
  const visible = header.replace(/"(?:[^"]|"")*"/g, '');
  const separator = directive?.[1] ?? [',', ';', '\t'].sort((a, b) => visible.split(b).length - visible.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else cell += char;
    } else if (char === separator || char === '\n' || char === '\r') {
      row.push(cell.trim());
      cell = '';
      closed = false;
      if (char !== separator) {
        if (row.some(Boolean)) rows.push(row);
        row = [];
        if (char === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (char === '"' && !cell.trim() && !closed) {
      quoted = true;
      cell = '';
    } else if (!closed || char === ' ' || char === '\t') {
      cell += char;
    } else {
      throw new AppError('В CSV есть символы после закрывающей кавычки.');
    }
  }
  if (quoted) throw new AppError('В CSV есть незакрытая кавычка.');
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

const csvFields = {
  title: ['title', 'track', 'track name', 'track title', 'name', 'song', 'song name', 'название', 'трек'],
  artist: ['artist', 'artists', 'artist name', 'artist name s', 'artist names', 'исполнитель', 'артист'],
  album: ['album', 'album name', 'альбом'],
  isrc: ['isrc'], duration: ['duration ms', 'length ms', 'duration in millis', 'duration milliseconds'],
  spotify: ['spotify id', 'spotify track id', 'spotify url', 'spotify uri', 'track uri'],
  youtube: ['youtube id', 'youtube video id', 'youtube url', 'youtube music url', 'youtube music id', 'video id'],
  url: ['url', 'link', 'ссылка'],
  position: ['position'], apple: ['apple id'], unavailable: ['unavailable'], partial: ['potok partial'],
};

export function parseCsv(text, { strictPosition = false } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new AppError('CSV-файл пуст.');
  const [header = [], ...rows] = parseTable(text);
  if (!rows.length) throw new AppError('В CSV нет строк с треками.');
  if (rows.length > 10000) throw new AppError('Допустимо до 10 000 строк в одном CSV.');
  const columns = header.map(normalize);
  const indexes = Object.fromEntries(Object.entries(csvFields).map(([field, names]) => [field, columns.findIndex(value => names.includes(value))]));
  if (['title', 'spotify', 'youtube', 'url'].every(field => indexes[field] < 0)) {
    throw new AppError('Нужна колонка title, Track Name, spotify_id, youtube_id или url.');
  }
  const tracks = rows.map((row, i) => {
    if (row.slice(header.length).some(Boolean)) {
      throw new AppError('В строке трека №' + (i + 1) + ' больше полей, чем в заголовке CSV. Проверьте разделители и кавычки.');
    }
    const value = field => row[indexes[field]] || '';
    const ids = { spotify: spotifyId(value('spotify')) || spotifyId(value('url')), youtube: youtubeId(value('youtube').replace(/^'(?=-)/, '')) || youtubeId(value('url')) };
    const apple = value('url').match(/^https:\/\/music\.apple\.com\/song\/(\d+)$/)?.[1];
    if (apple || /^\d+$/.test(value('apple'))) ids.apple = apple || value('apple');
    // Reverse the spreadsheet formula protection applied to exported text cells.
    const metadata = field => value(field).replace(/^'(?=\s*[=+\-@\t\r])/, '');
    if (strictPosition && indexes.position >= 0 && !/^[1-9]\d{0,6}$/.test(value('position')))
      throw new AppError('Invalid CSV position');
    const duration = Number(value('duration'));
    return { title: metadata('title'), artist: metadata('artist'), album: metadata('album'),
      duration: Number.isFinite(duration) ? Math.max(0, duration) : 0, isrc: value('isrc'), ids, row: i + 2,
      position: /^[1-9]\d{0,6}$/.test(value('position')) ? Number(value('position')) : i + 1,
      ...(strictPosition && value('partial') === '1' ? { partial: true } : {}),
      unavailable: /^(true|1)$/i.test(value('unavailable')) };
  });
  return tracks;
}

export function encodeCsv(tracks, provider, { partial = false } = {}) {
  const header = ['title', 'artist', 'album', 'duration_ms', 'isrc', 'spotify_id', 'youtube_id', 'url', 'position', 'apple_id', 'unavailable'];
  const escape = value => {
    let field = String(value ?? '');
    if (/^\s*[=+\-@\t\r]/.test(field)) field = `'${field}`;
    return `"${field.replaceAll('"', '""')}"`;
  };
  const rows = tracks.map((track, i) => [track.title, track.artist, track.album, track.duration || '', track.isrc,
    track.ids?.spotify || (provider === 'spotify' ? track.id : ''), track.ids?.youtube || (provider === 'youtube' ? track.id : ''),
    trackUrl(provider, track.id), track.position || i + 1, track.ids?.apple || (provider === 'apple' ? track.id : ''), track.unavailable ? 'true' : '']);
  if (partial) {
    header.push('potok_partial');
    for (const row of rows) row.push('1');
  }
  return `\uFEFF${header.join(',')}\r\n${rows.map(row => row.map(escape).join(',')).join('\r\n')}\r\n`;
}

export function youtubePlaylistId(value) {
  let u;
  try { u = new URL(value); } catch { return; }
  const id = u.searchParams.get('list');
  if (u.protocol === 'https:' && ['music.youtube.com','www.youtube.com','youtube.com'].includes(u.host)
      && ['/playlist','/watch'].includes(u.pathname) && id && /^[A-Za-z0-9_-]{2,100}$/.test(id)) return id;
}
