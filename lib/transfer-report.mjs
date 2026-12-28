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
    const target = targetId ? row.options.find(item => item.id === targetId) : undefined;
    const time = draft.outcomeTimes?.[i] ?? row.searchedAt;
    const updatedAt = Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? new Date(time).toISOString() : undefined;
    const outcome = draft.outcomes?.[i] || (manual ? (targetId === null ? 'skipped' : 'matched') : row.status);
    const error = outcome === 'unverified' ? failures.get(targetId) : outcome === 'searchFailed' ? row.error : undefined;
    const result = outcome === 'added' ? (manual ? 'addedManual' : 'addedAutomatic') : outcome === 'unverified' && error ? 'writeError' : outcome;
    const selection = manual ? (targetId == null ? 'skipped' : 'manual') : row.match ? 'automatic' : undefined;
    return { updatedAt, searchStatus: row.status, searchError: row.error, selection, position: i + 1, title: row.source.title, artist: row.source.artist, sourceId: row.source.id, sourceUnavailable: row.source.unavailable,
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
  const sourceExpected = draft.sourceExpected;
  const sourceReceived = draft.sourceReceived ?? total;
  const sourceGap = Number.isSafeInteger(sourceExpected) && Number.isSafeInteger(sourceReceived)
    ? Math.max(0,sourceExpected-sourceReceived) : undefined;
  const counts = {sourceExpected, sourceReceived, sourceGap, unavailableCount:draft.sourceUnavailable};
  const targetName = draft.target?.name || draft.name;
  const targetId = draft.target?.id;
  if (format === 'csv') {
    const fields = [...columns,'sourceUnavailable','searchStatus','searchError','selection','updatedAt',...Object.keys(counts)];
    return {
      type: 'text/csv;charset=utf-8', ext: 'csv',
      body: '\uFEFF' + [fields, ...tracks.map(track => fields.map(key => track[key] ?? counts[key]))]
        .map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
    };
  }
  if (format === 'md') {
    const header = language === 'en' ? ['#', 'Source track', 'Artist', 'Destination track', 'Destination artist', 'Selection', 'Result', 'Error', 'Updated (UTC)']
      : ['№', 'Исходный трек', 'Исполнитель', 'Целевой трек', 'Исполнитель цели', 'Выбор', 'Результат', 'Ошибка', 'Обновлено (UTC)'];
    const methods = language === 'en' ? { manual: 'Manual', automatic: 'Automatic', skipped: 'Skipped' }
      : { manual: 'Вручную', automatic: 'Автоматически', skipped: 'Пропущено' };
    const rows = tracks.map(track => [track.position, track.title, track.artist, track.target, track.targetArtist, methods[track.selection], labels[track.result] || track.result, track.error, track.updatedAt]);
    return { type: 'text/markdown;charset=utf-8', ext: 'md',
      body: [
        '# Potok · ' + markdownCell(targetName || id), '',
        markdownCell(sourceName || source) + ' → ' + markdownCell(targetName || dest), '',
        ...(sourceGap !== undefined ? [language === 'en'
          ? `Received ${sourceReceived} of ${sourceExpected}. Difference: ${sourceGap}.`
          : `Получено ${sourceReceived} из ${sourceExpected}. Расхождение — ${sourceGap}.`, ''] : []),
        ...(counts.unavailableCount != null ? [(language === 'en' ? 'Unavailable at source' : 'Недоступно в источнике') + ' · ' + counts.unavailableCount, ''] : []),
        ...[header, header.map(() => '---'), ...rows].map(row => '| ' + row.map(markdownCell).join(' | ') + ' |'),
      ].join('\n') + '\n' };
  }
  return { type: 'application/json', ext: 'json',
    body: JSON.stringify({ ...counts, id, source, dest, sourceName, targetName, targetId, createdAt, status, total, added, error, events, tracks }, null, 2) };
}
