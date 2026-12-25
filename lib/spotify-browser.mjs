import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AppError, playlistUrl } from './tracks.mjs';

const spotifyId = value => typeof value === 'string' && /^[a-zA-Z0-9]{22}$/.test(value);
const userId = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,120}$/.test(value);
const notConnected = 'Подключите расширение «Поток для Spotify» в Chrome.';

export function spotifyBrowser(getConfig, setConfig, getAccount) {
  const pending = new Map();
  let waiter;
  let lastSeen = 0;
  let handshake;

  function checkToken(header) {
    const token = getConfig()?.token;
    if (!token || typeof header !== 'string' || !/^Bearer [0-9a-f]{48}$/.test(header) ||
      !timingSafeEqual(Buffer.from(header), Buffer.from(`Bearer ${token}`))) {
      throw new AppError('Код подключения устарел. Создайте новый код в Потоке.', 401);
    }
  }
  function deliver() {
    const job = [...pending.values()].find(item => !item.sent);
    if (!job || !waiter) return;
    job.sent = true;
    waiter({ id: job.id, method: job.method, data: job.data, account: job.account, expires: job.expires });
  }
  function cancel() {
    for (const job of pending.values()) job.finish(new AppError('Подключение Spotify изменилось.', 409));
    waiter?.(null);
    lastSeen = 0;
    handshake = undefined;
  }
  function start(origin) {
    cancel();
    const token = randomBytes(24).toString('hex');
    setConfig({ ...getConfig(), token });
    return { code: `${origin}#${token}` };
  }
  function hello(header) {
    checkToken(header);
    lastSeen = Date.now();
  }
  async function next(header) {
    hello(header);
    waiter?.(null);
    return new Promise(resolve => {
      const finish = result => { clearTimeout(timer); waiter = undefined; resolve(result); };
      const timer = setTimeout(finish, 18_000, null);
      waiter = finish;
      deliver();
    });
  }
  function result(header, { id, error, data }) {
    hello(header);
    const job = pending.get(id);
    if (!job?.sent) return;
    job.finish(typeof error === 'string' ? new AppError(error.slice(0, 400), 409) : null, data);
  }
  function progress(header, { id, done, total }) {
    hello(header);
    const job = pending.get(id);
    if (!job?.sent || !job.onProgress || !Number.isSafeInteger(done) || !Number.isSafeInteger(total)
      || done < (job.done ?? 0) || total < done) return;
    job.done = done;
    job.onProgress(done, total);
  }
  function request(method, data = {}, account = getAccount()?.userId, onProgress) {
    if (!getConfig()?.token || Date.now() - lastSeen > 45_000) throw new AppError(notConnected, 409);
    if (pending.size >= 24) throw new AppError('Поток уже выполняет несколько запросов к Spotify.', 409);
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const finish = (error, value) => {
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(error);
        else resolve(value);
      };
      const expires = Date.now() + (method === 'tracks' ? 150_000 : 55_000);
      const timer = setTimeout(finish, expires - Date.now(), new AppError('Spotify не ответил вовремя. Повторите операцию. Перед записью Поток перечитает плейлист.', 503));
      pending.set(id, { id, method, data, account, expires, finish, onProgress });
      deliver();
    });
  }
  async function profile() {
    if (handshake) throw new AppError('Проверка входа в Spotify уже запущена.', 409);
    handshake = request('profile', {}, null);
    try {
      const value = await handshake;
      if (!userId(value?.userId)) throw new AppError('Поток не смог распознать аккаунт Spotify.');
      const current = getAccount();
      if (current && current.userId !== value.userId) throw new AppError('Отключите прежний аккаунт Spotify перед сменой пользователя.', 409);
      return { userId: value.userId, name: String(value.name || value.userId).slice(0, 150), kind: 'browser' };
    } finally { handshake = undefined; }
  }
  async function playlist(id, writable = false) {
    if (!spotifyId(id)) throw new AppError('Нужна ссылка на плейлист Spotify.');
    const value = await request('playlist', { id, ...(writable ? { writable } : {}) });
    if (value?.id !== id || typeof value.name !== 'string' || !value.name.trim()) {
      throw new AppError('Поток не смог прочитать этот плейлист Spotify.', 404);
    }
    const canWrite = Boolean(value.owner && value.owner === getAccount()?.userId);
    if (writable && !canWrite) throw new AppError('Для записи выберите плейлист, созданный в подключённом аккаунте Spotify.', 403);
    return { id, name: value.name, count: Number.isInteger(value.count) ? value.count : null, url: playlistUrl('spotify', id), writable: canWrite };
  }
  function remember(item) {
    const config = getConfig();
    if (!config?.token || getAccount()?.kind !== 'browser') throw new AppError('Подключение Spotify изменилось.', 409);
    const entries = config.playlists || [];
    setConfig({ ...config, playlists: [...entries.filter(entry => entry.id !== item.id), item] });
    return item;
  }
  async function register(url, writable = false) {
    const id = typeof url === 'string' && url.trim().match(/^(?:https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/|spotify:playlist:)([a-zA-Z0-9]{22})(?:[/?#].*)?$/)?.[1];
    if (!id) throw new AppError('Вставьте полную ссылку open.spotify.com/playlist/…');
    return remember(await playlist(id, writable));
  }
  const cleaned = value => typeof value === 'string' ? value.slice(0, 500) : '';
  function track(entry) {
    if (!entry || !spotifyId(entry.id)) return { title: cleaned(entry?.title) || 'Недоступный трек', artist: '', unavailable: true };
    return { id: entry.id, title: cleaned(entry.title), artist: cleaned(entry.artist), album: cleaned(entry.album),
      duration: Number.isFinite(entry.duration) ? entry.duration : 0, ...(entry.unavailable === true && { unavailable: true }) };
  }
  const provider = {
    searchRevision: 1,
    async playlists() { return getConfig()?.playlists || []; },
    playlist,
    async tracks(id, { onProgress } = {}) {
      const value = await request('tracks', { id }, undefined, onProgress);
      const network = value?.via === 'network';
      const tracks = network ? value.tracks : value;
      if (!Array.isArray(tracks)) throw new AppError('Поток не смог прочитать список треков Spotify.');
      if (network) onProgress?.(tracks.length, tracks.length, 'network');
      return tracks.map(track);
    },
    async search(source) {
      const input = source.alternative || source;
      const query = [input.title, input.artist?.split(';')[0]].filter(Boolean).join(' ').slice(0, 220);
      const items = await request('search', { query });
      if (!Array.isArray(items)) throw new AppError('Поток не смог прочитать результаты поиска Spotify.');
      return items.map(track).filter(item => item.id);
    },
    async lookup(id) {
      if (!spotifyId(id)) return null;
      const item = track(await request('lookup', { id }));
      return item.id === id ? item : null;
    },
    async create(name) {
      const item = await request('create', { name });
      if (!spotifyId(item?.id) || item?.owner !== getAccount()?.userId || typeof item.name !== 'string' || item.name !== name) {
        throw new AppError('Spotify не подтвердил создание плейлиста. Проверьте медиатеку перед повтором.');
      }
      return remember({ id: item.id, name, count: 0, url: playlistUrl('spotify', item.id), writable: true });
    },
    async add(id, ids, added, unverified) {
      if (!spotifyId(id) || !ids.every(spotifyId)) throw new AppError('Некорректный трек или плейлист Spotify.');
      if (getConfig()?.playlists?.some(item => item.id === id && item.writable === false)) {
        throw new AppError('Добавлять треки можно в свои плейлисты Spotify.', 403);
      }
      for (const trackId of ids) {
        let write;
        try { write = await request('add', { id, trackId }); }
        catch (error) {
          const trackError = /^(Spotify не подтвердил запись\.|Spotify не показал (меню выбранного трека|список треков|нужный плейлист в меню добавления|команду добавления в плейлист)\.|В скрытом окне Spotify не подгрузил строки альбома\.|Страница выбранного трека изменилась|Spotify показал \d+ из \d+ треков\.)/;
          if (!unverified || !trackError.test(error.message)) throw error;
          unverified(trackId, error);
          continue;
        }
        if (write?.id !== trackId || write?.playlistId !== id) throw new AppError('Spotify не подтвердил добавление трека.');
        if (write.added) added(trackId);
      }
    },
  };
  return { start, cancel, hello, next, result, progress, profile, register, provider, online: () => Date.now() - lastSeen < 45_000 };
}
