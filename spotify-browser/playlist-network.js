(() => {
  const playlistId = location.pathname.match(/^\/(?:intl-[a-z-]+\/)?playlist\/([a-zA-Z0-9]{22})\/?$/)?.[1];
  if (!playlistId || new URLSearchParams(location.search).get('potok-read') !== 'playlist-data') return;

  const endpoint = 'https://api-partner.spotify.com/pathfinder/v2/query';
  const uri = `spotify:playlist:${playlistId}`;
  const nativeFetch = window.fetch.bind(window);
  const originalFetch = window.fetch;
  let resolveFirstPage;
  const firstPage = new Promise(resolve => { resolveFirstPage = resolve; });

  function restoreFetch() {
    if (window.fetch === observeFetch) window.fetch = originalFetch;
  }

  function observeFetch(input, init) {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== endpoint) return nativeFetch(input, init);

    const request = new Request(input, init);
    const samePlaylist = request.clone().json().then(payload =>
      payload.operationName === 'fetchPlaylist'
        && payload.variables?.uri === uri && payload.variables.offset === 0 ? payload : null
    ).catch(() => null);
    return nativeFetch(request.clone()).then(async response => {
      if (!response.ok) return response;
      const payload = await samePlaylist;
      if (payload) {
        void response.clone().json().then(page => {
          if (page.data?.playlistV2?.uri !== uri) return;
          clearTimeout(captureTimeout);
          restoreFetch();
          resolveFirstPage({ request, payload, page });
        }).catch(() => {});
      }
      return response;
    });
  }

  function parsePage(page, offset, expectedTotal, revision) {
    const playlist = page?.data?.playlistV2;
    const content = playlist?.content;
    if (page?.errors?.length || playlist?.uri !== uri || typeof playlist.revisionId !== 'string'
      || (revision !== undefined && playlist.revisionId !== revision)
      || content?.pagingInfo?.offset !== offset || !Array.isArray(content.items)
      || !Number.isSafeInteger(content.totalCount) || content.totalCount < 0 || content.totalCount > 10000
      || (expectedTotal !== undefined && content.totalCount !== expectedTotal)
      || offset + content.items.length > content.totalCount
      || (!content.items.length && offset < content.totalCount)) {
      throw new Error('Spotify вернул неполную или изменившуюся страницу плейлиста.');
    }
    return { items: content.items, total: content.totalCount, revision: playlist.revisionId };
  }

  function trackMetadata(entry) {
    const track = entry?.itemV2?.data;
    const id = track?.uri?.match(/^spotify:track:([a-zA-Z0-9]{22})$/)?.[1];
    return {
      id,
      title: track?.name || 'Недоступный трек',
      artist: track?.artists?.items?.map(artist => artist.profile?.name).filter(Boolean).join('; ') || '',
      album: track?.albumOfTrack?.name || '',
      duration: track?.trackDuration?.totalMilliseconds || 0,
      unavailable: !id || track?.playability?.playable === false,
    };
  }

  async function readAll(seed, signal, progress) {
    let page = parsePage(seed.page, 0);
    const { total, revision } = page;
    const tracks = page.items.map(trackMetadata);
    progress(tracks.length, total);
    while (tracks.length < total) {
      const offset = tracks.length;
      const body = JSON.stringify({ ...seed.payload, variables: { ...seed.payload.variables, offset } });
      // Reuse the web player's authenticated read in this page, with only the page offset changed.
      const response = await nativeFetch(seed.request.clone(), { body, signal, redirect: 'error' });
      if (!response.ok) throw new Error('Spotify не отдал очередную страницу плейлиста.');
      page = parsePage(await response.json(), offset, total, revision);
      tracks.push(...page.items.map(trackMetadata));
      progress(tracks.length, total);
    }
    return tracks;
  }

  function receive(event) {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin || message?.type !== 'potok-spotify-read-playlist'
      || message.id !== playlistId || typeof message.nonce !== 'string') return;

    window.removeEventListener('message', receive);
    const send = data => window.postMessage({
      ...data, type: 'potok-spotify-playlist-data', id: playlistId, nonce: message.nonce,
    }, location.origin);
    void (async () => {
      try {
        const seed = await firstPage;
        if (!seed) throw new Error('Spotify не прислал первую страницу плейлиста.');
        const tracks = await readAll(seed, AbortSignal.timeout(38_000), (done, total) => send({ done, total }));
        send({ tracks });
      } catch {
        send({ failed: true });
      }
    })();
  }

  window.fetch = observeFetch;
  const captureTimeout = setTimeout(() => {
    restoreFetch();
    resolveFirstPage(null);
  }, 15_000);
  window.addEventListener('message', receive);
})();
