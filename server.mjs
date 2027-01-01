import { isDeepStrictEqual } from 'node:util';
import { draftSchema, upgradeDrafts, validateReview } from './lib/draft-review.mjs';
import { manualSearch, priorSearches, fillBatch, supportsBatch } from './lib/spotify-search.mjs';
import { syncQueueLimit, writeCheckpoints } from './lib/write-checkpoint.mjs';
import { checkpoints } from './lib/checkpoints.mjs';
import { writingProgress, matchingProgress, timedSearch, resolvePosition, searchQueue, checkStop } from './lib/recovery.mjs';
import { reconcileSelections, verifyDestination, readPlaylist, snapshotRows, transferReport, diagnosticSummary } from './lib/potok-engine.mjs';
import { applePlaylist, appleLink } from './lib/apple-music.mjs';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, youtubePlaylistId, spotifyId, youtubeId, encodeCsv, matchReason, other, parseCsv, providers, rankCandidates, serviceNames, trackUrl } from './lib/tracks.mjs';
import { configureGoogleDesktop, spotifyErrorEnglish, authorize, cancelAuthorization, configured, exchange, makeProvider } from './lib/providers.mjs';
import { defaultDemo, demoProvider } from './lib/demo.mjs';
import { readWithRetry, appendTracks, indexDestination, primeSearches, resolveTrack, searchKey, summarize, validateName } from './lib/operations.mjs';
import { spotifyBrowser } from './lib/spotify-browser.mjs';
import { youtubeMusic } from './lib/youtube-music.mjs';
import { youtubePairing } from './lib/youtube-pairing.mjs';

