import { connectYoutube, readPlaylist } from './youtube-connect.js';

const spotify = 'https://open.spotify.com';
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9]{22}$/.test(id);
let loop;
let workTab;
let searchBlockedUntil=0;
let activeJob;
let importing = 0;
const installedVersion = chrome.runtime.getManifest?.().version;
async function reloadIfUpdated() {
  if (!installedVersion || activeJob || importing) return false;
  try {
    const response = await fetch(chrome.runtime.getURL('manifest.json'), {cache:'no-store'});
    const disk = await response.json();
    if (disk.version === installedVersion || !/^\d+\.\d+\.\d+$/.test(disk.version) || activeJob || importing) return false;
    chrome.runtime.reload();
    return true;
  } catch { return false; }
}

function parsePair(code) {
  let value;
  try { value = new URL(code); } catch { throw new Error('Вставьте код из Потока целиком.'); }
  if (value.protocol !== 'http:' || value.hostname !== '127.0.0.1' || !value.port || value.pathname !== '/' ||
    value.search || value.username || value.password || !/^#[a-f0-9]{48}$/.test(value.hash)) {
    throw new Error('Код должен быть из локального Потока по адресу 127.0.0.1.');
  }
  return { origin: value.origin, token: value.hash.slice(1) };
}

async function call(config, path, body = {}) {
  const response = await fetch(`${config.origin}/bridge/spotify/${path}`, { method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(24_000), redirect: 'error' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Поток не ответил.');
  return data;
}

function waitForPage(tabId, expected, expires) {
  const destination = new URL(expected);
  const playlistData = destination.searchParams.get('potok-read');
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(update);
      if (error) reject(error);
      else resolve();
    }
    function update(id, change, tab) {
      if (id !== tabId || tab.status !== 'complete') return;
      try {
        const location = new URL(tab.url);
        if (location.origin !== spotify) {
          finish(new Error('Войдите на open.spotify.com в этом профиле Chrome и повторите операцию.'));
        } else if (decodeURI(location.pathname) === decodeURI(destination.pathname)
          && (!playlistData || location.searchParams.get('potok-read') === playlistData || change.status === 'complete')) finish();
      } catch { /* Wait for the Spotify tab to finish navigating. */ }
    }
    const timer = setTimeout(() => finish(new Error('Веб-плеер Spotify не открыл страницу.')), Math.min(20_000, Math.max(50, expires - Date.now())));
    chrome.tabs.onUpdated.addListener(update);
    chrome.tabs.get(tabId).then(tab => update(tabId, {}, tab), () => finish(new Error('Вкладка Spotify была закрыта.')));
  });
}

async function openPage(path, expires) {
  if (Date.now() >= expires) throw new Error('Запрос к Spotify устарел.');
  const url = `${spotify}${path}`;
  workTab ??= (await chrome.storage.session.get('spotifyWorkTab')).spotifyWorkTab;
  let tab;
  if (workTab) {
    const previous = await chrome.tabs.get(workTab).catch(() => null);
    if (previous?.url?.startsWith(`${spotify}/`)) {
      if (previous.active) throw new Error('Вкладка Потока открыта. Переключитесь на другую вкладку.');
      tab = await chrome.tabs.update(workTab, { url });
    } else await closeWorkTab();
  }
  if (!tab) {
    tab = await chrome.tabs.create({ url, active: false });
  }
  if (!tab?.id) throw new Error('Chrome не открыл окно Spotify.');
  workTab = tab.id;
  await chrome.storage.session.set({ spotifyWorkTab: workTab });
  await waitForPage(workTab, url, expires);
  await chrome.scripting.executeScript({ target: { tabId: workTab }, files: ['player.js'] });
}
async function closeWorkTab() {
  const tab = workTab ?? (await chrome.storage.session.get('spotifyWorkTab')).spotifyWorkTab;
  workTab = undefined;
  if (!tab) return;
  const current = await chrome.tabs.get(tab).catch(() => null);
  if (!current?.active && current?.url?.startsWith(spotify+'/')) await chrome.tabs.remove(tab).catch(() => {});
  await chrome.storage.session.remove('spotifyWorkTab');
}

async function page(step, expires, args = {}) {
  // A frozen content script must not hold the extension's only job loop.
  // player.js checks the same deadline before clicks. Never race a second write.
  if (Date.now() >= expires) throw new Error('Веб-плеер Spotify не ответил.');
  const mutating = step === 'add' || step === 'addInsidePlaylist';
  if (activeJob && mutating) activeJob.mayHaveWritten = true;
  let timer;
  let response;
  try {
    response = await Promise.race([
      chrome.tabs.sendMessage(workTab, { type: 'potok-spotify', job: activeJob?.id, step, expires, args }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Веб-плеер Spotify не ответил.')), expires - Date.now());
      }),
    ]);
  } finally { clearTimeout(timer); }
  if (!response?.ok) {
    const error = new Error(response?.error || 'Веб-плеер Spotify не ответил.');
    error.code = response?.code;
    throw error;
  }
  // Only an explicit false from the in-playlist path guarantees no click.
  if (activeJob && step === 'addInsidePlaylist' && response.data === false) activeJob.mayHaveWritten = false;
  return response.data;
}

