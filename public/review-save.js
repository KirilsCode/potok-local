// Serialize updates per draft. While a save is in flight, keep only the most
// recent complete selection, including explicit skips and undo operations.
const queues = new Map();
export function queueReview(draft, review, choices, call, onFailure) {
  const key = draft.id;
  const generation = draft.reviewGeneration ?? 0;
  const sequence = Math.max(review.sequence || 0, draft.review?.sequence || 0) + 1;
  review.sequence = sequence;
  const data = { generation, sequence, choices: { ...choices }, position: review.position,
    reviewed: [...(review.reviewed || [])], bulk: [...review.bulk] };
  const queue = queues.get(key);
  if (queue) {
    queue.next = data;
    return;
  }
  const slot = { next: data };
  queues.set(key, slot);
  void (async () => {
    try {
      while (slot.next) {
        const payload = slot.next;
        slot.next = null;
        try {
          await call('drafts/' + key + '/review', payload, AbortSignal.timeout(10000));
        } catch {
          if (!slot.next) onFailure(payload.generation);
        }
      }
    } finally { queues.delete(key); }
  })();
}

export function restoreReview(saved, draft) {
  const generation = draft.reviewGeneration ?? 0;
  const local = (saved.generation ?? 0) === generation;
  const remote = draft.review;
  const chosen = local && (saved.sequence || 0) >= (remote?.sequence || 0) ? saved : remote;
  if (draft.status === 'done') return { ...saved, choices: draft.choices, reviewed: [], bulk: [] };
  return { ...saved, generation, choices: chosen?.choices ?? draft.choices ?? {},
    reviewed: chosen?.reviewed || [], bulk: chosen?.bulk || [],
    position: chosen?.position, sequence: chosen?.sequence || 0 };
}
