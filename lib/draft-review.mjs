import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from './tracks.mjs';

export const draftSchema = 1;

// Save just the old drafts, never account credentials or the extension token.
// Do not migrate old outcomes, choices or timestamps by guessing.
export function upgradeDrafts(db, directory) {
  if (Object.values(db.drafts).some(draft => draft.schemaVersion > draftSchema))
    throw new Error('В истории есть черновики из более новой версии Потока.');
  const legacy = Object.entries(db.drafts).filter(([,draft]) => !draft.schemaVersion);
  if (!legacy.length) return false;
  const file = join(directory, 'drafts-before-v1-' + randomUUID() + '.json');
  writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(legacy)), { mode: 0o600, flush: true });
  renameSync(file + '.tmp', file);
  for (const [,draft] of legacy) draft.schemaVersion = draftSchema;
  return true;
}

// A saved review is only a preview. It never authorizes or changes a write.
export function validateReview(draft, body) {
  const invalid = () => { throw new AppError('Проверьте выбранные треки.', 409); };
  if (body.generation !== (draft.reviewGeneration ?? 0) || !Number.isSafeInteger(body.sequence) ||
      body.sequence <= (draft.review?.sequence ?? 0)) invalid();
  const choices = body.choices;
  if (!choices || typeof choices !== 'object' || Array.isArray(choices)) invalid();
  const validIndex = i => Number.isSafeInteger(i) && i >= 0 && i < draft.rows.length;
  for (const [key, id] of Object.entries(choices)) {
    const index = Number(key);
    if (!validIndex(index) || String(index) !== key ||
        (id !== null && !draft.rows[index].options.some(option => option.id === id && !option.unavailable))) invalid();
  }
  for (const list of [body.reviewed, body.bulk]) {
    if (!Array.isArray(list) || list.length > draft.rows.length ||
        list.some(i => !validIndex(i) || !Object.hasOwn(choices, i))) invalid();
  }
  return {
    choices, reviewed: body.reviewed.filter(i => draft.outcomes?.[i] === 'unverified'),
    bulk: body.bulk, position: validIndex(body.position) ? body.position : undefined,
    sequence: body.sequence, generation: body.generation, savedAt: Date.now()
  };
}