async function retryBackgroundRead(step, expires, args) {
  try { return await page(step, expires, args); }
  catch (error) {
    if (error.code !== 'spotify-hidden-scroll' || Date.now() >= expires - 2000) throw error;
  }
  return page(step, expires, args);
}

export async function execute(job) {
  const { method, data, account, expires } = job;
  const read = async (path, step, args) => {
    await openPage(path, expires);
    return page(step, expires, args);
  };
  if (method === 'profile') return read('/', 'profile');
  if (!account) throw new Error('Сначала подтвердите аккаунт Spotify в Потоке.');
  if (!['playlist', 'tracks', 'search', 'searchBatch', 'lookup', 'create', 'add'].includes(method)) throw new Error('Неизвестная операция Spotify.');
  if (method === 'searchBatch') {
    if (Date.now()<searchBlockedUntil) return {limited:true};
    const queries=data.queries;
    if (!Array.isArray(queries) || !queries.length || queries.length>8) return null;
    try {
      const tab=workTab && await chrome.tabs.get(workTab).catch(()=>null);
      if (!tab?.url?.startsWith(spotify+'/search/') || new URL(tab.url).searchParams.get('potok-read')!=='search-data')
        await openPage('/search/'+encodeURIComponent(queries[0])+'/tracks?potok-read=search-data',expires);
      const [reply]=await chrome.scripting.executeScript({
        target:{tabId:workTab}, world:'MAIN', args:[queries,expires-1500],
        func:(terms,deadline)=>window.potokSearchBatch?.(terms,deadline) ?? null
      });
      if (reply?.result?.limited) searchBlockedUntil=Number(reply.result.blockedUntil) || Date.now()+60000;
      return reply?.result ?? null;
    } catch { return null; }
  }
  if (method === 'search') {
    const path = `/search/${encodeURIComponent(data.query)}/tracks`;
    try { return await read(path, 'search', { path }); }
    catch (error) {
      if (error.code === 'search-page' || error.message === 'Веб-плеер Spotify не открыл страницу.') {
        error.code = 'search-page';
        const tab = await chrome.tabs.get(workTab).catch(() => null);
        if (tab?.url === spotify + path) await closeWorkTab();
      }
      throw error;
    }
  }
  if (method === 'lookup' && validId(data.id)) return read(`/track/${data.id}`, 'lookup', { id: data.id });
  if (method === 'create') {
    const user = await read('/', 'profile');
    if (user.userId !== account) throw new Error('В Chrome открыт другой аккаунт Spotify.');
    return page('create', expires, { name: data.name, account });
  }
  if (!validId(data.id)) throw new Error('Некорректная ссылка на плейлист Spotify.');
  const path = `/playlist/${data.id}`;
  const args = { id: data.id, account, writable: data.writable === true };
  if (method === 'playlist') return read(path, method, args);
  if (method === 'tracks') {
    await openPage(`${path}?potok-read=playlist-data`, expires);
    return retryBackgroundRead(method, expires, args);
  }
  if (!validId(data.trackId)) throw new Error('Некорректная ссылка на трек Spotify.');
  const current = workTab && await chrome.tabs.get(workTab).catch(() => null);
  const target = { id: data.id, account, writable: true };
  const destination = current && !current.active && [spotify + path, spotify + path + "?potok-read=playlist-data"].includes(current.url)
    ? await page('playlist', expires, target)
    : await read(path, 'playlist', target);
  const direct = data.query && (data.requireId || data.deferVerification)
    && await page('addInsidePlaylist', expires, { ...data, account });
  if (direct && data.deferVerification) {
    // A click is only a submission. The app reads back the batch by track ID.
    return { id: data.trackId, playlistId: data.id, submitted: true };
  }
  if (!direct) {
    await openPage(`/track/${data.trackId}`, expires);
    await page('add', expires, { ...data, name: destination.name, account });
  }
  await openPage(path, expires);
  const found = await retryBackgroundRead('contains', expires, { ...args, trackId: data.trackId });
  if (!found) throw new Error('Spotify не подтвердил запись. Поток перечитает плейлист при повторном переносе.');
  return { id: data.trackId, playlistId: data.id, added: true };
}

function listen() {
  if (loop) return;
  loop = (async () => {
    if (await reloadIfUpdated()) return;
    const { potok } = await chrome.storage.local.get('potok');
    if (!potok) return;
    for (;;) {
      if (await reloadIfUpdated()) return;
      const { potok: current } = await chrome.storage.local.get('potok');
      if (current?.token !== potok.token) return;
      const { job } = await call(potok, 'next', { version: installedVersion });
      if (!job) {
        await closeWorkTab();
        continue;
      }
      let result;
      const keepAlive = setInterval(() => { void chrome.runtime.getPlatformInfo().catch(() => {}); }, 20_000);
      activeJob = { id: job.id, config: potok, reportedAt: 0 };
      try { result = { data: await execute(job) }; }
      catch (error) {
        if (Date.now() >= job.expires) await closeWorkTab().catch(() => {});
        const code = job.method === 'add' && !activeJob.mayHaveWritten ? 'before-write' : error.code;
        result = { code, error: error.message || 'Ошибка в веб-плеере Spotify.' };
      }
      finally {
        clearInterval(keepAlive);
        activeJob = undefined;
      }
      await call(potok, 'result', { id: job.id, ...result });
    }
  })().catch(() => closeWorkTab().catch(() => {})).finally(() => { loop = undefined; });
}

