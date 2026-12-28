import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// state.json contains the immutable selection and scope. Keep the much smaller
// write-ahead snapshot separate so a click doesn't rewrite the entire library.
export function writeCheckpoints(directory) {
  const path = draft => join(directory, 'write-' + encodeURIComponent(draft.id) + '.json');
  function clear(draft) {
    for (const file of [path(draft), path(draft) + '.tmp']) {
      try { unlinkSync(file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  function load(draft) {
    const plan = draft.writePlan;
    if (plan?.schema !== 1 || !plan.targetId || plan.targetId !== draft.target?.id ||
        draft.targetId !== plan.targetId || plan.account !== draft.accounts?.[draft.dest]) return;
    let snapshot;
    try { snapshot = JSON.parse(readFileSync(path(draft),'utf8')); }
    catch { return; } // A missing/unreadable journal must never mean "nothing was sent".
    if (!snapshot || typeof plan.run !== 'string' || !Number.isSafeInteger(snapshot.at) ||
        snapshot.run !== plan.run || !Array.isArray(snapshot.attempted) ||
        !Array.isArray(snapshot.responded) || !Array.isArray(plan.allowed)) return;
    const allowed = new Set(plan.allowed);
    const sent = new Set(snapshot.attempted);
    if (snapshot.attempted.some(id => !allowed.has(id)) || snapshot.responded.some(id => !sent.has(id))) return;
    return snapshot;
  }
  function begin(draft, allowed, previous) {
    const run = randomUUID();
    const attempted = new Set(previous?.attempted);
    const responded = new Set(previous?.responded);
    draft.writePlan = { schema: 1, run, targetId: draft.target.id, account: draft.accounts[draft.dest],
      allowed: [...allowed], resumed: Boolean(previous) };
    function persist() {
      const file = path(draft);
      const at = Date.now();
      writeFileSync(file + '.tmp', JSON.stringify({ run, at, attempted: [...attempted], responded: [...responded] }),
        { mode: 0o600, flush: true });
      renameSync(file + '.tmp', file);
      draft.writeProgress = { at, attempted: attempted.size, responded: responded.size, total: allowed.size };
    }
    persist();
    return {
      attempted,
      sending(ids) {
        if (ids.some(id => !allowed.has(id) || attempted.has(id))) throw new Error('Invalid write sequence');
        for (const id of ids) attempted.add(id);
        persist();
      },
      unsent(id) { attempted.delete(id); persist(); },
      received(id) {
        if (!attempted.has(id)) return;
        responded.add(id);
        persist();
      }
    };
  }
  return { begin, load, clear };
}
