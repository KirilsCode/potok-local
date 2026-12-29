// Runs in the isolated world of the playlist tab selected by the user.
export async function readPlaylist(previewId) {
  const page = location.href;
  const shelf = document.querySelector('ytmusic-playlist-shelf-renderer');
  if (location.origin !== 'https://music.youtube.com' || location.pathname !== '/playlist' || !shelf)
    return {error:'Откройте плейлист YouTube Music и дождитесь загрузки.'};
  const text = el => el?.textContent?.trim() || '';
  const header = document.querySelector('ytmusic-responsive-header-renderer, ytmusic-detail-header-renderer');
  const name = text(header?.querySelector('h2, #title, .title')) || document.title;
  const count = text(header).match(/([\d.,\s]+)\s*(?:songs?|tracks?|трек|пес|компози|titel|піс)/i);
  const total = Number(count?.[1].replace(/\D/g,'') || 0);
  const rows = () => [...shelf.querySelectorAll('ytmusic-responsive-list-item-renderer')];
  if (previewId && (document.visibilityState !== 'visible' || location.search === '' ||
      new URL(page).searchParams.get('list') !== previewId)) return {error:true};
  let last = 0, stable = 0;
  for (let i=0; i<180; i++) {
    if (location.href !== page || !shelf.isConnected) return {error:'Страница изменилась. Повторите импорт.'};
    const list = previewId ? rows().filter(row => {
      if (!row.getClientRects().length || row.checkVisibility?.() === false) return false;
      const rect = row.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < innerHeight;
    }) : rows();
    if (previewId && (!list.length || list.length > 500)) return {error:true};
    if (previewId || list.length && (total === list.length || stable >= 6)) {
      if (!previewId && total && total !== list.length) return {error:'Загружено ' + list.length + ' из ' + total + '. Повторите импорт.'};
      const tracks = list.map(row => {
        const a = row.querySelector('a[href*="watch?v="]');
        const columns = row.querySelectorAll('.flex-column');
        const duration = text(row.querySelector('.fixed-column')).match(/^(?:\d+:)?\d+:\d\d$/);
        return {id:a ? new URL(a.href).searchParams.get('v') : '',title:text(a),
          artist:text(columns[1]),album:text(columns[2]),
          duration:duration ? duration[0].split(':').reduce((n,s)=>n*60+Number(s),0)*1000 : 0};
      });
      if (previewId) {
        // Only explicit accessibility positions can span virtualized pages.
        const size = Number(list[0].getAttribute('aria-setsize'));
        const indexed = Number.isSafeInteger(size) && size > 0 && size <= 10000 && (!total || total === size) &&
          list.every(row => row.getAttribute('aria-setsize') === String(size) &&
            /^[1-9]\d{0,4}$/.test(row.getAttribute('aria-posinset')));
        return { id: previewId, name: name.slice(0, 300), total: indexed ? size : total, indexed,
          rows: tracks.map(({id,title,artist,duration}, i) => ({
            id: /^[\w-]{11}$/.test(id || '') ? id : null, title: title.slice(0, 500),
            artist: artist.slice(0, 500), duration,
            ...(indexed && { position: Number(list[i].getAttribute('aria-posinset')) }),
          })) };
      }
      if (tracks.some(t=>!t.id || !t.title || !t.artist)) return {error:'Есть недоступные строки. Используйте ручное подключение.'};
      return {name,tracks,total};
    }
    stable = list.length === last ? stable+1 : 0;
    last = list.length;
    shelf.lastElementChild?.scrollIntoView({block:'end'});
    await new Promise(resolve=>setTimeout(resolve,700));
  }
  return {error:'Не удалось дочитать плейлист.'};
}

export async function connectYoutube(config) {
  const [tab] = await chrome.tabs.query({active:true,lastFocusedWindow:true});
  if (!tab?.url?.startsWith('https://music.youtube.com/playlist?')) throw new Error('Откройте плейлист в YouTube Music.');
  const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:readPlaylist});
  if (!result?.tracks) throw new Error(result?.error || 'Не удалось прочитать список.');
  const response = await fetch(config.origin+'/bridge/youtube/import',{
    method:'POST',headers:{Authorization:'Bearer '+config.token,'Content-Type':'application/json'},
    body:JSON.stringify(result),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)
  });
  const reply = await response.json();
  if (!response.ok) throw new Error(reply.error || 'Ошибка импорта.');
  return reply;
}
