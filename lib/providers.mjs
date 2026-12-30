import { parseSpotifyTrack } from './parser-spotify.mjs';
import { parseYouTubeVideo, parseYouTubeMusicTrack } from './parser-youtube.mjs';
import { randomBytes, createHash } from 'node:crypto';
import { AppError, playlistUrl, serviceNames } from './tracks.mjs';

const spotify = {
  id: process.env.SPOTIFY_CLIENT_ID,
  authorization: 'https://accounts.spotify.com/authorize', token: 'https://accounts.spotify.com/api/token',
  scope: 'playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public',
};
const youtube = {
  id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET,
  authorization: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
  scope: 'https://www.googleapis.com/auth/youtube.force-ssl',
};
// Only the native owner pipe supplies a Desktop client. Endpoints and scope stay fixed.
export function configureGoogleDesktop({ client_id: id, client_secret: secret }) {
  if (typeof id !== 'string' || !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(id) ||
      typeof secret !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(secret)) {
    throw new AppError('Invalid Desktop client', 400);
  }
  youtube.id = id;
  youtube.secret = secret;
}
const oauth = { spotify, youtube };
export const configured = provider => Boolean(oauth[provider]?.id && (provider === 'spotify' || oauth[provider].secret));
const callbacks = new Map();
export const cancelAuthorization = provider => callbacks.delete(provider);
const redirect = (origin, provider) => `${origin}/auth/${provider}/callback`;

export function authorize(provider, origin, customId) {
  const clientId = provider === 'spotify' && customId ? customId : oauth[provider].id;
  if (provider === 'spotify' && customId && (typeof customId !== 'string' || !/^[a-zA-Z0-9]{32}$/.test(customId)))
    throw new AppError('Проверьте Client ID Spotify. Нужны 32 символа.');
  if (!clientId || (provider !== 'spotify' && !configured(provider))) throw new AppError(`Сначала укажите ключи ${serviceNames[provider]} в .env.`);
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  callbacks.set(provider, { clientId, state, verifier, expiresAt: Date.now() + 10 * 60_000 });
  const params = {
    client_id: clientId, response_type: 'code', scope: oauth[provider].scope,
    redirect_uri: redirect(origin, provider), state,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    ...(provider === 'youtube' ? { access_type: 'offline', prompt: 'consent select_account' } : { show_dialog: 'true' }),
  };
  return `${oauth[provider].authorization}?${new URLSearchParams(params)}`;
}

const denied = 'Spotify запретил операцию (403). Проверьте права аккаунта и доступ приложения к этой функции API.';
const quota = 'Квота Spotify API исчерпана. Проверьте квоту приложения перед повтором.';
const limited = 'Spotify временно ограничил частоту запросов (429).';

export function spotifyErrorEnglish(message) {
  if (message === denied) return 'Spotify denied this operation (403). Check account permissions and app access to this endpoint.';
  if (message === quota) return 'Spotify API quota exhausted. Check the app quota before retrying.';
  if (message.startsWith(limited)) {
    const seconds = message.match(/через (\d+) с/);
    return 'Spotify temporarily limited requests (429). ' + (seconds ? 'Retry in ' + seconds[1] + ' seconds.' : 'Try again later.');
  }
}

