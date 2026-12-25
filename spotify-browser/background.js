import { connectYoutube } from './youtube-connect.js';

const spotify = 'https://open.spotify.com';
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9]{22}$/.test(id);
let loop;
let workTab;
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
      const window = await chrome.windows.get(previous.windowId);
      if (window.state === 'minimized') await chrome.windows.update(window.id, { state: 'normal', focused: false });
      tab = await chrome.tabs.update(workTab, { url });
    } else await closeWorkTab();
  }
  if (!tab) {
    // Let Spotify render in its own window before requesting focus.
    const window = await chrome.windows.create({ url, type: 'popup', focused: false, width: 900, height: 740 });
    [tab] = window.tabs || await chrome.tabs.query({ windowId: window.id });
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
  await chrome.tabs.remove(tab).catch(() => {});
  await chrome.storage.session.remove('spotifyWorkTab');
}

async function page(step, expires, args = {}) {
  const response = await chrome.tabs.sendMessage(workTab, { type: 'potok-spotify', job: activeJob?.id, step, expires, args });
  if (!response?.ok) {
    const error = new Error(response?.error || 'Веб-плеер Spotify не ответил.');
    error.code = response?.code;
    throw error;
  }
  return response.data;
}

async function retryWithVisibleWindow(step, expires, args) {
  try { return await page(step, expires, args); }
  catch (error) {
    if (error.code !== 'spotify-hidden-scroll' || Date.now() >= expires - 2000) throw error;
  }
  const tab = await chrome.tabs.get(workTab);
  const previous = await chrome.windows.getLastFocused();
  await chrome.windows.update(tab.windowId, { focused: true });
  try { return await page(step, expires, args); }
  finally {
    const worker = await chrome.windows.get(tab.windowId).catch(() => null);
    if (worker?.focused && previous.id != null && previous.id !== worker.id) {
      await chrome.windows.update(previous.id, { focused: true }).catch(() => {});
    }
  }
}

export async function execute(job) {
  const { method, data, account, expires } = job;
  const read = async (path, step, args) => {
    await openPage(path, expires);
    return page(step, expires, args);
  };
  if (method === 'profile') return read('/', 'profile');
  if (!account) throw new Error('Сначала подтвердите аккаунт Spotify в Потоке.');
  if (!['playlist', 'tracks', 'search', 'lookup', 'create', 'add'].includes(method)) throw new Error('Неизвестная операция Spotify.');
  if (method === 'search') return read(`/search/${encodeURIComponent(data.query)}/tracks`, 'search');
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
    return retryWithVisibleWindow(method, expires, args);
  }
  if (!validId(data.trackId)) throw new Error('Некорректная ссылка на трек Spotify.');
  const destination = await read(path, 'playlist', { id: data.id, account, writable: true });
  await openPage(`/track/${data.trackId}`, expires);
  await retryWithVisibleWindow('add', expires, { ...data, name: destination.name, account });
  await openPage(path, expires);
  const found = await retryWithVisibleWindow('contains', expires, { ...args, trackId: data.trackId });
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
      catch (error) { result = { error: error.message || 'Ошибка в веб-плеере Spotify.' }; }
      finally {
        clearInterval(keepAlive);
        activeJob = undefined;
      }
      await call(potok, 'result', { id: job.id, ...result });
    }
  })().catch(() => closeWorkTab().catch(() => {})).finally(() => { loop = undefined; });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const popup = !sender.tab && ['popup.html','popup.en.html'].some(file =>
    sender.url?.split(/[?#]/)[0] === chrome.runtime.getURL(file));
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
  if (!popup || message?.type !== 'pair') return;
  void (async () => {
    try {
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
