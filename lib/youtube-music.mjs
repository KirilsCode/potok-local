import { parseYouTubeMusicTrack } from './parser-youtube.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { AppError, playlistUrl, sameRecording } from './tracks.mjs';

const setupError = () => new AppError('Установите библиотеку ytmusicapi по инструкции в README.', 424);
const stopped = () => new AppError('Подключение YouTube Music прервалось. Повторите попытку.', 503);

export function youtubeMusic(python, script, getHeaders) {
  let transport;
  let sequence = 0;

  function start() {
    const process = spawn(python, [script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const pending = new Map();
    const current = { process, pending };
    const lines = createInterface({ input: process.stdout });
    const finish = error => {
      if (transport === current) transport = undefined;
      for (const { reject, timer } of pending.values()) {
        clearTimeout(timer);
        reject(error);
      }
      pending.clear();
    };
    current.close = error => {
      finish(error);
      process.kill();
    };
    process.on('error', error => finish(error.code === 'ENOENT' ? setupError() : stopped()));
    process.on('exit', () => finish(stopped()));
    process.stdin.on('error', () => finish(stopped()));
    lines.on('line', line => {
      let data;
      try { data = JSON.parse(line); }
      catch { return current.close(stopped()); }
      if (data.status === 424) return current.close(setupError());
      const request = pending.get(data.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(data.id);
      if (data.error) request.reject(new AppError(data.error, data.status));
      else request.resolve(data.value);
    });
    return current;
  }

  function request(current, operation, args) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => current.close(stopped()), 120_000);
      current.pending.set(id, { resolve, reject, timer });
      current.process.stdin.write(JSON.stringify({ id, operation, args }) + '\n');
    });
  }

  async function call(operation, args = {}) {
    const headers = getHeaders();
    if (!headers) throw new AppError('Подключите YouTube Music через Chrome.', 401);
    const current = transport ??= start();
    if (current.headers !== headers) {
      current.headers = headers;
      current.session = request(current, 'session', { headers }).catch(error => {
        if (transport === current) current.close(error);
        throw error;
      });
    }
    await current.session;
    return request(current, operation, args);
  }

  const withUrl = item => ({ ...item, url: playlistUrl('youtube', item.id) });
  return {
    connect(copied) {
      return request(transport ??= start(), 'connect', { copied });
    },
    close() {
      transport?.close(stopped());
    },
    provider: {
      async playlists() {
        return (await call('playlists')).map(withUrl);
      },
      async playlist(id, writable) {
        return withUrl(await call('playlist', { id, writable }));
      },
      async tracks(id, { onProgress, verifyOnly } = {}) {
        const {items, count} = await call('tracks', { id });
        if (!Array.isArray(items)) throw new AppError('Не удалось прочитать плейлист.',502);
        onProgress?.(items.length, verifyOnly ? undefined : count, 'youtube-music');
        return items.map((item,i) => parseYouTubeMusicTrack(item,i+1));
      },
      async search(track) {
        const query = [track.title, track.artist?.split(';')[0]].filter(Boolean).join(' ').slice(0, 240);
        const songs = await call('search', { query, filter: 'songs' });
        if (songs.some(item => sameRecording(track, item))) return songs.map(item => parseYouTubeMusicTrack(item));
        const videos = await call('search', { query, filter: 'videos' });
        const items = new Map(songs.map(track => [track.id, track]));
        for (const video of videos) if (!items.has(video.id)) items.set(video.id, video);
        return [...items.values()].map(item => parseYouTubeMusicTrack(item));
      },
      lookup(id) {
        return call('lookup', { id }).then(item => item ? parseYouTubeMusicTrack(item) : null);
      },
      async create(name) {
        return withUrl(await call('create', { name }));
      },
      async add(id, ids, added, _unverified, context) {
        for (let offset = 0; offset < ids.length; offset += 50) {
          const chunk = ids.slice(offset, offset + 50);
          context?.beforeWrite(...chunk);
          const batch = await call('add', { id, ids: chunk });
          for (const value of batch.added) added(value);
          if (!batch.confirmed) throw new AppError('YouTube Music добавил часть треков. Продолжите перенос.', 409);
        }
      },
    },
  };
}
