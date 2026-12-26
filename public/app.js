import { transferResults } from '/results.js';
import { formatReport } from '/transfer-report.js';
import { setupFromDraft, sameTransferSetup, reviewOrder } from '/transfer-wizard.js';
import { exactMetadata, matchReason, rankCandidates, encodeCsv, parseSpotifyArchive } from '/tracks.js';

const main = document.querySelector('#main');
const modal = document.querySelector('#modal');
const names = { spotify: 'Spotify', youtube: 'YouTube Music' };
const sources = { ...names, apple: 'Apple Music' };
const destination = form => form.dest;
const appleInput = form => `<label class="field">Ссылка на плейлист<input type="url" name="sourceId" required maxlength="4096" placeholder="https://music.apple.com/…" value="${esc(form.sourceId)}"></label>`;
const directions = { both: 'В обе стороны', spotify: 'Spotify → YouTube Music', youtube: 'YouTube Music → Spotify' };
const schedules = { 0: 'Вручную', 1: 'Каждый час', 6: 'Каждые 6 часов', 24: 'Раз в сутки' };
const state = {
  stage: 'source',
  demo: false, page: 'transfer', status: null, playlists: { spotify: [], youtube: [] }, errors: {}, pairs: [],
  transfer: { source: 'spotify', dest: 'youtube', sourceId: '', targetId: '', name: '' },
  csv: { source: 'youtube', sourceId: '', dest: 'spotify', targetId: '', name: '', file: null },
  archive: { fileName: '', playlists: [], index: '0', error: '' }, exportJob: null,
  spotifyBrowserCode: '', guide: 'youtube',
  savedPreview: {}, drafts: {}, choices: {}, reviews: {}, historyFilters: { status: '', source: '' },
};
const other = provider => provider === 'spotify' ? 'youtube' : 'spotify';
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const option = (value, label, selected) => `<option value="${esc(value)}"${String(value) === String(selected) ? ' selected' : ''}>${esc(label)}</option>`;
const options = (values, selected) => Object.entries(values).map(([value, name]) => option(value, name, selected)).join('');
const select = (name, label, contents, required = false) => `<label class="field">${esc(label)}<select name="${name}"${required ? ' required' : ''}>${contents}</select></label>`;
const input = (name, label, value, max = 150) => `<label class="field">${esc(label)}<input name="${name}" value="${esc(value)}" maxlength="${max}" required></label>`;
const modeUrl = (demo, hash = 'transfer') => `/?demo=${demo ? 1 : 0}#${hash}`;
const hasAccount = provider => provider === 'apple' || Boolean(state.status?.accounts[provider]);
const readyProvider = provider => hasAccount(provider) && !state.errors[provider];
const date = value => new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' }).format(value);
const notice = (text, type = '') => `<p class="notice${type ? ` ${type}` : ''}">${esc(text)}</p>`;
const external = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(label)}</a>`;
const title = (name, action = '') => `<div class="heading"><h1>${name}</h1>${action}</div>`;
const listOptions = (provider, selected, placeholder, writable = false) => {
  const names = new Set(), repeated = new Set();
  for (const {name} of state.playlists[provider]) {
    if (names.has(name)) repeated.add(name);
    names.add(name);
  }
  return option('', placeholder, selected)
  + state.playlists[provider].filter(item => !writable || item.writable !== false).map(item =>
    option(item.id, `${item.name}${repeated.has(item.name) ? ' · ID ' + item.id : ''}${item.count == null ? '' : ` · ${item.count}`}${item.writable === false ? ' · источник' : ''}`, selected)).join('');
};

let toastTimer;
function toast(input) {
  const element = document.querySelector('#toast');
  element.textContent = input;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.textContent = ''; }, 6500);
}
async function call(path, body, signal) {
  const response = await fetch(`/api/${path}${path.includes('?') ? '&' : '?'}demo=${state.demo ? 1 : 0}`, body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Запрос не выполнен.');
  }
  return response.headers.get('Content-Type').startsWith('text/csv') ? response.blob() : response.json();
}
async function refreshPlaylists() {
  await Promise.all(Object.keys(names).map(async provider => {
    if (!hasAccount(provider)) return;
    try {
      state.playlists[provider] = await call(`playlists?provider=${provider}`);
      delete state.errors[provider];
    } catch (error) { state.errors[provider] = error.message; }
  }));
}
function connectionsHint(...providers) {
  const errors = [...new Set(providers.map(provider => state.errors[provider]).filter(Boolean))];
  const missing = providers.filter(provider => !hasAccount(provider));
  return errors.map(text => notice(text, 'error')).join('') + (missing.length
    ? `<p class="notice">Подключите ${missing.map(provider => names[provider]).join(' и ')} в разделе <a href="#settings">«Аккаунты»</a>.</p>` : '');
}
function renderNavigation() {
  document.querySelector('#app-version').textContent = state.status?.version ? 'v' + state.status.version : '';
  document.querySelector('#mode').innerHTML = `<a class="mode" href="${modeUrl(!state.demo, state.demo ? 'settings' : state.page)}">${state.demo ? 'Выйти из демо' : 'Демо'}</a>`;
  for (const link of document.querySelectorAll('.tools a')) {
    if (link.hash === '#' + state.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}
function operationProgress(progress, fallback) {
  const { phase, provider, done, total } = progress || {};
  const service = sources[provider];
  const messages = {
    retrying: `Повторяем чтение в ${service}`,
    validating: service ? `Открываем плейлист в ${service}` : provider === 'csv' ? 'Читаем CSV' : 'Проверяем плейлисты',
    reading: provider === 'apple' && done ? 'Загружено из Apple Music' : `Читаем треки в ${service}`,
    verifying: 'Сверяем треки в плейлисте',
    matching: `Ищем совпадения в ${service}`,
    creating: `Создаём плейлист в ${service}`,
    writing: `Добавляем треки в ${service}`,
    formatting: 'Формируем CSV',
  };
  const counts = total ? ` · ${done} из ${total}` : done ? ` · ${done}` : '';
  return `<div class="operation-progress" role="status"><p>${messages[phase] || fallback}${counts}${total ? ' · ' + Math.floor(done*100/total) + '%' : ''}</p><progress${total ? ` max="${total}" value="${done}"` : ''} aria-label="${messages[phase] || fallback}"></progress>${progress?.track ? `<p class="now-track">${esc(progress.track)}</p>` : ""}</div>`;
}
function pairStatus(pair) {
  if (pair.running) return operationProgress(pair.progress, 'Запускаем синхронизацию');
  if (pair.last?.errors.length) return `<span class="status-chip amber">Остановлено</span><p class="meta pair-error">${esc(pair.last.errors[0])}</p>`;
  if (pair.last?.skipped) return '<span class="status-chip amber">Есть пропуски</span>';
  if (pair.last) return '<span class="status-chip green">Синхронизировано</span>';
  if (pair.hours) return '<span class="status-chip purple">По расписанию</span>';
  return '<span class="status-chip">Готово к запуску</span>';
}
function pairList() {
  if (!state.pairs.length) return '<p class="empty">Связок пока нет.</p>';
  return `<table class="pair-table"><thead><tr><th>Spotify</th><th>YouTube Music</th><th>Направление</th><th>Статус</th><th>Действия</th></tr></thead><tbody>${state.pairs.map(pair => `<tr>
    <td class="pair-name" data-platform="Spotify">${esc(pair.names.spotify)}</td>
    <td class="pair-name" data-platform="YouTube Music">${esc(pair.names.youtube)}</td>
    <td>${directions[pair.mode]}<small class="meta">${schedules[pair.hours]}${pair.nextAt ? ` · ${date(pair.nextAt)}` : ''}</small></td>
    <td>${pairStatus(pair)}${pair.last ? `<small class="meta">${date(pair.last.at)}</small>` : ''}</td>
    <td><div class="row-buttons"><button type="button" class="btn secondary" data-action="run-sync" data-id="${esc(pair.id)}"${state.pairs.some(item => item.running) ? ' disabled' : ''}>Запустить</button><button type="button" class="btn text" data-action="pair-detail" data-id="${esc(pair.id)}">Настройки</button></div></td></tr>`).join('')}</tbody></table>`;
}
function steps(draft) {
  const active = !draft ? Number(state.stage === 'target' || state.stage === 'csv') : ['applying', 'partial', 'done'].includes(draft.status) ? 3 : 2;
  return `<ol class="steps" aria-label="Этапы переноса">${['Плейлист', 'Куда', 'Проверка', 'Перенос'].map((label, i) =>
    `<li${i === active ? ' aria-current="step"' : i < active ? ' class="step-complete"' : ''}><span>${i+1}</span>${label}</li>`).join('')}</ol>`;
}
const historyLabels = { preparing: 'Идёт поиск', ready: 'На проверке', applying: 'Переносим', paused: 'Пауза', partial: 'Не завершён', done: 'Завершён' };
function recentTransfers() {
  const recent = state.recent || [];
  if (!recent.length) return '';
  const { status, source } = state.historyFilters;
  const filtered = recent.filter(item => (!status || item.status === status) && (!source || item.source === source));
  const row = item => `<a class="recent-row" href="/?demo=${Number(state.demo)}&draft=${esc(item.id)}#transfer">
    <strong>${esc(item.name)}</strong><span>${sources[item.source] || 'CSV'} → ${names[item.dest]}${item.createdAt ? '<small class="meta">' + date(item.createdAt) + '</small>' : ''}</span>
    <span class="recent-count">${item.status === 'done' ? 'Добавлено ' + item.added : (item.total || 0) + ' в списке'}</span>
    <span class="status-chip ${item.status === 'done' ? 'green' : 'amber'}">${historyLabels[item.status]}</span></a>`;
  return `<section class="recent"><h2>Последние переносы</h2><div class="report-links">
    ${select('history-status', 'Статус', option('', 'Все статусы', status) + options(historyLabels, status))}
    ${select('history-source', 'Источник', option('', 'Все источники', source) + options({...sources, csv:'CSV'}, source))}</div>
    ${filtered.length ? filtered.slice(0,3).map(row).join('') : '<p class="meta">По этим фильтрам переносов нет.</p>'}
    ${filtered.length > 3 ? `<details><summary>Ещё ${filtered.length - 3}</summary>${filtered.slice(3).map(row).join('')}</details>` : ''}</section>`;
}
async function refreshRecent() {
  state.recent = await call('drafts').catch(() => []);
}
function services(field, entries) {
  return `<div class="services">${Object.entries(entries).map(([id,name]) =>
    `<button class="provider ${id}" type="button" data-action="service" data-field="${field}" data-id="${id}">
    <span class="source-mark" aria-hidden="true"></span><span class="source-copy"><strong>${name}</strong><small>${id === 'csv' ? 'Выбрать файл' : id === 'apple' ? 'По ссылке' : hasAccount(id) ? esc(state.status.accounts[id].name) : 'Подключить'}</small></span><span class="source-chevron" aria-hidden="true"></span></button>`).join('')}</div>`;
}
function transferPage() {
  if (state.drafts.transfer) return `<div id="draft-slot">${draftView('transfer')}</div>`;
  const f = state.transfer;
  const target = state.stage === 'target';
  const id = target ? destination(f) : f.source;
  const apple = id === 'apple';
  const field = target ? 'targetId' : 'sourceId';
  const back = '<button type="button" class="btn text" data-action="back-step">Назад</button>';
  const shell = (heading, content) => `<div class="wizard">
    <div class="wizard-intro"><h1>${heading}</h1>${steps()}</div>
    <div class="wizard-workspace">${content}</div>
  </div>`;
  if (state.stage === 'source') return shell('Откуда перенести плейлисты?', services('source',{...sources,csv:'CSV-файл'}));
  if (state.stage === 'csv') return shell('Импорт из CSV', `<section class="panel stack">${importForm()}${back}</section>`);
  const prompt = target ? 'Куда перенести?' : sources[id];
  const targets = { ...names, csv:'CSV-файл' };
  delete targets[f.source];
  const header = target ? `<p class="origin-label">${sources[f.source]} · ${esc(f.source === 'apple' ? 'По ссылке' : (state.playlists[f.source].find(p=>p.id===f.sourceId)?.name || f.sourceName || f.sourceId))}</p>
    <div class="picker" role="group" aria-label="Куда">${Object.entries(targets).map(([key,name])=>`<button type="button" class="service" data-action="service" data-field="dest" data-id="${key}" aria-pressed="${key===id}">${name}</button>`).join('')}</div>` : '';
  if (target && id==='csv') return shell(prompt,`<form class="panel stack" data-form="export">${header}
    <input type="hidden" name="source" value="${f.source}"><input type="hidden" name="sourceId" value="${esc(f.sourceId)}">
    <p class="meta">Из-за региональных ограничений, удаления или изменения лицензий часть треков может отсутствовать в CSV.</p><div id="export-progress">${exportProgress()}</div>
    <div class="form-actions split">${back}<button type="submit" class="btn primary"${state.exportJob?.running?' disabled':''}>Скачать CSV</button></div></form>`);
  if (state.loading && !apple && id !== 'csv') return shell(prompt,operationProgress(null,'Загружаем плейлисты'));
  const ytLink = id==='youtube' && state.status.accounts.youtube?.kind==='browser';
  if (!readyProvider(id) && !ytLink) return shell(prompt,`<div class="panel stack">${header}
    ${state.errors[id] ? notice(state.errors[id],'error') : ''}
    ${id==='spotify' ? spotifyBrowserSettings(state.status.accounts[id]) : youtubeMusicSettings(state.status.accounts[id])}
    <a class="muted-link" href="#guides/${id}">Как подключить ${names[id]}</a>
    ${!target ? '<a href="#csv" class="muted-link">Загрузить CSV или архив Spotify</a>' : ''}${back}</div>`);
  const savedOption = !apple && f[field] && !state.playlists[id].some(item => item.id === f[field])
    ? option(f[field], (target ? f.targetName : f.sourceName) || f[field], f[field]) : '';
  const playlist = apple ? appleInput(f) : select(field,target?'Плейлист в '+names[id]:'Плейлист',
      listOptions(id,f[field],target?'Создать новый плейлист':'Выберите плейлист',target) + savedOption,!target);
  const link = ytLink ? `<button type="button" class="btn text" data-action="youtube-link" data-id="${field}">Добавить по ссылке</button>` : id==='spotify' && state.status.accounts.spotify?.kind==='browser'
    ? `<button type="button" class="btn text" data-action="open-spotify-playlist" data-id="${field}">Добавить по ссылке</button>` : '';
  return shell(prompt,`<form class="panel stack" data-form="${target?'transfer':'choose-playlist'}">
    ${header}
    ${ytLink && (state.errors.youtube || !state.playlists.youtube.length || state.playlists.youtube.some(p=>p.backup)) ? `<div class="stack"><p class="meta">${state.playlists.youtube.some(p=>p.backup)?'Резервное чтение через Google. Для записи обновите сессию.':'Библиотека не загрузилась. Обновите сессию или укажите ссылку.'}</p>${youtubeMusicSettings(state.status.accounts.youtube)}</div>` : ''}
    ${playlist}${link}
    ${target ? `<input type="hidden" name="sourceId" value="${esc(f.sourceId)}">
    ${f.targetId ? '' : `<label class="field">Название<input name="name" maxlength="${id==='spotify'?100:150}" placeholder="Как в источнике" value="${esc(f.name)}"></label>`}` : ''}
    <div class="form-actions split">${back}<button type="submit" class="btn primary">${target?'Проверить совпадения':'Далее'}</button></div></form>`);
}
function importForm() {
  const form = state.csv;
  return `<form class="stack" data-form="import">
    ${connectionsHint(form.dest)}<label class="file-box"><span id="file-name">${esc(form.file?.name || 'Выбрать CSV')}</span><input type="file" name="file" accept=".csv,text/csv,text/tab-separated-values" aria-label="Выбрать CSV"></label>
    ${select('dest', 'Куда', options(names, form.dest))}${select('targetId', 'Плейлист', listOptions(form.dest, form.targetId, 'Создать плейлист', true))}
    ${form.targetId ? '' : input('name', 'Название плейлиста', form.name, form.dest === 'spotify' ? 100 : 150)}
    <button class="btn primary" data-pending="Читаем CSV…"${!readyProvider(form.dest) ? ' disabled' : ''}>Проверить совпадения</button></form>`;
}
function csvPage() {
  const form = state.csv;
  return `${title('CSV')}
    <div class="split-panels"><section class="panel"><div class="panel-heading"><h2>Экспорт</h2></div><form class="stack" data-form="export">
    ${connectionsHint(form.source)}${select('source', 'Сервис', options(sources, form.source))}
    ${form.source === 'apple' ? appleInput(form) : select('sourceId', 'Плейлист', listOptions(form.source, form.sourceId, 'Выберите плейлист'), true)}
    <button class="btn primary"${!readyProvider(form.source) || state.exportJob?.running ? ' disabled' : ''}>Скачать CSV</button></form>
    <p class="meta">Из-за региональных ограничений, удаления или изменения лицензий часть треков может отсутствовать в CSV.</p><div id="export-progress">${exportProgress()}</div></section>
    <section class="panel" id="csv-import"><div class="panel-heading"><h2>Импорт</h2></div>${importForm()}</section></div>
    <div id="draft-slot">${draftView('csv')}</div>
    <details class="panel disclosure" id="spotify-archive"${state.archive.fileName ? ' open' : ''}>${archiveView()}</details>`;
}
function exportProgress() {
  const job = state.exportJob;
  if (!job) return '';
  if (job.running) return operationProgress(job.progress, 'Запускаем экспорт');
  if (job.error) return notice(job.error, 'error');
  if (job.expected) return `<p class="meta" role="status">${esc(job.name)}. Сервис не вернул остальные треки. Возможны ограничения региона, изменения лицензий или удаление записей.</p>
    <a class="muted-link" href="/api/exports/${esc(job.id)}/file?demo=${Number(state.demo)}" download>Скачать доступные треки (${job.count})</a> <button class="btn text" data-action="retry-export">Прочитать заново</button>`;
  return `<p class="meta" role="status">CSV готов${job.unavailable ? ` · недоступных позиций: ${job.unavailable} (возможны региональные ограничения или удаление)` : ''}${job.count ? ` · ${job.count} треков` : ''}. <a class="muted-link" href="/api/exports/${esc(job.id)}/file?demo=${Number(state.demo)}" download>Скачать ещё раз</a></p>`;
}
function updateExportProgress() {
  const slot = document.querySelector('#export-progress');
  if (!slot) return;
  slot.innerHTML = exportProgress();
  const submit = main.querySelector('[data-form="export"] .primary');
  if (submit) submit.disabled = Boolean(state.exportJob?.running || !hasAccount(state[state.page].source));
}
function archiveView() {
  const { fileName, playlists, index, error, reading } = state.archive;
  const selected = playlists[index];
  return `<summary>Архив Spotify</summary><div class="stack disclosure-body">
    <label class="field">Файл Playlist*.json<input type="file" id="archive-file" accept=".json,application/json"></label>
    ${reading ? operationProgress(null, 'Читаем архив Spotify') : ''}
    ${fileName ? `<p class="meta">${esc(fileName)}</p>` : ''}${error ? notice(error, 'error') : ''}<a class="muted-link" href="#guides/archive">Как получить архив</a>
    ${selected ? `${select('archive-index', 'Плейлист из архива', playlists.map((item, i) => option(i, `${item.name} · ${item.tracks.length}`, index)).join(''))}
    ${selected.skipped ? `<p class="meta">Записей без данных: ${selected.skipped}.</p>` : ''}
    <div class="form-actions split"><button type="button" class="btn secondary" data-action="archive-download"${selected.tracks.length ? '' : ' disabled'}>Скачать CSV</button><button type="button" class="btn primary" data-action="archive-import"${selected.tracks.length ? '' : ' disabled'}>Загрузить в импорт</button></div>` : ''}</div>`;
}
function updateArchive() {
  const panel = document.querySelector('#spotify-archive');
  if (panel) panel.innerHTML = archiveView();
}
function syncPage() {
  return `${title('Синхронизация', `<button class="btn primary" data-action="new-pair"${!readyProvider('spotify') || !readyProvider('youtube') ? ' disabled' : ''}>Связать плейлисты</button>`)}
    ${connectionsHint('spotify', 'youtube')}<section class="panel" aria-label="Связанные плейлисты"><div id="pair-list">${pairList()}</div></section>`;
}
const outcomeLabels = {"addedAutomatic":"Добавлено автоматически","addedManual":"Добавлено вручную","writeError":"Ошибка при записи","added":"Добавлено","existing":"Уже есть","pending":"Не обработано","missing":"Не найдено","review":"Нужно проверить","unavailable":"Недоступно","duplicate":"Повтор","skipped":"Пропущено","searchFailed":"Ошибка поиска","unverified":"Не подтверждено"};
function outcomeReport(items, rows = []) {
  if (!items?.length) return '';
  const count = items.reduce((all,key) => { all[key] = (all[key] || 0) + 1; return all; }, {});
  const summary = Object.entries(count).map(([key,n]) => esc(outcomeLabels[key] || key) + ' · ' + n).join(' / ');
  return '<details class="disclosure"><summary>Отчёт по трекам (' + items.length + ')</summary><div class="disclosure-body"><p>' + summary + '</p><ol style="max-height:18rem;overflow:auto">' +
    items.map((key,i) => '<li>' + esc(rows[i]?.source?.title || '') + ' · ' + esc(outcomeLabels[key] || key) + '</li>').join('') + '</ol></div></details>';
}
function settingsPage() {
  const returnLink = state.connectionDraftPage && state.drafts[state.connectionDraftPage]
    ? `<a class="btn secondary" href="#${state.connectionDraftPage}">Вернуться к переносу</a>` : '';
  return `${title('Аккаунты', '<button class="btn secondary" data-action="diagnostics">Диагностика</button>')}
    ${returnLink}<div class="split-panels">${Object.keys(names).map(provider => {
      const account = state.status.accounts[provider];
      const browser = account?.kind === 'browser';
      const login = account ? esc(account.name) + (state.demo ? '' : ` · ${browser ? 'Chrome' : 'API'}`) : 'Не подключён';
      return `<section class="panel stack" id="account-${provider}" tabindex="-1"><div class="account-title"><div><h2>${names[provider]}</h2><span class="meta">${login}</span></div>
        ${state.demo ? '' : `<a class="muted-link" href="#guides/${provider}">Гайд<span class="visually-hidden"> · ${names[provider]}</span></a>`}</div>
        ${state.errors[provider] ? notice(state.errors[provider], 'error') : ''}
        ${state.demo ? '' : provider === 'spotify' ? spotifyBrowserSettings(account) : youtubeMusicSettings(account)}
        ${state.demo ? '' : `<div class="account-actions">${state.status.configured[provider] && provider === 'youtube' && !browser
          ? `<button type="button" class="btn text" data-action="connect" data-id="${provider}">Подключить через API</button>` : ''}${account ? `<button type="button" class="btn text" data-action="disconnect" data-id="${provider}">Отключить</button>` : ''}</div>`}
      </section>`;
    }).join('')}</div>`;
}
function youtubeMusicSettings(account) {
  const browser = account?.kind === 'browser';
  return `<div class="account-actions"><button type="button" class="btn ${browser ? 'secondary' : 'primary'}" data-action="youtube-music-connect">${browser ? 'Обновить сессию' : 'Подключить через Chrome'}</button>
    ${browser && state.status.youtubeApiConnected ? '<button type="button" class="btn text" data-action="youtube-music-use-api">Переключиться на API</button>' : ''}</div>`;
}
function extensionStatus(status) {
  const version = status.extensionVersion;
  const update = ['retained','failed'].includes(status.extensionState)
    ? 'Не удалось обновить файлы. Проверьте папку расширения.'
    : !status.spotifyBrowserOnline ? (status.accounts.spotify?.kind === 'browser' ? 'Аккаунт сохранён · Нет связи с расширением' : 'Расширение не вышло на связь')
    : version === status.version ? 'Подключено · Актуальная версия'
    : 'Подключено · Проверьте папку расширения';
  return 'Potok ' + status.version + ' · Chrome ' + (version || '—') + ' · ' + update;
}
function spotifyBrowserSettings(account) {
  const code = state.spotifyBrowserCode;
  const connected = account?.kind === 'browser';
  return `<div class="stack">
    <div class="account-actions"><button type="button" class="btn secondary" data-action="premium">Spotify Premium</button><a class="muted-link" href="#guides/premium">Как подключить</a></div>
    ${state.demo ? '' : '<div class="meta" role="status" id="extension-state">' + esc(extensionStatus(state.status)) + '</div><a class="muted-link" href="#guides/chrome">Настроить автообновление</a>'}
    ${connected ? spotifyPlaylistForm() : ''}
    <div class="account-actions"><button type="button" class="btn ${connected ? 'text' : 'primary'}" data-action="spotify-browser-start">${connected ? 'Новый код расширения' : 'Получить код подключения'}</button>
      ${code ? '<button type="button" class="btn secondary" data-action="spotify-browser-connect" data-pending="Проверяем Spotify…">Проверить подключение</button>' : ''}</div>
    ${code ? `<label class="field">Код для расширения<input type="text" autocomplete="off" readonly value="${esc(code)}"></label>` : ''}</div>`;
}
function spotifyPlaylistForm(field = '') {
  return `<form class="stack" data-form="spotify-browser-playlist" data-select="${field}"><label class="field">Ссылка на плейлист Spotify<input type="url" name="url" placeholder="https://open.spotify.com/playlist/…" required></label><button class="btn primary" data-pending="Проверяем плейлист…">Добавить плейлист</button></form>`;
}
function guidesPage() {
  const guides = [
    ['install', 'Установка и первый запуск', `<ol>
      <li>На Mac с Apple Silicon распакуйте архив и перенесите «Поток.app» в «Программы». На Windows x64 распакуйте всю папку и запустите Potok.exe.</li>
      <li>Откройте <a href="#settings">Аккаунты</a>. Для Spotify Free подключите <a href="#guides/chrome">расширение Chrome</a>. Для Spotify Premium можно использовать <a href="#guides/premium">Client ID</a>.</li>
      <li>Откройте <a href="#guides/transfer">первый перенос</a>. Для проверки удобно взять короткий плейлист.</li></ol>`],
    ['chrome', 'Расширение Chrome', `<ol>
      <li>В приложении откройте «Поток → Папка расширения Chrome». На странице chrome://extensions включите режим разработчика и загрузите эту папку через «Загрузить распакованное расширение». При переходе со старой папки отключите предыдущую копию и один раз повторите подключение. При следующих запусках обновлённого приложения файлы заменяются автоматически. Отдельный ZIP обновляется вручную. Оставьте режим разработчика включённым. Если Chrome отключит расширение, включите этот режим и перезагрузите расширение.</li>
      <li>Откройте <code>chrome://extensions</code> в Chrome. Включите «Режим разработчика» вверху справа.</li>
      <li>Нажмите «Загрузить распакованное расширение» и выберите папку с manifest.json.</li>
      <li>Закрепите «Поток» в меню расширений и откройте его. Перейдите к подключению <a href="#guides/spotify">Spotify Free</a> или <a href="#guides/youtube">YouTube Music</a>.</li></ol>`],
    ['youtube', 'YouTube Music', `
      <h3>Импорт открытого плейлиста</h3>
      <ol data-topic="once">
        <li>Установите <a href="#guides/chrome">расширение Chrome</a>. В <a href="#settings">Аккаунтах</a> выберите YouTube Music → «Импорт открытого плейлиста».</li>
        <li>Откройте нужный плейлист в Chrome. Введите код в расширении и нажмите «Передать открытый плейлист YouTube Music».</li>
        <li>Вернитесь в «Поток» и выберите CSV или Spotify. Для записи в YouTube Music потребуется отдельное подключение.</li>
      </ol>
      <h3>Вручную</h3>
      <ol>
        <li>Откройте ${external('https://music.youtube.com/library', 'библиотеку YouTube Music')} в Chrome под нужным аккаунтом.</li>
        <li>Откройте DevTools сочетанием <kbd>⌘⌥I</kbd> на Mac или <kbd>Ctrl+Shift+I</kbd> на Windows. Перейдите в <strong>Network</strong>, введите <code>browse</code> в фильтре и обновите библиотеку.</li>
        <li>Нажмите правой кнопкой на строку <code>browse</code> со статусом <code>200</code>. Выберите <strong>Copy</strong>, затем <strong>Copy as fetch (Node.js)</strong>.</li>
        <li>В <a href="#settings">«Аккаунтах»</a> выберите подключение YouTube Music, затем <strong>Ввести запрос вручную</strong>. Вставьте запрос и нажмите <strong>Подключить</strong>.</li>
      </ol>
      <p>Если вход перестал работать, скопируйте свежий запрос тем же способом. Вставляйте его только в локальный «Поток».</p>
      <details class="disclosure"><summary>Установка библиотеки</summary><div class="disclosure-body"><p>Если Поток просит <code>ytmusicapi</code>, установите её из папки проекта.</p>
      <pre><code>python3 -m venv .data/ytmusic-venv
