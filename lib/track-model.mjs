// Canonical provider track. Durations use milliseconds, positions start at one.
export function makeTrack(provider, record, position = null) {
  const title = String(record.title ?? '').trim();
  const credits = Array.isArray(record.artists) && record.artists.some(name => typeof name === 'string' && name.trim())
    ? record.artists : String(record.artist ?? '').split(';');
  const artists = credits.filter(name => typeof name === 'string').map(name => name.trim()).filter(Boolean);
  const id = record.id ? String(record.id) : null;
  const duration = Number(record.duration);
  return {
    provider, id, ids: { ...record.ids, ...(id && { [provider]: id }) },
    title, artists, artist: artists.join('; '), album: String(record.album ?? ''),
    duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
    isrc: String(record.isrc ?? '').trim().toUpperCase(),
    explicit: typeof record.explicit === 'boolean' ? record.explicit : null,
    year: Number(String(record.year ?? '').match(/^\d{4}/)?.[0]) || null,
    position, unavailable: Boolean(record.unavailable || !id),
    ...(record.alternative && { alternative: record.alternative }),
    ...(record.officialAudio && { officialAudio: true }),
  };
}
