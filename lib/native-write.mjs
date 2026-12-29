import { AppError } from './tracks.mjs';

function reject(condition, message, status = 400) {
  if (condition) throw new AppError(message, status);
}

// Ephemeral only. Never persist the client or treat a preflight response as authority to write.
export function bindNativeWrite({ draft, from, to }, body, checkRevision) {
  checkRevision();
  const { id, source, sourceId, dest, targetId } = draft;
  const accounts = Object.freeze({ [source]: from.current().userId, [dest]: to.current().userId });
  const official = to.official;
  const { revision } = body;
  reject(Object.keys(body).length !== 3 || body.confirmed !== true || body.targetId !== draft.targetId,
    'Confirm the selected target');
  // Spotify playlist summaries do not expose visibility. Require both write grants.
  const scopes = to.current().grantedScope.split(' ');
  if (draft.dest === 'spotify') {
    reject(!['playlist-modify-private', 'playlist-modify-public'].every(scope => scopes.includes(scope)),
      'Missing playlist permission', 403);
  }
  // YouTube force-ssl was required by nativeGrant. Never infer approval from an automatic match.
  const choices = draft.review?.choices ?? {};
  const ids = new Set();
  let skipped = 0;
  draft.rows.forEach((row, index) => {
    reject(!Object.hasOwn(choices, index), 'Review every position', 409);
    const selected = choices[index];
    if (selected === null) { skipped++; return; }
    reject(row.track.unavailable || !row.options.some(option => option.id === selected && !option.unavailable),
      'Review unavailable position', 409);
    ids.add(selected);
  });
  reject(!ids.size, 'No selected tracks', 409);
  const selectedIds = Object.freeze([...ids]);
  const summary = { revision, selected: draft.rows.length - skipped, unique: ids.size, skipped };
  function check() {
    checkRevision();
    reject(draft.id !== id || draft.source !== source || draft.sourceId !== sourceId ||
      draft.dest !== dest || draft.targetId !== targetId || draft.review?.sequence !== revision ||
      from.current().userId !== accounts[source] || to.current().userId !== accounts[dest] ||
      to.official !== official, 'Native write context changed', 409);
  }
  check();
  // Compatible with appendTracks. The engine must supply its durable beforeWrite hook.
  let submitted = false;
  const client = Object.freeze({
    async add(target, batch, added, unverified, context) {
      check();
      const requested = new Set(batch);
      const ordered = selectedIds.filter(value => requested.has(value));
      reject(submitted || target !== targetId || typeof context?.beforeWrite !== 'function' ||
        !batch.length || ordered.length !== batch.length || batch.some((value, i) => ordered[i] !== value), 'Invalid native submission', 409);
      submitted = true;
      await official.add(target, batch, added, unverified, {
        beforeWrite(...values) {
          check();
          context.beforeWrite(...values);
        },
      });
    },
  });
  return Object.freeze({ draftId: id, source, sourceId, dest, accounts, targetId, revision, selectedIds, summary, check, client });
}
