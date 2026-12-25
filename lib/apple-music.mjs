import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { AppError } from './tracks.mjs';

export function appleLink(input) {
  const invalid = new AppError('Вставьте публичную ссылку на плейлист music.apple.com.');
  if (typeof input !== 'string' || input.length > 4096 || !URL.canParse(input)) throw invalid;
  const url = new URL(input);
  const match = url.pathname.match(/^\/[a-z]{2}\/playlist\/(?:[^/]+\/)?(pl\.[\w.-]+)\/?$/i);
  if (url.origin !== 'https://music.apple.com' || url.username || url.password || !match) throw invalid;
  url.search = '?l=ru';
  url.hash = '';
  return { url, id: match[1] };
}

export function parseApplePage(html, id) {
  const raw = html.match(/<script\b[^>]*\bid=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
  let page;
  try {
    page = JSON.parse(raw).data.find(page => page.data?.sections?.some(s => s.id === 'track-list - ' + id))?.data;
  } catch {}
  const section = key => page?.sections?.find(s => s.id === key + ' - ' + id)?.items;
  const items = section('track-list');
  const name = section('playlist-detail-header-section')?.[0]?.title;
  const footer = section('track-list-footer-section')?.[0]?.description || '';
  if (!items?.length || !name) throw new AppError('Apple Music не показал плейлист. Проверьте публичную ссылку.');
  const count = footer.match(/(?:песен|песни|песня|треков):\s*([\d\s]+)/i)?.[1]
    || footer.match(/([\d,\s]+)\s+(?:songs?|пес(?:ни|ен|ня)|піс(?:ень|ні|ня))/i)?.[1];
  const total = Number(count?.replace(/\D/g, ''));
  const next = page.nextIntent?.url;
  if (page.nextIntent && (!next || page.nextIntent.id !== id)) throw incomplete();
  if ((!next && total !== items.length) || total < items.length) throw new AppError('Apple Music показал ' + items.length +
    (total ? ' из ' + total : '') + ' треков. Полноту списка подтвердить не удалось.');
  const tracks = items.map((item, index) => {
    const id = item.contentDescriptor?.identifiers?.storeAdamID;
    const artist = item.subtitleLinks?.map(link => link.title).filter(Boolean).join('; ') || item.artistName;
    if (!item.title || !artist || !/^\d+$/.test(id)) throw new AppError('Не удалось прочитать трек №' + (index + 1) + ' в Apple Music.');
    return { id: String(id), title: item.title, artist, album: item.tertiaryLinks?.[0]?.title || '',
      duration: Number(item.duration) || 0 };
  });
  return { name, tracks, next, expected: total > tracks.length ? total : undefined };
}

const incomplete = () => new AppError('Apple Music не загрузил все страницы. Повторите чтение плейлиста.', 502);

function checkNext(next, url, count) {
  const page = new URL(next, url);
  const [, region] = url.pathname.split('/');
  const id = url.pathname.split('/').filter(Boolean).at(-1);
  if (page.origin !== url.origin || page.pathname !== `/v1/catalog/${region}/playlists/${id}/tracks`
      || page.searchParams.get('offset') !== String(count)) throw incomplete();
}

async function* renderPages(url, initial) {
  const python = process.env.POTOK_APPLE_PYTHON || fileURLToPath(new URL('../.data/apple-venv/bin/python', import.meta.url));
  const script = fileURLToPath(new URL('apple-pages.py', import.meta.url));
  const child = spawn(python, [script, url.href], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 300000 });
  const result = new Promise(resolve => {
    child.once('error', () => resolve(-1));
    child.once('close', resolve);
  });
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const page = JSON.parse(line);
      if (page.firstIds) {
        if (page.firstIds.length !== initial.length || initial.some((t, i) => String(t.id) !== page.firstIds[i])) {
          throw new AppError('Плейлист Apple Music изменился при загрузке. Повторите чтение.');
        }
      } else yield page;
    }
    const code = await result;
    if (code === -1 || code === 2) throw new AppError('Установите Playwright и Google Chrome по инструкции Apple Music в README.', 424);
    if (code !== 0) throw incomplete();
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

export async function completeApplePlaylist(first, url, pages, onProgress = () => {}) {
  const { name, expected } = first;
  const tracks = [...first.tracks];
  let next = first.next;
  onProgress(tracks.length, expected);
  if (next) checkNext(next, url, tracks.length);
  for await (const page of pages) {
    if (!next || page.offset !== tracks.length || !Array.isArray(page.tracks) || !page.tracks.length) throw incomplete();
    if (page.tracks.some(t => !/^\d+$/.test(t.id) || !t.title || !t.artist)) throw incomplete();
    tracks.push(...page.tracks);
    if (tracks.length > 10000) throw new AppError('Допустимо до 10 000 строк в одном CSV.');
    next = page.next;
    if (next) checkNext(next, url, tracks.length);
    onProgress(tracks.length, expected);
  }
  if (next || expected && expected !== tracks.length) throw incomplete();
  return { name, tracks };
}

export async function applePlaylist(input, onProgress) {
  const { url, id } = appleLink(input);
  let html;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'error' });
    if (!response.ok) throw new Error();
    html = await response.text();
  } catch {
    throw new AppError('Не удалось открыть ссылку Apple Music. Проверьте доступ к плейлисту.', 502);
  }
  const first = parseApplePage(html, id);
  try {
    return await completeApplePlaylist(first, url, first.next ? renderPages(url, first.tracks) : [], onProgress);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw incomplete();
  }
}
