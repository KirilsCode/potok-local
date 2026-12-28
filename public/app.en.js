import { queueReview, restoreReview } from '/review-save.js';
import { transferResults, reviewExports } from '/results.js';
import { formatReport } from '/transfer-report.js';
import { setupFromDraft, sameTransferSetup, reviewOrder } from '/transfer-wizard.js';
import { exactMetadata, matchReason, rankCandidates, encodeCsv, parseSpotifyArchive } from '/tracks.js';

const main = document.querySelector('#main');
const modal = document.querySelector('#modal');
const names = { spotify: 'Spotify', youtube: 'YouTube Music' };
const sources = { ...names, apple: 'Apple Music' };
const destination = form => form.dest;
const appleInput = form => `<label class="field">Playlist link<input type="url" name="sourceId" required maxlength="4096" placeholder="https://music.apple.com/…" value="${esc(form.sourceId)}"></label>`;
const directions = { both: 'Both ways', spotify: 'Spotify → YouTube Music', youtube: 'YouTube Music → Spotify' };
const schedules = { 0: 'Manually', 1: 'Every hour', 6: 'Every 6 hours', 24: 'Once a day' };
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
const date = value => new Intl.DateTimeFormat('en', { dateStyle: 'short', timeStyle: 'short' }).format(value);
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
    option(item.id, `${item.name}${repeated.has(item.name) ? ' · ID ' + item.id : ''}${item.count == null ? '' : ` · ${item.count}`}${item.writable === false ? ' · source' : ''}`, selected)).join('');
};

