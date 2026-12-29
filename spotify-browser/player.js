(() => {
  if (globalThis.potokPlayerLoaded) return;
  globalThis.potokPlayerLoaded = true;

  const query = (selector, root = document) => root.querySelector(selector);
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const text = node => (node?.innerText || node?.textContent || '').trim().replace(/\s+/g, ' ');
  const label = node => (node.getAttribute('aria-label') || node.getAttribute('title') || text(node) || query('img[alt]', node)?.alt || '').trim();
  const idFrom = (node, type) => new URL(node?.getAttribute('href') || '/', location.origin).pathname.match(new RegExp(`/(?:intl-[a-z-]+/)?${type}/([^/]+)$`))?.[1];
  const buttons = 'button, [role="button"], [role="menuitem"], [role="menuitemcheckbox"]';
  const menuItems = '[role="menuitem"], [role="menuitemcheckbox"], [role="option"], [data-testid="context-menu"] button';
  const shown = node => node.isConnected && node.getClientRects().length > 0 && !node.closest('[aria-hidden="true"]');
  const findLabel = (pattern, root = document) => all(buttons, root).find(node => shown(node) && pattern.test(label(node)));
  const visibleMenus = () => all('[role="menu"], [data-testid="context-menu"]').filter(shown);
  const menu = () => visibleMenus().at(-1);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const isLoggedOut = () => query('[data-testid="login-button"], a[href*="accounts.spotify.com/login"]');

  function check(expires) {
    if (location.origin !== 'https://open.spotify.com' || Date.now() >= expires) throw new Error('Вкладка Spotify или время запроса изменились.');
  }
  function click(node, expires) {
    check(expires);
    if (!node || !shown(node) || node.disabled || node.getAttribute('aria-disabled') === 'true') throw new Error('Нужная кнопка Spotify недоступна.');
    node.click();
  }
  async function until(fn, expires, message, timeout = 9000) {
    const stop = Math.min(expires, Date.now() + timeout);
    while (Date.now() < stop) {
      const value = fn();
      if (value) return value;
      await wait(100);
    }
    throw new Error(message);
  }
  function fill(input, value) {
    const type = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function closeMenu() {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
  const missingLogin = 'Войдите на open.spotify.com в этом профиле Chrome и повторите проверку.';
  const profileButton = () => query('[data-testid="user-widget-link"], [data-testid="user-widget-avatar"]')?.closest('button, a, [role="button"]');

  async function profile(expires) {
    const button = await until(() => {
      const element = profileButton();
      if (!element && isLoggedOut()) throw new Error(missingLogin);
      return element;
    }, expires, missingLogin);
    const name = label(button);
    const direct = idFrom(button, 'user');
    if (direct) return { userId: direct, name };
    click(button, expires);
    const link = await until(() => all('[role="menu"] a[href*="/user/"], [role="menuitem"][href*="/user/"], [data-testid="user-widget-dropdown"] a[href*="/user/"]').find(shown),
      expires, 'Поток не нашёл ссылку на профиль в меню Spotify.');
    const userId = idFrom(link, 'user');
    if (shown(link)) click(button, expires);
    if (!userId) throw new Error('Поток не смог распознать аккаунт Spotify.');
    return { userId, name };
  }
  const pagePath = (type, id) => new RegExp(`/(?:intl-[a-z-]+/)?${type}/${id}/?$`).test(location.pathname);
  async function playlistOwner(header, title, expires) {
    const direct = idFrom(query('[data-testid="creator-link"][href*="/user/"]', header), 'user');
    if (direct) return direct;
    const access = all('button', header).find(button => !button.contains(title) && shown(button)
      && (button.getAttribute('aria-haspopup') === 'dialog' || all('img', button).length >= 2));
    if (!access) return null;
    click(access, expires);
    try {
      const dialog = await until(() => all('[role="dialog"]').filter(shown).find(item => query('a[href*="/user/"]', item)),
        expires, 'Spotify не показал участников плейлиста.', 2500).catch(() => null);
      if (!dialog) return null;
      const author = all('a[href*="/user/"]', dialog).find(link => {
        for (let row = link.parentElement, depth = 0; row && row !== dialog && depth < 4; row = row.parentElement, depth++) {
          if (all('a[href*="/user/"]', row).length !== 1) return false;
          if (all('span, div, p', row).some(item => /^(owner|creator|автор|владелец|inhaber|besitzer|ersteller)$/i.test(text(item)))) return true;
        }
        return false;
      });
      return idFrom(author, 'user') || null;
    } finally {
      const dialog = all('[role="dialog"]').filter(shown).find(item => query('a[href*="/user/"]', item));
      const close = dialog && findLabel(/^(close|закрыть|schließen)$/i, dialog);
      if (close) click(close, expires);
      else closeMenu();
    }
  }
  async function playlist(args, expires) {
    if (isLoggedOut()) throw new Error(missingLogin);
    if (!pagePath('playlist', args.id)) throw new Error('Открылась другая страница Spotify.');
    const header = await until(() => query('main [data-testid="playlist-page"] [data-testid="entity-header"]'), expires, 'Spotify не открыл этот плейлист.');
    const title = await until(() => query('[data-testid="entityTitle"]', header), expires, 'Spotify не показал название плейлиста.');
    const name = text(title);
    if (!name) throw new Error('Spotify не показал название плейлиста.');
    const owner = await playlistOwner(header, title, expires);
    if (args.writable && owner !== args.account) throw new Error('Выберите плейлист Spotify, созданный в подключённом аккаунте.');
    const count = Number(query('[data-testid="playlist-tracklist"]')?.getAttribute('aria-rowcount'));
    return { id: args.id, name, owner, count: count > 0 ? count - 1 : null };
  }
  function draggedTrackId(row) {
    if (!row.draggable) return null;
    const dataTransfer = new DataTransfer();
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
    try {
      // The web player supplies the public track link even when it renders the title as plain text.
      return dataTransfer.getData('text/uri-list').trim()
        .match(/^https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([a-zA-Z0-9]{22})(?:[?#][^\s]*)?$/)?.[1];
    } finally {
      row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
    }
  }
  const trackLink = row => query('a[href*="/track/"]', row);
  function fromRow(row, allowDrag = true) {
    const track = trackLink(row);
    const id = idFrom(track, 'track') || (allowDrag ? draggedTrackId(row) : null);
    const title = text(track) || text(query('[aria-colindex="2"] [data-encore-id="text"]', row));
    const artist = [...new Set(all('a[href*="/artist/"]', row).map(text).filter(Boolean))].join('; ');
    const album = text(query('a[href*="/album/"]', row));
    const duration = text(all('[role="gridcell"]', row).at(-1)).match(/\b(\d{1,3}):(\d{2})\b/);
    return { id, title, artist, album, duration: duration ? (Number(duration[1]) * 60 + Number(duration[2])) * 1000 : 0 };
  }
  function scrollParent(node) {
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (parent.clientHeight && parent.scrollHeight > parent.clientHeight
        && /^(auto|scroll|overlay|hidden)$/.test(getComputedStyle(parent).overflowY)) return parent;
    }
    return document.scrollingElement;
  }
  const playlistRows = grid => all('[data-testid="tracklist-row"]', grid);
  const rowIndex = row => Number(row.closest('[aria-rowindex]')?.getAttribute('aria-rowindex'));
  function scrollTrackList(grid, scroll, position, isReady, expires) {
    check(expires);
    return new Promise(resolve => {
      function finish(found) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(found);
      }
      const checkRows = () => { if (isReady(playlistRows(grid))) finish(true); };
      const observer = new MutationObserver(checkRows);
      observer.observe(grid, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-rowindex', 'data-testid'] });
      const timer = setTimeout(() => finish(false), Math.max(0, Math.min(2400, expires - Date.now())));
      scroll.scrollTo({ top: position, behavior: 'instant' });
      scroll.dispatchEvent(new Event('scroll', { bubbles: true }));
      checkRows();
    });
  }
  function scrollPlaylist(grid, scroll, position, expected, expires) {
    return scrollTrackList(grid, scroll, position, rows => rows.some(row => rowIndex(row) === expected), expires);
  }
  const noTracks = /let.s find something|add to this playlist|find something to add|start adding|давай что-нибудь добавим|добавить (что-нибудь|в этот плейлист)|найди (то|что-нибудь)|füge.*hinzu|etwas.*hinzufügen/i;
  async function readPlaylist(args, expires, findId, job) {
    if (!pagePath('playlist', args.id)) throw new Error('Открылась другая страница Spotify.');
    if (isLoggedOut()) throw new Error(missingLogin);
    const grid = await until(() => query('[data-testid="playlist-tracklist"]') || (noTracks.test(text(query('main [data-testid="playlist-page"]'))) && 'empty'), expires, 'Spotify не показал список треков.');
    if (grid === 'empty') return findId ? false : [];
    const scroll = scrollParent(grid);
    if (!scroll) throw new Error('Не удалось открыть список треков Spotify.');
    const initial = scroll.scrollTop;
    const items = new Map();
    let expected = 2;
    let total = Math.max(0, Number(grid.getAttribute('aria-rowcount')) - 1);
    let reportedSize = -1;
    try {
      if (findId && total > 0) {
        const tailVisible = await scrollPlaylist(grid, scroll, scroll.scrollHeight, total + 1, expires);
        if (tailVisible && playlistRows(grid).some(row => fromRow(row).id === findId)) return true;
        if (!tailVisible && document.hidden) {
          const error = new Error('В скрытом окне Spotify не подгрузил конец плейлиста.');
          error.code = 'spotify-hidden-scroll';
          throw error;
        }
      }
      if (scroll.scrollTop) await scrollPlaylist(grid, scroll, 0, expected, expires);
      while (Date.now() < expires - 1200) {
        if (!grid.isConnected || !pagePath('playlist', args.id)) throw new Error('Во время чтения открылась другая страница Spotify.');
        const reported = Number(grid.getAttribute('aria-rowcount'));
        if (reported > 0) total = reported - 1;
        const rendered = playlistRows(grid);
        for (const row of rendered) {
          const index = rowIndex(row);
          if (!(index >= 2 && index <= total + 1) || items.has(index)) continue;
          const item = fromRow(row);
          if (findId && item.id === findId) return true;
          items.set(index, item);
        }
        if (job && items.size !== reportedSize) {
          reportedSize = items.size;
          void chrome.runtime.sendMessage({ type: 'potok-spotify-progress', job, done: items.size, total }).catch(() => {});
        }
        while (items.has(expected)) expected++;
        if (expected > total + 1 && reported > 0) {
          return findId ? false : [...items].sort(([a], [b]) => a - b).map(([, item]) => item);
        }
        const first = rendered.find(row => rowIndex(row) >= 2);
        if (!first) {
          if (await scrollPlaylist(grid, scroll, scroll.scrollTop, expected, expires)) continue;
          break;
        }
        const rect = first.closest('[aria-rowindex]').getBoundingClientRect();
        const rowPosition = scroll.scrollTop + rect.top - scroll.getBoundingClientRect().top
          + (expected - rowIndex(first)) * rect.height;
        let found = false;
        for (const fraction of [0.2, 0.5, 0.05]) {
          found = await scrollPlaylist(grid, scroll, rowPosition - scroll.clientHeight * fraction, expected, expires);
          if (found) break;
        }
        if (!found) break;
      }
      const error = new Error(`Spotify показал ${items.size} из ${total} треков. Повторите операцию.`);
      if (document.hidden) error.code = 'spotify-hidden-scroll';
      throw error;
    } finally { scroll.scrollTop = initial; }
  }
  function readPlaylistData(id, expires, job) {
    if (new URLSearchParams(location.search).get('potok-read') !== 'playlist-data') return null;
    return new Promise(resolve => {
      const nonce = crypto.randomUUID();
      const finish = result => {
        clearTimeout(timeout);
        window.removeEventListener('message', receive);
        resolve(result);
      };
      const receive = event => {
        const message = event.data;
        if (event.source !== window || event.origin !== location.origin || message?.type !== 'potok-spotify-playlist-data'
          || message.id !== id || message.nonce !== nonce) return;
        if (Array.isArray(message.tracks)) finish({ tracks: message.tracks, via: 'network' });
        else if (message.failed) finish(null);
        else if (job && Number.isSafeInteger(message.done) && Number.isSafeInteger(message.total)) {
          void chrome.runtime.sendMessage({ type: 'potok-spotify-progress', job, done: message.done, total: message.total }).catch(() => {});
        }
      };
      const timeout = setTimeout(() => finish(null), Math.max(0, Math.min(54_000, expires - Date.now() - 25_000)));
      window.addEventListener('message', receive);
      window.postMessage({ type: 'potok-spotify-read-playlist', id, nonce }, location.origin);
    });
  }
  async function tracks(args, expires, job) {
    const data = await readPlaylistData(args.id, expires, job);
    return data ?? readPlaylist(args, expires, undefined, job);
  }
  async function search(expires, args) {
    const root = () => {
      if (args?.path && decodeURI(location.pathname) !== decodeURI(args.path)) return null;
      const main = query('main, [role="main"], [data-testid="search-page"]');
      if (!main && isLoggedOut()) throw new Error(missingLogin);
      return main;
    };
    await until(root, expires, 'Spotify не открыл поиск.', 15000);
    const emptyAfter = Date.now() + 1500;
    const rows = await until(() => {
      const main = root();
      if (!main || main.getAttribute?.('aria-busy') === 'true') return;
      const rows = playlistRows(main);
      const result = rows.length ? rows : all('[role="row"]', main)
        .filter(row => query('a[href*="/track/"]', row));
      if (!result.length && isLoggedOut()) throw new Error(missingLogin);
      if (result.length) return result;
      if (Date.now() >= emptyAfter && /no results|nothing found|ничего не найдено|ничего не нашли|нет результатов|keine ergebnisse/i.test(text(main))) return [];
    }, expires, 'Spotify не показал результаты поиска.', 15000);
    const tracks = rows.slice(0, 10).map(row => fromRow(row)).filter(track => track.id);
    if (rows.length && !tracks.length) throw new Error('В результатах поиска Spotify не удалось прочитать ссылки на треки.');
    return tracks;
  }
  async function lookup(args, expires) {
    if (!pagePath('track', args.id)) throw new Error('Открылся другой трек Spotify.');
    const heading = await until(() => query('main [data-testid="entity-header"] [data-testid="entityTitle"]'), expires, 'Spotify не открыл этот трек.');
    const header = heading.closest('[data-testid="entity-header"]');
    return { id: args.id, title: text(heading), artist: [...new Set(all('a[href*="/artist/"]', header).map(text))].join('; '), album: text(query('a[href*="/album/"]', header)) };
  }

  async function create(args, expires) {
    if (isLoggedOut()) throw new Error(missingLogin);
    const nav = await until(() => query('nav[aria-label], [role="navigation"][aria-label]'), expires, 'Spotify не показал медиатеку.');
    const creator = query('[data-testid="create-button"]') || findLabel(/^(create|создать|erstellen)$/i, nav);
    click(creator, expires);
    const item = await until(() => {
      const root = menu();
      if (!root) return null;
      return all(menuItems, root).find(node => shown(node) && (
        node.getAttribute('aria-describedby')?.split(/\s+/).includes('subtitle-global-create-playlist')
        || /^(?:(?:create|new) playlist|playlist|плейлист|создать плейлист|новый плейлист|wiedergabeliste|playlist erstellen)$/i.test(menuTitle(node))
      ));
    }, expires, 'В меню Spotify нет команды создания плейлиста.');
    const before = location.pathname;
    click(item, expires);
    const id = await until(() => location.pathname !== before && location.pathname.match(/\/playlist\/([a-zA-Z0-9]{22})\/?$/)?.[1],
      expires, 'Spotify не подтвердил создание плейлиста. Проверьте медиатеку перед повтором.');
    await playlist({ id, account: args.account, writable: true }, expires);
    // Spotify can make a new empty playlist public by default. Set it private before writing any user content.
    const more = query('main [data-testid="action-bar"] [data-testid="more-button"]');
    click(more, expires);
    const privateLabel = /^(make private|сделать закрытым|сделать приватным|закрыть доступ|privat machen)$/i;
    const publicLabel = /^(make public|сделать открытым|сделать общедоступным|открыть доступ|öffentlich machen)$/i;
    const access = await until(() => {
      const root = menu();
      return root && all(menuItems, root).find(node => shown(node) && (privateLabel.test(menuTitle(node)) || publicLabel.test(menuTitle(node))));
    }, expires, 'Поток не смог подтвердить приватность нового плейлиста.');
    if (privateLabel.test(menuTitle(access))) {
      click(access, expires);
      await until(() => {
        const confirm = all('[role="dialog"]').filter(shown).at(-1);
        if (confirm) {
          const button = findLabel(privateLabel, confirm);
          if (button) click(button, expires);
          return true;
        }
        return !menu();
      }, expires, 'Spotify не подтвердил изменение доступа.');
      click(more, expires);
      await until(() => {
        const root = menu();
        return root && all(menuItems, root).find(node => shown(node) && publicLabel.test(menuTitle(node)));
      }, expires, 'Spotify не подтвердил приватность нового плейлиста.');
    }
    if (menu()) click(more, expires);
    const title = query('main [data-testid="entityTitle"]');
    const edit = title && (query('button, [role="button"]', title) || title.closest('button, [role="button"]'));
    click(edit || query('main [data-testid="edit-playlist-button"]'), expires);
    const dialog = await until(() => all('[role="dialog"]').filter(shown).at(-1), expires, 'Spotify не открыл настройки нового плейлиста.');
    const input = query('input[data-testid="playlist-edit-details-name-input"], input[type="text"]', dialog);
    if (!input) throw new Error('Spotify не показал поле названия плейлиста.');
    fill(input, args.name);
    click(findLabel(/^(save|сохранить|speichern)$/i, dialog), expires);
    return until(savedPlaylist, expires, 'Spotify не подтвердил название плейлиста.');

    function savedPlaylist() {
      if (text(query('main [data-testid="entityTitle"]')) === args.name) return { id, owner: args.account, name: args.name };
    }
  }
  const menuTitle = node => node.getAttribute('aria-label') || text(query('[data-encore-id="listRowTitle"], [data-encore-id="text"]', node)) || label(node);
  const addToPlaylist = /^(add to playlist|добавить в плейлист|zur playlist hinzufügen)$/i;

  function playlistIds(node) {
    const ids=new Set();
    for (const element of [node,...all('a[href*="/playlist/"],[data-uri],[data-entity-uri],[data-playlist-id]',node)]) {
      const href=idFrom(element,'playlist');
      if (href) ids.add(href);
      for (const attr of ['data-uri','data-entity-uri','data-playlist-id','data-id']) {
        const id=element.getAttribute(attr)?.match(/^(?:spotify:playlist:)?([a-zA-Z0-9]{22})$/)?.[1];
        if (id) ids.add(id);
      }
    }
    return ids;
  }
  function menuTargets(nodes,args) {
    const exact=[], named=[];
    for (const node of nodes) {
      const ids=playlistIds(node);
      if (ids.size===1 && ids.has(args.id)) exact.push(node);
      else if (!ids.size && menuTitle(node)===args.name) named.push(node);
    }
    return exact.length ? exact : args.requireId ? [] : named;
  }

  // Prefer the Add control inside the verified destination.
  async function addInsidePlaylist(args,expires) {
    if (!pagePath('playlist',args.id)) return false;
    const root=query('main [data-testid="playlist-page"]');
    if (!root) return false;
    const input=all('input[type="search"],input[role="searchbox"],input[data-testid="search-input"]',root)
      .find(node=>shown(node) && !node.closest('[data-testid="playlist-tracklist"]'));
    if (!input) return false;
    if (!args.query) return false;
    const active=await profile(expires);
    if (active.userId!==args.account) throw new Error('В Chrome открыт другой аккаунт Spotify.');
    if (!input.isConnected || !pagePath('playlist',args.id)) return false;
    fill(input,args.query);
    const stop=Math.min(expires-3000, Date.now()+3500);
    while (Date.now()<stop && root.isConnected && pagePath('playlist',args.id)) {
      for (const row of playlistRows(root)) {
        if (!shown(row) || row.closest('[data-testid="playlist-tracklist"]') || fromRow(row).id!==args.trackId) continue;
        const button=query('[data-testid="add-to-playlist-button"]',row);
        if (!button) continue;
        click(button,expires);
        await wait(700);
        return true;
      }
      await wait(120);
    }
    return false;
  }
  const albumPath = /\/(?:intl-[a-z-]+\/)?album\/[a-zA-Z0-9]{22}\/?$/;
  const trackMenu = '[data-testid="more-button"]';

  async function albumTrackMenu(grid, trackId, expires) {
    if (document.hidden) {
      const error = new Error('В скрытом окне Spotify не подгрузил строки альбома.');
      error.code = 'spotify-hidden-scroll';
      throw error;
    }
    const scroll = scrollParent(grid);
    const path = location.pathname;
    const visited = new Set();
    const find = rows => rows.find(row => {
      const index = rowIndex(row);
      if (Number.isSafeInteger(index) && visited.has(index)) return false;
      const matches = (idFrom(trackLink(row), 'track') || draggedTrackId(row)) === trackId;
      if (Number.isSafeInteger(index) && !matches) visited.add(index);
      return matches;
    });
    const initial = find(playlistRows(grid));
    if (initial) return query(trackMenu, initial);
    if (!scroll?.clientHeight) return null;
    if (scroll.scrollTop) {
      const prior = new Set(playlistRows(grid).map(rowIndex));
      await scrollTrackList(grid, scroll, 0, rows => rows.some(row => !prior.has(rowIndex(row))), expires);
    }

    while (Date.now() < expires - 13_000 && grid.isConnected && location.pathname === path) {
      const current = playlistRows(grid);
      const row = find(current);
      if (row) {
        row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        return query(trackMenu, row);
      }
      const prior = new Set(current.map(rowIndex));
      const end = scroll.scrollHeight - scroll.clientHeight;
      const top = Math.min(end, scroll.scrollTop + Math.max(1, Math.floor(scroll.clientHeight * 0.7)));
      if (top <= scroll.scrollTop) break;
      const changed = await scrollTrackList(grid, scroll, top, rows => rows.some(row => !prior.has(rowIndex(row))), expires);
      if (!changed && document.hidden) {
        const error = new Error('В скрытом окне Spotify не подгрузил строки альбома.');
        error.code = 'spotify-hidden-scroll';
        throw error;
      }
    }
    return null;
  }

  async function add(args, expires) {
    const active = await profile(expires);
    if (active.userId !== args.account) throw new Error('В Chrome открыт другой аккаунт Spotify.');
    const missingMenu = 'Spotify не показал меню выбранного трека.';
    const page = await until(() => {
      if (pagePath('track', args.trackId)) {
        const button = query(`main [data-testid="action-bar"] ${trackMenu}`);
        return button && { button };
      }
      if (!albumPath.test(location.pathname)) return null;
      const grid = query('main [data-testid="tracklist-row"]')?.closest('[role="grid"]');
      return grid && { grid };
    }, expires, missingMenu);
    const controls = page.button || await albumTrackMenu(page.grid, args.trackId, expires);
    if (!controls) throw new Error(missingMenu);
    const trackPath = location.pathname;
    click(controls, expires);
    const addItem = await until(() => all(menuItems, menu() || document).filter(shown).find(node => addToPlaylist.test(menuTitle(node))), expires, 'Spotify не показал команду добавления в плейлист.');
    addItem.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    // Spotify can mount the submenu in a separate portal. Clicking an already
    // expanded trigger closes it while its playlist rows are still loading.
    const options = () => menuTargets([...new Set(visibleMenus().flatMap(root => all(menuItems, root)))].filter(shown),args);
    const findSearch = () => visibleMenus().map(playlistSearch).find(Boolean);
    const opened = () => addItem.getAttribute('aria-expanded') === 'true' || findSearch() || options().length;
    for (let attempt = 0; attempt < 6 && !opened(); attempt++) await wait(100);
    if (!opened()) click(addItem, expires);
    const ambiguous='Spotify не показал однозначный плейлист. Дайте плейлисту назначения уникальное название.';
    await until(() => findSearch() || options().length, expires, args.requireId ? ambiguous : 'Spotify не показал нужный плейлист в меню добавления.');
    const searchBox = findSearch();
    if (searchBox && !options().length) {
      fill(searchBox, args.name);
      await until(() => options().length, expires, args.requireId ? ambiguous : 'Spotify не нашёл нужный плейлист в меню добавления.');
    }
    await wait(300);
    const targets = options();
    if (targets.length !== 1) throw new Error('Spotify не показал однозначный плейлист. Дайте плейлисту назначения уникальное название.');
    if (location.pathname !== trackPath) throw new Error('Страница выбранного трека изменилась перед добавлением.');
    if (expires - Date.now() < 3000) throw new Error('Время запроса истекло до добавления трека. Повторите перенос.');
    click(targets[0], expires);
    // Let Spotify submit the change before opening the destination page to verify it.
    await wait(700);
    return true;
  }
  function playlistSearch(root) {
    const panel = root.closest('[data-depth="1"]')?.parentElement || root;
    return all('input[type="search"], input[role="searchbox"], input[type="text"]', panel).find(shown);
  }
  const steps = {
    previewRows() {
      const id = location.pathname.match(/^\/(?:intl-[a-z-]+\/)?playlist\/([a-zA-Z0-9]{22})\/?$/)?.[1];
      const grid = query('main [data-testid="playlist-tracklist"]');
      if (!id || !grid || !shown(grid) || document.visibilityState !== 'visible') return { error: true };
      const rows = playlistRows(grid).filter(shown).map(row => ({
        ...fromRow(row, false), position: rowIndex(row) - 1, unavailable: row.getAttribute('aria-disabled') === 'true',
      }));
      if (!rows.length || rows.length > 500) return { error: true };
      const total = Math.max(0, Number(grid.getAttribute('aria-rowcount')) - 1) || 0;
      return { id, name: text(query('main h1')), total, rows };
    },
    profile: (_args, expires) => profile(expires), playlist, search: async (args, expires) => {
      try { return await search(expires, args); }
      catch (error) {
        if (/^(Spotify не (открыл поиск|показал результаты поиска)|В результатах поиска Spotify)/.test(error.message)) error.code = 'search-page';
        throw error;
      }
    }, lookup,
    tracks, addInsidePlaylist,
    contains: (args, expires) => readPlaylist(args, expires, args.trackId), create, add,
  };
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'potok-spotify') return;
    void (async () => {
      try {
        check(message.expires);
        if (!Object.hasOwn(steps, message.step)) throw new Error('Неизвестная операция Spotify.');
        respond({ ok: true, data: await steps[message.step](message.args, message.expires, message.job) });
      } catch (error) { respond({ error: error.message, code: error.code }); }
    })();
    return true;
  });
})();
