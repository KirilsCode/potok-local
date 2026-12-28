const fs = require('node:fs');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');

// Never take a deletion path from argv, the renderer, .env or workspace.txt.
const storage = [
  '.env', 'workspace.txt',
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache',
  'Cookies', 'Cookies-journal', 'Cookies-wal', 'Cookies-shm', 'Local Storage', 'Session Storage', 'IndexedDB', 'Service Worker',
  'WebStorage', 'File System', 'blob_storage', 'Network', 'Network Persistent State',
  'Preferences', 'Local State', 'Shared Dictionary', 'SharedStorage', 'SharedStorage-wal',
  'Trust Tokens', 'Trust Tokens-journal', 'TransportSecurity', 'DIPS', 'DIPS-wal', 'Crashpad'
];
const dataFile = /^(?:state\.json|(?:write|drafts-before-v1)-[\w-]+\.json)(?:\.tmp)?$|^rows-[\w-]+\.ndjson$/;
const flag = '--potok-reset=';

function profile(app) {
  const dir = join(app.getPath('home'), 'Library', 'Application Support', 'Potok');
  if (dir !== app.getPath('userData') || dir !== app.getPath('sessionData') ||
      fs.realpathSync.native(dir) !== dir) throw new Error('Unsafe Potok profile');
  return dir;
}

function requestReset(app, busy, confirm) {
  if (busy()) return 'busy';
  if (confirm() !== 1) return 'cancel';
  if (busy()) return 'busy';
  const dir = profile(app);
  const token = randomUUID();
  const ticket = join(dir, '.reset-' + token);
  fs.writeFileSync(ticket, token, { flag: 'wx', mode: 0o600, flush: true });
  try {
    app.relaunch({ args: [flag + token] });
  } catch (error) {
    fs.unlinkSync(ticket);
    throw error;
  }
  app.exit(0);
}

// Only the new lock owner runs this, synchronously before Electron ready.
function finishReset(app, argv) {
  const arg = argv.find(value => value.startsWith(flag));
  if (!arg) return;
  const token = arg.slice(flag.length);
  if (!/^[a-f0-9-]{36}$/.test(token)) throw new Error('Invalid reset ticket');
  const dir = profile(app);
  const ticket = join(dir, '.reset-' + token);
  if (!fs.lstatSync(ticket).isFile() || fs.readFileSync(ticket, 'utf8') !== token)
    throw new Error('Unconfirmed reset');
  fs.unlinkSync(ticket);
  const data = join(dir, '.data');
  const stat = fs.lstatSync(data, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) fs.unlinkSync(data);
  else if (stat) {
    for (const name of fs.readdirSync(data)) {
      if (dataFile.test(name)) fs.unlinkSync(join(data, name));
    }
  }
  // Preserve exports, unrelated files and the running instance's Singleton locks.
  for (const name of storage) {
    const path = join(dir, name);
    const entry = fs.lstatSync(path, { throwIfNoEntry: false });
    if (entry?.isDirectory()) {
      if (name === '.env' || name === 'workspace.txt') throw new Error('Unexpected directory');
      fs.rmSync(path, { recursive: true });
    } else if (entry) fs.unlinkSync(path);
  }
}

module.exports = { requestReset, finishReset };
