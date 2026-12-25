// Runs in the isolated world of the playlist tab selected by the user.
export async function readPlaylist() {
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
  let last = 0, stable = 0;
  for (let i=0; i<180; i++) {
    if (location.href !== page || !shelf.isConnected) return {error:'Страница изменилась. Повторите импорт.'};
    const list = rows();
    if (list.length && (total === list.length || stable >= 6)) {
      if (total && total !== list.length) return {error:'Загружено ' + list.length + ' из ' + total + '. Повторите импорт.'};
      const tracks = list.map(row => {
        const a = row.querySelector('a[href*="watch?v="]');
        const columns = row.querySelectorAll('.flex-column');
        const duration = text(row.querySelector('.fixed-column')).match(/^(?:\d+:)?\d+:\d\d$/);
        return {id:a ? new URL(a.href).searchParams.get('v') : '',title:text(a),
          artist:text(columns[1]),album:text(columns[2]),
          duration:duration ? duration[0].split(':').reduce((n,s)=>n*60+Number(s),0)*1000 : 0};
      });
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