.data/ytmusic-venv/bin/python -m pip install -r requirements-youtube.txt</code></pre></div></details>`],
    ['premium', 'Spotify Premium · Web API', `<ol><li>Войдите в <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">Spotify Dashboard</a> и создайте приложение с Web API. Для Development Mode владельцу приложения нужен Premium.</li>
<li>В Redirect URIs добавьте <code>http://127.0.0.1:4317/auth/spotify/callback</code> и сохраните настройки. При запуске на другом порту замените 4317.</li>
<li>В «Меню → Аккаунты → Spotify Premium» вставьте Client ID. Client Secret не нужен. Подтвердите доступ в браузере и вернитесь в «Поток». При смене режима используйте тот же аккаунт.</li>
<li>Откройте «Меню → Импорт и экспорт CSV». В «Экспорте» выберите Spotify, свой плейлист и «Скачать CSV». Файл содержит названия, исполнителей и ссылки. Аудио в него не входит.</li>
<li>Для переноса выберите источник и назначение, проверьте спорные совпадения и подтвердите запись. Для импорта CSV выберите файл, Spotify и новый или существующий плейлист.</li></ol>
<p>Приложение показывает собственные плейлисты. Доступность зависит от региона, лицензий и настроек аккаунта. Удалённые и локальные записи могут отсутствовать либо остаться в CSV без доступной ссылки. Точная причина пропуска не всегда известна.</p>`],
    ['spotify', 'Spotify Free · Chrome', `
      <ol>
        <li>Следуйте <a href="#guides/chrome">инструкции по установке</a>. В Chrome откройте <code>chrome://extensions</code>, включите <strong>Режим разработчика</strong> и нажмите <strong>Загрузить распакованное расширение</strong>. Выберите папку <code>spotify-browser</code> из проекта. В приложении её расположение можно открыть через меню «Поток» → «Папка расширения Spotify».</li>
        <li>Войдите в ${external('https://open.spotify.com/', 'Spotify')} в том же профиле Chrome. В <a href="#settings">«Аккаунтах»</a> нажмите <strong>Получить код подключения</strong>.</li>
        <li>Откройте расширение <strong>Поток для Spotify</strong>, вставьте код и нажмите <strong>Связать Spotify</strong>. Вернитесь в «Аккаунты» и нажмите <strong>Проверить подключение</strong>.</li>
        <li>В Spotify скопируйте ссылку на плейлист через <strong>Поделиться</strong>. В «Потоке» вставьте её в «Аккаунтах» или нажмите <strong>Добавить по ссылке</strong> при переносе.</li>
      </ol>
      <p>Чужой плейлист можно использовать как источник. Для добавления треков выберите плейлист из своего аккаунта. Во время чтения расширение открывает служебное окно Spotify.</p>`],
    ['apple', 'Apple Music по ссылке', `
      <ol><li>В Apple Music откройте публичный плейлист и скопируйте ссылку через «Поделиться». Подписка для чтения не нужна.</li>
      <li>В <a href="#transfer">«Переносе»</a> выберите Apple Music, вставьте ссылку и нажмите «Далее». Выберите YouTube Music, Spotify или CSV-файл.</li>
      <li>Нажмите «Проверить совпадения». Длинные списки Поток подгружает по частям в фоновом режиме. Дождитесь ссылки на CSV. Скачать его можно прямо под заголовком проверки.</li>
      <li>Проверьте спорные варианты и нажмите «Перенести выбранные». Повторяющиеся записи добавятся один раз.</li></ol>`],
    ['transfer', 'Перенос и проверка совпадений', `
      <ol>
        <li>В разделе <a href="#transfer">«Перенос»</a> выберите источник и плейлист. Нажмите «Далее» и выберите, куда перенести треки.</li>
        <li>Нажмите <strong>Проверить совпадения</strong>. Фильтр <strong>Только спорные</strong> покажет строки для проверки.</li>
        <li><strong>Выбрать совпадения</strong> проверяет название, исполнителя, альбом и длительность. Нажмите «Разобрать по одному», чтобы сравнить версии, уточнить поиск или вставить ссылку на трек из нужного сервиса.</li>
        <li>Нажмите <strong>Перенести выбранные</strong>. «Выбрано» считает строки источника, а «Добавлено» показывает новые записи в плейлисте назначения.</li>
      </ol>`],
    ['csv', 'Импорт и экспорт CSV', `
      <ol>
        <li>Для экспорта откройте <a href="#csv">«CSV»</a>, выберите сервис и плейлист, затем нажмите <strong>Скачать CSV</strong>.</li>
        <li>Для импорта выберите или перетащите файл в блок <strong>Импорт</strong>. Укажите сервис и плейлист назначения.</li>
        <li>Проверьте совпадения и подтвердите перенос.</li>
      </ol>
      <p>Можно использовать файл из «Потока» или CSV в UTF-8 со столбцами <code>title</code> и <code>artist</code>. Поддерживаются ссылки на треки и файлы до 4 МБ.</p>`],
    ['archive', 'Архив Spotify', `
      <ol>
        <li>Запросите данные аккаунта на ${external('https://www.spotify.com/account/privacy/', 'странице конфиденциальности Spotify')}.</li>
        <li>Распакуйте архив. В разделе <a href="#csv">«CSV»</a> откройте <strong>Архив Spotify</strong> и загрузите файл <code>Playlist*.json</code>.</li>
        <li>Выберите плейлист и нажмите <strong>Скачать CSV</strong> или <strong>Загрузить в импорт</strong>.</li>
      </ol>`],
    ['sync', 'Синхронизация плейлистов', `
      <ol>
        <li>В разделе <a href="#sync">«Синхронизация»</a> нажмите <strong>Связать плейлисты</strong> и выберите по одному плейлисту из каждого сервиса.</li>
        <li>Укажите направление и частоту. Для запуска по расписанию нужен работающий сервер «Потока». Если Spotify подключён через расширение, оставьте Chrome запущенным.</li>
        <li>Кнопка <strong>Запустить</strong> запускает синхронизацию вручную. Отчёт доступен в <strong>Настройках</strong> связки.</li>
      </ol>
      <p>Синхронизация добавляет недостающие записи в конец плейлиста и сохраняет порядок существующих треков.</p>`],
    ['api', 'Подключение через API', `
      <p>Скопируйте <code>.env.example</code> в <code>.env</code>. После настройки перезапустите «Поток» и выберите <strong>Подключить через API</strong> в <a href="#settings">«Аккаунтах»</a>.</p>
      <h3>YouTube Data API</h3>
      <p>Включите ${external('https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'YouTube Data API')} в Google Cloud, создайте OAuth-клиент типа <strong>Web application</strong> и укажите <code>GOOGLE_CLIENT_ID</code> и <code>GOOGLE_CLIENT_SECRET</code>. Для проекта в режиме Testing добавьте аккаунт в Test users.</p>
      <p>Redirect URI <code>${esc(location.origin)}/auth/youtube/callback</code></p>
      <h3>Spotify Web API</h3>
      <p>Создайте приложение в ${external('https://developer.spotify.com/dashboard', 'Spotify Developer Dashboard')} и укажите <code>SPOTIFY_CLIENT_ID</code>.</p>
      <p>Redirect URI <code>${esc(location.origin)}/auth/spotify/callback</code></p>`],
    ['errors', 'Частые вопросы', `<h3>Почему треков меньше?</h3><p>Проверьте список пропусков. Возможны ограничения региона, удалённые записи или неполная загрузка. Повторите чтение и сравните количество с оригиналом.</p>
    <h3>Что делать с неточными совпадениями?</h3><p>Сравните исполнителя, версию и длительность. Если подходящей записи нет, пропустите её.</p>
    <h3>Как восстановить подключение?</h3><p>Проверьте статус в <a href="#settings">Аккаунтах</a>. Для Spotify Free проверьте расширение и вход в Chrome.</p>`],
  ];
  return `${title('Помощь')}<div class="guide-list">${guides.map(([id, name, content]) => `<details class="panel disclosure" name="guides" id="guide-${id}"${state.guide === id ? ' open' : ''}>
    <summary>${name}</summary><div class="disclosure-body guide-body">${content}</div></details>`).join('')}</div>`;
}
function setTransferSourceName(name) {
  state.transfer.sourceName = name;
  state.transfer.name = [...name].slice(0, other(state.transfer.source) === 'spotify' ? 100 : 150).join('');
}
const renderers = { history: () => recentTransfers() || title('Здесь появятся ваши переносы'), transfer: transferPage, csv: csvPage, sync: syncPage, settings: settingsPage, guides: guidesPage };
const guidePictures = {
  install: [null, 'accounts'], chrome: [null, 'install-mode', 'install-load', 'free-popup'],
  spotify: [null, 'free-code', 'free-popup'], premium: [null, null, 'premium'],
  once: ['choose', 'free-popup'], youtube: [null, null, null, 'manual'], csv: ['csv'], sync: ['sync'], transfer: ['transfer']
};
function setupGuides() {
  for (const list of main.querySelectorAll('.guide-body > ol')) {
    const topic = list.dataset.topic || list.closest('details').id.slice(6);
    const steps = [...list.children];
    let current = 0, expanded = false;
    steps.forEach((step, i) => {
      const photo = guidePictures[topic]?.[i];
      if (photo) step.insertAdjacentHTML('beforeend', `<button type="button" class="shot" data-shot="${photo}"><img loading="lazy" src="/help-${photo}.png" alt="Увеличить снимок шага ${i+1}"></button>`);
    });
    const panel = document.createElement('div');
    panel.className = 'step-head';
    panel.innerHTML = '<strong aria-live="polite"></strong><button class="btn text"></button><progress></progress>';
    const controls = document.createElement('div');
    controls.className = 'step-buttons';
    controls.innerHTML = '<button class="btn secondary">Назад</button><button class="btn primary">Следующий шаг</button>';
    const [label, toggle, bar] = panel.children;
    const [back, next] = controls.children;
    list.before(panel);
    list.after(controls);
    function show(move = true) {
      steps.forEach((step,i) => {step.hidden = !expanded && current !== i; step.value = i+1;});
      label.textContent = expanded ? 'Все шаги' : `Шаг ${current+1} из ${steps.length}`;
      bar.max = steps.length;
      bar.value = current+1;
      bar.hidden = controls.hidden = expanded;
      toggle.textContent = expanded ? 'По одному' : 'Все шаги';
      back.disabled = current === 0;
      next.hidden = current === steps.length-1;
      if (move) panel.scrollIntoView({block:'start'});
    }
    toggle.onclick = () => {expanded = !expanded; show()};
    back.onclick = () => {current--; show()};
    next.onclick = () => {current++; show()};
    show(false);
  }
  for (const shot of main.querySelectorAll('[data-shot]')) {
    shot.onclick = () => {
      displayModal('Иллюстрация', `<img class="full-shot" alt="Снимок экрана" src="/help-${shot.dataset.shot}.png">`);
    };
  }
}
function render() {
  renderNavigation();
  const saved = state.savedPreview[state.page];
  main.innerHTML = (saved && !state.drafts[state.page] ? `<div class="resume-panel"><button class="btn secondary" data-action="resume-preview">Вернуться к переносу · ${esc(saved.draft.target?.name || saved.draft.name || saved.draft.source)}</button><p class="meta">Если изменить плейлист или назначение, начнётся новая проверка. Этот черновик останется в истории.</p></div>` : '') + renderers[state.page]();
  filterResults();
  if (state.page === 'guides') setupGuides();
}
function fromHash() {
  const [page, guide] = location.hash.slice(1).split('/');
  state.page = Object.hasOwn(renderers, page) ? page : 'transfer';
  if (state.page === state.connectionDraftPage) delete state.connectionDraftPage;
  if (state.page === 'history') void refreshRecent().then(()=>{ if(state.page==='history') render(); });
  if (state.page === 'guides') state.guide = guide || 'transfer';
  if (modal.open) modal.close();
  render();
  const topic = state.page === 'guides' && guide && document.getElementById(`guide-${guide}`);
  const account = state.page === 'settings' && Object.hasOwn(names, guide) && document.getElementById(`account-${guide}`);
  if (account) {
    account.scrollIntoView({ block: 'nearest' });
    account.focus({ preventScroll: true });
  } else if (topic) topic.scrollIntoView({ block: 'nearest' });
  else window.scrollTo(0, 0);
}
function updatePairs() {
  const slot = document.querySelector('#pair-list');
  if (slot) slot.innerHTML = pairList();
}
function filterResults() {
  const input = main.querySelector('.result-query');
  if (!input) return;
  const query = input.value.toLowerCase().trim();
  reviewState(state.page).query = input.value;
  for (const row of main.querySelectorAll('[data-result-row]')) row.hidden = !row.textContent.toLowerCase().includes(query);
}
main.addEventListener('input', event => { if (event.target.matches('.result-query')) filterResults(); });
function updateDraft(page) {
  if (state.page !== page) return;
  const slot = document.querySelector('#draft-slot');
  if (page === 'transfer' && (!slot || !state.drafts.transfer)) return render();
  if (!slot) return;
  const scrollTop = slot.querySelector('.preview-scroll')?.scrollTop;
  slot.innerHTML = draftView(page);
  filterResults();
  const next = slot.querySelector('.preview-scroll');
  if (next && scrollTop) next.scrollTop = scrollTop;
}
const reviewState = page => state.reviews[page] ??= { onlyReview: false, bulk: new Set() };
const previewKey = page => `potok:${state.demo ? 'demo' : 'live'}:preview:${page}`;
function savePreview(page) {
  try {
    const saved = state.savedPreview[page];
    const draft = state.drafts[page] || saved?.draft;
    if (!draft) {
      localStorage.removeItem(previewKey(page));
      return;
    }
    const editing = !state.drafts[page];
    const review = editing ? saved.review : reviewState(page);
    const data = JSON.stringify({
      id: draft.id, editing, choices: editing ? saved.choices : state.choices[page],
      onlyReview: review.onlyReview, pendingFirst: review.pendingFirst,
      filter: review.filter, sorted: review.sorted, query: review.query,
      bulk: [...review.bulk], reviewed: [...(review.reviewed || [])],
    });
    localStorage.setItem(previewKey(page), data);
    localStorage.setItem(previewKey(page) + ':' + draft.id, data);
  } catch { /* The preview remains available in the current page. */ }
}
function editPreview(page) {
  const draft = state.drafts[page];
  const setup = setupFromDraft(draft);
  state.savedPreview[page] = { draft, choices: state.choices[page], review: reviewState(page), file: state.csvDraftFile?.id === draft.id ? state.csvDraftFile.file : undefined };
  const form = draft.source === 'csv' ? state.csv : state.transfer;
  if (draft.source === 'csv') Object.assign(form, { dest: setup.dest, targetId: setup.targetId, name: setup.name });
  else Object.assign(form, setup);
  if (page === 'transfer') {
    state.stage = draft.source === 'csv' ? 'csv' : setup.sourceId ? 'target' : 'source';
    history.replaceState(null, '', modeUrl(state.demo));
  }
  delete state.drafts[page];
  savePreview(page);
  if (state.page === page) render();
}
async function restorePreview(page) {
  try {
    const id = page === 'transfer' && new URLSearchParams(location.search).get('draft');
    const local = JSON.parse(localStorage.getItem(previewKey(page)));
    const saved = id && /^[a-f0-9-]{36}$/.test(id) && local?.id !== id ? JSON.parse(localStorage.getItem(previewKey(page) + ':' + id)) || { id } : local;
    if (!saved) return;
    const draft = await call(`drafts/${saved.id}`);
    if (state.drafts[page] || draft.status === 'done' && !id) return;
    state.drafts[page] = draft;
    state.choices[page] = saved.choices || draft.choices || {};
    state.reviews[page] = { onlyReview: saved.onlyReview === true, pendingFirst: saved.pendingFirst === true,
      filter: saved.filter, sorted: saved.sorted, query: saved.query, bulk: new Set(saved.bulk || []),
      reviewed: new Set((saved.reviewed || []).filter(i => draft.outcomes?.[i] === 'unverified')) };
    discardUnsafeBulk(page);
    if (!id && saved.editing && !['preparing', 'applying'].includes(draft.status)) return editPreview(page);
    await watchDraft(page);
  } catch { /* Keep saved choices if the status request failed. */ }
}
function trackCell(track) {
  const title = track.title || (track.row ? `Строка ${track.row}` : 'Трек без названия');
  return `<span class="track-name">${track.url ? external(track.url, title) : esc(title)}</span>${track.artist ? `<span class="meta">${esc(track.artist)}</span>` : ''}`;
}
const rowLabels = { matched: 'Найден', existing: 'Уже в плейлисте', review: 'Требует выбора', missing: 'Не найден', unavailable: 'Недоступен' };
const selectedId = (row, index, choices) => Object.hasOwn(choices, index) ? choices[index] : row.match?.id ?? null;
const uncertain = row => ['review','missing','unavailable'].includes(row.status);
const awaitingChoice = (row, index, choices) => uncertain(row) && !Object.hasOwn(choices, index);
const firstMatchingOption = row => {
  if (row.status !== 'review') return;
  const exact = row.options.filter(track => exactMetadata(row.source,track));
  return rankCandidates(row.source,exact).match;
};
function discardUnsafeBulk(page) {
  const { status, rows } = state.drafts[page];
  if (!rows || status === 'done') return;
  const { bulk } = reviewState(page);
  const choices = state.choices[page];
  let changed = false;
  for (const index of bulk) {
    const row = rows[index];
    if (!row) continue;
    const track = row.options.find(option => option.id === choices[index]);
    if (track && firstMatchingOption(row)?.id === track.id) continue;
    delete choices[index];
    bulk.delete(index);
    changed = true;
  }
  if (changed) savePreview(page);
}
function previewStats(rows, choices, done = false) {
  const unique = new Set();
  const stats = { selected: 0, pending: 0, pickable: 0, skipped: 0, review: 0 };
  for (const [index, row] of rows.entries()) {
    if (uncertain(row)) stats.review++;
    const id = selectedId(row, index, choices);
    if (id) { unique.add(id); stats.selected++; }
    else if (!done && awaitingChoice(row, index, choices)) {
      stats.pending++;
      if (firstMatchingOption(row)) stats.pickable++;
    }
    else stats.skipped++;
  }
  return { ...stats, duplicates: stats.selected - unique.size };
}
function previewCounts({ selected, pending, skipped, duplicates }) {
  return `<span class="status-chip green">Выбрано · ${selected}</span>${duplicates ? `<span class="status-chip">Повторы · ${duplicates}</span>` : ''}<span class="status-chip amber">Без выбора · ${pending}</span><span class="status-chip">Пропуски · ${skipped}</span>`;
}
function previewActions(page, { review, pending, pickable }, status) {
  if (!review || status === 'done') return '';
  const { onlyReview, bulk, pendingFirst } = reviewState(page);
  return `${pending ? '<button type="button" class="btn primary" data-action="review-next">Разобрать по одному · '+pending+'</button>' : ''}
    <button type="button" class="btn secondary" data-action="filter-review" aria-pressed="${onlyReview}">Только спорные</button>
    <button type="button" class="btn secondary" data-action="order-review" aria-pressed="${Boolean(pendingFirst)}">Спорные сначала</button>
    ${pickable ? `<button type="button" class="btn secondary" data-action="pick-first">Выбрать совпадения (${pickable})</button>` : ''}
    ${bulk.size ? '<button type="button" class="btn text" data-action="undo-pick-first">Отменить массовый выбор</button>' : ''}
    ${pending > pickable ? `<span class="meta">Нужно проверить вручную: ${pending - pickable}</span>` : ''}`;
}
function choiceMeta(row, selectedTrack, explicit) {
  const label = explicit ? (selectedTrack ? 'Выбран' : 'Пропущен') : rowLabels[row.status];
  return `${label}${selectedTrack?.url ? ` · ${external(selectedTrack.url, 'Открыть')}` : ''}`;
}
function recording(track, source) {
  const ms = track.duration;
  const seconds = Math.round(ms/1000);
  const duration = ms ? Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0') : '';
  const delta = source?.duration && ms ? Math.round((ms-source.duration)/1000) : 0;
  return `<div class="recording">${trackCell(track)}<span class="meta">${esc([track.album,duration,delta ? (delta>0?'+':'')+delta+' с' : ''].filter(Boolean).join(' · '))}</span></div>`;
}
modal.addEventListener('keydown', event => {
  if (event.target.closest('input,textarea,select') || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
  if (!modal.querySelector('.compare') || !/^[0-9]$/.test(event.key)) return;
  const button = event.key === '0' ? modal.querySelector('[data-action="choose"][data-id=""]')
    : modal.querySelectorAll('.candidates [data-action="choose"]')[Number(event.key)-1];
  if (button) { event.preventDefault(); button.click(); }
});
function candidateList(row,index,options) {
  const selected = selectedId(row,index,state.choices[state.page]);
  const reasons = { metadata: 'Совпадают название и исполнители', credits: 'Совпадают участники коллаборации', isrc: 'Совпадает ISRC' };
  return options.map((t,n) => {
    const reason = reasons[matchReason(row.source, t)];
    return `<div class="match-row ${selected===t.id?'picked':''}"><div><small>${n+1} · ${reason ? reason + ' · ' : ''}${selected===t.id?'Текущий выбор':'Вариант'}</small>${recording(t,row.source)}</div>
    <button type="button" class="btn secondary" data-action="choose" data-index="${index}" data-id="${esc(t.id)}">${selected===t.id?'Подтвердить':'Выбрать'}</button></div>`;
  }).join('') || '<p class="meta">Нет вариантов. Уточните запрос или вставьте ссылку на трек.</p>';
}
function remainingResults(page) {
  const reviewed = reviewState(page).reviewed;
  return Array.from(main.querySelectorAll('[data-result-row]:not([hidden]) [data-action="compare"]'),
    button => Number(button.dataset.id)).filter(i => !reviewed?.has(i));
}
function compare(index, queue=false) {
  const page = state.page;
  const draft = state.drafts[page];
  const remaining = draft.status === "partial" && draft.outcomes ? remainingResults(page).length : draft.rows.filter((row,i)=>awaitingChoice(row,i,state.choices[page])).length;
  if (index < 0) { modal.close(); return; }
  const row = draft.rows[index];
  const keepSkipFocus = document.activeElement?.matches('[data-action="choose"][data-id=""]');
  displayModal(queue ? 'Осталось проверить · '+remaining : 'Выбор трека',`<div class="compare stack" data-queue="${Number(queue)}">
    <div class="original"><small>Оригинал</small>${recording(row.source)}</div>
    <form class="search-track" data-form="search-track" data-index="${index}">
      <input type="search" aria-label="Название или ссылка на трек" placeholder="Название или ссылка" maxlength="500" required value="${esc([row.source.title,row.source.artist].filter(Boolean).join(' '))}">
      <button class="btn secondary" data-pending="Ищем…">Найти</button></form>
    <div class="panel-heading"><h3>${names[draft.dest]}</h3><small class="meta"><kbd>1–9</kbd> выбрать · <kbd>0</kbd> пропустить</small></div><div class="candidates" aria-live="polite">${candidateList(row,index,row.options)}</div></div>`,
    `<button type="button" class="btn secondary" data-action="choose" data-index="${index}" data-id="">Пропустить${queue?' и продолжить':''}</button>`);
  modal.scrollTop = 0;
  if (keepSkipFocus) modal.querySelector('[data-action="choose"][data-id=""]')?.focus();
}
function nextReview() {
  const page=state.page;
  const draft = state.drafts[page];
  if (draft.status === 'partial' && draft.outcomes) {
    const [index] = remainingResults(page);
    if (index === undefined && !modal.open) return toast('В этом списке больше нечего проверять.');
    return compare(index ?? -1,true);
  }
  compare(state.drafts[page].rows.findIndex((r,i)=>awaitingChoice(r,i,state.choices[page])),true);
}
function draftView(page) {
  const draft = state.drafts[page];
  if (!draft) return '';
  const { status, error, added, progress, rows = [] } = draft;
  const top = page === 'transfer' ? title(esc(draft.target?.name || draft.name || 'Перенос плейлиста'), steps(draft)) : '';
  const route = `<p class="meta">${sources[draft.source] || 'CSV'} → ${names[draft.dest]}${draft.target?.id ? " · ID " + esc(draft.target.id) : ""}</p>`;
  const heading = status === 'partial' ? 'Проверка переноса' : status === 'done' ? 'Перенос завершён' : status === 'applying' ? 'Переносим треки' : 'Проверка совпадений';
  const applying = status === 'applying' || status === 'preparing';
  const connectionLink = !applying && Object.hasOwn(names, draft.connectionRecovery)
    ? `<div class="notice error recovery-notice"><span>${esc(error)}</span><button type="button" class="btn secondary" data-action="draft-connections" data-id="${draft.connectionRecovery}">Открыть подключения</button></div>` : '';
  const choices = state.choices[page] || {};
  const csvLink = draft.hasCsv ? `<a class="muted-link" href="/api/drafts/${esc(draft.id)}/csv?demo=${Number(state.demo)}" download>Исходный CSV · ${draft.total}</a>` : '';
  if (draft.creationUnconfirmed) {
    return `${top}<section class="panel stack"><h2>${heading}</h2>${route}${csvLink}${notice(error, 'error')}<button class="btn secondary" data-action="close-draft">К настройке переноса</button></section>`;
  }
  if (applying) {
    const lastRead = draft.lastReadAt ? `<p class="meta">Последний ответ при чтении плейлиста · ${date(draft.lastReadAt)}</p>` : '';
    const recovery = draft.pollFailed ? `${notice('Не удалось обновить статус переноса.', 'error')}<button class="btn secondary" data-action="refresh-draft-status">Обновить статус</button>` : '';
    return `${top}<section class="panel stack"><h2>${heading}</h2>${route}${csvLink}${draft.pollFailed ? '' : operationProgress(progress, 'Запускаем операцию')}${lastRead}${recovery}</section>`;
  }
  if (draft.outcomes && (status === 'done' || status === 'partial' && draft.outcomes.includes('unverified'))) {
    return top + transferResults(draft, reviewState(page), choices, {esc, external, trackCell, selectedId, outcomeLabels, csvLink, route, demo:state.demo, connectionLink});
  }
  const stats = previewStats(rows, choices, status === 'done');
  const summary = `<div class="preview-tools"><div class="preview-counts" data-preview-counts role="status">${previewCounts(stats)}</div>
    <div class="preview-actions" data-preview-actions>${previewActions(page, stats, status)}</div></div>`;
  const targetName = draft.target?.name || draft.name;
  const onlyReview = status !== 'done' && stats.review && reviewState(page).onlyReview;
  const table = rows.length ? `<div class="preview-scroll" tabindex="0" aria-label="Найденные треки"><table class="tracks-table"><thead><tr><th>Исходный трек</th><th>Совпадение</th></tr></thead><tbody>${reviewOrder(rows, choices, reviewState(page).pendingFirst).map(([i, row]) => {
    if (onlyReview && !uncertain(row)) return '';
    const selected = selectedId(row, i, choices);
    const selectedTrack = row.options.find(track => track.id === selected);

    const decided = Object.hasOwn(choices, i) || (status === 'done' && uncertain(row));
    return `<tr><td>${trackCell(row.source)}</td><td class="choices"><div class="match-row"><div>
      ${selectedTrack ? trackCell(selectedTrack) : `<span class="meta">${choiceMeta(row, selectedTrack, decided)}</span>`}
      </div>${status==='done' ? '' : `<button type="button" data-action="compare" data-id="${i}" class="btn secondary">${selectedTrack?'Изменить':row.options.length?'Сравнить':'Найти'}</button>`}</div></td></tr>`;
  }).join('')}</tbody></table></div>` : '';
  const done = status === 'done' ? `<p class="notice success">Добавлено треков: ${added}.${targetName ? ` Плейлист «${esc(targetName)}».` : ''}${draft.target?.url ? ` ${external(draft.target.url, `Открыть в ${names[draft.dest]}`)}.` : ''}</p>` : '';
  return `${top}<section class="panel stack"><div class="panel-heading"><div><h2>${heading}</h2>${route}</div><button class="btn text" data-action="close-draft">${status === 'done' ? 'Новый перенос' : 'К настройке'}</button></div>
    ${csvLink}<div class="report-links report-actions">${['json','csv','md'].map(format => `<button type="button" class="btn secondary" data-action="download-report" data-id="${format}">Отчёт ${format.toUpperCase()}</button>`).join('')}
    ${draft.events?.some(e=>e.reported != null && e.reported !== e.observed) ? '<span class="meta">Счётчик сервиса расходится со списком. Треки сверены по ID.</span>' : ''}</div>${error && draft.hasCsv ? '<p class="meta">Список сохранён. Продолжите здесь или скачайте CSV для импорта позже.</p>' : ''}${connectionLink || (error ? notice(error, status === 'partial' || status === 'paused' ? 'error' : '') : '')}${done}${outcomeReport(draft.outcomes,rows)}${summary}${table}
    ${status === 'done' ? '' : `<div class="form-actions">${draft.canResume ? '<button class="btn secondary" data-action="resume-draft">Продолжить проверку</button>' : ''}${rows.some(row => row.options.length) ? `<button class="btn primary" data-action="apply-draft"${stats.selected ? '' : ' disabled'}>${status === 'partial' ? 'Продолжить перенос' : 'Перенести выбранные'}</button>` : ''}</div>`}</section>`;
}
async function watchDraft(page) {
  let current = state.drafts[page];
  updateDraft(page);
  if (state.page === page) document.querySelector('#draft-slot')?.scrollIntoView({ block: 'nearest' });
  while (['preparing', 'applying'].includes(current.status)) {
    await new Promise(resolve => setTimeout(resolve, 600));
    if (state.drafts[page] !== current) return;
    let updated;
    try {
      updated = await call(`drafts/${current.id}`, undefined, AbortSignal.timeout(10000));
    } catch {
      if (state.drafts[page] === current) {
        current.pollFailed = true;
        updateDraft(page);
      }
      return;
    }
    if (state.drafts[page] !== current) return;
    current = updated;
    state.drafts[page] = current;
    discardUnsafeBulk(page);
    updateDraft(page);
  }
  if (['done', 'partial', 'paused'].includes(current.status) && current.target) await refreshPlaylists();
}
function displayModal(title, content, headerAction = '') {
  modal.innerHTML = `<div class="panel-heading${headerAction ? ' compare-heading' : ''}"><h2 id="modal-title">${title}</h2><div class="account-actions">${headerAction}<button class="btn text" type="button" data-action="close-modal">Закрыть</button></div></div>${content}`;
  if (!modal.open) modal.showModal();
}
function pairModal(pair) {
  const last = pair?.last;
  const detail = last ? `<div class="details"><h3>Последний запуск · ${date(last.at)}</h3><p>Добавлено в Spotify: ${last.added.spotify}. В YouTube Music: ${last.added.youtube}. Пропущено: ${last.skipped}.</p>
    ${Object.entries(last.outcomes || {}).map(([source,items]) => '<p>' + names[source] + '</p>' + outcomeReport(items)).join('')}
    ${last.errors.map(text => notice(text, 'error')).join('')}${last.unresolved.length ? `<details><summary>Пропущенные треки</summary><ul>${last.unresolved.map(track => `<li>${track.position ? track.position + ". " : ""}${esc(outcomeLabels[track.reason] || "")} · ${track.url ? external(track.url, track.title) : esc(track.title)}${track.artist ? ` — ${esc(track.artist)}` : ''} <span class="meta">${names[track.source]}</span></li>`).join('')}</ul></details>` : ''}</div>` : '';
  const fields = pair ? `<dl class="pair-summary"><dt>Spotify</dt><dd>${esc(pair.names.spotify)}</dd><dt>YouTube Music</dt><dd>${esc(pair.names.youtube)}</dd></dl>`
    : Object.keys(names).map(provider => select(provider, `Плейлист в ${names[provider]}`, listOptions(provider, '', 'Выберите плейлист'), true)).join('');
  displayModal(pair ? 'Настройки связки' : 'Связать плейлисты', `<form class="stack" data-form="pair" data-id="${esc(pair?.id)}">${fields}
    ${select('mode', 'Направление', options(directions, pair?.mode || 'both'))}${select('hours', 'Частота запуска', options(schedules, pair?.hours || 0))}${detail}
    <div class="form-actions split">${pair ? `<button type="button" class="btn text" data-action="delete-pair" data-id="${esc(pair.id)}"${pair.running ? ' disabled' : ''}>Удалить связку</button>` : ''}<button class="btn primary" data-pending="Сохраняем связку…"${pair?.running ? ' disabled' : ''}>${pair ? 'Сохранить' : 'Связать'}</button></div></form>`);
}
function useFile(file) {
  state.csv.file = file || null;
  if (file && file.size > 4_000_000) { state.csv.file = null; toast('Максимальный размер файла — 4 МБ.'); }
  if (state.csv.file && !state.csv.name) state.csv.name = file.name.replace(/\.[^.]+$/, '').slice(0, 100);
  const label = document.querySelector('#file-name');
  if (label) label.textContent = state.csv.file?.name || 'Выбрать CSV';
  const name = document.querySelector('[data-form="import"] [name="name"]');
  if (name) name.value = state.csv.name;
}

main.addEventListener('change', event => {
  const field = event.target;
  if (field.name === 'history-status' || field.name === 'history-source') {
    state.historyFilters[field.name.slice('history-'.length)] = field.value;
    render();
    main.querySelector(`[name="${field.name}"]`)?.focus();
    return;
  }
  if (field.id === 'archive-file') {
    const file = field.files[0];
    if (file) void readArchive(file);
    return;
  }
  if (field.name === 'archive-index') {
    state.archive.index = field.value;
    updateArchive();
    document.querySelector('[name="archive-index"]')?.focus();
    return;
  }
  const form = field.closest('form')?.dataset.form;
  if (form === 'transfer' || form === 'choose-playlist') {
    state.transfer[field.name] = field.value;
    if (field.name === 'sourceId' && state.transfer.source === 'apple') return;
    if (field.name === 'sourceId') {
      setTransferSourceName(state.playlists[state.transfer.source].find(item => item.id === field.value)?.name || '');
    }
    if (field.name === 'targetId') render();
  }
  if (form === 'export' || form === 'import') {
    if (field.name === 'file') { useFile(field.files[0]); return; }
    if (form === 'export' && !state.exportJob?.running) { state.exportJob = null; updateExportProgress(); }
    state.csv[field.name] = field.value;
    if (field.name === 'source') state.csv.sourceId = '';
    if (field.name === 'dest') state.csv.targetId = '';
    if (['source', 'dest', 'targetId'].includes(field.name)) render();
  }
});
main.addEventListener('input', event => {
  if (event.target.name === 'sourceId' && event.target.type === 'url') state[state.page].sourceId = event.target.value;
  if (event.target.name === 'name') state[event.target.closest('form')?.dataset.form === 'import' ? 'csv' : state.page].name = event.target.value;
});
for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) main.addEventListener(name, event => {
  const box = event.target.closest('.file-box');
  if (!box) return;
  event.preventDefault();
  box.classList.toggle('is-over', name === 'dragenter' || name === 'dragover');
  if (name === 'drop') useFile(event.dataTransfer.files[0]);
});

const pairById = id => state.pairs.find(item => item.id === id);
async function refreshPairs() { state.pairs = await call('pairs'); updatePairs(); }
async function readArchive(file) {
  const archive = { fileName: file.name, playlists: [], index: '0', error: '', reading: true };
  state.archive = archive;
  updateArchive();
  try {
    if (file.size > 25_000_000) throw new Error('Файл плейлистов должен быть меньше 25 МБ.');
    archive.playlists = parseSpotifyArchive(await file.text());
    if (!archive.playlists.length) throw new Error('Плейлисты в файле не найдены.');
  } catch (error) { archive.error = error.message; }
  archive.reading = false;
  if (state.archive === archive) updateArchive();
}
function downloadCsv(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: `${name}.csv` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('CSV скачан.');
}
async function submit(form) {
  const kind = form.dataset.form;
  const formValues = Object.fromEntries(new FormData(form));
  if (kind === 'premium') {
    const {url} = await call('connect/spotify',{clientId:formValues.clientId.trim()});
    modal.close();
    const previous = state.status.accounts.spotify;
    const check = async () => {
      const current = await call('status');
      if (current.accounts.spotify && current.accounts.spotify.kind !== 'browser' &&
          (!previous || previous.kind === 'browser')) {
        state.status = current;
        await refreshPlaylists();
        render();
        toast('Spotify подключён через API.');
      }
    };
    window.addEventListener('focus',()=>check().catch(e=>toast(e.message)),{once:true});
    location.assign(url);
    return;
  }
  if (kind === 'search-track') {
    const index = Number(form.dataset.index);
    const draft = state.drafts[state.page];
    const row = draft.rows[index];
    const slot = modal.querySelector('.candidates');
    try {
      const results = await call(`drafts/${draft.id}/search`, {index,query:form.querySelector('input').value});
      row.options = [...new Map([...row.options,...results].map(t=>[t.id,t])).values()];
      if (form.isConnected) slot.innerHTML = candidateList(row,index,results);
    } catch (error) { if (form.isConnected) slot.innerHTML = notice(error.message,'error'); }
    return;
  }
  if (kind === 'choose-playlist') {
    state.transfer.sourceId = formValues.sourceId;
    if (!state.exportJob?.running) state.exportJob = null;
    state.stage = 'target';
    return render();
  }
  if (kind === 'youtube-music') {
    form.elements.copied.value = '';
    const account = await call('youtube-music/connect', { copied: formValues.copied });
    state.status = await call('status');
    await refreshPlaylists();
    modal.close();
    render();
    toast(`YouTube Music подключён через Chrome · ${account.name}`);
    return;
  }
  if (kind === 'youtube-link') {
    const field = form.dataset.select;
    const item = await call('youtube-music/playlist',{url:formValues.url,writable:field==='targetId'});
    delete state.errors.youtube;
    state.playlists.youtube = [item,...state.playlists.youtube.filter(p=>p.id!==item.id)];
    state.transfer[field] = item.id;
    if (field==='sourceId') setTransferSourceName(item.name);
    modal.close();
    return render();
  }
  if (kind === 'spotify-browser-playlist') {
    const field = form.dataset.select;
    const playlist = await call('spotify-browser/playlist', { url: formValues.url, writable: field === 'targetId' });
    await refreshPlaylists();
    if (field && state.page === 'transfer') {
      state.transfer[field] = playlist.id;
      if (field === 'sourceId') setTransferSourceName(playlist.name);
    }
    if (field && modal.open && modal.contains(form)) modal.close();
    render();
    if (field && state.page === 'transfer') main.querySelector(`select[name="${field}"]`)?.focus();
    toast(`Добавлен плейлист «${playlist.name}».`);
    return;
  }
  if (kind === 'pair') {
    const id = form.dataset.id;
    await call(id ? `pairs/${id}/settings` : 'pairs', { ...formValues, hours: Number(formValues.hours) });
    await refreshPairs();
    modal.close();
    toast(id ? 'Настройки сохранены.' : 'Плейлисты связаны.');
    return;
  }
  if (kind === 'export') {
    const { source, sourceId } = formValues;
    state.exportJob = { running: true };
    updateExportProgress();
    try {
      state.exportJob = await call('exports', { provider: source, playlistId: sourceId });
      while (state.exportJob.running) {
        updateExportProgress();
        await new Promise(resolve => setTimeout(resolve, 600));
        state.exportJob = await call(`exports/${state.exportJob.id}`);
      }
      if (!state.exportJob.error && !state.exportJob.expected) downloadCsv(await call(`exports/${state.exportJob.id}/file`), state.exportJob.name || 'playlist');
    } catch (error) {
      state.exportJob = { error: error.message };
    }
    updateExportProgress();
    return;
  }
  const page = state.page;
  const csvFile = kind === 'import' ? state.csv.file : null;
  if (kind === 'import' && !csvFile) throw new Error('Выберите CSV-файл.');
  const body = kind === 'transfer' ? { ...formValues, source: state.transfer.source, dest: destination(state.transfer) }
    : { ...formValues, source: 'csv', csv: await csvFile.text() };
  delete body.file;
  const saved = state.savedPreview[page];
  if (saved && sameTransferSetup(setupFromDraft(saved.draft), body)
    && (body.source !== 'csv' || saved.file === csvFile)) {
    return action({ dataset: { action: 'resume-preview' } });
  }
  state.drafts[page] = await call('drafts', body);
  if (body.source === 'csv') state.csvDraftFile = { id: state.drafts[page].id, file: csvFile };
  delete state.savedPreview[page];
  render();
  state.choices[page] = {};
  delete state.reviews[page];
  savePreview(page);
  await watchDraft(page);
}
document.addEventListener('submit', event => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button:not([type]), button[type="submit"]');
  void withButton(button, () => submit(form)).catch(error => toast(error.message));
});

async function action(button) {
  const { action, id } = button.dataset;
  if (action === 'finish-result') {
    const page = state.page;
    delete state.drafts[page];
    delete state.savedPreview[page];
    delete state.reviews[page];
    savePreview(page);
    Object.assign(state.transfer,{sourceId:'',targetId:'',name:''});
    Object.assign(state.csv,{file:null,targetId:'',name:''});
    state.stage = 'source';
    state.page = 'transfer';
    history.replaceState(null,'',modeUrl(state.demo));
    render();
    return;
  }
  if (action === 'result-filter' || action === 'sort-result') {
    const review = reviewState(state.page);
    if (action === 'result-filter') { review.filter = id; review.query = ''; }
    else review.sorted = !review.sorted;
    updateDraft(state.page);
    main.querySelector('.preview-scroll')?.scrollTo(0,0);
    return;
  }
  if (action === 'review-result') return nextReview();
  if (action === 'verify-result' || action === 'retry-result') {
    const page = state.page;
    const draft = state.drafts[page];
    const retry = [...reviewState(page).reviewed];
    const verify = action === 'verify-result';
    if (!verify && !confirm('Применить только проверенные позиции? Уже найденные записи будут пропущены.')) return;
    state.drafts[page] = await call('drafts/'+draft.id+(verify?'/verify':'/apply'),verify?{}:{retry,choices:state.choices[page]});
    await watchDraft(page);
    const current = state.drafts[page];
    if (!current) return;
    reviewState(page).reviewed = new Set(verify ? retry.filter(i=>current.outcomes?.[i]==='unverified') : []);
    if (!verify) state.choices[page] = current.choices || {};
    savePreview(page);
    updateDraft(page);
    return;
  }
  if (action === 'download-report') {
    const draft = state.drafts[state.page];
    const { type, ext, body } = formatReport(draft, id, outcomeLabels, 'ru');
    const url = URL.createObjectURL(new Blob([body], { type }));
    Object.assign(document.createElement('a'), { href: url, download: `potok-${draft.id}.${ext}` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  if (action === 'draft-connections' && Object.hasOwn(names, id)) {
    state.connectionDraftPage = state.page;
    location.hash = 'settings/' + id;
    return;
  }
  if (action === 'refresh-draft-status') return watchDraft(state.page);
  if (action === 'resume-preview') {
    const page = state.page;
    const saved = state.savedPreview[page];
    if (!saved) return;
    state.drafts[page] = await call(`drafts/${saved.draft.id}`);
    state.choices[page] = saved.choices;
    state.reviews[page] = saved.review;
    delete state.savedPreview[page];
    savePreview(page);
    return watchDraft(page);
  }
  if (action === 'retry-export') return main.querySelector('[data-form="export"]')?.requestSubmit();
  if (action === 'diagnostics') {
    const data = await call('diagnostics',{});
    const labels = {"ok":"Работает","offline":"Нет подключения","failed":"Ошибка проверки","busy":"Занято"};
    const check = value => labels[value ? 'ok' : 'failed'];
    displayModal('Диагностика', `<div class="stack">
      <p>Potok ${esc(data.version)} ${data.demo ? ' · Demo' : ''}</p>
      <p>Spotify · ${labels[data.spotify]}<br>YouTube Music · ${labels[data.youtube]}<br>
      Chrome · ${data.chromeOnline ? esc(data.extension || labels.ok) : labels.offline}<br>
      Разбор ссылки Apple Music · ${check(data.apple)}<br>CSV · ${check(data.csv)}</p>
      <p class="meta">Apple Music и CSV проверяются на локальных примерах. Плейлисты не изменяются.</p>
      <button class="btn secondary" id="save-diagnostics">Сохранить отчёт</button></div>`);
    modal.querySelector('#save-diagnostics').onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
      Object.assign(document.createElement('a'), {href:url,download:'potok-diagnostics.json'}).click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    return;
  }
  if (action === 'archive-download' || action === 'archive-import') {
    const playlist = state.archive.playlists[state.archive.index];
    if (!playlist?.tracks.length) return;
    const csv = encodeCsv(playlist.tracks, 'spotify');
    const type = 'text/csv;charset=utf-8';
    if (action === 'archive-download') downloadCsv(new Blob([csv], { type }), playlist.name);
    if (action === 'archive-import') {
      state.csv.dest = 'youtube';
      state.csv.targetId = '';
      state.csv.name = [...playlist.name].slice(0, 150).join('');
      useFile(new File([csv], `${playlist.name}.csv`, { type }));
      render();
      document.querySelector('#csv-import')?.scrollIntoView({ block: 'center' });
    }
  }
  if (action === 'compare') return compare(Number(id));
  if (action === 'review-next') return nextReview();
  if (action === 'choose') {
    const page = state.page;
    const i = Number(button.dataset.index);
    const queue = modal.querySelector('.compare').dataset.queue === '1';
    state.choices[page][i] = id || null;
    if (state.drafts[page].status === 'partial') (reviewState(page).reviewed ??= new Set()).add(i);
    reviewState(page).bulk.delete(i);
    savePreview(page);
    updateDraft(page);
    if (queue) nextReview(); else modal.close();
    return;
  }
  if (action === 'back-step') {
    state.stage = state.stage === 'target' ? 'playlist' : 'source';
    return render();
  }
  if (action === 'service') {
    if (button.dataset.field === 'source' && id === 'csv') { state.stage = 'csv'; return render(); }
    const f = state.transfer;
    if (button.dataset.field === 'source') {
      if (f.source !== id) Object.assign(f, { source:id, sourceId:'', sourceName:'', name:'', targetId:'', targetName:'', dest:id==='apple'?'youtube':other(id) });
      state.stage = 'playlist';
    } else if (f.dest !== id) {
      f.dest = id;
      f.targetId = '';
      f.targetName = '';
      f.name = [...f.name].slice(0,id==='spotify'?100:150).join('');
    }
    return render();
  }
  if (action === 'close-modal') modal.close();
  if (action === 'youtube-link') {
    displayModal('Плейлист YouTube Music',`<form class="stack" data-form="youtube-link" data-select="${id}">
    <label class="field">Ссылка на плейлист<input type="url" name="url" required placeholder="https://music.youtube.com/playlist?list=…"></label>
    <button class="btn primary" data-pending="Проверяем…">Добавить плейлист</button></form>`);
  }
  if (action === 'open-spotify-playlist') {
    const help = id === 'targetId' ? '<p class="meta">Выберите плейлист из своего аккаунта.</p>' : '';
    displayModal('Добавить плейлист Spotify', `<div class="stack">${help}${spotifyPlaylistForm(id)}<a class="muted-link" href="#guides/spotify">Как скопировать ссылку</a></div>`);
    modal.querySelector('[name="url"]')?.focus();
  }
  if (action === 'premium') {
    displayModal('Spotify Premium',`<form class="stack" data-form="premium">
      <p>Создайте приложение в ${external('https://developer.spotify.com/dashboard','Spotify Dashboard')}. Укажите Redirect URI</p>
      <input readonly aria-label="Redirect URI" value="${location.origin}/auth/spotify/callback">
      <label class="field">Client ID<input name="clientId" autocomplete="off" maxlength="32" pattern="[A-Za-z0-9]{32}" ${state.status.configured.spotify?'placeholder="Из настроек .env"':'required'}></label>
      <div class="form-actions split"><a class="muted-link" href="#guides/premium">Инструкция</a><button class="btn primary">Войти в Spotify</button></div></form>`);
  }
  if (action === 'spotify-browser-start') {
    state.spotifyBrowserCode = (await call('spotify-browser/start', {})).code;
    render();
    main.querySelector('input[readonly]')?.select();
  }
  if (action === 'spotify-browser-connect') {
    const account = await call('spotify-browser/connect', {});
    state.spotifyBrowserCode = '';
    state.status = await call('status');
    await refreshPlaylists();
    render();
    toast(`Spotify подключён · ${account.name}`);
  }
  if (action === 'youtube-music-connect') {
    displayModal('Подключение YouTube Music', `<div class="stack">
      <button class="btn primary" data-action="youtube-auto">Импорт открытого плейлиста · Chrome</button>
      <button class="btn secondary" data-action="youtube-manual">Ввести запрос вручную</button>
    </div>`);
  }
  if (action === 'youtube-auto') {
    const { code, id: ticket } = await call('youtube-music/pair', {});
    displayModal('Импорт из Chrome', `<div class="stack">
      <p>Откройте плейлист на music.youtube.com. В расширении «Поток» вставьте код и нажмите «Передать открытый плейлист YouTube Music».</p>
      <label class="field">Код на 5 минут<input readonly value="${esc(code)}"></label>
      <p role="status">Ждём список треков…</p>
      <button class="btn secondary" data-action="youtube-manual">Ввести запрос вручную</button></div>`);
    const status = modal.querySelector('[role=status]');
    modal.querySelector('input').select();
    while (modal.open && status.isConnected) {
      await new Promise(resolve=>setTimeout(resolve,1500));
      if (!modal.open || !status.isConnected) break;
      const data = await call('youtube-music/take',{id:ticket});
      if (data.waiting) continue;
      if (!modal.open || !status.isConnected) break;
      const csv = encodeCsv(data.tracks,'youtube');
      const file = new File([csv],data.name+'.csv',{type:'text/csv;charset=utf-8'});
      displayModal(esc(data.name),`<div class="stack"><p>Получено треков — ${data.tracks.length}.${data.total?'':' Сверьте количество с оригиналом. YouTube Music не показал размер списка.'}</p>
        <button class="btn secondary" id="yt-save">Скачать CSV</button>
        <button class="btn primary" id="yt-transfer">Перенести в Spotify</button></div>`);
      modal.querySelector('#yt-save').onclick=()=>downloadCsv(file,data.name);
      modal.querySelector('#yt-transfer').onclick=()=>{
        if (file.size>4000000) return toast('Размер CSV превышает 4 МБ.');
        Object.assign(state.csv,{dest:'spotify',targetId:'',name:data.name});
        useFile(file);
        modal.close();
        location.hash='csv';
        render();
      };
      break;
    }
  }
  if (action === 'youtube-manual') {
    displayModal('Сессия YouTube Music', `<form class="stack" data-form="youtube-music">
      <label class="field">Запрос из Chrome<input type="password" name="copied" autocomplete="off" spellcheck="false" required></label>
      <div class="form-actions split"><a class="muted-link" href="#guides/youtube">Как скопировать запрос</a><button class="btn primary" data-pending="Проверяем сессию…">Подключить</button></div></form>`);
    modal.querySelector('[name="copied"]')?.focus();
  }
  if (action === 'youtube-music-use-api') {
    await call('youtube-music/use-api', {});
    state.status = await call('status');
    await refreshPlaylists();
    render();
    toast('Активно подключение YouTube Data API.');
  }
  if (action === 'connect') location.assign((await call(`connect/${id}`, {})).url);
  if (action === 'disconnect') displayModal(`Отключить ${names[id]}?`, `<div class="stack"><p class="description">Поток удалит сохранённый доступ и связки ваших плейлистов. Сами плейлисты сохранятся.</p><div class="form-actions"><button class="btn secondary" data-action="close-modal">Отмена</button><button class="btn danger" data-action="confirm-disconnect" data-id="${id}">Отключить</button></div></div>`);
  if (action === 'confirm-disconnect') {
    await call(`disconnect/${id}`, {});
    location.assign(modeUrl(false, 'settings'));
  }
  if (action === 'new-pair') pairModal();
  if (action === 'pair-detail') pairModal(pairById(id));
  if (action === 'delete-pair') displayModal('Удалить связку?', `<div class="stack"><p class="description">Запуски по расписанию прекратятся. Плейлисты сохранятся.</p><div class="form-actions"><button class="btn secondary" data-action="close-modal">Отмена</button><button class="btn danger" data-action="confirm-delete" data-id="${esc(id)}">Удалить связку</button></div></div>`);
  if (action === 'confirm-delete') {
    await call(`pairs/${id}/delete`, {});
    await refreshPairs();
    modal.close();
    toast('Связка удалена.');
  }
  if (action === 'run-sync') {
    await call(`pairs/${id}/run`, {});
    await refreshPairs();
  }
  if (action === 'close-draft') {
    const page = state.page;
    const draft = state.drafts[page];
    if (draft.status !== 'done') return editPreview(page);
    if (state.page === 'transfer') {
      state.stage = state.drafts.transfer?.status === 'done' || !state.transfer.sourceId ? 'source' : 'target';
      if (state.stage === 'source') Object.assign(state.transfer,{sourceId:'',targetId:'',name:'',dest:state.transfer.source==='youtube'?'spotify':'youtube'});
    }
    if (state.page === 'transfer') {
      history.replaceState(null, '', modeUrl(state.demo));
      await refreshRecent();
    }
    delete state.drafts[state.page];
    delete state.reviews[state.page];
    savePreview(state.page);
    updateDraft(state.page);
  }
  if (['filter-review', 'order-review', 'pick-first', 'undo-pick-first'].includes(action)) {
    const page = state.page;
    const review = reviewState(page);
    const choices = state.choices[page];
    let focus = action;
    if (action === 'filter-review') review.onlyReview = !review.onlyReview;
    if (action === 'order-review') review.pendingFirst = !review.pendingFirst;
    if (action === 'pick-first') {
      for (const [index, row] of state.drafts[page].rows.entries()) {
        if (!awaitingChoice(row, index, choices)) continue;
        const match = firstMatchingOption(row);
        if (!match) continue;
        choices[index] = match.id;
        review.bulk.add(index);
      }
      focus = 'undo-pick-first';
    }
    if (action === 'undo-pick-first') {
      for (const index of review.bulk) delete choices[index];
      review.bulk.clear();
      focus = 'pick-first';
    }
    savePreview(page);
    updateDraft(page);
    if (action === 'filter-review' || action === 'order-review') document.querySelector('.preview-scroll')?.scrollTo(0, 0);
    document.querySelector(`[data-action="${focus}"]`)?.focus();
  }
  if (action === 'apply-draft' && previewStats(state.drafts[state.page].rows,state.choices[state.page]).pending) {
    displayModal('Остались спорные треки',`<div class="stack"><p>Перенести только выбранные треки?</p>
      <div class="form-actions"><button class="btn secondary" data-action="review-next">Разобрать</button>
      <button class="btn primary" data-action="confirm-apply">Только выбранные</button></div></div>`);
    return;
  }
  if (action === 'confirm-apply') modal.close();
  if (['confirm-apply','apply-draft','resume-draft'].includes(action)) {
    const page = state.page;
    const draft = state.drafts[page];
    state.drafts[page] = await call(`drafts/${draft.id}/${action === 'resume-draft' ? 'resume' : 'apply'}`, { choices: state.choices[page] });
    if (action !== 'resume-draft') {
      reviewState(page).bulk.clear();
      savePreview(page);
    }
    await watchDraft(page);
  }
}
async function withButton(button, run) {
  if (!button) return run();
  const pending = button.dataset.pending;
  const label = button.textContent;
  button.disabled = true;
  if (pending) {
    button.textContent = pending;
    button.setAttribute('aria-busy', 'true');
  }
  try { return await run(); }
  finally {
    button.disabled = false;
    if (pending) {
      button.textContent = label;
      button.removeAttribute('aria-busy');
    }
  }
}
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  void withButton(button, () => action(button)).catch(error => toast(error.message));
});
const more = document.querySelector('#more');
document.addEventListener('click', e => { if (!e.target.closest('#more summary')) more.open = false; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') more.open = false; });
window.addEventListener('hashchange', () => { if (state.status) fromHash(); });

async function start() {
  const params = new URLSearchParams(location.search);
  state.status = await call('status');
  state.demo = params.get('demo') === '1';
  if (state.demo) state.status = await call('status');
  if (!location.hash || location.hash === '#transfer') { state.loading = true; fromHash(); }
  await Promise.all([refreshPlaylists(), refreshPairs(), refreshRecent()]);
  state.loading = false;
  fromHash();
  for (const page of ['transfer', 'csv']) void restorePreview(page);
  if (params.get('notice')) {
    toast(params.get('notice'));
    history.replaceState(null, '', modeUrl(false, 'settings'));
  }
  setInterval(async () => {
    const badge = document.getElementById('extension-state');
    if (badge && !document.hidden) {
      try { badge.textContent = extensionStatus(await call('status')); }
      catch { badge.textContent = 'Связь потеряна'; }
    }
    if (!['sync', 'transfer'].includes(state.page) || document.hidden) return;
    try {
      const previous = JSON.stringify(state.pairs);
      const running = state.pairs.some(pair => pair.running);
      state.pairs = await call('pairs');
      if (previous !== JSON.stringify(state.pairs)) updatePairs();
      if (running && !state.pairs.some(pair => pair.running)) {
        await refreshPlaylists();
        if (state.page === 'transfer' && !main.contains(document.activeElement)) render();
      }
    } catch { /* The next poll will retry. */ }
  }, 2000);
}
start().catch(error => { main.innerHTML = notice(error.message, 'error'); });