async function http(url, options, provider) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000), redirect: 'error' });
  } catch {
    throw new AppError(`${serviceNames[provider]} не ответил. Повторите попытку.`, 503);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = data?.error?.errors?.[0]?.reason;
    const rateLimit = message => {
      const error = new AppError(message, 429);
      const value = response.headers?.get('Retry-After');
      const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
      if (Number.isSafeInteger(seconds) && seconds > 0) error.retryAfter = seconds;
      return error;
    };
    if (provider === 'spotify') {
      const error = data?.error;
      if ([error, error?.reason, error?.code, error?.message, data?.code, data?.reason, data?.error_description, reason]
        .some(value => typeof value === 'string' && /\bQUOTA_EXCEEDED\b/i.test(value)))
        throw rateLimit(quota);
      if (response.status === 429) {
        const delay = response.headers.get('Retry-After');
        const wait = /^\d+$/.test(delay) && Number.isSafeInteger(Number(delay)) && Number(delay) > 0
          ? 'Повторите через ' + Number(delay) + ' с.' : 'Повторите позже.';
        throw rateLimit(limited + ' ' + wait);
      }
      if (response.status === 403) throw new AppError(denied, 403);
    }
    if (response.status === 429 || /quota|rateLimit|dailyLimit/i.test(reason || '')) {
      const message = provider === 'youtube' ? 'Достигнут лимит запросов YouTube. Продолжите после обновления квоты.' : 'Слишком много запросов к Spotify. Попробуйте позже.';
      const error = rateLimit(message);
      if (provider === 'youtube') error.googleIssue = /quota|dailyLimit/i.test(reason || '') ? 'quota' : 'rate';
      throw error;
    }
    if (response.status === 401 || data?.error === 'invalid_grant') {
      throw new AppError(`Подключите ${serviceNames[provider]} заново.`, 401);
    }
    if (response.status === 403) throw new AppError(`${serviceNames[provider]} не разрешил операцию. Проверьте права аккаунта и настройки API.`, 403);
    if (response.status === 404) throw new AppError(`${serviceNames[provider]} не нашёл запрошенный объект.`, 404);
    throw new AppError(`${serviceNames[provider]} отклонил запрос (код ${response.status}${provider === 'youtube' && reason ? `, ${reason}` : ''}).`, 502);
  }
  return data;
}

async function tokenRequest(provider, params, clientId) {
  const config = oauth[provider];
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  params.client_id = clientId || config.id;
  if (provider === 'youtube') params.client_secret = config.secret;
  return http(config.token, { method: 'POST', headers, body: new URLSearchParams(params) }, provider);
}

function credentials(token, previous = {}) {
  return { ...previous, accessToken: token.access_token, refreshToken: token.refresh_token || previous.refreshToken,
    expiresAt: Date.now() + (Number(token.expires_in) || 3600) * 1000 };
}

export async function exchange(provider, origin, query, native = false) {
  const pending = callbacks.get(provider);
  if (!pending || pending.expiresAt < Date.now() || query.get('state') !== pending.state) {
    throw new AppError('Ссылка на подключение устарела. Начните заново.');
  }
  callbacks.delete(provider);
  if (!query.get('code')) throw new AppError('Подключение отменено.');
  const token = await tokenRequest(provider, { grant_type: 'authorization_code', code: query.get('code'),
    redirect_uri: redirect(origin, provider), code_verifier: pending.verifier }, pending.clientId);
  const account = credentials(token);
  if (native) {
    if (provider === 'youtube' && !token.scope?.split(' ').includes(youtube.scope))
      throw new AppError('Missing YouTube permission', 403);
    account.grantedScope = token.scope;
  }
  if (provider === 'spotify') account.clientId = pending.clientId;
  const profile = await makeProvider(provider, () => account, value => Object.assign(account, value)).profile();
  return { ...account, ...profile };
}

const groups = function* (items, size) {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
};
const youtubeQuery = track => [track.title, track.artist?.split(';')[0]].filter(Boolean).join(' ');

