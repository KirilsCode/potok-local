import { applePlaylist } from './apple-music.mjs';
import { AppError, encodeCsv, parseCsv } from './tracks.mjs';
import { nativeJournalName } from './write-checkpoint.mjs';
import { appendSyncQueue, applyNativeSuccessor, applyNativePlan, bindNativeWrite, matchesNativeCsvSource, nativeHistory, priorNativeAttempts, priorNativeAttemptsForRecheck, reserveNativeSuccessor, verifyNativePlan } from './native-write.mjs';
import { isDeepStrictEqual } from 'node:util';
import { request as httpRequest } from 'node:http';
import { indexDestination } from './operations.mjs';
import { makeTrack } from './track-model.mjs';
import { parseSpotifyBrowserTrack } from './parser-spotify.mjs';
import { createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const previewPostPath = path => ['/api/preview/youtube-target', '/api/preview/csv-checkpoint'].includes(path) || /^\/api\/preview\/[0-9a-f-]{36}\/(review|search|preflight|apply|verify|stop|delta|csv-checkpoint)$/.test(path);
const readPath = path => /^\/api\/preview\/[0-9a-f-]{36}$/.test(path) ||
  /^\/api\/tracks\?provider=(spotify&id=[A-Za-z0-9]{22}|youtube&id=[A-Za-z0-9_-]{2,100})$/.test(path) ||
  /^\/api\/playlists\?provider=(spotify|youtube)$/.test(path);
const deny = () => { throw new Error('Native account session unavailable'); };

// Only accept an authenticated, bounded snapshot of rendered rows. Never fetch missing data.
function readSnapshot(body, key, previous, youtube) {
  try {
    if (Object.keys(body).length !== 1 || typeof body.packet !== 'string') throw Error();
    const packet = Buffer.from(body.packet, 'base64');
    const cipher = createDecipheriv('aes-192-gcm', Buffer.from(key, 'hex'), packet.subarray(0, 12));
    cipher.setAuthTag(packet.subarray(-16));
    const data = JSON.parse(Buffer.concat([cipher.update(packet.subarray(12, -16)), cipher.final()]));
    if (data.error === true) return { issue: 'unavailable' };
    const { id, name, total, rows } = data;
    if (typeof id !== 'string' || !(youtube ? /^[\w-]{1,128}$/ : /^[a-zA-Z0-9]{22}$/).test(id) || typeof name !== 'string' ||
        !Number.isSafeInteger(total) || total < 0 || !Array.isArray(rows) || !rows.length || rows.length > 500) throw Error();
    if (previous && (previous.id !== id || previous.total !== total || previous.name !== name.slice(0, 300)))
      return { issue: 'conflict' };
    const indexed = youtube && data.indexed === true && total > 0 && total <= 10000;
    if (youtube && previous && !indexed) return { issue: 'conflict' };
    const positions = new Map(previous?.tracks.map(track => [track.position, track]));
    const seen = new Set();
    for (const [i, input] of rows.entries()) {
      const row = youtube && !indexed ? { ...input, position: i + 1 } : input;
      if (!Number.isSafeInteger(row.position) || row.position < 1 || row.position > 1000000) return { issue: 'unavailable' };
      if (typeof row.title !== 'string' || typeof row.artist !== 'string' ||
          !Number.isSafeInteger(row.duration) || row.duration < 0 || row.duration > 86400000 ||
          (row.id != null && typeof row.id !== 'string')) throw Error();
      if ((total && (!youtube || indexed) && row.position > total) || seen.has(row.position)) return { issue: 'conflict' };
      seen.add(row.position);
      if (youtube && ((row.id !== null && !/^[\w-]{11}$/.test(row.id)) ||
          row.title.length > 500 || row.artist.length > 500)) throw Error();
      const track = youtube ? makeTrack('youtube', {
        id: row.id, title: row.title, artist: row.artist, duration: row.duration,
      }, row.position) : parseSpotifyBrowserTrack(row, row.position);
      const old = positions.get(row.position);
      if (old && !isDeepStrictEqual(old, track)) return { issue: 'conflict' };
      positions.set(row.position, track);
    }
    const tracks = [...positions.values()].sort((a, b) => a.position - b.position);
    if (!tracks.some(row => row.id || row.title)) throw Error();
    const partial = (youtube && !indexed) || total !== tracks.length || tracks.some((row, i) =>
      row.position !== i + 1 || !row.id || !row.title || !row.artist || !row.duration);
    const list = { importId: randomUUID(), id, name: name.slice(0, 300), total, partial, tracks };
    return youtube ? { youtube: { ...list, indexed } } : { playlist: list };
  } catch { throw new AppError('Invalid snapshot', 400); }
}

// A visible target is evidence for local review only, never a write-capable source.
function compareVisible(source, target) {
  const index = indexDestination(target.tracks.filter(t => !t.unavailable));
  const rows = source.tracks.map((t, i) => {
    const exact = !t.unavailable && index.get(t.ids?.spotify);
    const candidate = exact || (!t.unavailable && t.title && t.artist && index.find(t));
    return { row: i + 1, position: t.position, title: t.title, artist: t.artist,
      spotifyID: t.ids?.spotify || undefined, youtubeID: t.ids?.youtube || undefined,
      status: t.unavailable ? 'unavailable' : exact ? 'present' : candidate ? 'candidate' : 'unknown',
      candidate: candidate || null };
  });
  return { source: source.name, sourceId: source.importId, sourcePartial: source.partial,
    targetId: target.id, name: target.name, partial: target.partial, count: target.tracks.length, total: target.total, rows };
}

// One-time Preview handshake and user-approved snapshots. No Electron bearer, provider or job queue.
export function chromePairing(now = Date.now) {
  let pending, linked, result;
  function expire() {
    if (pending && now() >= pending.until) {
      if (pending.importing) result = { ...result, issue: 'timeout' };
      pending = undefined;
    }
  }
  return {
    get playlist() { return result?.playlist; },
    exportSource(id) {
      if (!linked || !id) return;
      if (result?.playlist?.importId === id) return [result.playlist, 'spotify'];
      if (result?.youtube?.importId === id) return [result.youtube, 'youtube'];
    },
    clearCSV() {
      if (pending?.csv) pending = undefined;
      if (result?.comparison && !result.youtube) result = undefined;
    },
    command(action, id, origin, csv) {
      expire();
      if (action === 'start' && /^[a-p]{32}$/.test(id)) {
        result = linked = undefined;
        pending = { id, code: randomBytes(24).toString('hex'), until: now() + 120000 };
      } else if (action === 'target') {
        const source = id && [result?.youtube, csv].find(item => item?.importId === id);
        if (!linked || !source) return { linked, issue: 'stale' };
        result = source === csv ? undefined : { youtube: source };
        pending = { id: linked, importing: true, source, csv: source === csv,
          code: randomBytes(24).toString('hex'), until: now() + 120000 };
      } else if (['import', 'append', 'youtube'].includes(action) && id === undefined) {
        if (!linked) return { issue: 'unlinked' };
        const youtube = action === 'youtube' || (action === 'append' && result?.youtube?.indexed === true);
        const previous = youtube ? result?.youtube : result?.playlist;
        if (action === 'append') {
          if (!previous?.partial || !previous.total || previous.total > 10000) return { linked, issue: 'unavailable' };
        } else result = undefined;
        pending = { id: linked, importing: true, youtube, code: randomBytes(24).toString('hex'), until: now() + 120000 };
      } else if (action === 'cancel' && id === undefined) {
        pending = result = undefined;
      } else if (action === 'disconnect' && id === undefined) {
        result = linked = pending = undefined;
      } else if (action !== 'status' || id !== undefined) deny();
      return pending ? { code: (pending.youtube ? 'ytm:' : pending.importing ? 'snapshot:' : 'preview:') + origin + '#' + pending.code, until: pending.until, target: !!pending.source } : { linked, ...result };
    },
    accepts(request) {
      expire();
      return !!pending && request.method === 'POST' && request.url === (pending.importing ? '/bridge/preview/snapshot' : '/bridge/preview/hello') &&
        request.headers.origin === 'chrome-extension://' + pending.id &&
        !('authorization' in request.headers || 'cookie' in request.headers) &&
        Number(request.headers['content-length']) <= (pending.importing ? 524288 : 96);
    },
    confirm(request, body) {
      if (!this.accepts(request)) throw new AppError('Pairing rejected', 403);
      if (pending.importing) {
        const next = readSnapshot(body, pending.code, pending.youtube ? result?.youtube : result?.playlist, pending.youtube);
        if (pending.source && next.playlist) {
          result = { ...result, comparison: compareVisible(pending.source, next.playlist) };
        } else result = next.issue ? { ...result, ...next } : next;
        pending = undefined;
        if (next.issue === 'conflict') throw new AppError('Snapshot conflict', 409);
        return { ok: !next.issue };
      }
      if (Object.keys(body).length !== 1 || typeof body.code !== 'string' ||
          !/^[a-f0-9]{48}$/.test(body.code) || !timingSafeEqual(Buffer.from(body.code), Buffer.from(pending.code)))
        throw new AppError('Pairing rejected', 403);
      linked = pending.id;
      pending = undefined;
      return { ok: true };
    },
  };
}

function checkOwner(path, directory) {
  const info = lstatSync(path);
  if (info.uid !== process.getuid() || (info.mode & 0o077) ||
      (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) deny();
  return info;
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
  const anchors = [root, profile, marker, lock].map((path, i) => {
    const { dev, ino } = checkOwner(path, i < 2);
    return () => {
      const current = checkOwner(path, i < 2);
      if (dev !== current.dev || ino !== current.ino) deny();
    };
  });
  function checkProfile() {
    for (const check of anchors) check();
  }
  process.once('exit', () => { checkProfile(); unlinkSync(lock); });
  let active, closing = false;
  async function close(code) {
    if (closing) return;
    closing = true;
    if (active) {
      if (active.job) active.job.draft.stopRequested = true;
      // The last attempted batch is already durable if a provider never replies.
      setTimeout(() => process.exit(1), 15000);
      await active.done.catch(() => {});
    }
    process.exit(code);
  }
  process.on('SIGTERM', () => close(0));
  process.stdin.once('end', () => close(0));
  const chrome = chromePairing();
  const imports = {};
  const ipc = process.argv.includes('--native-pipe');
  if (ipc && !fstatSync(1).isFIFO() && !fstatSync(1).isSocket()) deny();
  if (!ipc) pipe.next().then(() => close(0), () => close(1));
  function managedFiles() {
    checkProfile();
    const files = [];
    for (const name of readdirSync(profile)) {
      if (name === '.native-accounts-v1' || name === 'session.lock') continue;
      if (!nativeJournalName.test(name) && !['state.json', 'state.json.tmp', 'sync.json', 'sync.json.tmp', 'csv-skips.json', 'csv-skips.json.tmp'].includes(name)) deny();
      const path = join(profile, name);
      checkOwner(path, false);
      files.push(path);
    }
    return files;
  }
  managedFiles();

  // One synchronous turn under the session lock. No callback can save stale state
  // between checking the profile, removing the approved files and exiting.
  function reset() {
    let status = 200;
    try {
      const files = managedFiles();
      for (const path of files) unlinkSync(path);
    } catch { status = 500; }
    writeSync(1, JSON.stringify({ status, body: 'e30=' }) + '\n');
    process.exit(status === 200 ? 0 : 1);
  }

  function assertMutable() {
    if (closing || active) throw new AppError('Native transfer in progress', 409);
  }
  async function exclusive(job, operation) {
    if (active) throw new AppError('Concurrent native submission', 409);
    active = { job, done: Promise.resolve().then(operation) };
    try { return await active.done; }
    finally { active = undefined; }
  }
  // Internal only. Never drop the active lock between reservation and the last acknowledgement.
  function continuation(operation) {
    return async (id, body, journal, grant, signal) => {
      const check = () => {
        if (!ipc || closing || signal.aborted) throw new AppError('Inactive continuation', 409);
      };
      check();
      const confirmation = structuredClone(body);
      return exclusive(null, () => operation(journal, profile, id, confirmation, grant, check));
    };
  }
  return {
    imported: source => source === 'chrome' ? chrome.playlist : imports.csv,
    csvCheckpoint(value) {
      if (!ipc) deny();
      assertMutable(); checkProfile();
      const path = join(profile, 'csv-skips.json'), temp = path + '.tmp';
      if (value === undefined) {
        try {
          const before = checkOwner(path, false);
          const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            const info = fstatSync(fd);
            if (info.dev !== before.dev || info.ino !== before.ino || info.size > 100000) deny();
            return JSON.parse(readFileSync(fd, 'utf8'));
          } finally { closeSync(fd); }
        } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      }
      try { checkOwner(path, false); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { writeFileSync(fd, JSON.stringify(value), { flush:true }); } finally { closeSync(fd); }
      checkProfile(); renameSync(temp, path);
    },
    chrome, profile, bindNativeWrite, priorNativeAttempts, priorNativeAttemptsForRecheck, verifyNativePlan, assertMutable,
    applySync(journal, run, current, grant, targetIDs) {
      assertMutable();
      if (!ipc) deny();
      return exclusive(null, () => appendSyncQueue(journal, profile, run, () => {
        if (closing) throw new AppError('Session closing', 409);
        checkProfile();
        return current();
      }, grant, undefined, targetIDs));
    },
    createTarget(operation) {
      assertMutable();
      if (!ipc) deny();
      return exclusive(null, () => operation(() => {
        if (closing) throw new AppError('Session closing', 409);
        managedFiles();
      }));
    },
    stop(job, id, body) {
      if (ipc && !closing && !active && job?.profile === profile && job?.draft.id === id &&
          job.draft.status === 'preparing' && body?.phase === 'matching' &&
          body.targetId === job.draft.targetId && Object.keys(body).length === 2) {
        job.check();
        job.cancelled = true;
        const expires = job.searchCache?.until;
        const saved = expires > Date.now() && job.saved;
        return { id, stopRequested: true, ...(saved ? { saved, remaining: job.draft.total - saved, expires } : {}) };
      }
      if (!ipc || closing || !active?.job || active.job !== job || job.profile !== profile ||
          job.draft.id !== id || job.draft.status !== 'applying' || job.draft.stopRequested)
        throw new AppError('No matching active write', 409);
      const { draft, from, to } = job;
      job.check();
      if (Object.keys(body).length !== 2 || body.targetId !== draft.targetId ||
          draft.target?.id !== draft.targetId || body.revision !== draft.review?.sequence ||
          (from && from.current().userId !== draft.accounts[draft.source]) || to.current().userId !== draft.accounts[draft.dest])
        throw new AppError('Native write context changed', 409);
      // beforeWrite observes this synchronously. Keep the session locked until the reply is journaled.
      draft.stopRequested = true;
      return { id, stopRequested: true };
    },
    async apply(job, body, journal, isCurrent) {
      if (closing || job.profile !== profile) deny();
      return exclusive(job, () => applyNativePlan(job, body, journal, current => !closing && isCurrent(current)));
    },
    reserve: continuation(reserveNativeSuccessor),
    applySuccessor: continuation(applyNativeSuccessor),
    start(server, origin, configureGoogle, preparing, journal, grant, continuation) {
      let requests = 0;
      server.prependListener('request', (_, response) => {
        requests++;
        response.once('close', () => requests--);
      });
      if (ipc) serveOwner(pipe, server, origin, expected.toString(), chrome, imports, configureGoogle, assertMutable, () => {
        if (!closing && !active && !requests && !preparing()) reset();
      }, () => nativeHistory(journal, profile, grant), continuation,
      (id, target, snapshot) => matchesNativeCsvSource(journal, profile, id, target, grant, snapshot)).then(
        () => close(0), () => close(1));
    },
    allows(request, url) {
      const { pathname, searchParams } = url;
      if (ipc && !closing && chrome.accepts(request)) return true;
      if (searchParams.has('demo')) return false;
      if (request.method === 'GET' && /^\/auth\/(spotify|youtube)\/callback$/.test(pathname)) {
        assertMutable();
        return true;
      }
      const status = request.method === 'GET' && pathname === '/api/status';
      const read = request.method === 'GET' && readPath(pathname + url.search);
      const connect = request.method === 'POST' && (previewPostPath(pathname) || pathname === '/api/preview' || pathname === '/api/config/spotify' ||
        /^\/api\/(connect|disconnect)\/(spotify|youtube)$/.test(pathname));
      if ((!status && !connect && !read) || (url.search && !read) || request.headers.origin &&
          request.headers.origin !== url.origin || request.headers['sec-fetch-site'] === 'cross-site') return false;
      const supplied = Buffer.from(request.headers.authorization || '');
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return false;
      if (/\/(apply|verify|stop|delta|youtube-target|csv-checkpoint)$/.test(pathname) && !ipc) return false;
      // Delta must parse the body before distinguishing a live status read from a mutation.
      if (connect && !pathname.endsWith('/stop') && !pathname.endsWith('/delta')) assertMutable();
      return true;
    },
  };
}

// With --native-pipe stdout is private IPC, never a log. Only the listener's
// owning process issues HTTP requests, to its own still-bound numeric address.
async function serveOwner(pipe, server, origin, authorization, chrome, imports, configureGoogle, assertMutable, tryReset, history, continuation, matchReportCsv) {
  let pending = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const bytes of pipe) {
    pending += decoder.decode(bytes, { stream: true });
    // A three-ID sync confirmation also echoes the reservation UUID and nonce.
    const delta = /^\/api\/preview\/[0-9a-f-]{36}\/delta\t/.test(pending);
    if (pending.length > ((pending.startsWith('csv\t') || pending.startsWith('report-csv\t')) ? 349539 : delta ? 512 : 320)) deny();
    if (!pending.endsWith('\n')) continue;
    const [path, body, ...extra] = pending.slice(0, -1).split('\t');
    pending = '';
    if (extra.length || !server.listening) deny();
    if (continuation && /^continuation\/(prepare|confirm|stop|status)$/.test(path)) {
      const action = path.split('/')[1];
      try {
        const result = await continuation(action, JSON.parse(body));
        const status = ['confirm','stop'].includes(action) ? 202 : 200;
        process.stdout.write(JSON.stringify({ status, body: Buffer.from(JSON.stringify(result)).toString('base64') }) + '\n');
      } catch (error) {
        const payload = Buffer.from(JSON.stringify({ retryAfter: error.retryAfter })).toString('base64');
        process.stdout.write(JSON.stringify({ status: error.status || 400, body: payload }) + '\n');
      }
      continue;
    }
    if (path === 'history' && body === undefined) {
      try {
        assertMutable();
        const payload = Buffer.from(JSON.stringify(history())).toString('base64');
        process.stdout.write(JSON.stringify({ status: 200, body: payload }) + '\n');
      } catch (error) {
        process.stdout.write(JSON.stringify({ status: error.status === 409 ? 409 : 500, body: 'e30=' }) + '\n');
      }
      continue;
    }
    if (path === 'reset-profile') {
      if (body === 'confirm') tryReset();
      process.stdout.write(JSON.stringify({ status: body === 'confirm' ? 409 : 400, body: 'e30=' }) + '\n');
      continue;
    }
    if (path === 'google-desktop') {
      let status = 200;
      try { configureGoogle(JSON.parse(body)); }
      catch (error) { status = error.status === 409 ? 409 : 400; }
      process.stdout.write(JSON.stringify({ status, body: 'e30=' }) + '\n');
      continue;
    }
    if (path === 'csv' || path === 'apple' || (path.startsWith('chrome/') && path !== 'chrome/status')) {
      try { assertMutable(); }
      catch {
        process.stdout.write(JSON.stringify({ status: 409, body: 'e30=' }) + '\n');
        continue;
      }
    }
    if (path.startsWith('chrome/')) {
      const status = chrome.command(path.slice(7), body, origin, imports.csv);
      if (status.linked && imports.csv) {
        status.csvId = imports.csv.importId;
        status.csvCount = imports.csv.tracks.length;
      }
      process.stdout.write(JSON.stringify({ status: 200, body: Buffer.from(JSON.stringify(status)).toString('base64') }) + '\n');
      continue;
    }
    // Owner-only read: parse supplied bytes separately; never change the active import or Chrome state.
    if (path === 'report-csv') {
      let status = 400, result = {};
      try {
        assertMutable();
        const [, id, target, encoded] = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}):([A-Za-z0-9_-]{2,100}):([A-Za-z0-9+/]+={0,2})$/.exec(body ?? '') ?? [];
        if (!id || !target || !encoded) throw new AppError('Invalid CSV', 400);
        const data = Buffer.from(encoded, 'base64');
        if (data.length > 262144 || data.toString('base64') !== encoded) throw new AppError('Invalid CSV', 400);
        const tracks = parseCsv(new TextDecoder('utf-8', { fatal: true }).decode(data), { strictPosition: true });
        const partial = !tracks.length || tracks.some((row, i) => row.partial || row.position !== i + 1 ||
          (!row.unavailable && !row.title.trim() && !Object.values(row.ids).some(Boolean)));
        const snapshot = { origin: 'csv', partial, total: tracks.length, tracks,
          sourceDigest: createHash('sha256').update(data).digest('hex') };
        if (!matchReportCsv(id, target, snapshot)) throw new AppError('CSV does not match report', 409);
        result = tracks.map(({ position, title, artist }) => ({ position, title, artist }));
        status = 200;
      } catch (error) { status = [400, 401, 403, 409].includes(error.status) ? error.status : 400; }
      process.stdout.write(JSON.stringify({ status, body: Buffer.from(JSON.stringify(result)).toString('base64') }) + '\n');
      continue;
    }
    // Local metadata only. Never forward CSV contents to an HTTP endpoint.
    if (path === 'export-csv') {
      const [snapshot, provider] = chrome.exportSource(body) ??
        [imports.csv, imports.csv?.name === 'Apple Music' ? 'apple' : 'csv'];
      const valid = snapshot?.tracks.length && snapshot.importId === body;
      const result = valid ? {
        partial: snapshot.partial,
        csv: encodeCsv(snapshot.tracks, provider, { partial: snapshot.partial }),
      } : {};
      process.stdout.write(JSON.stringify({ status: valid ? 200 : 409, body: Buffer.from(JSON.stringify(result)).toString('base64') }) + '\n');
      continue;
    }
    if (path === 'csv' || path === 'apple') {
      chrome.clearCSV();
      // Optional expected count. Uncounted files remain available for review only.
      const [, count, encoded] = /^(?:([1-9]\d{0,4}):)?([^:]+)$/.exec(body) ?? [];
      let total = Number(count ?? 0);
      let rows, sourceDigest;
      try {
        if (path === 'apple') {
          const { tracks } = await applePlaylist(body, undefined, { publicPageOnly: true });
          total = tracks.length;
          rows = tracks.map((track, i) => ({ ...track, row: i + 2 }));
          if (Buffer.byteLength(JSON.stringify(rows)) > 262144) rows = undefined;
        } else {
          const data = Buffer.from(encoded, 'base64');
          if (data.length <= 262144 && data.toString('base64') === encoded) {
            rows = parseCsv(new TextDecoder('utf-8', { fatal: true }).decode(data), { strictPosition: true });
            sourceDigest = createHash('sha256').update(data).digest('hex');
          }
        }
      } catch { /* Do not echo links or file contents. */ }
      const partial = !rows?.length || rows.length !== total || rows.some((row, i) => row.partial || row.position !== i + 1 ||
        (!row.unavailable && !row.title.trim() && !Object.values(row.ids).some(Boolean)));
      imports.csv = rows && { importId: randomUUID(), tracks: rows, name: path === 'apple' ? 'Apple Music' : 'CSV', origin: path, total, partial, sourceDigest };
      if (rows) rows.forEach(row => { row.importId = imports.csv.importId; row.partial = partial; });
      const payload = Buffer.from(JSON.stringify(rows ?? {})).toString('base64');
      process.stdout.write(JSON.stringify({ status: rows ? 200 : 400, body: payload }) + '\n');
      continue;
    }
    if (previewPostPath(path) || path === '/api/config/spotify' || path === '/api/preview') {
      if (!body) deny();
    } else if (body !== undefined || (!readPath(path) && !/^\/api\/(status|(connect|disconnect)\/(spotify|youtube))$/.test(path))) deny();
    const method = path === '/api/status' || readPath(path) ? 'GET' : 'POST';
    const result = await new Promise((resolve, reject) => {
      const req = httpRequest(origin + path, {
        method, agent: false, headers: { authorization, origin, 'content-type': 'application/json' },
      }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('base64') }));
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('Timeout')));
      req.end(method === 'POST' ? body ?? '{}' : undefined);
    });
    process.stdout.write(JSON.stringify(result) + '\n');
  }
}
