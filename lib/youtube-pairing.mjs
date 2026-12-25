import { randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from './tracks.mjs';

export function youtubePairing(origin) {
  let pending;
  return {
    start() {
      const token = randomBytes(24).toString('hex');
      pending = { token, expires: Date.now() + 300_000 };
      pending.id = randomBytes(16).toString('hex');
      return { id: pending.id, code: `${origin}#${token}` };
    },
    consume(header, data) {
      if (!pending || pending.expires < Date.now() || typeof header !== 'string'
        || !/^Bearer [a-f0-9]{48}$/.test(header)
        || !timingSafeEqual(Buffer.from(header), Buffer.from(`Bearer ${pending.token}`))) {
        throw new AppError('Код подключения устарел. Создайте новый код.', 401);
      }
      if (pending.data) throw new AppError('Код уже использован.',409);
      const {tracks,name,total} = data;
      if (!Array.isArray(tracks) || !tracks.length || tracks.length > 20000 ||
          (total && total !== tracks.length) || tracks.some(t=> !t || typeof t.id !== 'string' || !/^[\w-]{11}$/.test(t.id)
          || ![t.title,t.artist].every(v=>typeof v==='string' && v.trim()) || typeof t.album !== 'string'
          || !Number.isSafeInteger(t.duration) || t.duration<0)) throw new AppError('Проверьте список треков.');
      pending.data = {name:String(name || 'YouTube Music').slice(0,100), total:total || 0,
        tracks:tracks.map(({id,title,artist,album,duration})=>({id,title,artist,album,duration}))};
      return {count:tracks.length};
    },
    take(id) {
      if (!pending || pending.id !== id || pending.expires < Date.now()) throw new AppError('Запрос устарел. Повторите импорт.',409);
      if (!pending.data) return {waiting:true};
      const data = pending.data;
      pending = undefined;
      return data;
    },
  };
}
