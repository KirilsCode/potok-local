export function setupFromDraft(draft) {
  return {
    source: draft.source, sourceId: draft.sourceId || '', sourceName: draft.sourceName || '',
    dest: draft.dest, targetId: draft.target?.id || draft.targetId || '',
    targetName: draft.target?.name || '', name: draft.name || '',
  };
}

export function sameTransferSetup(left, right) {
  return ['source', 'sourceId', 'dest', 'targetId'].every(key => (left[key] || '') === (right[key] || ''))
    && (Boolean(left.targetId) || (left.name || '').trim() === (right.name || '').trim());
}

export function reviewOrder(rows, choices, pendingFirst) {
  const entries = Array.from(rows.entries());
  if (!pendingFirst) return entries;
  const pending = ([index, row]) => ['review', 'missing', 'unavailable', 'searchFailed'].includes(row.status) && !Object.hasOwn(choices, index);
  return [...entries.filter(pending), ...entries.filter(entry => !pending(entry))];
}