let toastTimer;
function toast(input) {
  const element = document.querySelector('#toast');
  element.textContent = input;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.textContent = ''; }, 6500);
}
async function call(path, body, signal) {
  const response = await fetch(`/api/${path}${path.includes('?') ? '&' : '?'}demo=${state.demo ? 1 : 0}&lang=en`, body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Request failed.');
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
    ? `<p class="notice">Connect ${missing.map(provider => names[provider]).join(' and ')} in section <a href="#settings">«Accounts»</a>.</p>` : '');
}
function renderNavigation() {
  document.querySelector('#app-version').textContent = state.status?.version ? 'v' + state.status.version : '';
  document.querySelector('#mode').innerHTML = `<a class="mode" href="${modeUrl(!state.demo, state.demo ? 'settings' : state.page)}">${state.demo ? 'Quit demo' : 'Demo'}</a>`;
  for (const link of document.querySelectorAll('.tools a')) {
    if (link.getAttribute('href') === '#' + state.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}
function operationProgress(progress, fallback) {
  const { phase, provider, done, total } = progress || {};
  const service = sources[provider];
  const messages = {
    reconnecting: 'Reconnecting to the service',
    retrying: `Retrying playlist read in ${service}`,
    validating: service ? `Open the playlist in ${service}` : provider === 'csv' ? 'Reading CSV' : 'Checking playlists',
    reading: provider === 'apple' && done ? 'Uploaded from Apple Music' : `Reading the tracks in ${service}`,
    verifying: 'Verifying playlist tracks',
    matching: `Looking for matches in ${service}`,
    creating: `Create a playlist in ${service}`,
    writing: `Adding tracks to ${service}`,
    formatting: 'Generating CSV',
  };
  const counts = total ? ` · ${done} of ${total}` : done ? ` · ${done}` : '';
  return `<div class="operation-progress" role="status"><p>${messages[phase] || fallback}${counts}${total ? ' · ' + Math.floor(done*100/total) + '%' : ''}</p><progress${total ? ` max="${total}" value="${done}"` : ''} aria-label="${messages[phase] || fallback}"></progress>${progress?.track ? `<p class="now-track">${esc(progress.track)}</p>` : ""}</div>`;
}
function pairStatus(pair) {
  if (pair.running) return operationProgress(pair.progress, 'Syncing playlists');
  if (pair.last?.errors.length) return `<span class="status-chip amber">Stopped</span><p class="meta pair-error">${esc(pair.last.errors[0])}</p>`;
  if (pair.last?.skipped) return '<span class="status-chip amber">Tracks skipped</span>';
  if (pair.last) return '<span class="status-chip green">Synchronized</span>';
  if (pair.hours) return '<span class="status-chip purple">On schedule</span>';
  return '<span class="status-chip">Ready</span>';
}
function pairList() {
  if (!state.pairs.length) return '<p class="empty">No connections yet.</p>';
  return `<table class="pair-table"><thead><tr><th>Spotify</th><th>YouTube Music</th><th>Direction</th><th>Status</th><th>Actions</th></tr></thead><tbody>${state.pairs.map(pair => `<tr>
    <td class="pair-name" data-platform="Spotify">${esc(pair.names.spotify)}</td>
    <td class="pair-name" data-platform="YouTube Music">${esc(pair.names.youtube)}</td>
    <td>${directions[pair.mode]}<small class="meta">${schedules[pair.hours]}${pair.nextAt ? ` · ${date(pair.nextAt)}` : ''}</small></td>
    <td>${pairStatus(pair)}${pair.last ? `<small class="meta">${date(pair.last.at)}</small>` : ''}</td>
    <td><div class="row-buttons"><button type="button" class="btn secondary" data-action="run-sync" data-id="${esc(pair.id)}"${state.pairs.some(item => item.running) ? ' disabled' : ''}>Sync now</button><button type="button" class="btn text" data-action="pair-detail" data-id="${esc(pair.id)}">Settings</button></div></td></tr>`).join('')}</tbody></table>`;
}
function steps(draft) {
  const active = !draft ? Number(state.stage === 'target' || state.stage === 'csv') : ['applying', 'partial', 'done'].includes(draft.status) ? 3 : 2;
  return `<ol class="steps" aria-label="Transfer stages">${['Source', 'Destination', 'Check', 'Transfer'].map((label, i) =>
    `<li${i === active ? ' aria-current="step"' : i < active ? ' class="step-complete"' : ''}><span>${i+1}</span>${label}</li>`).join('')}</ol>`;
}
const historyLabels = { preparing: 'Search in progress', ready: 'Under review', applying: 'We transfer', paused: 'Pause', partial: 'Not completed', done: 'Completed' };
function recentTransfers() {
  const recent = state.recent || [];
  if (!recent.length) return '';
  const { status, source, order = 'activity', query = '' } = state.historyFilters;
  const filtered = recent.filter(item => (!status || (status === 'unverified' ? item.unverified > 0 : item.status === status))
    && (!source || item.source === source)
    && item.name.toLowerCase().includes(query.trim().toLowerCase()));
  if (order === 'activity') filtered.sort((a,b) => (b.lastActivity || b.createdAt) - (a.lastActivity || a.createdAt));
  if (order === 'name') filtered.sort((a,b) => a.name.localeCompare(b.name));
  const row = item => `<a class="recent-row" href="/?demo=${Number(state.demo)}&draft=${esc(item.id)}#transfer">
    <strong>${esc(item.name)}${item.unverified ? '<small class="meta">Unverified · '+item.unverified+'</small>' : ''}</strong><span>${sources[item.source] || 'CSV'} → ${names[item.dest]}${item.createdAt ? '<small class="meta">' + date(item.createdAt) + '</small>' : ''}</span>
    <span class="recent-count">${item.status === 'done' ? 'Added ' + item.added : (item.total || 0) + ' on the list'}</span>
    <span class="recent-result"><span class="status-chip ${item.status === 'done' ? 'green' : 'amber'}">${historyLabels[item.status]}</span>
      ${item.status === 'done' ? '<span class="report-link">Open report <span aria-hidden="true">›</span></span>' : ''}</span></a>`;
  return `<section class="recent"><h2>Latest transfers</h2><div class="report-links">
    <label class="field">Playlist<input type="search" name="history-query" value="${esc(query)}" placeholder="Search by name"></label>
    ${select('history-order', 'Order', options({activity:'Last activity', created:'Date created', name:'Name'}, order))}
    ${select('history-status', 'Status', option('', 'All statuses', status) + options({...historyLabels, unverified:'Has unverified tracks'}, status))}
    ${select('history-source', 'Source', option('', 'All sources', source) + options({...sources, csv:'CSV'}, source))}</div>
    ${filtered.length ? filtered.slice(0,3).map(row).join('') : '<p class="meta">No transfers match these filters.</p>'}
    ${filtered.length > 3 ? `<details><summary>More ${filtered.length - 3}</summary>${filtered.slice(3).map(row).join('')}</details>` : ''}</section>`;
}
async function refreshRecent() {
  state.recent = await call('drafts').catch(() => []);
}
function services(field, entries) {
  return `<div class="services">${Object.entries(entries).map(([id,name]) =>
    `<button class="provider ${id}" type="button" data-action="service" data-field="${field}" data-id="${id}">
    <span class="source-mark" aria-hidden="true">${id === 'csv' ? '' : `<img src="/service-${id}.png" width="32" height="32" alt="">`}</span><span class="source-copy"><strong>${name}</strong><small>${id === 'csv' ? 'Choose a file' : id === 'apple' ? 'Use a playlist link' : hasAccount(id) ? esc(state.status.accounts[id].name) : 'Connect'}</small></span><span class="source-chevron" aria-hidden="true"></span></button>`).join('')}</div>`;
}
function transferPage() {
  if (state.drafts.transfer) return `<div id="draft-slot">${draftView('transfer')}</div>`;
  const f = state.transfer;
  const target = state.stage === 'target';
  const id = target ? destination(f) : f.source;
  const apple = id === 'apple';
  const field = target ? 'targetId' : 'sourceId';
  const back = '<button type="button" class="btn text" data-action="back-step">Back</button>';
  const shell = (heading, content) => `<div class="wizard">
    <div class="wizard-intro"><h1>${heading}</h1>${steps()}</div>
    <div class="wizard-workspace">${content}</div>
  </div>`;
  if (state.stage === 'source') return shell('Where are your playlists?', services('source',{...sources,csv:'CSV file'}));
  if (state.stage === 'csv') return shell('Import from CSV', `<section class="panel stack">${importForm()}${back}</section>`);
  const prompt = target ? 'Choose a destination' : sources[id];
  const targets = { ...names, csv:'CSV file' };
  delete targets[f.source];
  const header = target ? `<p class="origin-label"><strong>Source</strong> ${sources[f.source]} · ${esc(f.source === 'apple' ? 'Use a playlist link' : (state.playlists[f.source].find(p=>p.id===f.sourceId)?.name || f.sourceName || f.sourceId))}</p>
    <div class="picker" role="group" aria-label="Destination">${Object.entries(targets).map(([key,name])=>`<button type="button" class="service" data-action="service" data-field="dest" data-id="${key}" aria-pressed="${key===id}">${name}</button>`).join('')}</div>` : '';
  if (target && id==='csv') return shell(prompt,`<form class="panel stack" data-form="export">${header}
    <input type="hidden" name="source" value="${f.source}"><input type="hidden" name="sourceId" value="${esc(f.sourceId)}">
    <p class="meta">Due to regional restrictions, deletions or changes in licenses, some tracks may not be in the CSV.</p><div id="export-progress">${exportProgress()}</div>
    <div class="form-actions split">${back}<button type="submit" class="btn primary"${state.exportJob?.running?' disabled':''}>Download CSV</button></div></form>`);
  if (state.loading && !apple && id !== 'csv') return shell(prompt,operationProgress(null,'Loading playlists'));
  const ytLink = id==='youtube' && state.status.accounts.youtube?.kind==='browser';
  if (!readyProvider(id) && !ytLink) return shell(prompt,`<div class="panel stack">${header}
    ${state.errors[id] ? notice(state.errors[id],'error') : ''}
    ${id==='spotify' ? spotifyBrowserSettings(state.status.accounts[id]) : youtubeMusicSettings(state.status.accounts[id])}
    <a class="muted-link" href="#guides/${id}">How to connect ${names[id]}</a>
    ${!target ? '<a href="#csv" class="muted-link">Upload CSV or Spotify archive</a>' : ''}${back}</div>`);
  const savedOption = !apple && f[field] && !state.playlists[id].some(item => item.id === f[field])
    ? option(f[field], (target ? f.targetName : f.sourceName) || f[field], f[field]) : '';
  const playlist = apple ? appleInput(f) : select(field,target?'Playlist in '+names[id]:'Playlist',
      listOptions(id,f[field],target?'Create a new playlist':'Select a playlist',target) + savedOption,!target);
  const link = ytLink ? `<button type="button" class="btn text" data-action="youtube-link" data-id="${field}">Add via link</button>` : id==='spotify' && state.status.accounts.spotify?.kind==='browser'
    ? `<button type="button" class="btn text" data-action="open-spotify-playlist" data-id="${field}">Add via link</button>` : '';
  return shell(prompt,`<form class="panel stack" data-form="${target?'transfer':'choose-playlist'}">
    ${header}
    ${ytLink && (state.errors.youtube || !state.playlists.youtube.length || state.playlists.youtube.some(p=>p.backup)) ? `<div class="stack"><p class="meta">${state.playlists.youtube.some(p=>p.backup)?'Backup reading via Google. To record, refresh your session.':'The library did not load. Refresh your session or provide a link.'}</p>${youtubeMusicSettings(state.status.accounts.youtube)}</div>` : ''}
    ${playlist}${link}
    ${target ? `<input type="hidden" name="sourceId" value="${esc(f.sourceId)}">
    ${f.targetId ? '' : `<label class="field">Title<input name="name" maxlength="${id==='spotify'?100:150}" placeholder="As in the source" value="${esc(f.name)}"></label>`}` : ''}
    <div class="form-actions split">${back}<button type="submit" class="btn primary">${target?'Review matches':'Next'}</button></div></form>`);
}
function importForm() {
  const form = state.csv;
  return `<form class="stack" data-form="import">
    ${connectionsHint(form.dest)}<label class="file-box"><span id="file-name">${esc(form.file?.name || 'Select CSV')}</span><input type="file" name="file" accept=".csv,text/csv,text/tab-separated-values" aria-label="Select CSV"></label>
    ${select('dest', 'Destination', options(names, form.dest))}${select('targetId', 'Playlist', listOptions(form.dest, form.targetId, 'Create a playlist', true))}
    ${form.targetId ? '' : input('name', 'Playlist name', form.name, form.dest === 'spotify' ? 100 : 150)}
    <button class="btn primary" data-pending="Reading CSV…"${!readyProvider(form.dest) ? ' disabled' : ''}>Review matches</button></form>`;
}
function csvPage() {
  const form = state.csv;
  return `${title('CSV')}
    <div class="split-panels"><section class="panel"><div class="panel-heading"><h2>Export</h2></div><form class="stack" data-form="export">
    ${connectionsHint(form.source)}${select('source', 'Service', options(sources, form.source))}
    ${form.source === 'apple' ? appleInput(form) : select('sourceId', 'Playlist', listOptions(form.source, form.sourceId, 'Select a playlist'), true)}
    <button class="btn primary"${!readyProvider(form.source) || state.exportJob?.running ? ' disabled' : ''}>Download CSV</button></form>
    <p class="meta">Due to regional restrictions, deletions or changes in licenses, some tracks may not be in the CSV.</p><div id="export-progress">${exportProgress()}</div></section>
    <section class="panel" id="csv-import"><div class="panel-heading"><h2>Import</h2></div>${importForm()}</section></div>
    <div id="draft-slot">${draftView('csv')}</div>
    <details class="panel disclosure" id="spotify-archive"${state.archive.fileName ? ' open' : ''}>${archiveView()}</details>`;
}
function exportProgress() {
  const job = state.exportJob;
  if (!job) return '';
  if (job.running) return operationProgress(job.progress, 'Launching export');
  if (job.error) return notice(job.error, 'error');
  if (job.expected) return `<p class="meta" role="status">${esc(job.name)}. The service did not return the remaining tracks. Possible region restrictions, license changes or deletion of entries.</p>
    <a class="muted-link" href="/api/exports/${esc(job.id)}/file?demo=${Number(state.demo)}" download>Download available tracks (${job.count})</a> <button class="btn text" data-action="retry-export">Read again</button>`;
  return `<p class="meta" role="status">CSV ready${job.unavailable ? ` · unavailable positions: ${job.unavailable} (Possible regional restrictions or deletion)` : ''}${job.count ? ` · ${job.count} tracks` : ''}. <a class="muted-link" href="/api/exports/${esc(job.id)}/file?demo=${Number(state.demo)}" download>Download again</a></p>`;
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
  return `<summary>Spotify Archive</summary><div class="stack disclosure-body">
    <label class="field">File Playlist*.json<input type="file" id="archive-file" accept=".json,application/json"></label>
    ${reading ? operationProgress(null, 'Reading the Spotify archive') : ''}
    ${fileName ? `<p class="meta">${esc(fileName)}</p>` : ''}${error ? notice(error, 'error') : ''}<a class="muted-link" href="#guides/archive">How to get the archive</a>
    ${selected ? `${select('archive-index', 'Playlist from the archive', playlists.map((item, i) => option(i, `${item.name} · ${item.tracks.length}`, index)).join(''))}
    ${selected.skipped ? `<p class="meta">Records without data: ${selected.skipped}.</p>` : ''}
    <div class="form-actions split"><button type="button" class="btn secondary" data-action="archive-download"${selected.tracks.length ? '' : ' disabled'}>Download CSV</button><button type="button" class="btn primary" data-action="archive-import"${selected.tracks.length ? '' : ' disabled'}>Load into import</button></div>` : ''}</div>`;
}
function updateArchive() {
  const panel = document.querySelector('#spotify-archive');
  if (panel) panel.innerHTML = archiveView();
}
function syncPage() {
  return `${title('Sync', `<button class="btn primary" data-action="new-pair"${!readyProvider('spotify') || !readyProvider('youtube') ? ' disabled' : ''}>Link playlists</button>`)}
    ${connectionsHint('spotify', 'youtube')}<section class="panel" aria-label="Related playlists"><div id="pair-list">${pairList()}</div></section>`;
}
const outcomeLabels = {matched:'Matched',searchFailed:'Search error',"addedAutomatic":"Added automatically","addedManual":"Added manually","writeError":"Write error","added":"Added","existing":"Already present","pending":"Not processed","missing":"Not found","review":"Needs review","unavailable":"Unavailable","duplicate":"Duplicate","skipped":"Skipped","searchFailed":"Search failed","unverified":"Not confirmed"};
function outcomeReport(items, rows = []) {
  if (!items?.length) return '';
  const count = items.reduce((all,key) => { all[key] = (all[key] || 0) + 1; return all; }, {});
  const summary = Object.entries(count).map(([key,n]) => esc(outcomeLabels[key] || key) + ' · ' + n).join(' / ');
  return '<details class="disclosure"><summary>Track report (' + items.length + ')</summary><div class="disclosure-body"><p>' + summary + '</p><ol style="max-height:18rem;overflow:auto">' +
    items.map((key,i) => '<li>' + esc(rows[i]?.source?.title || '') + ' · ' + esc(outcomeLabels[key] || key) + '</li>').join('') + '</ol></div></details>';
}
function settingsPage() {
  const returnLink = state.connectionDraftPage && state.drafts[state.connectionDraftPage]
    ? `<a class="btn secondary" href="#${state.connectionDraftPage}">Back to transfer</a>` : '';
  return `${title('Accounts', '<button class="btn secondary" data-action="diagnostics">Run diagnostics</button>')}
    ${returnLink}<div class="split-panels">${Object.keys(names).map(provider => {
      const account = state.status.accounts[provider];
      const browser = account?.kind === 'browser';
      const login = account ? esc(account.name) + (state.demo ? '' : ` · ${browser ? 'Chrome' : 'API'}`) : 'Not connected';
      return `<section class="panel stack" id="account-${provider}" tabindex="-1"><div class="account-title"><div><h2>${names[provider]}</h2><span class="meta">${login}</span></div>
        ${state.demo ? '' : `<a class="muted-link" href="#guides/${provider}">Guide<span class="visually-hidden"> · ${names[provider]}</span></a>`}</div>
        ${state.errors[provider] ? notice(state.errors[provider], 'error') : ''}
        ${state.demo ? '' : provider === 'spotify' ? spotifyBrowserSettings(account) : youtubeMusicSettings(account)}
        ${state.demo ? '' : `<div class="account-actions">${state.status.configured[provider] && provider === 'youtube' && !browser
          ? `<button type="button" class="btn text" data-action="connect" data-id="${provider}">Connect via API</button>` : ''}${account ? `<button type="button" class="btn text" data-action="disconnect" data-id="${provider}">Disable</button>` : ''}</div>`}
      </section>`;
    }).join('')}</div>`;
}
function youtubeMusicSettings(account) {
  const browser = account?.kind === 'browser';
  return `<div class="account-actions"><button type="button" class="btn ${browser ? 'secondary' : 'primary'}" data-action="youtube-music-connect">${browser ? 'Refresh session' : 'Connect via Chrome'}</button>
    ${browser && state.status.youtubeApiConnected ? '<button type="button" class="btn text" data-action="youtube-music-use-api">Switch to API</button>' : ''}</div>`;
}
function extensionStatus(status) {
  const version = status.extensionVersion;
  const update = ['retained','failed'].includes(status.extensionState)
    ? 'Update failed. Check the extension folder.'
    : !status.spotifyBrowserOnline ? (status.accounts.spotify?.kind === 'browser' ? 'Account saved · Extension offline' : 'Extension has not connected')
    : version === status.version ? 'Connected · Up to date'
    : 'Connected · Check the extension folder';
  return 'Potok ' + status.version + ' · Chrome ' + (version || '—') + ' · ' + update;
}
function spotifyBrowserSettings(account) {
  const code = state.spotifyBrowserCode;
  const connected = account?.kind === 'browser';
  return `<div class="stack">
    <div class="account-actions"><button type="button" class="btn secondary" data-action="premium">Spotify Premium</button><a class="muted-link" href="#guides/premium">How to connect</a></div>
    ${state.demo ? '' : '<div class="meta" role="status" id="extension-state">' + esc(extensionStatus(state.status)) + '</div><a class="muted-link" href="#guides/chrome">Set up automatic updates</a>'}
    ${connected ? spotifyPlaylistForm() : ''}
    <div class="account-actions"><button type="button" class="btn ${connected ? 'text' : 'primary'}" data-action="spotify-browser-start">${connected ? 'New extension code' : 'Get connection code'}</button>
      ${code ? '<button type="button" class="btn secondary" data-action="spotify-browser-connect" data-pending="Checking Spotify…">Check connection</button>' : ''}</div>
    ${code ? `<label class="field">Code for extension<input type="text" autocomplete="off" readonly value="${esc(code)}"></label>` : ''}</div>`;
}
function spotifyPlaylistForm(field = '') {
  return `<form class="stack" data-form="spotify-browser-playlist" data-select="${field}"><label class="field">Spotify playlist link<input type="url" name="url" placeholder="https://open.spotify.com/playlist/…" required></label><button class="btn primary" data-pending="Checking the playlist…">Add playlist</button></form>`;
}
function guidesPage() {
  const guides = [
    ['install', 'Install and get started', `
      <h3 id="mac">Mac with Apple Silicon</h3>
      <ol><li><a href="https://github.com/KirilsCode/potok-local/releases/download/preview-1.9.15/Potok-Mac-arm64.zip">Download the Mac archive</a> and unpack it.</li>
      <li>Quit the previous version if it is open. Move the Potok app to Applications and open it.</li></ol>
      <h3 id="win">Windows x64</h3>
      <ol><li><a href="https://github.com/KirilsCode/potok-local/releases/download/preview-1.9.15/Potok-Windows-x64.zip">Download the Windows archive</a> and choose Extract All.</li>
      <li>Run <code>Potok.exe</code> from the extracted folder. Keep the other files alongside it.</li></ol>
      <h3>First launch</h3>
      <p>Select Menu → Demo to <a href="#guides/transfer">try a transfer</a> without signing in. For your own playlists, open Menu → Accounts.</p>
      <aside>Apple has not notarized the Mac build. The Windows archive passed integrity checks. Running it on Windows still needs verification.</aside>`],
    ['chrome', 'Chrome extension', `
      <ol><li>In the desktop menu, choose Potok → Show Chrome extension folder. For a standalone install, download and extract the <a href="https://github.com/KirilsCode/potok-local/releases/download/preview-1.9.15/Potok-Chrome.zip">extension archive</a>.</li>
      <li>Open <code>chrome://extensions</code> in Chrome and turn on Developer mode.</li>
      <li>Select Load unpacked. Pick the folder containing <code>manifest.json</code>.</li>
      <li>Make sure the extension is enabled. If there is an older copy, disable it and pair the new one with Potok.</li></ol>
      <p>Potok updates the files in its own extension folder. A standalone ZIP needs a manual update. If Chrome disables the extension, turn Developer mode back on and reload the extension.</p>
      <p>Next, connect <a href="#guides/spotify">Spotify Free</a> or set up <a href="#guides/youtube">YouTube Music import</a>.</p>`],
    ['youtube', 'YouTube Music', `
      <p>Use one-time import to read a single playlist. Connect your channel to add tracks or sync playlists.</p>
      <h3 id="once">Import one playlist from Chrome</h3>
      <ol><li><a href="#guides/chrome">Install the extension</a>. In Potok, open Menu → Accounts → YouTube Music → Connect via Chrome → Import open playlist.</li>
      <li>Open the playlist in Chrome. Enter the code in the extension and choose Send open YouTube Music playlist to Potok.</li>
      <li>Return to Potok and check the track count. You can save a CSV or transfer to Spotify.</li></ol>
      <h3 id="session">Connect or refresh a session</h3>
      <ol><li>Open the <a href="https://music.youtube.com/library">YouTube Music library</a> as your own channel. Open the Network tab in Chrome DevTools.</li>
      <li>Filter for <code>browse</code> and reload the library. On a fresh request with status <code>200</code>, choose Copy → Copy as fetch (Node.js) in the context menu.</li>
      <li>In Potok’s YouTube Music card, select Connect via Chrome or Refresh session. Choose Enter request manually, paste it and select Connect.</li></ol>
      <aside>The request contains sign-in data. Paste it only into your local Potok app. After connecting, replace the clipboard contents with ordinary text.</aside>
      <p>If <code>browse</code> is missing, make sure you are on the library page. For a session error, refresh it under the same channel.</p>
      <details class="disclosure"><summary>Installing the library</summary><div class="disclosure-body"><p>If the Potok asks <code>ytmusicapi</code>, install it from the project folder.</p>
            <pre><code>python3 -m venv .data/ytmusic-venv
      .data/ytmusic-venv/bin/python -m pip install -r requirements-youtube.txt</code></pre></div></details>`],
    ['premium', 'Spotify Premium · Web API', `
      <p>A Spotify Development Mode app needs Premium on the owner’s account. This connection has been tested with simulated API responses.</p>
      <ol><li>Open the <a href="https://developer.spotify.com/dashboard">Spotify Dashboard</a> and create an app with Web API access.</li>
      <li>Copy the redirect URI shown under Menu → Accounts → Spotify Premium. The default is <code>http://127.0.0.1:4317/auth/spotify/callback</code>. Add the exact value to Redirect URIs and save.</li>
      <li>Copy the Client ID from the Spotify Dashboard. Paste it into Potok, choose Log in to Spotify and confirm access in the browser.</li>
      <li>Check your account name and the API label in Accounts. For a quick check, <a href="#guides/csv">export a short playlist to CSV</a>.</li></ol>
      <p>A Spotify Client Secret is unnecessary. For a redirect error, compare the protocol, address, port and path with the top field in Potok.</p>
      <p><a href="https://developer.spotify.com/documentation/web-api/concepts/apps">Spotify’s guide to app settings</a></p>`],
    ['spotify', 'Spotify Free · Chrome', `
      <p>Use Chrome with the <a href="#guides/chrome">Potok extension installed</a>.</p>
      <ol><li>Sign in to the <a href="https://open.spotify.com/">Spotify web player</a> in the same Chrome profile as the extension.</li>
      <li>In Potok, go to Menu → Accounts → Spotify and select Get connection code. Copy the code.</li>
      <li>Open the Chrome extension, paste the code and select Link Spotify. In Potok, select Check connection and wait for your account name to appear.</li>
      <li>Copy a playlist link from Spotify using Share. Select Add via link in Potok or paste it into the Spotify account card.</li></ol>
      <p>Keep Chrome open during the transfer. To add tracks, choose a playlist you own or create one. Keep the pairing code private.</p>
      <p>If the account is saved but the extension is offline, check the Chrome profile and extension status. Select New extension code if needed. There is a <a href="#guides/premium">separate guide for the API</a>.</p>`],
    ['apple', 'Apple Music by link', `
      <ol><li>Open a public playlist in Apple Music and copy its link using Share.</li><li>In Transfer, pick Apple Music, paste the link and choose Next.</li><li>Choose CSV to keep a backup, or Spotify or YouTube Music to transfer the tracks.</li></ol>
      <p>Apple Music is available as a source. Reading a public playlist requires no subscription. Long playlists may require Google Chrome. If Potok cannot confirm it read the full list, try reading it again.</p>`],
    ['transfer', 'Transfer and review matches', `
      <ol><li>Open Transfer and pick Spotify, YouTube Music, Apple Music or CSV.</li><li>Select the source. In the destination step, choose a service and an existing playlist, or name a new playlist. You can also download the source list as CSV.</li><li>Select Review matches. Choose Review one by one or turn on Unresolved first.</li><li>Compare the artist, album, duration and version. Refine the search or paste a track link. If the right recording is unavailable, choose Skip and continue.</li><li>Select Transfer selected. Open the destination playlist and compare it with Potok’s result.</li></ol>
      <h3>Return to your draft</h3><p>Back to setup saves your decisions. Back to transfer opens the same draft. Changing the playlist starts a separate review.</p>
      <h3>Check a partial transfer</h3><p>Open the transfer in History and select Check playlist. Potok reads the destination without writing. Then review any unconfirmed tracks and select Apply decisions. History and reports are available for 14 days.</p>`],
    ['csv', 'CSV import and export', `
      <h3>Save a playlist</h3><p>Open Menu → CSV import and export. Under Export, select a service and playlist, then choose Download CSV. If YouTube Music returns only part of the list, Potok shows how many tracks are available and lets you download them separately.</p>
      <h3>Import a playlist</h3><p>Under Import, choose a CSV up to 4 MB, a service and a destination. Use a Potok export or a UTF-8 CSV with <code>title</code> and <code>artist</code> columns. Select Review matches.</p>
      <h3>Use a Spotify archive</h3><p>Request your data from <a href="https://www.spotify.com/account/privacy/">Spotify</a>. Extract the archive and open <code>Playlist*.json</code> under Spotify archive.</p>
      <p>Source CSV can be imported again. The report in History explains the transfer outcome and is available as CSV, JSON or Markdown.</p>`],
    ['archive', 'Spotify Archive', `
      <ol>
        <li>Request account details at ${external('https://www.spotify.com/account/privacy/', 'Spotify privacy page')}.</li>
        <li>Unpack the archive. In the section <a href="#csv">«CSV»</a> open <strong>Spotify Archive</strong> and download the file <code>Playlist*.json</code>.</li>
        <li>Select a playlist and click <strong>Download CSV</strong> or <strong>Load into import</strong>.</li>
      </ol>`],
    ['sync', 'Playlist sync', `
      <ol><li>Open Menu → Sync and select Link playlists.</li><li>Choose one playlist from Spotify and one from YouTube Music. Set the direction and schedule.</li><li>Select Run for a manual check. Open the link settings to see the result.</li></ol>
      <p>Keep Potok running for scheduled sync. If Spotify uses the extension, keep Chrome open as well. Sync adds missing tracks and keeps existing tracks in order.</p>`],
    ['api', 'Connection via API', `
      <p>Copy <code>.env.example</code> in <code>.env</code>. Once configured, restart Potok and select <strong>Connect via API</strong> in <a href="#settings">«Accounts»</a>.</p>
      <h3>YouTube Data API</h3>
      <p>Turn on ${external('https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'YouTube Data API')} on Google Cloud, create an OAuth client like <strong>Web application</strong> and indicate <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code>. For a project in mode Testing add an account to Test users.</p>
      <p>Redirect URI <code>${esc(location.origin)}/auth/youtube/callback</code></p>
      <h3>Spotify Web API</h3>
      <p>Create an application in ${external('https://developer.spotify.com/dashboard', 'Spotify Developer Dashboard')} and indicate <code>SPOTIFY_CLIENT_ID</code>.</p>
      <p>Redirect URI <code>${esc(location.origin)}/auth/spotify/callback</code></p>`],
    ['errors', 'Frequently asked questions', `
      <dl class="answers"><dt>The extension is offline</dt><dd>Choose Open connections in the warning. Check Chrome, the profile and the extension. Get a new code if needed, then select Back to transfer.</dd>
      <dt>The YouTube Music session stopped working</dt><dd><a href="#guides/youtube">Refresh it</a> under the same channel. The copied request contains sign-in data. Keep it private.</dd>
      <dt>The service returned only part of the list or limited requests</dt><dd>Compare the track count with the source. Save the available CSV and try again later. For Google API, check your project quota.</dd>
      <dt>Potok picked a different version</dt><dd>Compare the artist, album and duration. If the right recording is missing, skip that track.</dd></dl>`],
  ];
  return `${title('Help')}<div class="guide-list">${guides.map(([id, name, content]) => `<details class="panel disclosure" name="guides" id="guide-${id}"${state.guide === id ? ' open' : ''}>
    <summary>${name}</summary><div class="disclosure-body guide-body">${content}</div></details>`).join('')}</div>`;
}
function setTransferSourceName(name) {
  state.transfer.sourceName = name;
  state.transfer.name = [...name].slice(0, other(state.transfer.source) === 'spotify' ? 100 : 150).join('');
}
const renderers = { history: () => recentTransfers() || title('Your transfers will appear here'), transfer: transferPage, csv: csvPage, sync: syncPage, settings: settingsPage, guides: guidesPage };
function render() {
  renderNavigation();
  const saved = state.savedPreview[state.page];
  main.innerHTML = (saved && !state.drafts[state.page] ? `<div class="resume-panel"><button class="btn secondary" data-action="resume-preview">Resume transfer · ${esc(saved.draft.target?.name || saved.draft.name || saved.draft.source)}</button><p class="meta">Changing the playlist or destination starts a new review. This draft stays in History.</p></div>` : '') + renderers[state.page]();
  filterResults();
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
  const position = query.match(/^[#№]\s*(\d+)$/);
  let visible = 0;
  for (const row of main.querySelectorAll('[data-result-row]')) {
    row.hidden = position ? Number(row.dataset.resultRow) !== Number(position[1]) :
      !row.textContent.toLowerCase().includes(query);
    if (!row.hidden) visible++;
  }
  const empty = main.querySelector('[data-empty-results]');
  if (empty) empty.hidden = visible > 0;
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
function saveDecision(page, position) {
  const draft = state.drafts[page];
  const review = reviewState(page);
  if (Number.isInteger(position)) review.position = position;
  queueReview(draft, review, state.choices[page], call, generation => {
    const current = state.drafts[page];
    if (current?.id === draft.id && current.reviewGeneration === generation)
      toast('Could not save your selection in history. Keep this window open.');
  });
  savePreview(page);
}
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
      generation: draft.reviewGeneration ?? 0, sequence: review.sequence, position: review.position,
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
    let saved = id && /^[a-f0-9-]{36}$/.test(id) && local?.id !== id ? JSON.parse(localStorage.getItem(previewKey(page) + ':' + id)) || { id } : local;
    if (!saved) return;
    const draft = await call(`drafts/${saved.id}`);
    if (state.drafts[page] || draft.status === 'done' && !id) return;
    state.drafts[page] = draft;
    saved = restoreReview(saved, draft);
    state.choices[page] = { ...(saved.choices || draft.choices) };
    state.reviews[page] = { position: saved.position, sequence: saved.sequence, onlyReview: saved.onlyReview === true, pendingFirst: saved.pendingFirst === true,
      filter: saved.filter, sorted: saved.sorted, query: saved.query, bulk: new Set(saved.bulk || []),
      reviewed: new Set((saved.reviewed || []).filter(i => draft.outcomes?.[i] === 'unverified')) };
    if (draft.status === 'partial' && draft.outcomes) {
      for (const [i, outcome] of draft.outcomes.entries()) {
        if (outcome === 'unverified') continue;
        if (Object.hasOwn(draft.choices || {}, i)) state.choices[page][i] = draft.choices[i];
        else delete state.choices[page][i];
      }
    }
    discardUnsafeBulk(page);
    if (!id && saved.editing && !['preparing', 'applying'].includes(draft.status)) return editPreview(page);
    await watchDraft(page);
    if (Number.isInteger(saved.position) && state.page === page && state.drafts[page]?.id === draft.id)
      main.querySelector(`[data-action="compare"][data-id="${saved.position}"]`)?.scrollIntoView({block:'nearest'});
  } catch { /* Keep saved choices if the status request failed. */ }
}
function trackCell(track, status = "") {
  const title = track.title || (track.row ? `String ${track.row}` : 'Track without title');
  return `<span class="track-name">${track.url ? external(track.url, title) : esc(title)}</span>${status || track.artist ? `<span class="meta">${[status, esc(track.artist || "")].filter(Boolean).join(" · ")}</span>` : ''}`;
}
const rowLabels = { searchFailed:'Search error', skipped:'Skipped', matched: 'Found', existing: 'Already in the playlist', review: 'Requires choice', missing: 'Not found', unavailable: 'Not available' };
const selectedId = (row, index, choices) => Object.hasOwn(choices, index) ? choices[index] : row.match?.id ?? null;
const uncertain = row => ['review','missing','unavailable','searchFailed'].includes(row.status);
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
  if (changed) saveDecision(page);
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
  return `<span class="status-chip green">Selected · ${selected}</span>${duplicates ? `<span class="status-chip">Replays · ${duplicates}</span>` : ''}<span class="status-chip amber">Unselected · ${pending}</span><span class="status-chip">Skipped · ${skipped}</span>`;
}
function previewActions(page, { review, pending, pickable }, status) {
  if (!review || status === 'done') return '';
  const { onlyReview, bulk, pendingFirst } = reviewState(page);
  return `${pending ? '<button type="button" class="btn primary" data-action="review-next">Review individually · '+pending+'</button>' : ''}
    <button type="button" class="btn secondary" data-action="filter-review" aria-pressed="${onlyReview}">Only controversial</button>
    <button type="button" class="btn secondary" data-action="order-review" aria-pressed="${Boolean(pendingFirst)}">Unresolved first</button>
    ${pickable ? `<button type="button" class="btn secondary" data-action="pick-first">Select matches (${pickable})</button>` : ''}
    ${bulk.size ? '<button type="button" class="btn text" data-action="undo-pick-first">Cancel mass selection</button>' : ''}
    ${pickable > 0 && pending > pickable ? `<span class="meta">Need to check manually: ${pending - pickable}</span>` : ''}`;
}
function choiceMeta(row, selectedTrack, explicit) {
  const label = explicit ? (selectedTrack ? 'Selected' : 'Skipped') : rowLabels[row.status];
  const symbols = { matched:'✓', selected:'★', skipped:'↷', existing:'≡', review:'?', missing:'∅', unavailable:'⊘', searchFailed:'!' };
  const key = explicit ? (selectedTrack ? 'selected' : 'skipped') : row.status;
  const status = `<span aria-hidden="true">${symbols[key]}</span> ${label}`;
  return selectedTrack ? trackCell(selectedTrack, status) : `<span class="meta">${status}</span>`;
}
function recording(track, source) {
  const ms = track.duration;
  const seconds = Math.round(ms/1000);
  const duration = ms ? Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0') : '';
  const delta = source?.duration && ms ? Math.round((ms-source.duration)/1000) : 0;
  return `<div class="recording">${trackCell(track)}<span class="meta">${esc([track.album,duration,delta ? (delta>0?'+':'')+delta+' with' : ''].filter(Boolean).join(' · '))}</span></div>`;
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
  const reasons = { metadata: 'Title and artists match', credits: 'Collaboration credits match', isrc: 'ISRC matches' };
  return options.map((t,n) => {
    const reason = reasons[matchReason(row.source, t)];
    return `<div class="match-row ${selected===t.id?'picked':''}"><div><small>${n >= 9 ? (n+1) + " · " : ""}${reason ? reason + ' · ' : ''}${selected===t.id?'Current selection':'Option'}</small>${recording(t,row.source)}</div>
    <button type="button" class="btn secondary" ${n < 9 ? `aria-keyshortcuts="${n+1}"` : ''} data-action="choose" data-index="${index}" data-id="${esc(t.id)}">${selected===t.id?(state.drafts[state.page].status === 'partial' ? 'Keep selection' : 'Confirm'):'Choose'}${n < 9 ? `<kbd aria-hidden="true">${n+1}</kbd>` : ''}</button></div>`;
  }).join('') || '<p class="meta">No options. Clarify your request or insert a link to the track.</p>';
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
  displayModal(queue ? 'It remains to check · '+remaining : 'Track selection',`<div class="compare stack" data-queue="${Number(queue)}">
    <div class="original"><small>Original</small>${recording(row.source)}</div>
    <form class="search-track" data-form="search-track" data-index="${index}">
      <input type="search" aria-label="Track title or link" placeholder="Title or link" maxlength="500" required value="${esc([row.source.title,row.source.artist].filter(Boolean).join(' '))}">
      <button class="btn secondary" data-pending="Looking for…">Find</button></form>
    <div class="panel-heading"><h3>${names[draft.dest]}</h3></div><div class="candidates" aria-live="polite">${candidateList(row,index,row.options)}</div></div>`,
    `<button type="button" class="btn secondary" aria-keyshortcuts="0" data-action="choose" data-index="${index}" data-id="">Skip${queue?' and continue':''}<kbd aria-hidden="true">0</kbd></button>`);
  modal.scrollTop = 0;
  if (keepSkipFocus) modal.querySelector('[data-action="choose"][data-id=""]')?.focus();
}
function nextReview() {
  const page=state.page;
  const draft = state.drafts[page];
  if (draft.status === 'partial' && draft.outcomes) {
    const [index] = remainingResults(page);
    if (index === undefined && !modal.open) return toast('No tracks left to review in this view.');
    return compare(index ?? -1,true);
  }
  compare(state.drafts[page].rows.findIndex((r,i)=>awaitingChoice(r,i,state.choices[page])),true);
}
function draftView(page) {
  const draft = state.drafts[page];
  if (!draft) return '';
  const { status, error, added, progress, rows = [] } = draft;
  const top = page === 'transfer' ? title(esc(draft.target?.name || draft.name || 'Transferring a playlist'), steps(draft)) : '';
  const gap = draft.sourceExpected - draft.sourceReceived;
  const sourceInfo = gap > 0 ? `<p class="meta">Received ${draft.sourceReceived} / ${draft.sourceExpected} · Difference ${gap}</p>` : '';
  const unavailableInfo = draft.sourceUnavailable ? `<p class="meta">Unavailable at source · ${draft.sourceUnavailable}</p>` : '';
  const searchInfo = draft.searchStats ? `<p class="meta">Cached · ${draft.searchStats.reused} · Batch results · ${draft.searchStats.network} · Single requests · ${draft.searchStats.individual}</p>` : '';
  const searchDetails = status === 'ready' && searchInfo
    ? `<details class="search-details"><summary>Search details</summary>${searchInfo}</details>` : '';
  const left = status === 'paused' ? draft.total - rows.length
    : status === 'preparing' && progress?.phase === 'matching' ? progress.total - progress.done : null;
  const checked = Number.isSafeInteger(left) && left >= 0 ? `<p class="meta">Checked · ${draft.total - left} · Left to check · ${left}</p>` : '';
  const route = `${checked}${sourceInfo}${unavailableInfo}${searchDetails ? '' : searchInfo}<p class="meta">${sources[draft.source] || 'CSV'} → ${names[draft.dest]}${draft.target?.id ? " · ID " + esc(draft.target.id) : ""}</p>`;
  const heading = status === 'partial' ? 'Transfer verification' : status === 'done' ? 'Transfer complete' : status === 'applying' ? 'Transferring tracks' : 'Checking matches';
  const applying = status === 'applying' || status === 'preparing';
  if (draft.canUsePartial) return `${top}<section class="panel stack"><h2>Incomplete playlist</h2>${route}${notice(error, 'error')}<p>The report keeps the difference. The service did not supply the missing titles.</p><div class="form-actions"><button class="btn secondary" data-action="start-over">Start over</button><button class="btn secondary" data-action="resume-draft">Retry reading</button><button class="btn primary" data-action="accept-partial">Continue with available tracks</button></div></section>`;
  const connectionLink = !applying && Object.hasOwn(names, draft.connectionRecovery)
    ? `<div class="notice error recovery-notice"><span>${esc(error)}</span><button type="button" class="btn secondary" data-action="draft-connections" data-id="${draft.connectionRecovery}">Open connections</button></div>` : '';
  const choices = state.choices[page] || {};
  const csvLink = draft.hasCsv ? `<a class="muted-link" href="/api/drafts/${esc(draft.id)}/csv?demo=${Number(state.demo)}" download>Source CSV · ${draft.total}</a>` : '';
  if (draft.creationUnconfirmed) {
    return `${top}<section class="panel stack"><h2>${heading}</h2>${route}${csvLink}${notice(error, 'error')}<button class="btn secondary" data-action="close-draft">Back to transfer setup</button></section>`;
  }
  if (applying) {
    const eta = () => `${progress.etaSeconds == null ? '—' : progress.etaSeconds < 60 ? '~' + progress.etaSeconds + ' s' : '~' + Math.ceil(progress.etaSeconds / 60) + ' min'}`;
    const pace = draft.pollFailed ? '' : progress?.phase === 'writing' && progress.remaining != null
      ? `<p class="meta">Accepted this attempt · ${progress.accepted} · Left to process · ${progress.remaining} · Write ETA · ${eta()}</p>`
      : progress?.phase === 'matching' && status === 'preparing'
      ? `<p class="meta">${progress.perMinute ?? '—'} tracks/min · Remaining ${eta()} · Last search response ${progress.lastSearchAt ? new Date(progress.lastSearchAt).toLocaleTimeString() : '—'}</p>` : '';
    const lastRead = draft.lastReadAt ? `<p class="meta">Last playlist read response · ${date(draft.lastReadAt)}</p>` : '';
    const checkpoint = draft.writeProgress;
    const savedAt = checkpoint ? `<p class="meta">Progress saved · ${date(checkpoint.at)} · Track receipts · ${checkpoint.responded} / ${checkpoint.total}</p>` : '';
    const stopWrite = status === 'applying' ? `<button class="btn primary" data-action="stop-check" ${draft.stopRequested?'disabled':''}>${draft.stopRequested?'Stopping transfer…':'Stop and save'}</button>
      <p class="cancel-note meta" id="cancel-note">Canceling leaves tracks already added in the playlist.</p>` : '';
    const recovery = draft.pollFailed ? `${notice('Could not refresh the transfer status.', 'error')}<button class="btn secondary" data-action="refresh-draft-status">Refresh status</button>` : '';
    return `${top}<section class="panel stack"><h2>${heading}</h2>${route}${csvLink}${draft.pollFailed ? '' : operationProgress(progress, 'Let’s start the operation')}${pace}${lastRead}${savedAt}${recovery}${stopWrite}<button class="btn ${stopWrite ? 'text' : 'secondary'}" ${stopWrite ? 'aria-describedby="cancel-note"' : ''} data-action="start-over">Cancel and start over</button>${status === 'preparing' ? `<button class="btn secondary" data-action="stop-check" ${draft.stopRequested?'disabled':''}>Stop checking</button>` : ''}</section>`;
  }
  if (draft.outcomes && (status === 'done' || status === 'partial' && draft.outcomes.includes('unverified'))) {
    return top + '<button class="btn secondary" data-action="start-over">Start over</button>' + transferResults(draft, reviewState(page), choices, {esc, external, trackCell, selectedId, outcomeLabels, csvLink, route, demo:state.demo, connectionLink});
  }
  const stats = previewStats(rows, choices, status === 'done');
  const summary = `<div class="preview-tools"><div class="preview-counts" data-preview-counts role="status">${previewCounts(stats)}</div>
    <div class="preview-actions" data-preview-actions>${previewActions(page, stats, status)}</div></div>`;
  const targetName = draft.target?.name || draft.name;
  const onlyReview = status !== 'done' && stats.review && reviewState(page).onlyReview;
  const table = rows.length ? `<div class="preview-scroll" tabindex="0" aria-label="Found tracks"><table class="tracks-table"><thead><tr><th>Original track</th><th>Match</th></tr></thead><tbody>${reviewOrder(rows, choices, reviewState(page).pendingFirst).map(([i, row]) => {
    if (onlyReview && !uncertain(row)) return '';
    const selected = selectedId(row, i, choices);
    const selectedTrack = row.options.find(track => track.id === selected);

    const decided = Object.hasOwn(choices, i) || (status === 'done' && uncertain(row));
    return `<tr><td>${trackCell(row.source)}</td><td class="choices"><div class="match-row"><div>
      ${choiceMeta(row, selectedTrack, decided)}
      </div>${status==='done' ? '' : `<button type="button" data-action="compare" data-id="${i}" class="btn secondary">${selectedTrack?'Edit':row.options.length?'Compare':'Find'}</button>`}</div></td></tr>`;
  }).join('')}</tbody></table></div>` : '';
  const done = status === 'done' ? `<p class="notice success">Added tracks: ${added}.${targetName ? ` Playlist «${esc(targetName)}».` : ''}${draft.target?.url ? ` ${external(draft.target.url, `Open in ${names[draft.dest]}`)}.` : ''}</p>` : '';
  return `${top}<section class="panel stack"><div class="panel-heading"><div><h2>${heading}</h2>${route}</div><button class="btn text" data-action="close-draft">${status === 'done' ? 'New transfer' : 'Back to setup'}</button></div>
    <div class="report-links">${reviewExports(csvLink)}${searchDetails}</div>
    ${draft.events?.some(e=>e.reported != null && e.reported !== e.observed) ? '<span class="meta">The service count differs from the list. Tracks were checked by ID.</span>' : ''}${error && draft.hasCsv ? '<p class="meta">The list has been saved. Continue here or download the CSV to import later.</p>' : ''}${connectionLink || (error ? notice(error, status === 'partial' || status === 'paused' ? 'error' : '') : '')}${done}${outcomeReport(draft.outcomes,rows)}${summary}
    ${['paused','ready'].includes(status) && rows.some((r,i)=>r.status==='searchFailed' && !Object.hasOwn(choices,i)) ? '<button class="btn secondary" data-action="retry-errors">Retry failed searches</button>' : ''}
    ${draft.failedPosition ? `<button class="btn secondary" data-action="skip-failed">Skip and continue · №${draft.failedPosition}</button>` : ''}${table}
    ${status === 'done' ? '' : `<div class="form-actions"><button class="btn secondary" data-action="start-over">Start over</button>${draft.canResume ? '<button class="btn secondary" data-action="resume-draft">Continue checking</button>' : ''}${rows.some(row => row.options.length) ? `<button class="btn primary" data-action="apply-draft"${stats.selected ? '' : ' disabled'}>${status === 'partial' ? 'Continue transfer' : 'Transfer selected'}</button>` : ''}</div>`}</section>`;
}
async function watchDraft(page) {
  let current = state.drafts[page];
  let failures = 0;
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
        // Retry only the status GET, never the action that started the job.
        if (++failures <= 6) {
          await new Promise(resolve => setTimeout(resolve, Math.min(15000, 1000 * 2 ** failures)));
          continue;
        }
      }
      return;
    }
    if (state.drafts[page] !== current) return;
    failures = 0;
    current = updated;
    state.drafts[page] = current;
    discardUnsafeBulk(page);
    updateDraft(page);
  }
  if (page === 'transfer' && state.page === page && document.activeElement === document.body) {
    const heading = main.querySelector('#draft-slot h2');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }
  if (['done', 'partial', 'paused'].includes(current.status) && current.target) await refreshPlaylists();
}
function displayModal(title, content, headerAction = '') {
  modal.innerHTML = `<div class="panel-heading${headerAction ? ' compare-heading' : ''}"><h2 id="modal-title">${title}</h2><div class="account-actions">${headerAction}<button class="btn text" type="button" data-action="close-modal">Close</button></div></div>${content}`;
  if (!modal.open) modal.showModal();
}
function pairModal(pair) {
  const last = pair?.last;
  const detail = last ? `<div class="details"><h3>Last run · ${date(last.at)}</h3><p>Added to Spotify: ${last.added.spotify}. On YouTube Music: ${last.added.youtube}. Missed: ${last.skipped}.</p>
    ${Object.entries(last.outcomes || {}).map(([source,items]) => '<p>' + names[source] + '</p>' + outcomeReport(items)).join('')}
    ${last.errors.map(text => notice(text, 'error')).join('')}${last.unresolved.length ? `<details><summary>Missed tracks</summary><ul>${last.unresolved.map(track => `<li>${track.position ? track.position + ". " : ""}${esc(outcomeLabels[track.reason] || "")} · ${track.url ? external(track.url, track.title) : esc(track.title)}${track.artist ? ` — ${esc(track.artist)}` : ''} <span class="meta">${names[track.source]}</span></li>`).join('')}</ul></details>` : ''}</div>` : '';
  const fields = pair ? `<dl class="pair-summary"><dt>Spotify</dt><dd>${esc(pair.names.spotify)}</dd><dt>YouTube Music</dt><dd>${esc(pair.names.youtube)}</dd></dl>`
    : Object.keys(names).map(provider => select(provider, `Playlist in ${names[provider]}`, listOptions(provider, '', 'Select a playlist'), true)).join('');
  displayModal(pair ? 'Bundle settings' : 'Link playlists', `<form class="stack" data-form="pair" data-id="${esc(pair?.id)}">${fields}
    ${select('mode', 'Direction', options(directions, pair?.mode || 'both'))}${select('hours', 'Start frequency', options(schedules, pair?.hours || 0))}${detail}
    <div class="form-actions split">${pair ? `<button type="button" class="btn text" data-action="delete-pair" data-id="${esc(pair.id)}"${pair.running ? ' disabled' : ''}>Remove link</button>` : ''}<button class="btn primary" data-pending="Save the link…"${pair?.running ? ' disabled' : ''}>${pair ? 'Save' : 'Link'}</button></div></form>`);
}
function useFile(file) {
  state.csv.file = file || null;
  if (file && file.size > 4_000_000) { state.csv.file = null; toast('Maximum file size — 4 MB.'); }
  if (state.csv.file && !state.csv.name) state.csv.name = file.name.replace(/\.[^.]+$/, '').slice(0, 100);
  const label = document.querySelector('#file-name');
  if (label) label.textContent = state.csv.file?.name || 'Select CSV';
  const name = document.querySelector('[data-form="import"] [name="name"]');
  if (name) name.value = state.csv.name;
}

