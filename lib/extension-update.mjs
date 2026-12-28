import fs from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';

export function installExtension(source, local, version, move = fs.renameSync) {
  const live = join(local, 'spotify-browser');
  const backup = live + '.previous';
  const stage = live + '.staging';
  if (!fs.existsSync(live) && fs.existsSync(backup)) fs.renameSync(backup, live);
  const read = dir => JSON.parse(fs.readFileSync(join(dir,'manifest.json'),'utf8'));
  const check = dir => {
    const m = read(dir);
    if (m.version !== version || m.manifest_version !== 3 || !m.default_locale) throw Error('Invalid extension manifest');
    for (const locale of ['en','ru']) JSON.parse(fs.readFileSync(join(dir,'_locales',locale,'messages.json'),'utf8'));
    for (const file of ['popup.html','popup.en.html','background.js','language.js','player.js','playlist-network.js','search-network.js','popup.js','popup.en.js','youtube-connect.js']) {
      const code = fs.readFileSync(join(dir,file),'utf8');
      if (!code.trim()) throw Error('Empty extension file');
      if (file.endsWith('.js')) new Script(code.replace(/^import .*;$/gm,'').replace(/^export /gm,''), {filename:file});
    }
  };
  try {
    try { check(live); return 'current'; } catch {}
    fs.rmSync(stage,{recursive:true,force:true});
    fs.cpSync(source,stage,{recursive:true});
    check(stage);
    if (fs.existsSync(live)) {
      fs.rmSync(backup,{recursive:true,force:true});
      move(live,backup);
    }
    try { move(stage,live); }
    catch (err) {
      if (!fs.existsSync(live) && fs.existsSync(backup)) fs.renameSync(backup,live);
      throw err;
    }
    return 'installed';
  } catch {
    return fs.existsSync(live) ? 'retained' : 'failed';
  }
}
