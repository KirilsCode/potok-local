export function reportTracks(draft) {
  const failures = new Map();
  for (const event of draft.events || []) {
    for (const id of event.requestedIds || []) failures.delete(id);
    if (event.id && event.error) failures.set(event.id, event.error);
  }
  const choices = draft.choices || {};
  return Array.from({ length: draft.total ?? draft.rows.length }, (_, i) => {
    const row = draft.rows[i];
    if (!row) return { position: i + 1, result: 'pending' };
    const manual = Object.hasOwn(choices, i);
    const targetId = manual ? choices[i] : row.match?.id;
    const target = row.options.find(item => item.id === targetId);
    const outcome = draft.outcomes?.[i] || (manual && targetId === null ? 'skipped' : row.status);
    const error = outcome === 'unverified' ? failures.get(targetId) : undefined;
    const result = outcome === 'added' ? (manual ? 'addedManual' : 'addedAutomatic') : error ? 'writeError' : outcome;
    return { position: i + 1, title: row.source.title, artist: row.source.artist, sourceId: row.source.id,
      targetId, target: target?.title, targetArtist: target?.artist, result, error };
  });
}

const columns = ['position', 'title', 'artist', 'sourceId', 'targetId', 'target', 'targetArtist', 'result', 'error'];
function csvCell(value) {
  let text = String(value ?? '');
  if (/^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
function markdownCell(value) {
  return String(value ?? '').replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char])
    .replace(/[\\|*`_[\]]/g, '\\$&').replace(/\r?\n|\r/g, ' ');
}
export function formatReport(draft, format, labels, language) {
  const tracks = reportTracks(draft);
  const { id, source, dest, status, total, added, events, error, sourceName, createdAt } = draft;
  const targetName = draft.target?.name || draft.name;
  const targetId = draft.target?.id;
  if (format === 'csv') return {
    type: 'text/csv;charset=utf-8', ext: 'csv',
    body: '\uFEFF' + [columns, ...tracks.map(track => columns.map(key => track[key]))]
      .map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
  };
  if (format === 'md') {
    const header = language === 'en' ? ['#', 'Source track', 'Artist', 'Destination track', 'Result', 'Error']
      : ['№', 'Исходный трек', 'Исполнитель', 'Целевой трек', 'Результат', 'Ошибка'];
    const rows = tracks.map(track => [track.position, track.title, track.artist, track.target, labels[track.result] || track.result, track.error]);
    return { type: 'text/markdown;charset=utf-8', ext: 'md',
      body: [
        '# Potok · ' + markdownCell(targetName || id), '',
        markdownCell(sourceName || source) + ' → ' + markdownCell(targetName || dest), '',
        ...[header, header.map(() => '---'), ...rows].map(row => '| ' + row.map(markdownCell).join(' | ') + ' |'),
      ].join('\n') + '\n' };
  }
  return { type: 'application/json', ext: 'json',
    body: JSON.stringify({ id, source, dest, sourceName, targetName, targetId, createdAt, status, total, added, error, events, tracks }, null, 2) };
}