main.addEventListener('input', event => {
  const field = event.target;
  if (field.name !== 'history-query' || event.isComposing) return;
  const cursor = field.selectionStart;
  state.historyFilters.query = field.value;
  render();
  const next = main.querySelector('[name="history-query"]');
  next?.focus({preventScroll:true});
  next?.setSelectionRange(cursor,cursor);
});
main.addEventListener('change', event => {
  const field = event.target;
  if (['history-status','history-source','history-order'].includes(field.name)) {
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
    if (file.size > 25_000_000) throw new Error('The playlist file should be smaller 25 MB.');
    archive.playlists = parseSpotifyArchive(await file.text());
    if (!archive.playlists.length) throw new Error('No playlists found in file.');
  } catch (error) { archive.error = error.message; }
  archive.reading = false;
  if (state.archive === archive) updateArchive();
}
function downloadCsv(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: `${name}.csv` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('CSV downloaded.');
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
        toast('Spotify connected via API.');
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
    render();
    return main.querySelector('[data-field="dest"], select[name="targetId"]')?.focus();
  }
  if (kind === 'youtube-music') {
    form.elements.copied.value = '';
    const account = await call('youtube-music/connect', { copied: formValues.copied });
    state.status = await call('status');
    await refreshPlaylists();
    modal.close();
    render();
    toast(`YouTube Music connected via Chrome · ${account.name}`);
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
    toast(`Playlist added «${playlist.name}».`);
    return;
  }
  if (kind === 'pair') {
    const id = form.dataset.id;
    await call(id ? `pairs/${id}/settings` : 'pairs', { ...formValues, hours: Number(formValues.hours) });
    await refreshPairs();
    modal.close();
    toast(id ? 'Settings saved.' : 'Playlists linked.');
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
  if (kind === 'import' && !csvFile) throw new Error('Select CSV file.');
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
    if (state.drafts[page]?.status !== 'done') return;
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
    savePreview(state.page);
    updateDraft(state.page);
    main.querySelector('.preview-scroll')?.scrollTo(0,0);
    return;
  }
  if (action === 'review-result') return nextReview();
  if (['verify-result','retry-result','retry-missing'].includes(action)) {
    const page = state.page;
    const draft = state.drafts[page];
    const allMissing=action==='retry-missing';
    const retry=allMissing ? draft.outcomes.flatMap((status,i)=>status==='unverified' ? [i] : []) : [...reviewState(page).reviewed];
    if (allMissing && !confirm('Recheck the destination and add only missing tracks from the saved selection? '+draft.target.name+' · '+draft.target.id+' · '+retry.length)) return;
    const verify = action === 'verify-result';
    if (!verify && !allMissing && !confirm('Apply only reviewed rows? Existing tracks will be skipped.')) return;
    state.drafts[page] = await call('drafts/'+draft.id+(verify?'/verify':'/apply'),verify?{}:{retry,choices:allMissing ? {} : state.choices[page]});
    await watchDraft(page);
    const current = state.drafts[page];
    if (!current) return;
    reviewState(page).reviewed = new Set((allMissing ? [] : retry).filter(i => current.outcomes?.[i] === 'unverified'));
    if (!verify && current.status !== 'applying') state.choices[page] = { ...current.choices };
    if (verify && current.outcomes) {
      for (const [i, outcome] of current.outcomes.entries()) {
        if (outcome === 'unverified') continue;
        if (Object.hasOwn(current.choices || {}, i)) state.choices[page][i] = current.choices[i];
        else delete state.choices[page][i];
      }
    }
    savePreview(page);
    updateDraft(page);
    return;
  }
  if (action === 'download-report') {
    const draft = state.drafts[state.page];
    const { type, ext, body } = formatReport(draft.outcomes ? draft : { ...draft, choices: state.choices[state.page] || draft.choices }, id, outcomeLabels, 'en');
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
    const labels = {"ok":"OK","offline":"Not connected","failed":"Check failed","busy":"Busy"};
    const check = value => labels[value ? 'ok' : 'failed'];
    displayModal('Diagnostics', `<div class="stack">
      <p>Potok ${esc(data.version)} ${data.demo ? ' · Demo' : ''}</p>
      <p>Spotify · ${labels[data.spotify]}<br>YouTube Music · ${labels[data.youtube]}<br>
      Chrome · ${data.chromeOnline ? esc(data.extension || labels.ok) : labels.offline}<br>
      Apple Music link parser · ${check(data.apple)}<br>CSV · ${check(data.csv)}</p>
      <p class="meta">Apple Music and CSV use local samples. No playlists are modified.</p>
      <button class="btn secondary" id="save-diagnostics">Save report</button></div>`);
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
    saveDecision(page, i);
    updateDraft(page);
    if (queue) nextReview();
    else {
      modal.close();
      // updateDraft replaced the button that opened the dialog.
      main.querySelector(`[data-action="compare"][data-id="${i}"]`)?.focus();
    }
    if (!modal.open && state.drafts[page].status === 'partial') {
      main.querySelector('[data-action="retry-result"]')?.focus();
    }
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
    render();
    return main.querySelector(button.dataset.field === 'source'
      ? '[name="sourceId"]:not([type="hidden"])' : 'select[name="targetId"]')?.focus();
  }
  if (action === 'close-modal') modal.close();
  if (action === 'youtube-link') {
    displayModal('YouTube Music playlist',`<form class="stack" data-form="youtube-link" data-select="${id}">
    <label class="field">Playlist link<input type="url" name="url" required placeholder="https://music.youtube.com/playlist?list=…"></label>
    <button class="btn primary" data-pending="Checking…">Add playlist</button></form>`);
  }
  if (action === 'open-spotify-playlist') {
    const help = id === 'targetId' ? '<p class="meta">Select a playlist from your account.</p>' : '';
    displayModal('Add Spotify playlist', `<div class="stack">${help}${spotifyPlaylistForm(id)}<a class="muted-link" href="#guides/spotify">How to copy a link</a></div>`);
    modal.querySelector('[name="url"]')?.focus();
  }
  if (action === 'premium') {
    displayModal('Spotify Premium',`<form class="stack" data-form="premium">
      <p>Create an application in ${external('https://developer.spotify.com/dashboard','Spotify Dashboard')}. Specify the Redirect URI</p>
      <p>Personal requires Premium on the app owner’s account. Business requires separate approval. ${external('https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers','Access tiers')}</p>
      <input readonly aria-label="Redirect URI" value="${location.origin}/auth/spotify/callback">
      <label class="field">Client ID<input name="clientId" autocomplete="off" maxlength="32" pattern="[A-Za-z0-9]{32}" ${state.status.configured.spotify?'placeholder="From Settings .env"':'required'}></label>
      <div class="form-actions split"><a class="muted-link" href="#guides/premium">Instructions</a><button class="btn primary">Log in to Spotify</button></div></form>`);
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
    toast(`Spotify connected · ${account.name}`);
  }
  if (action === 'youtube-music-connect') {
    displayModal('Connecting YouTube Music', `<div class="stack">
      <button class="btn primary" data-action="youtube-auto">Import open playlist</button>
      <button class="btn secondary" data-action="youtube-manual">Enter request manually</button>
    </div>`);
  }
  if (action === 'youtube-auto') {
    const { code, id: ticket } = await call('youtube-music/pair', {});
    displayModal('Import from Chrome', `<div class="stack">
      <p>Open the playlist on music.youtube.com. In the Potok extension, paste the code and click “Send open YouTube Music playlist to Potok”.</p>
      <label class="field">Code for 5 minutes<input readonly value="${esc(code)}"></label>
      <p role="status">We are waiting for the list of tracks…</p>
      <button class="btn secondary" data-action="youtube-manual">Enter request manually</button></div>`);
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
      displayModal(esc(data.name),`<div class="stack"><p>Tracks received — ${data.tracks.length}.${data.total?'':' Check the quantity with the original. YouTube Music didn’t show list size.'}</p>
        <button class="btn secondary" id="yt-save">Download CSV</button>
        <button class="btn primary" id="yt-transfer">Transfer to Spotify</button></div>`);
      modal.querySelector('#yt-save').onclick=()=>downloadCsv(file,data.name);
      modal.querySelector('#yt-transfer').onclick=()=>{
        if (file.size>4000000) return toast('CSV size exceeds 4 MB.');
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
    displayModal('YouTube Music Session', `<form class="stack" data-form="youtube-music">
      <label class="field">Request from Chrome<input type="password" name="copied" autocomplete="off" spellcheck="false" required></label>
      <div class="form-actions split"><a class="muted-link" href="#guides/youtube">How to copy a request</a><button class="btn primary" data-pending="Checking the session…">Connect</button></div></form>`);
    modal.querySelector('[name="copied"]')?.focus();
  }
  if (action === 'youtube-music-use-api') {
    await call('youtube-music/use-api', {});
    state.status = await call('status');
    await refreshPlaylists();
    render();
    toast('YouTube connection active Data API.');
  }
  if (action === 'connect') location.assign((await call(`connect/${id}`, {})).url);
  if (action === 'disconnect') displayModal(`Disable ${names[id]}?`, `<div class="stack"><p class="description">The stream will remove saved access and links from your playlists. The playlists themselves will be saved.</p><div class="form-actions"><button class="btn secondary" data-action="close-modal">Cancel</button><button class="btn danger" data-action="confirm-disconnect" data-id="${id}">Disable</button></div></div>`);
  if (action === 'confirm-disconnect') {
    await call(`disconnect/${id}`, {});
    location.assign(modeUrl(false, 'settings'));
  }
  if (action === 'new-pair') pairModal();
  if (action === 'pair-detail') pairModal(pairById(id));
  if (action === 'delete-pair') displayModal('Remove link?', `<div class="stack"><p class="description">Scheduled launches will stop. Playlists will be saved.</p><div class="form-actions"><button class="btn secondary" data-action="close-modal">Cancel</button><button class="btn danger" data-action="confirm-delete" data-id="${esc(id)}">Remove link</button></div></div>`);
  if (action === 'confirm-delete') {
    await call(`pairs/${id}/delete`, {});
    await refreshPairs();
    modal.close();
    toast('Link removed.');
  }
  if (action === 'run-sync') {
    await call(`pairs/${id}/run`, {});
    await refreshPairs();
  }
  if (['stop-check','retry-errors','skip-failed'].includes(action)) {
    const page = state.page;
    const draft = state.drafts[page];
    const updated = await call(`drafts/${draft.id}/${action === 'stop-check' ? 'stop' : 'resume'}`,
      {retryErrors:action === 'retry-errors', skipFailed:action === 'skip-failed', choices:state.choices[page]}, action === 'stop-check' ? AbortSignal.timeout(10000) : undefined);
    if (state.drafts[page]?.id !== draft.id) return;
    state.drafts[page] = updated;
    return watchDraft(page);
  }
  if (action === 'start-over') {
    const page = state.page;
    if (['preparing', 'applying'].includes(state.drafts[page]?.status)) {
      await call('drafts/'+state.drafts[page].id+'/stop',{},AbortSignal.timeout(5000));
    }
    delete state.drafts[page];
    delete state.savedPreview[page];
    delete state.choices[page];
    delete state.reviews[page];
    savePreview(page);
    if (page === 'transfer') {
      state.stage = 'source';
      Object.assign(state.transfer, { sourceId: '', targetId: '', name: '' });
      history.replaceState(null, '', modeUrl(state.demo));
    }
    return render();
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
    if (action === 'pick-first' || action === 'undo-pick-first') saveDecision(page);
    else savePreview(page);
    updateDraft(page);
    if (action === 'filter-review' || action === 'order-review') document.querySelector('.preview-scroll')?.scrollTo(0, 0);
    document.querySelector(`[data-action="${focus}"]`)?.focus();
  }
  if (action === 'apply-draft' && previewStats(state.drafts[state.page].rows,state.choices[state.page]).pending) {
    displayModal('Controversial tracks remain',`<div class="stack"><p>Transfer only selected tracks?</p>
      <div class="form-actions"><button class="btn secondary" data-action="review-next">Review individually</button>
      <button class="btn primary" data-action="confirm-apply">Only selected</button></div></div>`);
    return;
  }
  if (action === 'confirm-apply') modal.close();
  if (['confirm-apply','apply-draft','resume-draft','accept-partial'].includes(action)) {
    const page = state.page;
    const draft = state.drafts[page];
    state.drafts[page] = await call(`drafts/${draft.id}/${['resume-draft','accept-partial'].includes(action) ? 'resume' : 'apply'}`, { choices: state.choices[page], acceptPartial: action === 'accept-partial' });
    if (!['resume-draft','accept-partial'].includes(action)) {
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
    const message = params.get('noticeEn') || params.get('notice');
    toast(/[а-яё]/i.test(message) ? (message.endsWith(' подключён.') ? 'Account connected.' : 'Connection failed. Check Accounts and try again.') : message);
    history.replaceState(null, '', modeUrl(false, 'settings'));
  }
  setInterval(async () => {
    const badge = document.getElementById('extension-state');
    if (badge && !document.hidden) {
      try { badge.textContent = extensionStatus(await call('status')); }
      catch { badge.textContent = 'Connection lost'; }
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
