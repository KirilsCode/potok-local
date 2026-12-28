import {appendFileSync, readFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';

// Store one result at a time instead of rewriting every historical transfer.
// A normal save replaces state.json atomically before dropping this journal.
export function checkpoints(directory) {
  const path = draft => join(directory, 'rows-' + encodeURIComponent(draft.id) + '.ndjson');
  return {
    append(draft,index) {
      appendFileSync(path(draft),JSON.stringify([index,draft.rows[index]])+'\n',{mode:0o600,flush:true});
    },
    restore(draft) {
      let text;
      try { text=readFileSync(path(draft),'utf8'); }
      catch (error) { if (error.code==='ENOENT') return; throw error; }
      for (const line of text.split('\n').slice(0,-1)) {
        const [index,row]=JSON.parse(line);
        if (!Number.isInteger(index) || index<0 || index>draft.rows.length || index>=draft.total) break;
        draft.rows[index]=row;
      }
    },
    clear(draft) {
      try { unlinkSync(path(draft)); }
      catch (error) { if (error.code!=='ENOENT') throw error; }
    }
  };
}