// Popup only. No navigation, scrolling, page-world hooks or Spotify requests.
async function sendPreviewRows(code) {
  const youtube = code?.startsWith('ytm:');
  if (!youtube && !code?.startsWith('snapshot:')) throw Error();
  const config = parsePair(code.slice(youtube ? 4 : 9));
  const { previewOrigin } = await chrome.storage.session.get('previewOrigin');
  if (config.origin !== previewOrigin) throw Error();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const id = tab?.url?.match(/^https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/([a-zA-Z0-9]{22})\/?(?:[?#]|$)/)?.[1];
  let data = { error: true };
  if (youtube) {
    if (tab?.url?.startsWith('https://music.youtube.com/playlist?')) {
      const list = new URL(tab.url).searchParams.get('list');
      if (list && /^[\w-]{1,128}$/.test(list)) {
        const [page] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readPlaylist, args: [list] });
        if (page?.result?.id === list) data = page.result;
      }
    }
  } else if (id) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['player.js'] });
      const reply = await chrome.tabs.sendMessage(tab.id, { type: 'potok-spotify', step: 'previewRows',
        expires: Date.now() + 5000 }, { frameId: 0 });
      if (reply?.ok && reply.data?.id === id) data = reply.data;
    } catch { /* Report an unreadable source without sending browser errors. */ }
  }
  // A replacement listener on the old port must not receive plaintext.
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(config.token.match(/../g), x => parseInt(x, 16)),
    'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data)));
  const packet = btoa(Array.from([...iv, ...new Uint8Array(sealed)], byte => String.fromCharCode(byte)).join(''));
  const response = await fetch(config.origin + '/bridge/preview/snapshot', {
    method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ packet }),
  });
  return !data.error && response.ok && (await response.json()).ok === true;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const popup = !sender.tab && ['popup.html','popup.en.html'].some(file =>
    sender.url?.split(/[?#]/)[0] === chrome.runtime.getURL(file));
  if (message?.type === 'youtube-connect' && popup && message.code?.startsWith('ytm:')) {
    sendPreviewRows(message.code).then(ok => respond({ ok }), () => respond({ ok: false }));
    return true;
  }
  if (message?.type === 'youtube-connect' && popup) {
    importing++;
    void (async () => {
      const keepAlive = setInterval(() => { void chrome.runtime.getPlatformInfo().catch(() => {}); }, 20000);
      try {
        const config = parsePair(message.code);
        await chrome.storage.local.set({youtubeStatus:'Читаем плейлист…'});
        const result = await connectYoutube(config);
        await chrome.storage.local.set({ youtubeStatus: 'Передано треков: ' + result.count });
        respond({ ok: true });
      } catch (error) {
        await chrome.storage.local.set({ youtubeStatus: error.message || 'Ошибка подключения.' });
        respond({ error: error.message });
      } finally { importing--; clearInterval(keepAlive); }
    })();
    return true;
  }
  if (message?.type === 'potok-spotify-progress') {
    if (!activeJob || activeJob.id !== message.job || sender.tab?.id !== workTab
      || !/^https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\//.test(sender.url || '')) return;
    if (Date.now() - activeJob.reportedAt < 200 && message.done < message.total) return;
    activeJob.reportedAt = Date.now();
    void call(activeJob.config, 'progress', { id: activeJob.id, done: message.done, total: message.total }).catch(() => {});
    return;
  }
  if (popup && message?.type === 'preview-rows' && message.code?.startsWith('snapshot:')) {
    sendPreviewRows(message.code).then(ok => respond({ ok }), () => respond({ ok: false }));
    return true;
  }
  if (!popup || message?.type !== 'pair') return;
  void (async () => {
    try {
      if (message.code?.startsWith('preview:')) {
        const config = parsePair(message.code.slice(8));
        const response = await fetch(config.origin + '/bridge/preview/hello', {
          method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000),
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: config.token }),
        });
        const ok = response.ok && (await response.json()).ok === true;
        if (ok) await chrome.storage.session.set({ previewOrigin: config.origin });
        respond({ preview: true, ok });
        return;
      }
      const config = parsePair(message.code);
      await call(config, 'hello', { version: installedVersion });
      await chrome.storage.local.set({ potok: config });
      await chrome.alarms.create('potok-poll', { periodInMinutes: 0.5 });
      listen();
      respond({ ok: true });
    } catch (error) { respond({ error: error.message }); }
  })();
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'potok-poll') listen(); });
function startPolling() {
  void chrome.alarms.create('potok-poll', { periodInMinutes: 0.5 });
  listen();
}
chrome.runtime.onInstalled.addListener(startPolling);
chrome.runtime.onStartup.addListener(startPolling);