export function makeProvider(provider, getAccount, saveAccount) {
  const root = provider === 'spotify' ? 'https://api.spotify.com/v1' : 'https://www.googleapis.com/youtube/v3';
  let refreshing;
  async function accessToken(rejected) {
    const account = getAccount();
    if (!account) throw new AppError(`Подключите ${serviceNames[provider]}.`, 401);
    if (account.expiresAt > Date.now() + 30_000 && rejected !== account.accessToken) return account.accessToken;
    if ((!configured(provider) && !account.clientId) || !account.refreshToken) throw new AppError(`Подключите ${serviceNames[provider]} заново.`, 401);
    refreshing ??= tokenRequest(provider, { grant_type: 'refresh_token', refresh_token: account.refreshToken }, account.clientId)
      .then(result => {
        if (getAccount() !== account) throw new AppError(`Подключение ${serviceNames[provider]} изменилось. Повторите операцию.`, 409);
        const next = credentials(result, account);
        saveAccount(next);
        return next.accessToken;
      }).finally(() => { refreshing = undefined; });
    return refreshing;
  }
  async function request(path, params = {}, body) {
    const url = `${root}${path}?${new URLSearchParams(params)}`;
    const send = token => http(url, { method: body ? 'POST' : 'GET', headers: {
      Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}),
    }, body: body && JSON.stringify(body) }, provider);
    const token = await accessToken();
    try { return await send(token); }
    catch (error) {
      if (error.status !== 401) throw error;
      return send(await accessToken(token));
    }
  }
  async function spotifyPages(path, limit = 50, onProgress) {
    const items = [];
    let page;
    do {
      page = await request(path, { limit, offset: items.length });
      if (!Array.isArray(page?.items) || (page.next && !page.items.length)
        || (Number.isInteger(page.offset) && page.offset !== items.length)
        || items.length + page.items.length > 10000)
        throw new AppError('Spotify прервал загрузку списка. Повторите экспорт.', 502);
      items.push(...page.items);
      onProgress?.(items.length, page.total);
    } while (page.next && page.items.length);
    return items;
  }
  async function youtubePages(path, params, onProgress) {
    const items = [];
    let pageToken;
    const visited = new Set();
    do {
      const page = await request(path, { ...params, maxResults: 50, ...(pageToken && { pageToken }) });
      if (!Array.isArray(page.items) || (page.nextPageToken && visited.has(page.nextPageToken))
        || items.length + page.items.length > 10000) throw new AppError('Не удалось прочитать плейлист.',502);
      visited.add(page.nextPageToken);
      items.push(...page.items);
      onProgress?.(items.length, page.pageInfo?.totalResults);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return items;
  }

  if (provider === 'spotify') return {
    async profile({ requirePremium = false, personalClientId } = {}) {
      const user = await request('/me');
      // Personal /me omits subscription data. Validate the configured OAuth
      // grant independently, without treating it as proof of Premium.
      if (personalClientId !== undefined) {
        const account = getAccount();
        if (typeof personalClientId !== 'string' || !/^[a-zA-Z0-9]{32}$/.test(personalClientId) ||
            account.clientId !== personalClientId || !user?.id || account.userId !== user.id ||
            !account.grantedScope?.split(/\s+/).includes('playlist-read-private'))
          throw new AppError('Проверьте приложение Spotify Personal, аккаунт и разрешения.', 403);
      }
      if ((requirePremium || (personalClientId !== undefined && Object.hasOwn(user, 'product'))) &&
          user?.product !== 'premium') throw new AppError('Spotify Premium не подтверждён.', 403);
      return { userId: user.id, name: user.display_name || user.id };
    },
    async playlists() {
      const items = await spotifyPages('/me/playlists');
      return items.filter(item => item && item.owner?.id === getAccount().userId).map(item => ({
        id: item.id, name: item.name, count: item.items?.total ?? item.tracks?.total ?? null,
        url: playlistUrl(provider, item.id),
      }));
    },
    async tracks(id, { onProgress } = {}) {
      const items = await spotifyPages(`/playlists/${encodeURIComponent(id)}/items`, 50, onProgress);
      return items.map((entry,i) => parseSpotifyTrack(entry?.item || entry?.track,i+1));
    },
    async search(track) {
      const source = track.alternative || track;
      const q = [source.title, source.artist?.split(';')[0]].filter(Boolean).join(' ').slice(0, 240);
      const data = await request('/search', { q, type: 'track', limit: 10 });
      return (data.tracks?.items || []).map(item => parseSpotifyTrack(item)).filter(item => item.id && !item.unavailable);
    },
    async lookup(id) {
      const item = parseSpotifyTrack(await request(`/tracks/${encodeURIComponent(id)}`));
      return item.unavailable ? null : item;
    },
    async create(name) {
      const item = await request('/me/playlists', {}, { name, public: false });
      return { id: item.id, name: item.name, url: playlistUrl(provider, item.id) };
    },
    async add(id, ids, added, _unverified, context) {
      for (const batch of groups(ids, 100)) {
        if (context?.checkSpotifyBatch) await context.checkSpotifyBatch(batch);
        context?.beforeWrite(...batch);
        await request(`/playlists/${encodeURIComponent(id)}/items`, {}, { uris: batch.map(value => `spotify:track:${value}`) });
        for (const value of batch) added(value);
      }
    },
  };

  async function videos(ids) {
    const output = [];
    for (const batch of groups(ids, 50)) {
      const page = await request('/videos', { part: 'snippet,contentDetails', id: batch.join(',') });
      output.push(...(page.items || []));
    }
    return output.filter(video => video.snippet?.categoryId === '10').map(video => parseYouTubeVideo(video));
  }
  async function searchVideos(q, maxResults) {
    const data = await request('/search', { part: 'snippet', q, type: 'video', videoCategoryId: '10', maxResults });
    const ids = [...new Set((data.items || []).map(item => item.id?.videoId).filter(Boolean))];
    return videos(ids);
  }
  return {
    async profile() {
      const channel = (await request('/channels', { part: 'snippet', mine: true })).items?.[0];
      if (!channel) throw new AppError('У выбранного аккаунта нет канала YouTube.');
      return { userId: channel.id, name: channel.snippet.title };
    },
    async playlists() {
      const items = await youtubePages('/playlists', { part: 'snippet,contentDetails', mine: true });
      return items.map(item => ({ id: item.id, name: item.snippet.title, count: item.contentDetails.itemCount, url: playlistUrl(provider, item.id) }));
    },
    async tracks(id, { onProgress } = {}) {
      const items = await youtubePages('/playlistItems', { part: 'snippet,contentDetails', playlistId: id }, onProgress);
      const ids = [...new Set(items.map(item => item.contentDetails?.videoId).filter(Boolean))];
      const tracks = new Map((await videos(ids)).map(track => [track.id, track]));
      return items.map((item,i) => {
        const videoId = item.contentDetails?.videoId;
        return parseYouTubeMusicTrack(tracks.get(videoId) || { id: videoId, title:item.snippet?.title, unavailable:true },i+1);
      });
    },
    search(track) {
      return searchVideos(youtubeQuery(track).slice(0, 240), 8);
    },
    searchGroup(tracks) {
      const terms = tracks.map(track => youtubeQuery(track).replace(/[|"]/g, ' ')
        .replace(/(^|\s)-+/g, '$1').replace(/\s+/g, ' ').trim());
      const distinct = [...new Set(terms.filter(Boolean))];
      // Keep the search URL small even for percent-encoded titles.
      while (new URLSearchParams({ q: distinct.join('|') }).toString().length > 1600) distinct.pop();
      return distinct.length < 2 ? [] : searchVideos(distinct.join('|'), 50);
    },
    async lookup(id) {
      return (await videos([id]))[0] || null;
    },
    async create(name) {
      const item = await request('/playlists', { part: 'snippet,status' }, { snippet: { title: name }, status: { privacyStatus: 'private' } });
      return { id: item.id, name: item.snippet.title, url: playlistUrl(provider, item.id) };
    },
    async add(id, ids, added, _unverified, context) {
      for (const value of ids) {
        context?.beforeWrite(value);
        await request('/playlistItems', { part: 'snippet' }, { snippet: { playlistId: id, resourceId: { kind: 'youtube#video', videoId: value } } });
        added(value);
      }
    },
  };
}
