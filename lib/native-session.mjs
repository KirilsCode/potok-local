import { timingSafeEqual } from 'node:crypto';
import { fstatSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const deny = () => { throw new Error('Native account session unavailable'); };

function checkOwner(path, directory) {
  const info = lstatSync(path);
  if (info.uid !== process.getuid() || (info.mode & 0o077) ||
      (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) deny();
}

export async function nativeSession() {
  const root = process.env.POTOK_NATIVE_ROOT;
  const input = fstatSync(0);
  if (!root || !isAbsolute(root) || process.env.POTOK_DATA_DIR !== undefined ||
      !process.env.PORT || (!input.isFIFO() && !input.isSocket())) deny();

  // Parent sends 32 fresh random bytes, then holds its private pipe open.
  const pipe = process.stdin[Symbol.asyncIterator]();
  const timeout = setTimeout(() => process.exit(1), 5000);
  let key = Buffer.alloc(0);
  while (key.length < 32) {
    const { done, value } = await pipe.next();
    if (done || value.length + key.length > 32) deny();
    key = Buffer.concat([key, value]);
  }
  clearTimeout(timeout);
  const expected = Buffer.from('Bearer ' + key.toString('base64url'));

  process.umask(0o077);
  checkOwner(root, true);
  const profile = join(root, 'PotokNativeAccounts-v1');
  const created = mkdirSync(profile, { recursive: true, mode: 0o700 });
  checkOwner(profile, true);
  const marker = join(profile, '.native-accounts-v1');
  if (created) writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  checkOwner(marker, false);
  const lock = join(profile, 'session.lock');
  writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
  process.once('exit', () => unlinkSync(lock));
  process.once('SIGTERM', () => process.exit(0));
  pipe.next().then(() => process.exit(0), () => process.exit(1));
  for (const name of readdirSync(profile)) {
    if (!['.native-accounts-v1', 'state.json', 'session.lock'].includes(name)) deny();
    checkOwner(join(profile, name), false);
  }

  return {
    profile,
    allows(request, url) {
      const { pathname, searchParams } = url;
      if (searchParams.has('demo')) return false;
      if (request.method === 'GET' && /^\/auth\/(spotify|youtube)\/callback$/.test(pathname)) return true;
      const status = request.method === 'GET' && pathname === '/api/status';
      const connect = request.method === 'POST' && /^\/api\/connect\/(spotify|youtube)$/.test(pathname);
      if ((!status && !connect) || url.search || request.headers.origin &&
          request.headers.origin !== url.origin || request.headers['sec-fetch-site'] === 'cross-site') return false;
      const supplied = Buffer.from(request.headers.authorization || '');
      return supplied.length === expected.length && timingSafeEqual(supplied, expected);
    },
  };
}