const nativeDemo = process.argv.includes('--native-demo');
const root = dirname(fileURLToPath(import.meta.url));
const version = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version;
const port = Number(process.env.PORT || 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Проверьте PORT в .env.');
const origin = `http://127.0.0.1:${port}`;
const youtubePair = youtubePairing(origin);
let native;
if (process.argv.includes('--native-accounts')) {
  if (nativeDemo || process.versions.electron) throw new Error('Conflicting native modes');
  const { nativeSession } = await import('./lib/native-session.mjs');
  native = await nativeSession();
}
const dataDir = native?.profile ?? resolve(process.env.POTOK_DATA_DIR || resolve(root, '.data'));
const journal = checkpoints(dataDir);
const writes = writeCheckpoints(dataDir, Boolean(native));
const interruptedWrites = [];
const dataFile = resolve(dataDir, 'state.json');
const day = 86_400_000;
const searchBatchSize = 8;
const matchingRevision = 3;
const draftLifetime = 14 * day;
const hours = [0, 1, 6, 24];
const intervals = new Map(hours.map(value => [value, value * 3_600_000]));
const syncModes = ['both', 'spotify', 'youtube'];
const drafts = new Map();
const exports = new Map();
const active = new Set();
const initial = {
  accounts: {}, demo: defaultDemo(), pairs: [
    { id: 'demo-night', demo: true, playlists: { spotify: 'sp-night', youtube: 'yt-night' },
      names: { spotify: 'Ночное радио', youtube: 'Ночное радио' }, mode: 'both', hours: 0 },
    { id: 'demo-city', demo: true, playlists: { spotify: 'sp-city', youtube: 'yt-city' },
      names: { spotify: 'Город в движении', youtube: 'Город в движении' }, mode: 'spotify', hours: 0 },
  ],
};
let db = initial;
try { db = JSON.parse(readFileSync(dataFile, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
db.drafts ??= {};
const upgradedDrafts = upgradeDrafts(db, dataDir);
for (const saved of Object.values(db.drafts)) {
  const draft = { ...saved, searches: new Map(saved.searches) };
  if (draft.status === 'preparing' || draft.status === 'applying') {
    if (draft.status === 'preparing') journal.restore(draft);
    if (draft.status === 'applying' && !draft.stopRequested && !draft.demo && draft.writePlan) {
      const snapshot = writes.load(draft);
      if (snapshot) {
        draft.pendingIds = [...new Set([...(draft.pendingIds || []), ...snapshot.attempted])];
        if (!draft.writePlan.resumed && snapshot.at <= Date.now() && snapshot.at >= Date.now() - 15 * 60_000)
          interruptedWrites.push({ draft, snapshot });
      }
    }
    delete draft.stopRequested;
    recordEvent(draft, { status: "interrupted", targetId: draft.target?.id });
    draft.creationUnconfirmed = draft.status === 'applying' && draft.progress?.phase === 'creating' && !draft.target?.id;
    draft.status = draft.status === 'preparing' ? (draft.tracks && draft.rows.length === draft.total ? 'ready' : 'paused') : 'partial';
    draft.error = draft.creationUnconfirmed
      ? 'Проверьте, создался ли плейлист. Начните новый перенос и выберите этот плейлист, если он появился.'
      : 'Работа остановилась при перезапуске. Продолжите с сохранённого места.';
    db.drafts[draft.id] = { ...draft, searches: saved.searches };
  } else if (draft.status === 'ready' && !draft.matchingRevision) {
    // Reuse cached candidates before any writes. Explicit selections still take priority.
    for (const [index, row] of draft.rows.entries()) {
      if (row.status !== 'review' || row.match || Object.hasOwn(draft.choices || {}, index) || !row.options.length) continue;
      const { match } = rankCandidates(row.track, row.options, draft.dest);
      if (match && matchReason(row.track, match) === 'credits') {
        row.match = match;
        row.status = 'matched';
      }
    }
    draft.matchingRevision = matchingRevision;
    db.drafts[draft.id] = { ...draft, searches: saved.searches };
  }
  drafts.set(draft.id, draft);
}

function save() {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const temp = `${dataFile}.tmp`;
  writeFileSync(temp, JSON.stringify(db), { mode: 0o600, flush: true });
  renameSync(temp, dataFile);
}
function recordEvent(draft, values) {
  (draft.events ??= []).push({ at: Date.now(), phase: draft.progress?.phase, ...values });
}
function saveDraft(draft) {
  if (['paused','partial','ready','done'].includes(draft.status) && draft.events?.at(-1)?.status !== draft.status)
    recordEvent(draft, { status: draft.status, error: draft.error, processed: draft.rows.length,
      added: draft.added, track: draft.progress?.track, targetId: draft.target?.id || draft.targetId });
  db.drafts[draft.id] = { ...draft, searches: [...draft.searches] };
  save();
  journal.clear(draft);
}
function reject(condition, message, status = 400) {
  if (condition) throw new AppError(message, status);
}
const providerKey = value => {
  reject(!providers.includes(value), 'Выберите музыкальный сервис.');
  return value;
};
const clients = Object.fromEntries(providers.map(provider => [provider, {
  live: makeProvider(provider, () => db.accounts[provider], account => { db.accounts[provider] = account; save(); }),
  demo: demoProvider(provider, () => db.demo, save),
}]));
let extensionVersion;
const webSpotify = spotifyBrowser(() => db.spotifyBrowser, config => { db.spotifyBrowser = config; save(); }, () => db.accounts.spotify, () => extensionVersion);
const webYoutube = youtubeMusic(process.env.POTOK_YTMUSIC_PYTHON || resolve(root, '.data/ytmusic-venv/bin/python'),
  resolve(root, 'lib/youtube-music.py'), () => db.youtubeMusic?.headers);
const accountFor = provider => (provider === 'youtube' && db.youtubeMusic) || db.accounts[provider];
function api(provider, demo) {
  if (!demo && provider === 'spotify' && db.accounts.spotify?.kind === 'browser') return webSpotify.provider;
  if (!demo && provider === 'youtube' && db.youtubeMusic) return webYoutube.provider;
  return clients[providerKey(provider)][demo ? 'demo' : 'live'];
}
const userIds = () => Object.fromEntries(providers.map(provider => [provider, accountFor(provider)?.userId]));
const labelError = error => {
  if (error instanceof AppError) return error.message;
  if (!native) console.error(error);
  return 'Произошла ошибка. Повторите попытку.';
};
const englishErrors = new Map([
  ['Состав плейлиста изменился во время чтения. Повторите чтение.', 'The playlist changed while being read. Read it again.'],
  ['Есть одноимённые плейлисты. Для выбора по ID обновите расширение «Поток» до 1.9.12 или новее.', 'Multiple playlists share this name. Update the Potok extension to 1.9.12 or later to select by ID.'],
  ['Spotify ограничил частоту поиска. Повторите позже.', 'Spotify limited search requests. Try again later.'],
  ['Spotify не показал однозначный плейлист. Дайте плейлисту назначения уникальное название.', 'Spotify could not distinguish playlists. Give the destination a unique name.'],
  ['Перенос остановлен. Прогресс сохранён.', 'Transfer stopped. Progress saved.'],
  ['Проверка остановлена. Прогресс сохранён.', 'Check stopped. Progress saved.'],
  ['Поиск не отвечает. Проверьте подключение и повторите ошибки.', 'Search is not responding. Check the connection and retry failed searches.'],
  ['Проверьте, создался ли плейлист. Начните новый перенос и выберите этот плейлист, если он появился.', 'Check whether the playlist was created. Start a new transfer and select that playlist if it appeared.'],
  ['Работа остановилась при перезапуске. Продолжите с сохранённого места.', 'Potok restarted during this transfer. Resume from the saved checkpoint.'],
  ['Размер плейлиста изменился. Обновите список.', 'Playlist size changed. Refresh the list and retry.'],
  ['Не все треки подтверждены. Проверьте отчёт.', 'Some tracks could not be verified. Check the report.'],
  ['Предпросмотр истёк. Запустите проверку повторно.', 'Preview expired. Check matches again.'],
  ['Проверьте направление и расписание.', 'Check the sync direction and schedule.'],
  ['Подключите исходные аккаунты.', 'Reconnect the accounts used to link these playlists.'],
  ['Эти плейлисты уже связаны.', 'These playlists are already linked.'],
  ['Дождитесь завершения текущей операции.', 'Wait for the current operation to finish.'],
  ['Дождитесь окончания синхронизации.', 'Wait for sync to finish.'],
  ['Получена только часть плейлиста. Повторите чтение.', 'Only part of this playlist loaded. Try reading it again.'],
  ['Плейлист не найден.', 'Playlist not found.'],
  ['Обработанная часть перенесена. Продолжите проверку оставшихся треков.', 'Matched tracks transferred. Continue reviewing the remaining tracks.'],
  ['Подключите расширение «Поток для Spotify» в Chrome.', 'Connect the “Potok for Spotify” extension in Chrome.'],
  ['Подключите Spotify через расширение Chrome.', 'Connect Spotify through the Chrome extension.'],
  ['Подключите YouTube Music через Chrome.', 'Connect YouTube Music through Chrome.'],
  ['Выберите музыкальный сервис.', 'Select a music service.'],
  ['Выберите плейлист.', 'Select a playlist.'],
  ['Проверьте выбранные треки.', 'Check the selected tracks.'],
  ['Ошибка подключения.', 'Connection error.'],
  ['Маршрут не найден.', 'Route not found.'],
  ['Страница не найдена.', 'Page not found.'],
]);
const localizedError = (error, language) =>
  language !== 'en' || !/[а-яё]/i.test(error) ? error :
    error.startsWith('Spotify не подтвердил запись: ') ? error.replace('Spotify не подтвердил запись: ', 'Spotify could not confirm these additions: ').replace(/ и ещё (\d+)\.$/, ' and $1 more.') :
    /^Получено \d+ из \d+ треков/.test(error) ? error.replace(/Получено (\d+) из (\d+) треков.*/, 'Read $1 of $2 tracks. Retry or export available tracks to CSV.') :
    /^В строке трека №\d+ больше полей/.test(error) ? error.replace(/^В строке трека №(\d+).*$/, 'Track row $1 has more fields than the CSV header. Check delimiters and quotes.') :
    spotifyErrorEnglish(error) ?? englishErrors.get(error) ?? (/квот|лимит запросов/i.test(error) ? 'Request limit reached. Try again after the quota resets.'
      : /сесси|подключите|авторизац/i.test(error) ? 'Check your connection in Accounts and reconnect the service.'
      : /плейлист/i.test(error) ? 'Playlist operation failed. Check access to the playlist and try again.'
      : 'Operation failed. Check your connection and try again.');
function englishResponse(value, demo, key = '') {
  if (Array.isArray(value)) return value.map(item => englishResponse(item, demo, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) =>
    [field, englishResponse(item, demo, field)]));
  if (typeof value !== 'string') return value;
  if (key === 'name' && / — \d+ из \d+$/.test(value)) return value.replace(/ из (\d+)$/, ' of $1');
  if (key === 'error' || key === 'errors' || key === 'writeProblem') return localizedError(value, 'en');
  return demo && ['name', 'spotify', 'youtube', 'sourceName', 'targetName'].includes(key) ? localizedName(value, 'en') : value;
}
const englishDemoNames = new Map([
  ['Ночное радио', 'Night Radio'],
  ['Город в движении', 'City in Motion'],
  ['Тихий час', 'Quiet Hour'],
  ['Воскресное утро', 'Sunday Morning'],
  ['Демо-библиотека', 'Demo library'],
  ['Плейлист', 'Playlist'],
]);
const localizedName = (name, language) =>
  language === 'en' ? englishDemoNames.get(name) || name : name;

let powerManager;
export function setPowerManager(manager) { powerManager = manager; }

function startJob(demo, task) {
  reject(active.has(demo), 'Дождитесь завершения текущей операции.', 409);
  const blocker = !demo && powerManager?.start('prevent-app-suspension');
  active.add(demo);
  void (async () => {
    try { await task(); }
    catch (error) { labelError(error); }
    finally {
      active.delete(demo);
      if (Number.isInteger(blocker)) powerManager.stop(blocker);
    }
  })();
}
async function availablePlaylist(provider, id, demo, writable = false, client = api(provider, demo)) {
  if (provider === 'youtube' && client === webYoutube.provider && /^[A-Za-z0-9_-]{2,100}$/.test(id)) {
    const item = await client.playlist(id, writable);
    reject(item.id !== id, 'YouTube Music вернул другой плейлист.', 409);
    return item;
  }
  const playlist = (await client.playlists()).find(item => item.id === id);
  reject(!playlist, `Плейлист не найден среди ваших списков в ${serviceNames[provider]}.`, 404);
  return client.playlist ? client.playlist(id, writable) : playlist;
}
function reportProgress(job, phase, provider, done = 0, total, track) {
  job.progress = { phase, track: track && [track.title, track.artist].filter(Boolean).join(' — '), provider, done, total: Number.isSafeInteger(total) && total > 0 && total >= done ? total : undefined };
}
async function readTracks(job, provider, playlist, demo, client = api(provider, demo)) {
  let method;
  const update = (done, total = playlist.count, via = method, received, retrying) => {
    method = via;
    if (received) job.lastReadAt = Date.now();
    reportProgress(job, retrying ? 'retrying' : 'reading', provider, done, total);
    if (method) job.progress.via = method;
  };
  return readPlaylist(client, playlist, update);
}
function nameForDraft(source, dest) {
  return [...source].slice(0, dest === 'youtube' ? 150 : 100).join('');
}

function publicTrack(track, provider, demo) {
  const { id, title, artist, artists, album, duration, isrc, alternative, explicit } = track;
  return { id, title, artist, artists, album, duration, isrc, alternative, explicit, unavailable: track.unavailable,
    url: !demo && id && (provider === 'apple' || providers.includes(provider)) ? trackUrl(provider, id) : undefined };
}
const canResumeDraft = draft => draft.status === 'paused' && !(draft.tracks && draft.rows.length >= draft.total);
const connectionRecovery = new Map([
  ...providers.flatMap(provider => [
    [`Подключите ${serviceNames[provider]}.`, provider],
    [`Подключите ${serviceNames[provider]} заново.`, provider],
  ]),
  ['Подключите расширение «Поток для Spotify» в Chrome.', 'spotify'],
  ['Подключите Spotify через расширение Chrome.', 'spotify'],
  ['Подключите YouTube Music через Chrome.', 'youtube'],
]);
function visibleDraft(draft) {
  const { id, status, error, source, dest, name, target, total, rows, added, progress } = draft;
  return { events: draft.events, stopRequested: draft.stopRequested, writeProgress: draft.writeProgress,
    sourceExpected: draft.sourceExpected ?? draft.partialSource?.expected,
    sourceReceived: draft.tracks?.length ?? draft.partialSource?.tracks.length,
    sourceUnavailable: draft.sourceUnavailable ?? (draft.tracks ?? draft.partialSource?.tracks)?.filter(t => t.unavailable).length,
    searchStats: draft.searchStats, writeProblem: draft.events?.findLast(e=>e.phase==='writing' && e.error)?.error,
    failedPosition: draft.failedPosition,
    outcomeTimes: draft.outcomeTimes, review: draft.review, reviewGeneration: draft.reviewGeneration ?? 0,
    outcomes: draft.outcomes, hasCsv: Boolean(draft.snapshot), choices: draft.choices,
    id, status, error, source, sourceId: draft.sourceId, sourceName: draft.sourceName, dest, targetId: draft.targetId, name, target, total, added,
    progress: status === 'preparing' ? matchingProgress(progress, draft.searchStats) :
      status === 'applying' && !draft.stopRequested ? writingProgress(progress) : progress,
    createdAt: draft.expiresAt - draftLifetime, lastReadAt: draft.lastReadAt, canResume: canResumeDraft(draft),
    creationUnconfirmed: draft.creationUnconfirmed, connectionRecovery: connectionRecovery.get(error),
    canUsePartial: status === 'paused' && Boolean(draft.partialSource),
    processed: rows.length, counts: summarize(rows),
    rows: ['preparing', 'applying'].includes(status) ? undefined : rows.map(row => ({
      status: row.status, searchedAt: row.searchedAt, error: row.error, attempts: row.attempts, source: { ...publicTrack(row.track, source, draft.demo), row: row.track.row },
      match: row.match && publicTrack(row.match, dest, draft.demo),
      options: row.options.map(track => publicTrack(track, dest, draft.demo)),
    })) };
}
function getDraft(id, demo) {
  const draft = drafts.get(id);
  reject(!draft || draft.demo !== demo || (draft.expiresAt < Date.now() && !['preparing', 'applying'].includes(draft.status)),
    'Предпросмотр истёк. Запустите проверку повторно.', 404);
  if (!demo) reject(providers.some(provider => draft.accounts[provider] !== accountFor(provider)?.userId), 'Аккаунт изменился. Создайте новый предпросмотр.', 409);
  return draft;
}
const reconnectDelays = [5000, 15000, 45000];
async function reconnectDraft(draft, error, attempt) {
  if (draft.demo || draft.stopRequested || attempt >= reconnectDelays.length ||
      [401,403,429].includes(error.status)) return false;
  const transient = [502,503,504].includes(error.status) ||
          /Подключите расширение|не ответил|не открылась|Веб-плеер Spotify не открыл страницу|Вкладка Spotify была закрыта|Вкладка Spotify или время запроса изменились|Запрос к Spotify устарел|Время запроса истекло до добавления|message port closed|message channel closed|Receiving end does not exist|No tab with id|Вкладка Потока открыта/.test(error.message);
  if (!transient) return false;
  reportProgress(draft, 'reconnecting', draft.dest, attempt + 1, reconnectDelays.length);
  recordEvent(draft, {attempt: attempt + 1, error: labelError(error)});
  saveDraft(draft);
  const until = Date.now() + reconnectDelays[attempt];
  while (!draft.stopRequested && Date.now() < until)
    await new Promise(resolve => setTimeout(resolve, 250));
  return !draft.stopRequested;
}

function prepareDraft(draft, retryErrors = false, choices = {}) {
  startJob(draft.demo, async () => {
    draft.status = 'preparing';
    draft.matchingRevision = matchingRevision;
    draft.sourceUnavailable ??= draft.tracks?.filter(t => t.unavailable).length;
    delete draft.stopRequested;
    delete draft.partialSource;
    delete draft.failedPosition;
    recordEvent(draft, { status: 'preparing', phase: 'validating' });
    draft.error = undefined;
    reportProgress(draft, 'validating', draft.source);
    try {
      saveDraft(draft);
      if (!draft.tracks) {
        if (draft.source === 'csv') {
          draft.tracks = parseCsv(draft.csv);
          delete draft.csv;
        } else {
          const result = await sourcePlaylist(draft, draft.source, draft.sourceId, draft.demo, true);
          if (result.expected && result.tracks.length < result.expected && !draft.acceptPartial) {
            draft.partialSource = result;
            throw new AppError(`Получено ${result.tracks.length} из ${result.expected} треков. Можно продолжить с доступными треками.`, 502);
          }
          const { name, tracks } = result;
          draft.sourceExpected = result.expected ?? result.tracks.length;
          delete draft.partialSource;
          draft.name ||= nameForDraft(name, draft.dest);
          reject(!tracks.length, 'В исходном плейлисте нет треков.');
          draft.sourceName = name;
          reportProgress(draft, 'formatting');
          draft.snapshot = encodeCsv(tracks, draft.source);
          draft.tracks = snapshotRows(draft.snapshot, tracks);
        }
        draft.total = draft.tracks.length;
        draft.sourceUnavailable = draft.tracks.filter(t => t.unavailable).length;
        saveDraft(draft);
      }
      checkStop(draft);
      if (draft.targetId || draft.target) {
        reportProgress(draft, 'validating', draft.dest);
        draft.target = await availablePlaylist(draft.dest, draft.target?.id || draft.targetId, draft.demo, true);
      }
      checkStop(draft);
      const provider = api(draft.dest, draft.demo);
      const destination = indexDestination(draft.target ? await readTracks(draft, draft.dest, draft.target, draft.demo) : []);
      checkStop(draft);
      reportProgress(draft, 'matching', draft.dest, draft.rows.length, draft.total);
      const browser = provider === webSpotify.provider;
      const cache = browser ? priorSearches(draft,drafts.values()) : undefined;
      const queue = searchQueue(draft, retryErrors, choices);
      const stats = draft.searchStats = {queued:queue.length,completed:0,reused:0,network:0,individual:0,startedAt:Date.now()};
      const client = timedSearch(provider, stats);
      let batchEnd=0;
      let batchEnabled=browser && supportsBatch(extensionVersion);
      let failures = 0;
      for (const index of queue) {
        checkStop(draft);
        reportProgress(draft, 'matching', draft.dest, index, draft.total, draft.tracks[index]);
        if (batchEnabled && index>=batchEnd) {
          batchEnd=index+searchBatchSize;
          const before=stats.network;
          const batch=draft.tracks.slice(index,batchEnd);
          try { await fillBatch(batch,client,draft.searches,cache,destination,stats); }
          catch (error) {
            if (![500,502,503,504].includes(error.status)) throw error;
            batchEnabled=false;
          }
          if (stats.network===before && stats.batchAttempted) batchEnabled=false;
          delete stats.batchAttempted;
        }
        if (client.searchGroup && index >= (draft.groupedThrough ?? 0) && (draft.inefficientGroups ?? 0) < 3) {
          const end = index + searchBatchSize;
          const hits = await primeSearches(draft.tracks.slice(index, end), client, draft.dest, destination, draft.searches)
            .catch(error => {
              if (![500,502,503,504].includes(error.status)) throw error;
              draft.inefficientGroups = 3;
              return 0;
            });
          if (hits !== undefined) draft.inefficientGroups = hits > 1 ? 0 : (draft.inefficientGroups ?? 0) + 1;
          draft.groupedThrough = end;
        }
        checkStop(draft);
        let track = draft.tracks[index];
        const from = other(draft.dest);
        if (!track.title && !track.ids?.[draft.dest] && track.ids?.[from] && (draft.demo || accountFor(from))) {
          const item = await api(from, draft.demo).lookup(track.ids[from]).catch(error => {
            if (error.status !== 404) throw error;
            return null;
          });
          if (item) track = { ...track, ...item };
        }
        reportProgress(draft, 'matching', draft.dest, index, draft.total, track);
        let result;
        for (let attempt = 0; ; attempt++) {
          try {
            result = await resolvePosition(
              () => resolveTrack(track, client, draft.dest, destination, undefined, draft.searches, cache, stats),
              attempt => {
                checkStop(draft);
                if (attempt > 1) recordEvent(draft, { position:index+1, attempt });
              });
            break;
          } catch (error) {
            if (!await reconnectDraft(draft, error, attempt)) throw error;
            checkStop(draft);
            getDraft(draft.id, draft.demo);
            reportProgress(draft, 'matching', draft.dest, index, draft.total, track);
          }
        }
        failures = result.status === 'searchFailed' ? failures+1 : 0;
        draft.rows[index] = { track, ...result, searchedAt: Date.now() };
        reportProgress(draft, 'matching', draft.dest, draft.rows.length, draft.total);
        journal.append(draft,index);
        stats.completed++;
        if (failures >= 3)
          throw new AppError('Поиск не отвечает. Проверьте подключение и повторите ошибки.',503);
      }
      stats.elapsedMs=Date.now()-stats.startedAt;
      delete draft.stopRequested;
      draft.status = 'ready';
    } catch (error) {
      draft.error = labelError(error);
      if (draft.progress?.phase === 'matching' && draft.progress.done === draft.rows.length && draft.rows.length < draft.total && !draft.stopRequested && error.status === 404)
        draft.failedPosition = draft.rows.length + 1;
      draft.status = draft.tracks && draft.rows.length === draft.total ? 'ready' : 'paused';
      delete draft.stopRequested;
    } finally {
      saveDraft(draft);
    }
  });
}
function updateOutcomes(draft, next) {
  const now = Date.now();
  const previous = draft.outcomes;
  const times = draft.outcomeTimes || [];
  draft.outcomeTimes = next.map((status, i) => status === 'pending' ? null :
    previous?.[i] === status ? (times[i] ?? null) : now);
  draft.outcomes = next;
}

function applyDraft(draft, changes = {}, retry, verifyOnly = false, recovery = null) {
  reject(active.has(draft.demo), 'Дождитесь завершения текущей операции.', 409);
  reject(draft.creationUnconfirmed, draft.error, 409);
  reject(!['ready', 'paused', 'partial'].includes(draft.status), 'Сейчас нельзя перенести треки.', 409);
  reject(!changes || typeof changes !== 'object' || Array.isArray(changes), 'Проверьте выбранные треки.');
  delete draft.stopRequested;
  const previous = draft.status;
  const partial = previous === 'partial' && draft.outcomes?.includes('unverified');
  if (partial && !recovery) {
    reject(!verifyOnly && (!Array.isArray(retry) || !retry.length ||
      retry.some(i => !Number.isInteger(i) || draft.outcomes[i] !== 'unverified')), 'Проверьте выбранные треки.');
    changes = verifyOnly ? {} : Object.fromEntries(retry.map(i => [i,changes[i] === undefined ? draft.choices?.[i] : changes[i]]));
  }
  reject(verifyOnly && (!partial || !draft.target?.id), 'Сейчас проверку продолжить нельзя.', 409);
  const choices = { ...draft.choices, ...changes };
  const manualIds = new Set(draft.rows.map((_, i) => choices[i]).filter(Boolean));
  const selectedTracks = draft.rows.flatMap((row, i) => {
    const selected = choices[i];
    if (selected === null) return [];
    if (selected === undefined) {
      if (!row.match) return [];
      return [manualIds.has(row.match.id) ? row.match : { ...row.match, original: row.track }];
    }
    const track = row.options.find(option => option.id === selected);
    reject(!track, 'Выберите трек из предложенных совпадений.');
    return [track];
  });
  const selectedById = new Map(selectedTracks.map(track => [track.id, track]));
  const ids = [...selectedById.keys()];
  reject(!ids.length && !partial, 'Выберите хотя бы один трек для переноса.');
  const allowed = new Set(recovery ? draft.writePlan.allowed : verifyOnly ? [] : partial
    ? retry.map(i => choices[i] === undefined ? draft.rows[i].match?.id : choices[i]).filter(Boolean) : ids);
  reject([...allowed].some(id => !selectedById.has(id)), 'Проверьте выбранные треки.', 409);
  startJob(draft.demo, async () => {
    delete draft.writePlan;
    delete draft.writeProgress;
    if (!verifyOnly && !recovery) {
      draft.reviewGeneration = (draft.reviewGeneration ?? 0) + 1;
      delete draft.review;
    }
    draft.choices = choices;
    draft.status = 'applying';
    recordEvent(draft, { status: 'applying', phase: 'validating', selected: ids.length });
    draft.error = undefined;
    reportProgress(draft, 'validating', draft.dest);
    const client = api(draft.dest, draft.demo);
    const verifying = (done, total, _via, received, retrying) => {
      if (received) draft.lastReadAt = Date.now();
      reportProgress(draft, retrying ? 'retrying' : 'verifying', draft.dest, done, total);
    };
    let checkpoint;
    if (recovery) recordEvent(draft, { status: 'resuming', targetId: draft.target.id });
    const checkAccount = () => {
      checkStop(draft);
      if (!draft.demo && (draft.accounts[draft.dest] !== accountFor(draft.dest)?.userId ||
          api(draft.dest, false) !== client))
        throw new AppError('Аккаунт изменился. Создайте новый предпросмотр.', 409);
    };
    let consecutiveFailures = 0;
    let lastConfirmed = draft.added || 0;
    for (let attempt = 0; ; attempt++) {
      try {
        checkAccount();
        saveDraft(draft);
        let existing = [];
        checkStop(draft);
        if (!draft.target && !draft.targetId) {
          reportProgress(draft, 'creating', draft.dest);
          saveDraft(draft);
          try {
            draft.target = await client.create(draft.name);
            if (!draft.target?.id) throw new AppError('Не удалось подтвердить создание плейлиста.');
          } catch (error) {
            draft.creationUnconfirmed = true;
            recordEvent(draft, { phase:'creating', error:labelError(error) });
            throw new AppError('Проверьте, создался ли плейлист. Начните новый перенос и выберите этот плейлист, если он появился.',409);
          }
          draft.targetId = draft.target.id;
          saveDraft(draft);
        } else {
          const expectedId = draft.target?.id || draft.targetId;
          const destination = await availablePlaylist(draft.dest, expectedId, draft.demo, true);
          reject(destination.id !== expectedId, 'Проверьте выбранные треки.', 409);
          draft.target = destination;
          draft.targetId = expectedId;
          // A read-only check can confirm present IDs despite a stale count.
          // A write requires a complete snapshot before treating any ID as absent.
          existing = verifyOnly ? await readPlaylist(client, { id:draft.target.id }, verifying, undefined, true)
            : await readTracks(draft, draft.dest, draft.target, draft.demo);
        }
        checkAccount();
        const present = new Set(existing.map(t => t.id));
        const check = reconcileSelections(selectedById, existing);
        for (const id of Object.keys(check.alternatives)) present.add(id);
        // Lost replies are not permission to resend. Only untouched positions
        // in the original selection can advance automatically after a fresh read.
        const added = new Set(draft.confirmedIds || []);
        if (!verifyOnly && !draft.demo && !checkpoint) {
          // A later stale read cannot expand the queue to include tracks that
          // were already present when this operation started.
          if (!recovery) for (const id of allowed) if (present.has(id) || added.has(id)) allowed.delete(id);
          checkpoint = writes.begin(draft, allowed, recovery);
        }
        const requested = check.missing.filter(id => allowed.has(id) && !checkpoint?.attempted.has(id)
          && !added.has(id));
        if (partial) recordEvent(draft, { phase:'verifying', targetId:draft.target.id, observed:existing.length,
          reported:draft.target.count, ...check });
        const pending = new Set(draft.pendingIds || []);
        for (const id of checkpoint?.attempted || []) pending.add(id);
        for (const id of pending) if (present.has(id)) added.add(id);
        draft.confirmedIds = [...added];
        draft.added = added.size;
        draft.pendingIds = check.missing.filter(id => pending.has(id));
        let checked = 0;
        const offset = checkpoint ? allowed.size - requested.length : 0;
        const writeStartedAt = Date.now();
        let accepted = 0;
        const writing = () => {
          reportProgress(draft, 'writing', draft.dest, offset + checked,
            offset + requested.length, selectedById.get(requested[checked]));
          Object.assign(draft.progress, { writeStartedAt, accepted });
        };
        const tick = () => { checked++; writing(); };
        const outcomes = missing => transferReport(draft.rows, choices, present, added, missing, draft.total);
        updateOutcomes(draft, outcomes(new Set(check.missing)));
        if (!requested.length && check.missing.length) throw new AppError('Не все треки подтверждены. Проверьте отчёт.', 409);
        if (requested.length) {
          if (draft.demo) for (const id of requested) pending.add(id);
          writing();
          recordEvent(draft, { targetId: draft.target.id, requested: requested.length, requestedIds: requested, before: existing.length });
          saveDraft(draft);
          let writeError;
          try {
            checkStop(draft);
            await appendTracks(client, draft.target.id, existing, requested, id => {
              checkpoint?.received(id);
              accepted++;
              tick();
              // Account for the entire reply. beforeWrite checks stop before the next batch.
              if (draft.demo) checkStop(draft);
            }, writing, (id,error) => {
              recordEvent(draft, { id, error: labelError(error) }); tick(); checkStop(draft);
            }, {
              selectedById,
              beforeWrite(...batch) {
                checkAccount();
                checkpoint?.sending(batch);
                for (const id of batch) pending.add(id);
              },
              notDelivered(id) { checkpoint?.unsent(id); pending.delete(id); }
            });
          } catch (error) {
            writeError = error;
            recordEvent(draft, { error: labelError(error), track: draft.progress.track, processed: checked });
          }
          draft.pendingIds = [...pending].filter(id => !present.has(id));
          checkStop(draft);
          reportProgress(draft, 'verifying', draft.dest);
          saveDraft(draft);
          const fresh = await availablePlaylist(draft.dest, draft.target.id, draft.demo, true);
          reject(fresh.id !== draft.target.id, 'Проверьте выбранные треки.', 409);
          const verification = await verifyDestination(client, fresh, selectedById, verifying);
          recordEvent(draft, { phase: "verifying", targetId: fresh.id, ...verification });
          const missing = new Set(verification.missing);
          draft.pendingIds = [...missing].filter(id => pending.has(id));
          for (const id of pending) if (!missing.has(id)) added.add(id);
          draft.confirmedIds = [...added];
          draft.added = added.size;
          updateOutcomes(draft, outcomes(missing));
          if (missing.size && writeError) throw writeError;
          if (missing.size) throw new AppError('Не все треки подтверждены. Проверьте отчёт.', 409);
        }
        draft.status = draft.rows.length < draft.total ? 'paused' : 'done';
      } catch (error) {
        if (draft.added > lastConfirmed) {
          lastConfirmed = draft.added;
          consecutiveFailures = 0;
        }
        // Independent interruptions on long playlists get a fresh delay budget
        // only after confirmed progress. Never spin on an unresponsive service.
        if (!verifyOnly && attempt < 12 && (draft.target?.id || draft.targetId) && !draft.creationUnconfirmed &&
            await reconnectDraft(draft, error, consecutiveFailures++)) continue;
        draft.error = draft.stopRequested ? 'Перенос остановлен. Прогресс сохранён.' : labelError(error);
        draft.status = 'partial';
      }
      break;
    }
    if (draft.status === 'paused' && previous === 'paused') draft.error = 'Обработанная часть перенесена. Продолжите проверку оставшихся треков.';
    if (checkpoint) {
      const confirmed = new Set(draft.confirmedIds);
      draft.pendingIds = [...new Set([...(draft.pendingIds || []), ...checkpoint.attempted])]
        .filter(id => !confirmed.has(id));
    }
    delete draft.writePlan;
    delete draft.writeProgress;
    saveDraft(draft);
    writes.clear(draft);
  });
}

function resumeInterruptedWrite() {
  // At most one live job can have held the lock. Never infer intent from
  // a legacy draft, a stopped operation, a check-only request or a title.
  if (interruptedWrites.length !== 1) { interruptedWrites.length = 0; return; }
  const { draft, snapshot } = interruptedWrites.pop();
  if (!draft.accounts?.[draft.dest] || draft.creationUnconfirmed || draft.status !== 'partial') return;
  try {
    getDraft(draft.id, false);
    applyDraft(draft, {}, undefined, false, snapshot);
  } catch (error) { draft.error = labelError(error); }
}

function pairSettings(body) {
  const { mode, hours } = body;
  reject(!syncModes.includes(mode) || !intervals.has(hours), 'Проверьте направление и расписание.');
  return { mode, hours, nextAt: hours ? Date.now() + intervals.get(hours) : null };
}
function pairPlaylists(mode, ids, demo) {
  return Promise.all(providers.map(provider => availablePlaylist(provider, ids[provider], demo, mode === 'both' || mode === other(provider))));
}
async function syncPlaylist(pair, provider) {
  const id = pair.playlists[provider];
  const client = api(provider, pair.demo);
  const writable = pair.mode !== provider;
  try { return { client, playlist: await availablePlaylist(provider, id, pair.demo, writable, client) }; }
  catch (error) {
    if (provider !== 'youtube' || writable || pair.demo || client !== webYoutube.provider || !configured('youtube')
      || db.accounts.youtube?.userId !== pair.accounts.youtube || ![401, 404, 502, 503].includes(error.status)) throw error;
    const fallback = clients.youtube.live;
    return { client: fallback, playlist: await availablePlaylist(provider, id, false, false, fallback), via: 'youtube-data-api' };
  }
}
function getPair(id, demo) {
  const pair = db.pairs.find(item => item.id === id && item.demo === demo);
  reject(!pair, 'Связка плейлистов не найдена.', 404);
  return pair;
}
function pairView(pair) {
  const { id, names, playlists, mode, hours, nextAt, last, running, progress } = pair;
  return { id, names, playlists, mode, hours, nextAt, last: last?.at > Date.now() - 30 * day ? last : undefined, running, progress };
}
function memoFor(pair, source, track, destId) {
  if (!track.id || !destId) return;
  pair.matches[source][track.id] = { id: destId, at: Date.now() };
  pair.matches[other(source)][destId] = { id: track.id, at: Date.now() };
}

function startSync(pair, retryMisses = false) {
  startJob(pair.demo, async () => {
    pair.running = true;
    reportProgress(pair, 'validating');
    const report = { outcomes: {}, at: Date.now(), added: { spotify: 0, youtube: 0 }, skipped: 0, unresolved: [], errors: [] };
    try {
      reject(!pair.demo && providers.some(provider => pair.accounts[provider] !== accountFor(provider)?.userId), 'Подключите исходные аккаунты.');
      const lists = await Promise.all(providers.map(provider => syncPlaylist(pair, provider)));
      pair.names = Object.fromEntries(providers.map((provider, i) => [provider, lists[i].playlist.name]));
      const tracks = {};
      const readOrder = pair.mode === 'youtube' ? ['youtube', 'spotify'] : providers;
      for (const provider of readOrder) {
        const { client, playlist, via } = lists[providers.indexOf(provider)];
        if (via) report.sourceReadVia = via;
        let items;
        try { items = await readTracks(pair, provider, playlist, pair.demo, client); }
        catch (error) {
          const backup = provider === 'youtube' && pair.mode === 'youtube' && backupYouTube(pair.demo);
          if (!backup || client === backup || ![401,404,502,503,504].includes(error.status)) throw error;
          const fresh = await availablePlaylist(provider, playlist.id, false, false, backup);
          items = await readTracks(pair, provider, fresh, false, backup);
          report.sourceReadVia = 'youtube-data-api';
        }
        tracks[provider] = snapshotRows(encodeCsv(items, provider), items);
      }
      pair.matches ??= { spotify: {}, youtube: {} };
      pair.misses ??= { spotify: {}, youtube: {} };
      for (const side of providers) {
        for (const [id, match] of Object.entries(pair.matches[side])) if (match.at < Date.now() - 30 * day) delete pair.matches[side][id];
        for (const [id, at] of Object.entries(pair.misses[side])) if (at < Date.now() - 7 * day) delete pair.misses[side][id];
      }
      for (const source of providers.filter(provider => pair.mode === 'both' || pair.mode === provider)) {
        const dest = other(source);
        const outcomes = report.outcomes[source] = tracks[source].map(() => 'pending');
        const searchCache = new Map();
        const queued = new Map();
        const destinationTracks = [...tracks[dest]];
        const destination = indexDestination(destinationTracks);
        const client = api(dest, pair.demo);
        let unreadSearches = 0, consecutiveErrors = 0;
        let unverifiedWrites = 0;
        pair.searchRevisions ??= {};
        if (retryMisses || pair.searchRevisions[dest] !== client.searchRevision) {
          pair.misses[source] = {};
          pair.searchRevisions[dest] = client.searchRevision;
        }
        let checked = 0;
        const total = tracks[source].length;
        const showMatching = () => reportProgress(pair, 'matching', dest, checked, total, tracks[source][checked]);
        showMatching();
        const markSkipped = (track, reason = "missing") => {
          outcomes[track.position - 1] = reason;
          report.skipped++;
          report.unresolved.push({ position: track.position, reason, ...publicTrack(track, source, pair.demo), source });
        };
        async function flush() {
          const batch = [...queued.keys()];
          let written = 0;
          let batchSize;
          const tick = () => reportProgress(pair, 'writing', dest, ++written, batchSize, queued.get(batch[written])?.match);
          let failure;
          try {
            await appendTracks(client, pair.playlists[dest], destinationTracks, batch, tick, count => {
              batchSize = count;
              reportProgress(pair, 'writing', dest, 0, count, queued.get(batch[0])?.match);
            }, tick);
          } catch (error) { failure = error; }
          let missing;
          try {
            const fresh = await availablePlaylist(dest, pair.playlists[dest], pair.demo, true);
            missing = new Set((await verifyDestination(client, fresh, batch,
              (done,total) => reportProgress(pair, 'verifying', dest, done, total))).missing);
          } catch (error) {
            failure ||= error;
            missing = new Set(batch);
          }
          for (const [id,item] of queued) {
            if (missing.has(id)) {
              unverifiedWrites++;
              markSkipped(item.track, 'unverified');
            } else {
              outcomes[item.track.position - 1] = 'added';
              report.added[dest]++;
              memoFor(pair, source, item.track, id);
              destinationTracks.push(item.match);
              destination.add(item.match);
            }
          }
          queued.clear();
          if (failure && missing.size) throw failure;
        }
        try {
          for (const track of tracks[source]) {
            const match = pair.matches[source][track.id];
            // Look at existing tracks even for recently missed entries.
            const resolver = pair.misses[source][track.id] ? { search: async () => [] } : client;
            let result;
            try {
              result = await resolvePosition(() => resolveTrack(track, resolver, dest, destination, match?.id, resolver === client ? searchCache : new Map()), () => {});
              if (result.status === 'searchFailed') {
                if (++consecutiveErrors >= 3) throw new AppError('Поиск не отвечает. Проверьте подключение и повторите ошибки.',503);
                unreadSearches++;
                markSkipped(track, 'searchFailed');
                checked++;
                showMatching();
                continue;
              }
              consecutiveErrors = 0;
            } catch (error) {
              if (queued.size) await flush();
              throw error;
            }
            if (result.status === 'existing') {
              outcomes[checked] = 'existing';
              memoFor(pair, source, track, result.match.id);
            } else if (result.match) {
              if (queued.has(result.match.id)) outcomes[checked] = 'duplicate';
              else queued.set(result.match.id, { track, match: result.match });
            }
            else {
              if (track.id && !track.unavailable) pair.misses[source][track.id] ??= Date.now();
              markSkipped(track, result.status);
            }
            checked++;
            if (queued.size >= 25) await flush();
            showMatching();
          }
          if (queued.size) await flush();
        } catch (error) { report.errors.push(labelError(error)); }
        finally {
          if (unreadSearches) report.searchFailures = (report.searchFailures || 0) + unreadSearches;
          if (unverifiedWrites) report.unverifiedWrites = (report.unverifiedWrites || 0) + unverifiedWrites;
        }
      }
    } catch (error) { report.errors.push(labelError(error)); }
    finally {
      pair.running = false;
      delete pair.progress;
      pair.last = report;
      pair.nextAt = pair.hours ? Date.now() + intervals.get(pair.hours) : null;
      save();
    }
  });
}

for (const pair of db.pairs) {
  pair.running = false;
  delete pair.progress;
}
function runScheduled() {
  for (const [id, job] of exports) if (!job.running && job.expires < Date.now()) exports.delete(id);
  let expired = false;
  for (const [id, draft] of drafts) {
    if (draft.expiresAt >= Date.now() || ['preparing', 'applying'].includes(draft.status)) continue;
    journal.clear(draft);
    writes.clear(draft);
    drafts.delete(id);
    delete db.drafts[id];
    expired = true;
  }
  if (expired) save();
  for (const demo of [false, true]) {
    if (active.has(demo)) continue;
    const next = db.pairs.find(pair => pair.demo === demo && pair.nextAt && pair.nextAt <= Date.now());
    if (next) startSync(next);
  }
}
if (!native) setInterval(runScheduled, 15_000).unref();

const staticFiles = {
  '/review-save.js': ['public/review-save.js', 'text/javascript; charset=utf-8'],
  '/language.js': ['public/language.js', 'text/javascript; charset=utf-8'],
  '/service-spotify.png': ['public/service-spotify.png', 'image/png'],
  '/service-youtube.png': ['public/service-youtube.png', 'image/png'],
  '/service-apple.png': ['public/service-apple.png', 'image/png'],
  '/theme.js': ['public/theme.js', 'text/javascript; charset=utf-8'],
  '/en.html': ['public/index.en.html', 'text/html; charset=utf-8'],
  '/app.en.js': ['public/app.en.js', 'text/javascript; charset=utf-8'],
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/results.js': ['public/results.js', 'text/javascript; charset=utf-8'],
  '/transfer-report.js': ['lib/transfer-report.mjs', 'text/javascript; charset=utf-8'],
  '/transfer-wizard.js': ['lib/transfer-wizard.mjs', 'text/javascript; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['public/styles.css', 'text/css; charset=utf-8'],
  '/tracks.js': ['lib/tracks.mjs', 'text/javascript; charset=utf-8'],
};
function send(response, status, body, type = 'application/json; charset=utf-8', headers = {}) {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'", ...headers });
  response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
async function readJson(request) {
  reject(!request.headers['content-type']?.startsWith('application/json'), 'Ожидается JSON-запрос.', 415);
  const maxBytes = 8_100_000;
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length <= maxBytes) chunks.push(chunk);
  }
  reject(length > maxBytes, 'Файл слишком большой. Максимум 4 МБ.', 413);
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('JSON object required');
    return body;
  } catch { throw new AppError('Некорректный JSON.'); }
}

function csvResponse(response, name, csv) {
  const filename = encodeURIComponent(name).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16)}`);
  return send(response, 200, csv, 'text/csv; charset=utf-8', {
    'Content-Disposition': `attachment; filename="playlist.csv"; filename*=UTF-8''${filename}.csv`,
  });
}

function backupYouTube(demo) {
  const id = db.youtubeMusic?.userId;
  return !demo && id && configured('youtube') && db.accounts.youtube?.userId === id ? clients.youtube.live : null;
}
function nativeGrant(provider) {
  const account = db.accounts[providerKey(provider)];
  reject(!account?.userId || account.kind || !account.accessToken ||
    !(account.expiresAt > Date.now() + 30_000), 'Reconnect account', 401);
  const permission = provider === 'spotify' ? 'playlist-read-private' : 'https://www.googleapis.com/auth/youtube.force-ssl';
  reject(!account.grantedScope?.split(' ').includes(permission), 'Missing playlist permission', 403);
  if (provider === 'spotify') {
    reject(!account.clientId || account.clientId !== (db.nativeSpotifyClientId || process.env.SPOTIFY_CLIENT_ID),
      'Spotify client changed', 403);
  }
  // Pin this read to one grant. No refresh, browser provider or fallback.
  const grant = { ...account, refreshToken: undefined };
  const current = () => {
    reject(db.accounts[provider] !== account, 'Account changed', 409);
    reject(account.expiresAt <= Date.now() + 30_000, 'Reconnect account', 401);
    return grant;
  };
  const official = makeProvider(provider, current);
  async function playlists() {
    const identity = await official.profile(db.nativeSpotifyClientId
      ? { personalClientId: db.nativeSpotifyClientId } : { requirePremium: true });
    reject(identity.userId !== account.userId, 'Account mismatch', 403);
    const lists = await official.playlists();
    current();
    return lists;
  }
  return { official, current, playlists };
}

async function nativePlaylists(provider, selectedId = null) {
  const { official, current, playlists } = nativeGrant(provider);
  const lists = await playlists();
  if (selectedId === null) return lists.map(({ id, name, count }) => ({ id, name, count }));
  reject(!lists.some(item => item.id === selectedId), 'Playlist not available', 403);
  const tracks = await official.tracks(selectedId);
  current();
  return tracks.map(({ position, title, artist, unavailable }) => ({ position, title, artist, unavailable }));
}

// One owner-pipe confirmation, bound to the grant that listed this channel.
let targetTicket;
async function youtubeTarget(body, check) {
  checkPreviewLimit();
  const ticket = targetTicket;
  targetTicket = undefined;
  const preparing = Object.hasOwn(body, 'name');
  if (preparing) reject(Object.keys(body).length !== 1, 'Invalid name');
  else reject(!ticket || body.ticket !== ticket.id || body.confirmed !== true ||
    Object.keys(body).length !== 2 || ticket.until <= Date.now(), 'Refresh confirmation', 409);
  const grant = preparing ? nativeGrant('youtube') : ticket.grant;
  const name = preparing ? validateName(body.name, 'youtube') : ticket.name;
  const account = grant.current();
  const normalized = name.normalize('NFC').toLowerCase();
  const key = createHash('sha256').update(JSON.stringify([account.userId, normalized])).digest('hex');
  const attempts = db.nativeTargetAttempts ?? {};
  reject(Object.hasOwn(attempts, key), 'Check existing playlists', 409);
  const lists = await grant.playlists();
  check();
  reject(lists.some(item => item.name.trim().normalize('NFC').toLowerCase() === normalized),
    'Select the existing playlist', 409);
  if (preparing) {
    targetTicket = { id:randomUUID(), grant, name, until:Date.now() + 120000 };
    return { ticket:targetTicket.id, name, channel:account.name || account.userId };
  }
  reject(ticket.until <= Date.now(), 'Refresh confirmation', 409);
  // Persist before POST. A missing reply (including process exit) cannot be replayed.
  db.nativeTargetAttempts = attempts;
  attempts[key] = true;
  save();
  try {
    const created = await grant.official.create(name);
    grant.current();
    reject(!/^[a-zA-Z0-9_-]{2,100}$/.test(created.id ?? ''), 'Check playlist creation', 502);
    return { id:created.id, name:created.name };
  } catch (error) {
    if ([401, 403, 429].includes(error.status)) {
      delete attempts[key];
      save();
    }
    throw error;
  }
}

let preview;
let retryAt = 0;

function checkPreviewLimit() {
  if (retryAt > Date.now()) throw Object.assign(new AppError('Retry later', 429), {
    retryAfter: Math.ceil((retryAt - Date.now()) / 1000),
  });
}

// Private owner pipe only. Never put the single-use confirmation in a URL or report.
let continuation;
async function continuationCommand(action, body) {
  // Owner-pipe read only. Never look up a write journal or contact a provider.
  if (action === 'status' && Object.hasOwn(body, 'matching')) {
    const { matching, sourceId } = body;
    reject(Object.keys(body).length !== 2 || !['csv', 'chrome'].includes(matching) ||
      typeof sourceId !== 'string', 'Invalid matching status');
    const imported = native.imported(matching);
    reject(!imported || imported.importId !== sourceId || imported.partial, 'Refresh import', 409);
    if (!preview) return { state: 'empty' };
    const { draft, searchCache, saved } = preview;
    if (draft.status === 'preparing') return { state: 'busy' };
    reject(preview.profile !== native.profile || preview.imported !== imported ||
      draft.source !== matching || draft.sourceId !== sourceId || draft.dest !== 'youtube' ||
      !cancelledMatching(preview) || !(searchCache?.until > Date.now()) ||
      !searchCache.entries.size, 'Matching unavailable', 409);
    preview.to.current();
    return { state: 'paused', id: draft.id, targetId: draft.targetId, stopRequested: true,
      saved, remaining: draft.total - saved, expires: searchCache.until };
  }
  const { id, targetId } = body;
  reject(typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || typeof targetId !== 'string' || !targetId, 'Invalid continuation');
  if (action === 'prepare') {
    native.assertMutable();
    checkPreviewLimit();
    reject(preview?.draft.status === 'preparing' || Object.keys(body).length !== 2, 'Busy', 409);
    continuation = undefined;
    const snapshot = writes.readNative(id);
    reject(!snapshot || snapshot.successor, 'Already reserved', 409);
    const grants = new Map();
    const grant = service => {
      if (!grants.has(service)) grants.set(service, nativeGrant(service));
      return grants.get(service);
    };
    const report = await native.verifyNativePlan(writes, native.profile, id, targetId, grant);
    const missing = new Set(report.missing);
    const ids = report.saved.rows.filter(row => row.outcome === 'notSent' && missing.has(row.candidateId))
      .map(row => row.candidateId);
    reject(!ids.length || !isDeepStrictEqual(snapshot, writes.readNative(id)), 'Refresh report', 409);
    const context = { id, targetId, revision: snapshot.plan.revision, confirmation: randomUUID() };
    const item = { context, grant, snapshot, ids, expires: Date.now() + 120000, state: 'prepared' };
    continuation = item;
    setTimeout(() => {
      if (continuation === item && item.state === 'prepared') continuation = undefined;
    }, 120000).unref();
    return { ...context, ids };
  }
  const item = continuation;
  const expected = action === 'confirm' ? { ...item?.context, confirmed: true } : item?.context;
  reject(!item || !isDeepStrictEqual(body, expected), 'Stale confirmation', 409);
  if (action === 'confirm') {
    native.assertMutable();
    reject(item.state !== 'prepared' || item.expires <= Date.now() || preview?.draft.status === 'preparing' ||
      !isDeepStrictEqual(item.snapshot, writes.readNative(id)), 'Refresh continuation', 409);
    checkPreviewLimit();
    item.abort = new AbortController();
    item.state = 'running';
    const plan = { targetId, revision: body.revision, ids: item.ids, confirmed: true };
    const grant = item.grant;
    item.grant = item.snapshot = item.ids = undefined;
    native.applySuccessor(id, plan, writes, grant, item.abort.signal).then(() => {
      item.state = 'verify';
    }, error => {
      if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
      item.state = item.abort.signal.aborted ? 'stopped' : 'failed';
      item.code = error.status || 500;
      item.retryAfter = error.retryAfter;
    });
  } else if (action === 'stop') {
    reject(item.state !== 'running', 'Inactive continuation', 409);
    item.state = 'stopping';
    item.abort.abort();
  } else reject(action !== 'status', 'Unknown continuation');
  return { id, state: item.state, code: item.code, retryAfter: item.retryAfter };
}

function cancelledMatching(job) {
  return job?.cancelled && job.saved && job.draft.status === 'failed' &&
    job.failure?.status === 409 && !job.draft.review?.sequence;
}

// Only consecutive previews of the same local snapshot and YouTube grant.
// The official search uses the provider's default region (no regionCode).
function reuseNativeSearches(job, resumeId) {
  const { imported, draft, to } = job;
  if (!imported || draft.dest !== 'youtube' || imported.partial) return;
  const { userId, regionCode } = to.current();
  const scope = JSON.stringify([draft.dest, userId, regionCode ?? 'default', draft.sourceId, draft.targetId]);
  const previous = preview?.searchCache;
  // A stopped search has no review edits. Only completed, confident searches
  // reached entries after check(). Re-rank them against the freshly read target.
  const cancelled = preview?.draft.id === resumeId && cancelledMatching(preview);
  if ((resumeId ? cancelled : preview?.draft.status === 'ready') && preview.imported === imported &&
      preview.profile === job.profile && previous?.scope === scope && previous.until > Date.now()) {
    preview.to.current(); // Reject an obsolete grant even for the same user ID.
    return previous;
  }
  reject(resumeId && resumeId !== 'fresh', 'Matching checkpoint expired', 409);
  const entries = new Map();
  const ttl = 5 * 60_000;
  const timer = setTimeout(() => entries.clear(), ttl).unref();
  return { entries, scope, until: Date.now() + ttl, timer };
}

function replaceNativePreview(job) {
  targetTicket = undefined;
  const cache = preview?.searchCache;
  if (cache && cache !== job?.searchCache) {
    clearTimeout(cache.timer);
    cache.entries.clear();
  }
  preview = job;
}

function startNativePreview(body) {
  const { source, dest, sourceId, targetId } = body;
  const valid = (provider, id) => typeof id === 'string' && (provider === 'spotify'
    ? /^[a-zA-Z0-9]{22}$/.test(id) : /^[a-zA-Z0-9_-]{2,100}$/.test(id));
  const local = source === 'csv' || source === 'chrome';
  const { resumeId, restoreSkips, ...selection } = body;
  reject(restoreSkips !== undefined && (typeof restoreSkips !== 'string' || !/^[a-f0-9]{64}$/.test(restoreSkips) || source !== 'csv' || dest !== 'youtube' || resumeId !== undefined || native.imported('csv')?.partial), 'Invalid checkpoint', 409);
  if (Object.hasOwn(body, 'resumeId')) {
    reject(!local || typeof resumeId !== 'string' || !resumeId, 'Invalid restart');
    reject(resumeId !== 'fresh' && (dest !== 'youtube' || native.imported(source)?.partial), 'Cannot resume', 409);
  }
  reject(Object.keys(selection).length !== 4 || !providers.includes(dest) || !valid(dest, targetId) ||
    (local ? source === 'chrome' && dest !== 'youtube' :
      !providers.includes(source) || dest !== other(source) || !valid(source, sourceId)), 'Invalid selection');
  const imported = local && native.imported(source);
  reject(local && (!imported || imported.importId !== sourceId), 'Refresh import', 409);
  reject(preview?.draft.status === 'preparing', 'Preview in progress', 409);
  const from = local ? null : nativeGrant(source);
  const to = nativeGrant(dest);
  checkPreviewLimit();
  const draft = { id: randomUUID(), source, dest, sourceId, targetId, rows: [], added: 0,
    status: 'preparing', expiresAt: Date.now() + draftLifetime };
  const check = () => {
    reject(job.cancelled, 'Matching cancelled', 409);
    if (local) reject(native.imported(source) !== imported || preview !== job, 'Refresh import', 409);
    else from.current();
    const account = to.current();
    reject(job.restoreUser && account.userId !== job.restoreUser, 'Account changed', 409);
  };
  const job = { draft, check, from, to, imported, profile: native.profile, restoreSkips };
  job.searchCache = reuseNativeSearches(job, resumeId);
  replaceNativePreview(job);
  prepareNativePreview(job).catch(error => {
    draft.status = error.partial ? 'partial' : 'failed';
    if (error.partial) {
      if (draft.tracks) {
        job.targetExpected = error.partial.expected;
        job.targetReceived = error.partial.tracks.length;
      } else {
        draft.partialSource = error.partial;
        draft.total = error.partial.expected;
      }
    } else {
      job.failure = error;
      if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
    }
  });
  return visibleDraft(draft);
}

async function checkSelection({ draft, from, to, imported, check }) {
  const select = async (grant, id) => {
    const list = (await grant.playlists()).find(item => item.id === id);
    check();
    reject(!list, 'Playlist not available', 403);
    return list;
  };
  const source = imported ? { name: imported.name, count: imported.total } : await select(from, draft.sourceId);
  const target = await select(to, draft.targetId);
  return { source, target };
}

function submitNativePreview(id, body) {
  const job = preview;
  reject(!job || job.draft.id !== id, 'Unknown preview', 404);
  const { draft } = job;
  reject(job.imported ? draft.dest !== 'youtube' : draft.source !== other(draft.dest), 'Unsupported native target', 403);
  checkPreviewLimit();
  native.bindNativeWrite(job, body, () => {
    job.check();
    reject(draft.status !== 'ready' || draft.expiresAt <= Date.now() ||
      draft.review?.sequence !== body.revision || job.transfer, 'Refresh preview', 409);
  });
  // Hold the session lock before acknowledging. Keep the pipe free for status and EOF.
  job.transfer = { status: 'validating' };
  native.apply(job, body, writes, current => preview === current).then(result => {
    job.transfer = result;
  }, error => {
    if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
    job.transfer = { status: draft.status === 'partial' ? 'unverified' : 'failed',
      code: draft.stopRequested && error.status === 409 ? undefined : error.status || 500,
      retryAfter: error.retryAfter, unverified: draft.pendingIds };
  });
  return { id, revision: body.revision };
}

async function reviewNativePreview(id, body, preflight) {
  const job = preview;
  reject(!job || job.draft.id !== id, 'Unknown preview', 404);
  const { draft } = job;
  const { revision, position, candidateId } = body;
  const checkRevision = () => {
    native.assertMutable();
    job.check();
    reject(preview !== job || draft.status !== 'ready' || draft.expiresAt <= Date.now() ||
      revision !== (draft.review?.sequence ?? 0), 'Refresh preview', 409);
  };
  checkRevision();
  let binding, review;
  if (preflight) {
    binding = native.bindNativeWrite(job, body, checkRevision);
  } else {
    reject(Object.keys(body).length !== 3 || !Number.isSafeInteger(position) ||
      position < 1 || position > draft.rows.length || !Number.isSafeInteger(revision) ||
      (candidateId !== null && (typeof candidateId !== 'string' || !candidateId)), 'Invalid decision');
    const index = position - 1;
    review = validateReview(draft, {
      generation: draft.reviewGeneration ?? 0, sequence: revision + 1, position: index,
      choices: { ...draft.review?.choices, [index]: candidateId }, reviewed: [], bulk: [],
    });
  }
  // Another edit may win during the ownership checks.
  checkPreviewLimit();
  try { await checkSelection(job); }
  catch (error) {
    if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
    throw error;
  }
  if (preflight) {
    binding.check();
    return binding.summary;
  }
  checkRevision();
  draft.review = review;
  return { revision: review.sequence };
}

function csvSkipChecksum(fingerprint, total, skipped) {
  return createHash('sha256').update(JSON.stringify(['csv-skips-record-v2', fingerprint, total, skipped])).digest('hex');
}

function savedCSVSkips(imported, user, targetId, requireIntegrity = false, expectedChecksum) {
  reject(!imported || imported.name !== 'CSV' || imported.partial ||
    !/^[a-f0-9]{64}$/.test(imported.sourceDigest ?? '') || !user, 'Checkpoint unavailable', 409);
  const tracks = imported.tracks.map(({ importId, partial, ...track }) => track);
  const fingerprint = createHash('sha256').update(JSON.stringify(['csv-skips-v1', native.profile, imported.sourceDigest, tracks, user, targetId])).digest('hex');
  const saved = native.csvCheckpoint();
  reject(!saved || ![1,2].includes(saved.version) || (requireIntegrity && saved.version !== 2) ||
    saved.fingerprint !== fingerprint || saved.total !== tracks.length || !Array.isArray(saved.skipped) ||
    saved.skipped.some((n, i) => !Number.isSafeInteger(n) || n < 0 || n >= tracks.length || (i && n <= saved.skipped[i-1])) ||
    (saved.version === 2 && saved.checksum !== csvSkipChecksum(saved.fingerprint, saved.total, saved.skipped)) ||
    (expectedChecksum !== undefined && saved.checksum !== expectedChecksum), 'Checkpoint unavailable', 409);
  return saved;
}

async function csvSkipPreflight(body) {
  reject(Object.keys(body).length !== 2 || typeof body.sourceId !== 'string' ||
    typeof body.targetId !== 'string', 'Invalid checkpoint');
  native.assertMutable();
  reject(preview?.draft.status === 'preparing', 'Preview in progress', 409);
  const previous = preview;
  const imported = native.imported('csv'), to = nativeGrant('youtube');
  reject(!imported || imported.importId !== body.sourceId, 'Refresh import', 409);
  const user = to.current().userId;
  const targets = await to.playlists();
  native.assertMutable();
  reject(preview !== previous || native.imported('csv') !== imported || to.current().userId !== user ||
    !targets.some(target => target.id === body.targetId), 'Checkpoint unavailable', 409);
  const saved = savedCSVSkips(imported, user, body.targetId, true);
  return { count:saved.skipped.length, ticket:saved.checksum };
}

// User-requested CSV skips only. No provider candidates, titles or IDs are stored.
async function csvReviewCheckpoint(id, body) {
  const job = preview, draft = job?.draft;
  const { action, revision } = body;
  const check = () => {
    native.assertMutable();
    reject(!job || preview !== job || draft.id !== id || job.profile !== native.profile ||
      draft.source !== 'csv' || draft.dest !== 'youtube' || job.imported?.name !== 'CSV' ||
      native.imported('csv') !== job.imported || job.imported.partial || !/^[a-f0-9]{64}$/.test(job.imported.sourceDigest ?? '') || draft.status !== 'ready' ||
      draft.expiresAt <= Date.now() || revision !== (draft.review?.sequence ?? 0), 'Refresh CSV review', 409);
    job.check();
  };
  reject(Object.keys(body).length !== 2 || !['save','restore'].includes(action) || !Number.isSafeInteger(revision), 'Invalid checkpoint');
  check();
  const user = job.to.current().userId;
  reject(!user, 'Account unavailable', 403);
  await checkSelection(job);
  check();
  reject(job.to.current().userId !== user, 'Account changed', 409);
  const tracks = job.imported.tracks.map(({ importId, partial, ...track }) => track);
  const fingerprint = createHash('sha256').update(JSON.stringify(['csv-skips-v1', native.profile, job.imported.sourceDigest, tracks, user, draft.targetId])).digest('hex');
  if (action === 'save') {
    const choices = draft.review?.choices ?? {};
    const skipped = Object.keys(choices).filter(key => choices[key] === null).map(Number).sort((a,b) => a-b);
    native.csvCheckpoint({ version:2, fingerprint, total:tracks.length, skipped,
      checksum:csvSkipChecksum(fingerprint, tracks.length, skipped) });
    return { saved:true, skipped:skipped.length, revision };
  }
  const skipped = savedCSVSkips(job.imported, user, draft.targetId).skipped;
  reject(Object.keys(draft.review?.choices ?? {}).length, 'Checkpoint unavailable', 409);
  const choices = Object.fromEntries(skipped.map(n => [String(n), null]));
  draft.review = validateReview(draft, { generation:draft.reviewGeneration ?? 0, sequence:revision+1, choices, reviewed:[], bulk:[] });
  return { restored:true, skipped:skipped.length, revision:draft.review.sequence };
}

async function searchOptions(client, draft, row, query, check = () => {}) {
  const link = /^(?:https?:|spotify:)/i.test(query);
  const direct = link && (draft.dest === 'youtube' ? youtubeId(query) : spotifyId(query));
  reject(link && !direct, 'Вставьте ссылку на трек из ' + serviceNames[draft.dest] + '.');
  const tracks = direct ? [await client.lookup(direct)] : await manualSearch(client, row.track, query, draft.dest);
  const results = tracks.filter(t => t?.id && !t.unavailable && (!direct || t.id === direct)).slice(0,10);
  const options = new Map(row.options.map(t=>[t.id,t]));
  for (const t of results) options.set(t.id,t);
  reject(options.size > 200, 'Слишком много вариантов для одного трека.');
  check();
  row.options = [...options.values()];
  return results;
}

async function searchImportedPreview(id, { position, revision, query }) {
  const job = preview;
  reject(!job?.imported || job.draft.id !== id, 'Unknown import', 404);
  const { draft } = job;
  const row = draft.rows[position - 1];
  reject(!Number.isSafeInteger(position) || !row || typeof query !== 'string' ||
    !query.trim() || Buffer.byteLength(query) > 180, 'Invalid search');
  const check = () => {
    native.assertMutable();
    job.check();
    reject(draft.status !== 'ready' || draft.expiresAt <= Date.now() ||
      revision !== (draft.review?.sequence ?? 0), 'Refresh preview', 409);
  };
  check();
  checkPreviewLimit();
  try {
    await checkSelection(job);
    const results = await searchOptions(job.to.official, draft, row, query.trim(), check);
    return { ids: results.map(item => item.id) };
  } catch (error) {
    if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
    throw error;
  }
}

// A replacement CSV invalidates the old draft for all mutations. Only compare
// its decisions here, without installing a new draft or carrying over consent.
let comparingImports = false;
let syncReservation; // Private owner pipe, never persisted or accepted by /apply.
let pendingSync, syncJob;
function syncReadback(id, input) {
  const account = nativeGrant('youtube').current().userId;
  const saved = writes.readSync(input.run);
  reject(!saved || saved.plan.account !== account, 'Sync unavailable', 403);
  const { parentId, sourceId, targetId, revision, missing } = saved.plan;
  reject(parentId !== id || !isDeepStrictEqual(input, { run:saved.run, sourceId, targetId, revision,
    missingOnly:true, ...(input.compact === true ? { compact:true } : { missing }) }), 'Stale sync status', 409);
  return writes.syncStatus(saved.run, saved.plan);
}

async function nativeImportDelta(id, body) {
  reject(comparingImports, 'Comparison in progress', 409);
  comparingImports = true;
  try {
    const { syncAction, ...input } = body;
    if (syncAction === 'status') return syncReadback(id, input);
    if (syncAction === 'subset-lookup' || syncAction === 'subset-cancel') {
      const saved = writes.readSync(input.run);
      const grant = nativeGrant('youtube');
      reject(!saved || saved.subset !== true || writes.nativeProfile !== native.profile ||
        saved.plan.account !== grant.current().userId, 'Sync unavailable', 403);
      const { parentId, parentSourceId, sourceId, targetId, revision, missing } = saved.plan;
      const expected = { sourceId, parentSourceId, targetId, revision, missingOnly:true,
        ids:missing.map(row => row.id), ...(input.run === undefined ? {} : { run:saved.run }) };
      reject(parentId !== id || !isDeepStrictEqual(input, expected) ||
        (syncAction === 'subset-cancel' && input.run === undefined), 'Stale sync reservation', 409);
      const targets = await grant.playlists();
      reject(!targets.some(target => target.id === targetId) || grant.current().userId !== saved.plan.account ||
        writes.nativeProfile !== native.profile, 'Sync unavailable', 403);
      try {
        const result = writes.lookupSyncSubset(input.run, saved.plan);
        if (syncAction === 'subset-cancel') {
          writes.cancelSyncSubset(saved.run, saved.plan);
          if (pendingSync?.reference?.run === saved.run) pendingSync = undefined;
          return { ...result, cancelled:true };
        }
        return result;
      } catch { throw new AppError('Stale sync reservation', 409); }
    }
    if (syncAction === 'apply' || syncAction === 'start') {
      const pending = pendingSync;
      reject(!pending || pending.id !== id || pending.confirmation !== input.confirmation, 'Refresh sync', 409);
      pendingSync = undefined;
      const { confirmation, confirmed, ...reference } = input;
      reject(confirmed !== true || !isDeepStrictEqual(reference, pending.reference), 'Refresh sync', 409);
      if (pending.subset) {
        reject(syncAction !== 'start' || pending.expires <= Date.now(), 'Refresh sync', 409);
        const fresh = await compareImports(id, pending.input, { run:reference.run, binding:pending.binding });
        const { checkSyncSubsetStart } = await import('./lib/native-write.mjs');
        checkSyncSubsetStart(writes, native.profile, reference.run, pending.snapshot, fresh,
          pending.binding, pending.expires);
      }
      // Both the one-use nonce and the journal must still identify the displayed ordered plan.
      const saved = writes.readSync();
      reject(saved?.run !== reference.run || saved.batches.length ||
        !isDeepStrictEqual(saved.plan, pending.current()), 'Stale sync journal', 409);
      const done = native.applySync(writes, reference.run, pending.current, nativeGrant, pending.targetIDs);
      if (syncAction === 'start') {
        // The reservation is durable, consent consumed and the exclusive lock already held.
        const job = syncJob = { run:reference.run, running:true };
        done.catch(error => {
          if (job.stopRequested && error.message === 'Inactive sync') return;
          job.code = error.status || 500;
          if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
        }).finally(() => { job.running = false; });
        return { run:job.run, running:true };
      }
      try {
        await done;
      } catch (error) {
        if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
        throw error;
      }
      return syncReadback(id, reference);
    }
    if (syncAction === 'subset') {
      const item = syncReservation;
      reject(!item || item.id !== id || item.job !== preview || item.expires <= Date.now() ||
        preview.profile !== native.profile || !isDeepStrictEqual(input, { ...item.input,
          confirmation:item.confirmation, ids:input.ids }), 'Refresh plan', 409);
      syncReservation = undefined;
      const current = await compareImports(id, item.input);
      reject(item.expires <= Date.now() || item.job !== preview || preview.profile !== native.profile,
        'Refresh plan', 409);
      const { bindSyncSubset } = await import('./lib/native-write.mjs');
      const capability = bindSyncSubset(item.snapshot, current, input.ids, native.profile);
      const confirmation = randomUUID();
      syncReservation = { id, job:preview, input:item.input, snapshot:current,
        subset:capability, confirmation, expires:Math.min(item.expires, capability.expires) };
      return { readOnly:true, missing:capability.missing, confirmation, expires:syncReservation.expires };
    }
    if (syncAction === 'subset-reserve') {
      const item = syncReservation;
      reject(!item?.subset || item.id !== id || item.confirmation !== input.confirmation, 'Refresh plan', 409);
      syncReservation = undefined;
      reject(item.job !== preview || preview.profile !== native.profile || item.expires <= Date.now() ||
        !isDeepStrictEqual(input, { ...item.input, confirmation:item.confirmation, confirmed:true }), 'Refresh plan', 409);
      const current = await compareImports(id, item.input);
      const check = () => {
        checkPreviewLimit();
        reject(item.job !== preview || preview.profile !== native.profile || preview.transfer ||
          preview.draft.status !== 'ready' || preview.draft.expiresAt <= Date.now() ||
          item.expires <= Date.now() || native.imported('csv')?.importId !== current.plan.sourceId ||
          preview.to.current().userId !== current.account, 'Refresh plan', 409);
        return current;
      };
      native.assertMutable();
      const { reserveSyncSubset } = await import('./lib/native-write.mjs');
      try {
        const run = reserveSyncSubset(writes, native.profile, item.subset, preview.draft.id,
          preview.imported.importId, check);
        const binding = structuredClone(writes.readSync(run).plan);
        const confirmation = randomUUID();
        const currentPlan = () => {
          check();
          reject(preview.draft.id !== binding.parentId || preview.imported.importId !== binding.parentSourceId ||
            (preview.draft.review?.sequence ?? 0) !== binding.revision ||
            preview.draft.targetId !== binding.targetId, 'Stale sync', 409);
          return binding;
        };
        pendingSync = { id, subset:true, input:item.input, snapshot:current, binding,
          current:currentPlan, targetIDs:current.targetIDs, expires:item.expires, confirmation,
          reference:{ ...item.input, run, compact:true } };
        setTimeout(() => { if (pendingSync?.confirmation === confirmation) pendingSync = undefined; },
          Math.max(0, item.expires - Date.now())).unref();
        return { readOnly:true, reserved:true, run, confirmation, expires:item.expires, missing:item.subset.missing };
      } catch { throw new AppError('Cannot reserve sync subset', 409); }
    }
    if (syncAction === 'subset-confirm') {
      const item = syncReservation;
      reject(!item?.subset || item.id !== id || item.confirmation !== input.confirmation, 'Refresh plan', 409);
      syncReservation = undefined;
      reject(item.job !== preview || preview.profile !== native.profile || item.expires <= Date.now() ||
        !isDeepStrictEqual(input, { ...item.input, confirmation:item.confirmation, confirmed:true }), 'Refresh plan', 409);
      const current = await compareImports(id, item.input);
      reject(item.job !== preview || preview.profile !== native.profile || item.expires <= Date.now(), 'Refresh plan', 409);
      return { readOnly:true, checked:true, missing:item.subset.consume(current, native.profile) };
    }
    const item = syncReservation;
    if (syncAction === 'cancel' || syncAction === 'confirm' || syncAction === 'reserve') {
      reject(!item || item.subset || item.id !== id || item.confirmation !== input.confirmation, 'Refresh plan', 409);
      syncReservation = undefined; // Consume before I/O, including failed or interrupted checks.
      if (syncAction === 'cancel') return { readOnly:true, cancelled:true };
      const selection = syncAction === 'reserve' && input.compact === true
        ? { compact:true } : { missing:item.plan.missing };
      reject(item.job !== preview || item.expires <= Date.now() ||
        !isDeepStrictEqual(input, { ...item.input, confirmation:item.confirmation, confirmed:true,
          ...selection }), 'Refresh plan', 409);
      const current = await compareImports(id, item.input);
      reject(item.expires <= Date.now() || !isDeepStrictEqual(current, item.snapshot), 'Refresh plan', 409);
      if (syncAction === 'reserve') {
        const binding = (job, snapshot) => ({
          parentId:job.draft.id, parentSourceId:job.imported.importId, sourceId:snapshot.plan.sourceId,
          targetId:job.draft.targetId, account:snapshot.account, revision:job.draft.review?.sequence ?? 0,
          missing:snapshot.plan.missing
        });
        reject(current.plan.missing.length > syncQueueLimit, 'Sync limit exceeded', 409);
        const live = () => {
          checkPreviewLimit();
          reject(preview !== item.job || preview.profile !== native.profile || preview.transfer ||
            preview.draft.status !== 'ready' || preview.draft.expiresAt <= Date.now() || item.expires <= Date.now() ||
            native.imported('csv')?.importId !== current.plan.sourceId ||
            preview.to.current().userId !== current.account, 'Stale sync', 409);
          return binding(preview, current);
        };
        native.assertMutable();
        try {
          const run = writes.reserveSync(binding(item.job, item.snapshot), live, current.targetIDs);
          const confirmation = randomUUID();
          pendingSync = { id, confirmation, current:live, targetIDs:current.targetIDs,
            reference:{ ...item.input, run, ...selection } };
          setTimeout(() => {
            if (pendingSync?.confirmation === confirmation) pendingSync = undefined;
          }, Math.max(0, item.expires - Date.now())).unref();
          return { readOnly:true, reserved:true, run, confirmation, expires:item.expires };
        } catch { throw new AppError('Cannot reserve sync', 409); }
      }
      return { readOnly:true, checked:true, missing:current.plan.missing };
    }
    syncReservation = undefined;
    reject(syncAction !== undefined && (syncAction !== 'prepare' || input.missingOnly !== true), 'Invalid plan');
    if (syncAction) pendingSync = undefined;
    const snapshot = await compareImports(id, input);
    if (input.missingOnly !== true) return snapshot;
    const { plan } = snapshot;
    if (!syncAction || !plan.missing.length) return plan;
    const confirmation = randomUUID(), expires = Date.now() + 120000;
    syncReservation = { id, job:preview, input, plan, snapshot, confirmation, expires };
    setTimeout(() => {
      if (syncReservation?.confirmation === confirmation) syncReservation = undefined;
    }, 120000).unref();
    return { ...plan, confirmation, expires };
  }
  finally { comparingImports = false; }
}

async function compareImports(id, body, recheck) {
  const planning = body.missingOnly === true;
  const job = preview;
  const draft = job?.draft;
  const fresh = native.imported('csv');
  reject(!draft || draft.id !== id || draft.source !== 'csv' || draft.dest !== 'youtube' ||
    job.imported.name !== 'CSV' || fresh?.name !== 'CSV' || fresh === job.imported ||
    fresh.importId !== body.sourceId || draft.targetId !== body.targetId ||
    Object.keys(body).length !== (planning ? 4 : 3), 'Refresh CSV comparison', 409);
  reject(fresh.partial || job.imported.partial, 'Complete CSV snapshots required', 409);
  const check = () => {
    native.assertMutable();
    job.to.current();
    reject(preview !== job || job.profile !== native.profile || native.imported('csv') !== fresh || draft.status !== 'ready' ||
      job.transfer || draft.expiresAt <= Date.now() || body.revision !== (draft.review?.sequence ?? 0),
      'Stale comparison', 409);
  };
  check();
  checkPreviewLimit();
  let tracks;
  try {
    const { target } = await checkSelection({ ...job, check });
    reject(!Number.isSafeInteger(target.count), 'Unknown target size', 409);
    tracks = await readPlaylist(job.to.official, target, undefined, undefined, true);
    check();
  } catch (error) {
    if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
    throw error;
  }
  reject(tracks.some(track => !track.id || track.unavailable), 'Incomplete target', 409);
  const destination = indexDestination(tracks);
  const account = job.to.current().userId;
  if (recheck) {
    const binding = recheck.binding;
    reject(!planning || binding?.parentId !== draft.id || binding.parentSourceId !== job.imported.importId ||
      binding.sourceId !== fresh.importId || binding.targetId !== draft.targetId ||
      binding.account !== account || binding.revision !== (draft.review?.sequence ?? 0), 'Stale sync recheck', 409);
  }
  const excluded = planning && (recheck
    ? native.priorNativeAttemptsForRecheck(writes, native.profile, draft.targetId, account, nativeGrant,
      recheck.run, recheck.binding)
    : native.priorNativeAttempts(writes, native.profile, draft.targetId, account, nativeGrant));
  const candidates = new Map();
  const previous = new Map();
  draft.rows.forEach(({ track }, i) => {
    const key = track.ids.spotify;
    if (!key) return;
    if (!previous.has(key)) previous.set(key, new Set());
    previous.get(key).add(draft.review?.choices?.[i]);
  });
  const seen = new Set();
  const delta = { readOnly:true, total:fresh.total, existing:0, skipped:0, repeated:0, rows:[], states:[] };
  delta.states = fresh.tracks.map(track => {
    const key = track.ids.spotify;
    const choices = previous.get(key);
    const chosen = choices?.size === 1 ? choices.values().next().value : undefined;
    const known = track.ids.youtube || chosen;
    if (!key || track.unavailable || (chosen && track.ids.youtube && chosen !== track.ids.youtube)) {
      return 'unknown';
    }
    if (seen.has(key)) return 'repeated';
    seen.add(key);
    if (chosen === null) return 'skipped';
    if (known && destination.get(known)) return 'existing';
    // CSV hints alone are not user-confirmed decisions.
    if (planning && chosen && /^[\w-]{11}$/.test(chosen) && !excluded.has(chosen)) {
      if (candidates.has(chosen)) return 'repeated';
      candidates.set(chosen, track.position);
      return 'missing';
    }
    return choices ? 'unknown' : 'new';
  });
  if (planning) {
    const plan = { readOnly:true, total:fresh.total, sourceId: fresh.importId, targetId: draft.targetId, revision: body.revision,
      missing: [...candidates].map(([id, position]) => ({ position, id })),
      rows: delta.states.map((reason, i) => ({ position: fresh.tracks[i].position, reason })) };
    return { plan, account, targetIDs:tracks.map(track => track.id), excluded };
  }
  delta.states.forEach((reason, i) => {
    if (reason === 'new' || reason === 'unknown') delta.rows.push({ position:i+1, reason });
    else delta[reason]++;
  });
  return delta;
}

async function prepareNativePreview(job) {
  const { draft, from, to, check } = job;
  reportProgress(draft, 'checking', draft.dest);
  const { source, target } = await checkSelection(job);
  draft.name = target.name;
  draft.sourceName = source.name;
  draft.sourceExpected = source.count;
  reportProgress(draft, 'reading', draft.source);
  draft.tracks = job.imported ? job.imported.tracks : await readPlaylist(from.official, source);
  check();
  draft.total = draft.tracks.length;
  reportProgress(draft, 'readingTarget', draft.dest);
  const existing = await readPlaylist(to.official, target);
  check();
  const skipped = job.restoreSkips ? savedCSVSkips(job.imported, to.current().userId, draft.targetId, true, job.restoreSkips).skipped : [];
  if (job.restoreSkips) job.restoreUser = to.current().userId;
  const skipSet = new Set(skipped);
  reportProgress(draft, 'matching', draft.dest, 0, draft.total);
  draft.searchStats = { queued: draft.total, completed: 0, startedAt: Date.now() };
  const destination = indexDestination(existing);
  const searches = new Map();
  for (const track of draft.tracks) {
    check();
    if (skipSet.has(draft.rows.length)) {
      draft.rows.push({ track, status:'skipped', match:null, options:[] });
      draft.searchStats.completed = draft.rows.length;
      continue;
    }
    const cache = job.searchCache;
    const key = cache && searchKey(track);
    // The same normalized query may refer to different editions. Re-rank raw
    // candidates on every hit, never store review choices or manual searches.
    const version = cache && JSON.stringify([key, track.title, track.artist, track.album,
      track.duration, track.isrc, track.explicit, track.unavailable]);
    const prior = cache && cache.until > Date.now() && cache.entries.get(version);
    if (prior && !searches.has(key)) searches.set(key, prior);
    const result = await resolveTrack(track, to.official, draft.dest, destination, undefined, searches);
    check();
    if (cache && !prior && result.status === 'matched' && searches.get(key)?.length &&
        cache.entries.size < 800 && cache.until > Date.now()) {
      cache.entries.set(version, searches.get(key));
    }
    if (result.status === 'matched' && cache?.entries.has(version)) job.saved = (job.saved ?? 0) + 1;
    draft.rows.push({ track, ...result, searchedAt: Date.now() });
    draft.searchStats.completed = draft.rows.length;
  }
  check();
  if (job.restoreSkips) {
    const choices = Object.fromEntries(skipped.map(n => [String(n), null]));
    draft.review = validateReview(draft, { generation:draft.reviewGeneration ?? 0, sequence:1, choices, reviewed:[], bulk:[] });
  }
  delete draft.progress;
  draft.status = 'ready';
}

async function playlistsFor(provider,demo) {
  const primary = api(provider,demo);
  const fallback = provider==='youtube' && backupYouTube(demo);
  if (!fallback) return primary.playlists();
  try {
    const playlists = await primary.playlists();
    if (playlists.length) return playlists;
  } catch (error) {
    if (![401,404,502,503,504].includes(error.status)) throw error;
  }
  return (await fallback.playlists()).map(item=>({...item,writable:false,backup:true}));
}
async function sourcePlaylist(job, provider, id, demo, allowPartial = false) {
  let partial;
  if (provider === 'apple') {
    reportProgress(job, 'reading', provider);
    return readWithRetry(async () => {
      const playlist = await applePlaylist(id, (done, total) => {
        job.lastReadAt = Date.now();
        reportProgress(job, 'reading', provider, done, total);
      });
      job.lastReadAt = Date.now();
      return playlist;
    }, undefined, () => reportProgress(job, 'retrying', provider));
  }
  const load = async client => {
    checkStop(job);
    const playlist = await availablePlaylist(provider, id, demo, false, client);
    checkStop(job);
    try {
      const tracks = await readTracks(job, provider, playlist, demo, client);
      return { name: playlist.name, tracks };
    } catch (error) {
      if (allowPartial && error.partial && error.partial.tracks.length > (partial?.tracks.length || 0))
        partial = { name: playlist.name, ...error.partial };
      throw error;
    }
  };
  try { return await load(api(provider,demo)); }
  catch (error) {
    const backup = provider === 'youtube' && backupYouTube(demo);
    if (!backup || ![401,404,502,503,504].includes(error.status)) {
      if (partial) return partial;
      throw error;
    }
    let result;
    try { result = await load(backup); }
    catch (failure) {
      if (partial && [502,503,504].includes(failure.status)) return partial;
      throw failure;
    }
    job.progress.via = 'youtube-data-api';
    return result;
  }
}
async function exportPlaylist(job) {
  const { provider, playlistId, demo } = job;
  reportProgress(job, 'validating', provider);
  const { name, tracks, expected } = await sourcePlaylist(job, provider, playlistId, demo, Boolean(job.id));
  job.expected = expected;
  job.name = expected ? name + ' — ' + tracks.length + ' из ' + expected : name;
  job.count = tracks.length;
  job.unavailable = tracks.filter(t=>t.unavailable).length;
  job.readVia = job.progress.via;
  reportProgress(job, 'formatting');
  return encodeCsv(tracks, provider);
}
function exportView({ id, name, progress, running, error, readVia, count, expected, unavailable }) {
  return { id, name, progress, running, error, readVia, count, expected, unavailable };
}
function startExport(provider, playlistId, demo) {
  const job = { id: randomUUID(), provider, playlistId, demo, account: accountFor(provider)?.userId, running: true };
  startJob(demo, async () => {
    try { job.csv = await exportPlaylist(job); }
    catch (error) { job.error = labelError(error); }
    finally {
      job.running = false;
      job.expires = Date.now() + 15 * 60_000;
    }
  });
  exports.set(job.id, job);
  return job;
}

let requests = 0;
export const isBusy = () => active.size > 0 || requests > 0;
let googleGeneration = 0;
let googleIssue;
function invalidateGoogleLogin() {
  googleGeneration++;
  googleIssue = undefined;
  cancelAuthorization('youtube');
}
function configureNativeGoogle(client) {
  native.assertMutable();
  reject(accountFor('youtube'), 'Disconnect YouTube first', 409);
  configureGoogleDesktop(client);
  invalidateGoogleLogin();
}

let spotifyGeneration = 0;
function invalidateSpotifyLogin() {
  spotifyGeneration++;
  cancelAuthorization('spotify');
}

const server = createServer(async (request, response) => {
  requests++;
  try {
    reject(request.headers.host !== new URL(origin).host, 'Откройте приложение по адресу 127.0.0.1.', 403);
    const url = new URL(request.url, origin);
    const path = url.pathname;
    const demo = url.searchParams.get('demo') === '1';
    const method = request.method;
    if (native) reject(url.origin !== origin || !native.allows(request, url), 'Forbidden', 403);
    if (nativeDemo) {
      const allowed = method === 'GET'
        ? /^\/api\/(status|playlists|drafts(\/[a-f0-9-]+)?)$/
        : /^\/api\/drafts(\/[a-f0-9-]+\/(review|search|stop|resume|apply|verify))?$/;
      reject(!demo || !allowed.test(path), 'Demo only', 403);
    }
    if (method === 'GET' && staticFiles[path]) {
      const [file, type] = staticFiles[path];
      return send(response, 200, readFileSync(resolve(root, file)), type);
    }
    if (method === 'GET' && /^\/auth\/(spotify|youtube)\/callback$/.test(path)) {
      const provider = path.split('/')[2];
      let message;
      const google = native && provider === 'youtube';
      const attempt = googleGeneration;
      try {
        reject(active.has(false), 'Дождитесь текущей операции и подключите аккаунт повторно.', 409);
        const generation = spotifyGeneration;
        const account = await exchange(provider, origin, url.searchParams, Boolean(native));
        native?.assertMutable();
        reject(google && attempt !== googleGeneration, 'Authorization expired', 409);
        reject(native && provider === 'spotify' && generation !== spotifyGeneration, 'Authorization expired', 409);
        reject(active.has(false), 'Дождитесь текущей операции и подключите аккаунт повторно.', 409);
        if (accountFor(provider) && accountFor(provider).userId !== account.userId) {
          throw new AppError('Сначала отключите прежний аккаунт в настройках.');
        }
        if (!account.refreshToken) account.refreshToken = db.accounts[provider]?.refreshToken;
        if (provider === 'spotify' && db.accounts.spotify?.kind === 'browser') { webSpotify.cancel(); delete db.spotifyBrowser; }
        if (provider === 'youtube' && db.youtubeMusic) { webYoutube.close(); delete db.youtubeMusic; }
        if (native) replaceNativePreview();
        db.accounts[provider] = account;
        save();
        message = `${serviceNames[provider]} подключён.`;
        if (google) googleIssue = undefined;
      } catch (error) {
        message = labelError(error);
        if (google && attempt === googleGeneration && !accountFor('youtube')) {
          googleIssue = error.status === 429 ? (error.googleIssue || 'rate') : error.status === 403 ? 'permission'
            : url.searchParams.has('error') ? 'declined' : 'incomplete';
        }
      }
      if (native) return send(response, 200, 'Return to Potok to check account status.', 'text/plain');
      const notice = new URLSearchParams({ demo:'0', notice:message });
      const english = spotifyErrorEnglish(message);
      if (english) notice.set('noticeEn', english);
      return send(response, 303, '', 'text/plain', { Location: `/?${notice}#settings` });
    }
    const json = (body, status = 200) => send(response, status,
      path.startsWith('/api/') && url.searchParams.get('lang') === 'en' ? englishResponse(body, demo) : body);
    if (native && (path === '/bridge/preview/hello' || path === '/bridge/preview/snapshot')) return json(native.chrome.confirm(request, await readJson(request)));
    if (method === 'POST' && path === '/bridge/youtube/import') {
      reject(!/^chrome-extension:\/\/[a-p]{32}$/.test(request.headers.origin || ''), 'Нужно расширение Потока.', 403);
      return json(youtubePair.consume(request.headers.authorization, await readJson(request)));
    }
    if (method === 'POST' && path.startsWith('/bridge/spotify/')) {
      const browserOrigin = request.headers.origin;
      reject(browserOrigin && !/^chrome-extension:\/\/[a-p]{32}$/.test(browserOrigin), 'Запрос принимается только от расширения Потока.', 403);
      const token = request.headers.authorization;
      const body = await readJson(request);
      if (path === '/bridge/spotify/hello' || path === '/bridge/spotify/next') {
        webSpotify.hello(token);
        extensionVersion = typeof body.version === 'string' && /^\d+\.\d+\.\d+$/.test(body.version) ? body.version : null;
        if (path.endsWith('/hello')) return json({ ok: true, version });
      }
      if (path === '/bridge/spotify/next') return json({ job: await webSpotify.next(token) });
      if (path === '/bridge/spotify/result') { webSpotify.result(token, body); return json({ ok: true }); }
      if (path === '/bridge/spotify/progress') { webSpotify.progress(token, body); return json({ ok: true }); }
      throw new AppError('Маршрут не найден.', 404);
    }
    if (method === 'GET' && path === '/api/status') return json({
      version,
      configured: Object.fromEntries(providers.map(provider => [provider,
        configured(provider) || Boolean(native && provider === 'spotify' && db.nativeSpotifyClientId)])),
      accounts: Object.fromEntries(providers.map(provider => {
        const account = accountFor(provider);
        return [provider, demo ? { name: 'Демо-библиотека' }
          : account ? { name: account.name, kind: account.kind } : null];
      })),
      googleIssue: native ? googleIssue : undefined,
      youtubeApiConnected: !demo && Boolean(db.accounts.youtube),
      extensionVersion: !demo && webSpotify.online() ? extensionVersion : null,
      extensionState: process.env.POTOK_EXTENSION_STATE,
      spotifyBrowserOnline: !demo && webSpotify.online(),
    });
    if (native && method === 'GET' && path.startsWith('/api/preview/')) {
      reject(!preview || preview.draft.id !== path.split('/')[3], 'Unknown preview', 404);
      preview.check();
      if (preview.failure) throw preview.failure;
      const snapshot = visibleDraft(preview.draft);
      if (preview.transfer) {
        snapshot.transfer = preview.draft.status === 'applying' ? { status: 'applying' } : preview.transfer;
        snapshot.canResume = false;
      }
      if (preview.imported) {
        snapshot.importPartial = !!preview.imported.partial;
        snapshot.rows?.forEach((row, i) => {
          row.originalPosition = preview.imported.tracks[i].position;
          row.source.ids = preview.imported.tracks[i].ids;
        });
      }
      snapshot.revision = preview.draft.review?.sequence ?? 0;
      snapshot.targetExpected = preview.targetExpected;
      snapshot.targetReceived = preview.targetReceived;
      snapshot.rows?.forEach((row, index) => { row.position = index + 1; });
      return json(snapshot);
    }
    if (native && method === 'GET' && path === '/api/tracks') {
      return json(await nativePlaylists(url.searchParams.get('provider'), url.searchParams.get('id')));
    }
    if (method === 'GET' && path === '/api/playlists') {
      const language = url.searchParams.get('lang');
      if (native) return json(await nativePlaylists(url.searchParams.get('provider')));
      const lists = await playlistsFor(url.searchParams.get('provider'), demo);
      return json(lists.map(item => ({ ...item, name: localizedName(item.name, language) })));
    }
    if (method === 'GET' && path === '/api/export') {
      const provider = url.searchParams.get('provider') === 'apple' ? 'apple' : providerKey(url.searchParams.get('provider'));
      const job = { provider, playlistId: url.searchParams.get('id'), demo };
      const csv = await exportPlaylist(job);
      return csvResponse(response, job.name, csv);
    }
    if (method === 'GET' && path.startsWith('/api/exports/')) {
      const [, , , id, action] = path.split('/');
      const job = exports.get(id);
      reject(!job || job.demo !== demo || (!demo && job.account !== accountFor(job.provider)?.userId), 'Выгрузка не найдена. Запустите экспорт заново.', 404);
      if (!action) return json(exportView(job));
      reject(action !== 'file', 'Маршрут не найден.', 404);
      reject(job.running || !job.csv, 'CSV ещё не готов.', 409);
      return csvResponse(response, job.name, job.csv);
    }
    if (method === 'GET' && path === '/api/drafts') {
      const recent = [...drafts.values()].reverse().filter(d => d.demo === demo && d.expiresAt > Date.now()
        && (demo || providers.every(key => d.accounts[key] === accountFor(key)?.userId)));
      return json(recent.map(d => ({
        id: d.id, name: d.target?.name || d.name || d.sourceName || 'Плейлист',
        source: d.source, dest: d.dest, status: d.status, total: d.total, added: d.added,
        lastActivity: Math.max(d.writeProgress?.at || 0, d.review?.savedAt || 0, d.events?.at(-1)?.at || 0),
        unverified: d.outcomes?.filter(status => status === 'unverified').length || 0,
        createdAt: d.expiresAt - draftLifetime,
      })));
    }
    if (method === 'GET' && path === '/api/pairs') return json(db.pairs.filter(pair => pair.demo === demo).map(pairView));
    if (method === 'GET' && /^\/api\/drafts\/[^/]+\/csv$/.test(path)) {
      const draft = getDraft(path.split('/')[3], demo);
      reject(!draft.snapshot, 'CSV ещё не готов.', 409);
      return csvResponse(response, draft.sourceName, draft.snapshot);
    }
    if (method === 'GET' && path.startsWith('/api/drafts/')) return json(visibleDraft(getDraft(path.split('/')[3], demo)));
    if (method === 'POST' && path.startsWith('/api/')) {
      reject(request.headers.origin && request.headers.origin !== origin || request.headers['sec-fetch-site'] === 'cross-site', 'Запрос с другого сайта заблокирован.', 403);
      const body = await readJson(request);
      if (native && path.endsWith('/stop')) return json(native.stop(preview, path.split('/')[3], body), 202);
      if (native && path.endsWith('/delta') && body.syncAction === 'stop') {
        const { syncAction, ...reference } = body;
        reject(!syncJob?.running || reference.run !== syncJob.run, 'Inactive sync', 409);
        syncReadback(path.split('/')[3], reference);
        if (!syncJob.stopRequested) {
          try { writes.stopSync(reference.run, writes.readSync().plan); }
          catch { reject(true, 'Stale sync stop', 409); }
          syncJob.stopRequested = true;
        }
        return json({ run:reference.run, stopRequested:true });
      }
      if (native && path.endsWith('/delta') && body.syncAction === 'status' && syncJob && body.run === syncJob.run) {
        if (!syncJob.running) native.assertMutable();
        const { syncAction, ...reference } = body;
        return json({ ...syncReadback(path.split('/')[3], reference), ...syncJob });
      }
      native?.assertMutable();
      if (native && path === '/api/preview/youtube-target') {
        try { return json(await native.createTarget(check => youtubeTarget(body, check))); }
        catch (error) {
          if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
          throw error;
        }
      }
      if (native && path === '/api/preview') return json(startNativePreview(body), 202);
      if (native && path === '/api/preview/csv-checkpoint') return json(await csvSkipPreflight(body));
      if (native && path.endsWith('/csv-checkpoint')) return json(await csvReviewCheckpoint(path.split('/')[3], body));
      if (native && path.endsWith('/delta')) return json(await nativeImportDelta(path.split('/')[3], body));
      if (native && path.endsWith('/search')) return json(await searchImportedPreview(path.split('/')[3], body));
      if (native && path.endsWith('/apply')) return json(submitNativePreview(path.split('/')[3], body), 202);
      if (native && path.endsWith('/verify')) {
        checkPreviewLimit();
        reject(Object.keys(body).length !== 1 || typeof body.targetId !== 'string', 'Invalid target');
        return json(await native.verifyNativePlan(writes, native.profile, path.split('/')[3], body.targetId, nativeGrant));
      }
      if (native && path.startsWith('/api/preview/')) return json(await reviewNativePreview(path.split('/')[3], body, path.endsWith('/preflight')));
      const [, , section, id, action] = path.split('/');
      if (section === 'diagnostics' && !id) {
        const checks = {};
        for (const provider of providers) {
          if (active.has(demo)) { checks[provider] = 'busy'; continue; }
          if (!demo && !accountFor(provider)) continue;
          try {
            const client = api(provider,demo);
            if (client === webSpotify.provider) {
              if (!webSpotify.online()) continue;
              await webSpotify.profile();
            } else await client.playlists();
            checks[provider] = 'ok';
          } catch { checks[provider] = 'failed'; }
        }
        const online = !demo && webSpotify.online();
        const result = diagnosticSummary(version,demo,online,online ? extensionVersion : null,checks);
        try { result.apple = appleLink('https://music.apple.com/us/playlist/test/pl.example123').id === 'pl.example123'; }
        catch { result.apple = false; }
        return json(result);
      }
      if (section === 'exports' && !id) {
        reject(typeof body.playlistId !== 'string' || !body.playlistId, 'Выберите плейлист.');
        return json(exportView(startExport(body.provider === 'apple' ? 'apple' : providerKey(body.provider), body.playlistId, demo)), 202);
      }
      if (section === 'youtube-music' && !demo && id === 'playlist') {
        const list = youtubePlaylistId(body.url);
        reject(!list || !db.youtubeMusic, 'Укажите ссылку на плейлист YouTube Music и проверьте подключение.');
        return json(await availablePlaylist('youtube',list,false,body.writable === true));
      }
      if (section === 'youtube-music' && !demo) {
        reject(active.has(false), 'Дождитесь завершения текущей операции.', 409);
        if (id === 'pair') return json(youtubePair.start());
        if (id === 'take') return json(youtubePair.take(body.id));
        if (id === 'connect') {
          reject(typeof body.copied !== 'string' || Buffer.byteLength(body.copied) > 100_000, 'Вставьте запрос browse из Chrome.');
          const account = await webYoutube.connect(body.copied);
          reject(active.has(false), 'Дождитесь завершения текущей операции.', 409);
          reject(accountFor('youtube') && accountFor('youtube').userId !== account.userId,
            'В Chrome выбран другой канал. Переключитесь на канал YouTube, который подключён в Потоке.', 409);
          db.youtubeMusic = { ...account, kind: 'browser' };
          save();
          return json({ name: account.name });
        }
        if (id === 'use-api') {
          reject(!db.accounts.youtube, 'Сначала подключите YouTube Data API.', 409);
          delete db.youtubeMusic;
          webYoutube.close();
          save();
          return json({ ok: true });
        }
        throw new AppError('Маршрут не найден.', 404);
      }
      if (section === 'spotify-browser' && !demo) {
        reject(active.has(false), 'Дождитесь завершения текущей операции.', 409);
        if (id === 'start') return json(webSpotify.start(origin));
        if (id === 'connect') {
          const account = await webSpotify.profile();
          reject(active.has(false), 'Дождитесь завершения текущей операции.', 409);
          db.accounts.spotify = account;
          save();
          return json({ name: account.name });
        }
        if (id === 'playlist') {
          reject(db.accounts.spotify?.kind !== 'browser', 'Сначала подключите Spotify через расширение.');
          return json(await webSpotify.register(body.url, body.writable === true), 201);
        }
        throw new AppError('Маршрут не найден.', 404);
      }
      if (native && path === '/api/config/spotify') {
        reject(!body || typeof body.clientId !== 'string' || !/^[a-zA-Z0-9]{32}$/.test(body.clientId) ||
          Object.keys(body).some(key => !['clientId', 'confirmReplace'].includes(key)), 'Invalid Spotify Client ID');
        if (body.clientId === db.nativeSpotifyClientId) return json({ ok: true });
        reject(accountFor('spotify') || active.has(false), 'Disconnect Spotify first', 409);
        reject((db.nativeSpotifyClientId || configured('spotify')) && body.confirmReplace !== true,
          'Confirm replacement', 409);
        const previous = db.nativeSpotifyClientId;
        db.nativeSpotifyClientId = body.clientId;
        try { save(); } catch (error) { db.nativeSpotifyClientId = previous; throw error; }
        invalidateSpotifyLogin();
        return json({ ok: true });
      }
      if (native) reject(body.clientId !== undefined, 'Forbidden', 403);
      if (native && section === 'connect' && id === 'youtube') {
        reject(accountFor('youtube'), 'Disconnect YouTube first', 409);
        invalidateGoogleLogin();
      }
      if (section === 'connect' && !demo) return json({ url: authorize(providerKey(id), origin,
        native && id === 'spotify' ? db.nativeSpotifyClientId : body.clientId) });
      if (section === 'disconnect' && !demo) {
        reject(active.has(false), 'Дождитесь завершения текущей операции.', 409);
        if (native && id === 'spotify') invalidateSpotifyLogin();
        if (native && id === 'youtube') invalidateGoogleLogin();
        if (native) replaceNativePreview();
        delete db.accounts[providerKey(id)];
        if (id === 'spotify') { webSpotify.cancel(); delete db.spotifyBrowser; }
        if (id === 'youtube') { webYoutube.close(); delete db.youtubeMusic; }
        db.pairs = db.pairs.filter(pair => pair.demo);
        for (const [key, draft] of drafts) {
          if (draft.demo) continue;
          writes.clear(draft);
          journal.clear(draft);
          drafts.delete(key);
          delete db.drafts[key];
        }
        save();
        return json({ ok: true });
      }
      if (section === 'drafts' && !id) {
        reject(nativeDemo && !providers.includes(body.source), 'Demo only', 403);
        const source = ['apple', 'csv'].includes(body.source) ? body.source : providerKey(body.source);
        const dest = providerKey(body.dest);
        reject(source === dest, 'Выберите разные сервисы.');
        reject(source !== 'csv' && typeof body.sourceId !== 'string', 'Выберите плейлист.');
        reject(source === 'csv' && typeof body.csv !== 'string', 'Выберите CSV-файл.');
        reject(source === 'csv' && Buffer.byteLength(body.csv) > 4_000_000, 'Файл слишком большой. Максимум 4 МБ.', 413);
        const name = body.targetId || !body.name && source !== 'csv' ? undefined : validateName(body.name, dest);
        const draft = { id: randomUUID(), schemaVersion: draftSchema, demo, accounts: userIds(), source, dest, name, targetId: body.targetId, matchingRevision,
          sourceId: body.sourceId, csv: body.csv, rows: [], searches: new Map(), expiresAt: Date.now() + draftLifetime, added: 0 };
        prepareDraft(draft);
        drafts.set(draft.id, draft);
        return json(visibleDraft(draft), 202);
      }
      if (section === 'drafts' && action === 'review') {
        const draft = getDraft(id, demo);
        reject(!['ready','paused','partial'].includes(draft.status), 'Дождитесь завершения операции.', 409);
        const review = validateReview(draft, body);
        saveDraft({ ...draft, review });
        draft.review = review;
        return json({ sequence: review.sequence });
      }
      if (section === 'drafts' && action === 'search') {
        const draft = getDraft(id, demo);
        reject(!['ready','paused','partial'].includes(draft.status) || active.has(demo), 'Дождитесь завершения операции.', 409);
        const row = draft.rows[body.index];
        const query = typeof body.query === 'string' ? body.query.trim() : '';
        reject(!Number.isInteger(body.index) || !row || !query || query.length > 500, 'Проверьте трек и запрос.');
        const client = api(draft.dest, demo);
        active.add(demo);
        try {
          const results = await searchOptions(client, draft, row, query);
          saveDraft(draft);
          return json(results.map(t=>publicTrack(t,draft.dest,demo)));
        } finally { active.delete(demo); }
      }
      if (section === 'drafts' && action === 'stop') {
        const draft = getDraft(id, demo);
        if (['preparing','applying'].includes(draft.status)) {
          draft.stopRequested = true;
          saveDraft(draft);
        }
        return json(visibleDraft(draft), 202);
      }
      if (section === 'drafts' && action === 'resume') {
        const draft = getDraft(id, demo);
        reject(active.has(demo), 'Дождитесь завершения текущей операции.', 409);
        const retryErrors = body.retryErrors === true && draft.rows.some(row => row.status === 'searchFailed');
        reject(!canResumeDraft(draft) && !(retryErrors && draft.status === 'ready'), 'Сейчас проверку продолжить нельзя.', 409);
        if (body.skipFailed === true && draft.failedPosition === draft.rows.length+1 && draft.tracks?.[draft.rows.length]) {
          draft.rows.push({ track:draft.tracks[draft.rows.length], searchedAt:Date.now(), status:'skipped', match:null, options:[] });
        }
        if (body.acceptPartial === true && draft.partialSource) {
          const { name, tracks, expected } = draft.partialSource;
          draft.name ||= nameForDraft(name, draft.dest);
          draft.sourceName = name;
          draft.sourceExpected = expected;
          draft.sourceUnavailable = tracks.filter(t => t.unavailable).length;
          const snapshot = encodeCsv(tracks, draft.source);
          draft.tracks = snapshotRows(snapshot, tracks);
          draft.snapshot = snapshot;
          draft.total = draft.tracks.length;
          delete draft.partialSource;
          draft.acceptPartial = true;
        }
        prepareDraft(draft, retryErrors, body.choices || {});
        return json(visibleDraft(draft), 202);
      }
      if (section === 'drafts' && ['apply','verify'].includes(action)) {
        const draft = getDraft(id, demo);
        applyDraft(draft, body.choices, body.retry, action === 'verify');
        return json(visibleDraft(draft), 202);
      }
      if (section === 'pairs' && !id) {
        const settings = pairSettings(body);
        const lists = await pairPlaylists(settings.mode, body, demo);
        const playlists = Object.fromEntries(providers.map((provider, i) => [provider, lists[i].id]));
        reject(db.pairs.some(pair => pair.demo === demo && providers.every(provider => pair.playlists[provider] === playlists[provider])), 'Эти плейлисты уже связаны.', 409);
        if (!demo) reject(active.has(false), 'Дождитесь завершения текущей операции.', 409);
        const pair = { id: randomUUID(), demo, accounts: userIds(), playlists,
          names: Object.fromEntries(providers.map((provider, i) => [provider, lists[i].name])), ...settings };
        db.pairs.push(pair);
        save();
        return json(pairView(pair), 201);
      }
      if (section === 'pairs') {
        const pair = getPair(id, demo);
        if (action === 'run') { startSync(pair, true); return json(pairView(pair), 202); }
        reject(pair.running, 'Дождитесь окончания синхронизации.', 409);
        if (action === 'settings') {
          const settings = pairSettings(body);
          if (pair.mode !== settings.mode) await pairPlaylists(settings.mode, pair.playlists, demo);
          reject(pair.running || !db.pairs.includes(pair), 'Состояние связки изменилось. Повторите операцию.', 409);
          Object.assign(pair, settings);
        }
        else if (action === 'delete') db.pairs = db.pairs.filter(item => item !== pair);
        else throw new AppError('Маршрут не найден.', 404);
        save();
        return json(pairView(pair));
      }
    }
    return json({ error: 'Страница не найдена.' }, 404);
  } catch (error) {
    if (!response.headersSent) {
      const language = new URL(request.url, origin).searchParams.get('lang');
      if (native && error.retryAfter) {
        return send(response, 429, { error: error.message, retryAfter: error.retryAfter },
          'application/json', { 'Retry-After': String(error.retryAfter) });
      }
      send(response, error instanceof AppError ? error.status : 500, { error: localizedError(labelError(error), language) });
    }
  } finally { requests--; }
});
server.on('close', () => webYoutube.close());
export const ready = new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => {
    server.off('error', reject);
    resolve();
    console.log(`Поток · ${origin}`);
    if (native) return native.start(server, origin, configureNativeGoogle, () => preview?.draft.status === 'preparing', writes, nativeGrant, continuationCommand);
    resumeInterruptedWrite();
    if (upgradedDrafts) save();
    runScheduled();
  });
});
