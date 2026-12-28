import { playlistUrl } from '/tracks.js';
import { reportTracks } from '/transfer-report.js';

export function transferResults(draft, review, choices, {esc, external, trackCell, selectedId, outcomeLabels, csvLink, route, demo, connectionLink}) {
  const t = (ru,en) => document.documentElement.lang === 'en' ? en : ru;
  const counts = {};
  const time = new Intl.DateTimeFormat(document.documentElement.lang || 'ru', { dateStyle:'short', timeStyle:'short' });
  const methods = { manual:t('Вручную','Manual'), automatic:t('Автоматически','Automatic'), skipped:t('Пропуск','Skip') };
  const items = reportTracks(draft).map(({ result: status, error, updatedAt, selection }, i) => {
    const row = draft.rows[i];
    counts[status] = (counts[status] || 0) + 1;
    const match = row?.options.find(o => o.id === selectedId(row,i,choices));
    return {i,row,status,match,error,updatedAt,selection};
  });
  const empty=draft.status==='partial' && !draft.added && !counts.existing;
  const pending = (counts.unverified || 0) + (counts.writeError || 0);
  const selected = review.reviewed ??= new Set();
  const filter = counts[review.filter] ? review.filter : (review.filter === 'all' ? 'all' : counts.unverified ? 'unverified' : counts.writeError ? 'writeError' : 'all');
  const label = key => key === 'all' ? t('Все','All') : outcomeLabels[key] || key;
  const button = (action,text,primary=false) => `<button type="button" class="btn ${primary?'primary':'secondary'}" data-action="${action}">${text}</button>`;
  const link = draft.target?.url || (!demo && draft.target?.id && playlistUrl(draft.dest,draft.target.id));
  const keys = ['all',...Object.keys(counts).sort((a,b)=>Number(b==='unverified')-Number(a==='unverified'))];
  const visible = items.filter(item => filter === 'all' || filter === item.status);
  if (review.sorted) visible.sort((a,b)=>keys.indexOf(a.status)-keys.indexOf(b.status));
  return `<section class="panel stack result-panel">
    <div class="panel-heading"><div><h2>${draft.status==='done'?t('Перенос завершён','Transfer complete'):empty?t('Добавление не подтверждено','No additions confirmed'):t('Перенос завершён частично','Transfer partially complete')}</h2>${route}</div>
    ${draft.status==='done' ? button('finish-result',t('Готово','Finish'),true) : ''}</div>
    <div class="report-links report-actions">${link ? external(link,t('Открыть плейлист','Open playlist')) : ''}
    ${['json','csv','md'].map(format => `<button type="button" class="btn secondary" data-action="download-report" data-id="${format}">${t('Отчёт','Report')} ${format.toUpperCase()}</button>`).join('')}${csvLink}</div>
    ${pending && draft.writeProblem && draft.writeProblem!==draft.error ? `<p class="notice error">${esc(draft.writeProblem)}</p>` : ''}
    ${pending ? `<p class="meta" role="status">${t('Не удалось подтвердить','Could not verify')} · ${pending}. ${selected.size
      ? t('Выбор сохранён. Чтобы повторить запись или применить пропуски, нажмите «Применить решения».','Choices saved. Select “Apply decisions” to retry adding tracks or apply skips.')
      : t('Проверьте, появились ли треки в плейлисте. Эта проверка ничего не добавляет.','Check whether the tracks appeared in the playlist. This check adds nothing.')}</p>
      <div class="report-links">${button('verify-result',t('Проверить плейлист','Check playlist'),!selected.size)}
      ${!selected.size && draft.target?.id ? button('retry-missing',t('Добавить отсутствующие','Add missing tracks')) : ''}
      ${(['unverified', 'writeError', 'all'].includes(filter) && selected.size < pending ? button('review-result',t('Разобрать по одному','Review one by one')) : '')}
      ${selected.size ? button('retry-result',t('Применить решения','Apply decisions')+' · '+selected.size,true):''}</div>` : ''}
    ${!connectionLink && draft.error && !['Не все треки подтверждены. Проверьте отчёт.', 'Some tracks could not be verified. Check the report.'].includes(draft.error) ? '<p class="meta">'+esc(draft.error)+'</p>':''}
    ${connectionLink}
    <div class="report-links">${keys.map(key=>`<button type="button" class="btn secondary" data-action="result-filter" data-id="${key}" aria-pressed="${filter===key}">${esc(label(key))} · ${key==='all'?items.length:counts[key]}</button>`).join('')}</div>
    <div class="report-links"><input type="search" class="result-query" aria-label="${t('Поиск по отчёту','Search report')}" placeholder="${t('Трек, исполнитель или #номер','Track, artist or #number')}" value="${esc(review.query || '')}">
    ${button('sort-result',review.sorted?t('По порядку','Original order'):t('По статусу','By status'))}</div>
    <p class="meta" data-empty-results hidden>${t('Нет совпадений в выбранной категории.','No matches in this category.')}</p>
    <div class="preview-scroll" tabindex="0" aria-label="${t('Результаты переноса','Transfer results')}"><table class="tracks-table"><thead><tr>
    <th scope="col">${t('Исходный трек','Source track')}</th><th scope="col">${t('Целевой трек','Destination track')}</th><th scope="col">${t('Результат','Result')}</th><th scope="col"><span class="visually-hidden">${t('Действия','Actions')}</span></th>
    </tr></thead><tbody>${visible.map(({i,row,status,match,error,updatedAt,selection})=>`<tr data-result-row="${i+1}">
    <td><small class="meta">#${i+1}</small>${row ? trackCell(row.source) : ''}</td>
    <td>${match?trackCell(match):'—'}<small class="meta">${selected.has(i) ? t('Решение ещё не применено','Decision not applied yet') : methods[selection] || ''}</small></td>
    <td class="result-detail"><span>${esc(label(status))}</span>
    ${error ? `<small class="result-reason">${esc(error)}</small>` : ''}
    ${updatedAt ? `<time class="meta" datetime="${updatedAt}">${time.format(new Date(updatedAt))}</time>` : ''}</td>
    <td>${row && draft.outcomes[i]==='unverified'?`<button type="button" class="btn secondary" data-action="compare" data-id="${i}">${selected.has(i)?t('✓ Выбрано','✓ Reviewed'):t('Сравнить','Compare')}</button>`:''}</td></tr>`).join('')}</tbody></table></div>
  </section>`;
}

export function reviewExports(csvLink) {
  const en = document.documentElement.lang === 'en';
  return `<details class="review-exports">
    <summary class="btn secondary">${en ? 'Export' : 'Экспорт'} <span aria-hidden="true">⌄</span></summary>
    <div>${csvLink}${['json', 'csv', 'md'].map(format =>
      `<button type="button" data-action="download-report" data-id="${format}">${en ? 'Report' : 'Отчёт'} ${format.toUpperCase()}</button>`).join('')}</div>
  </details>`;
}

function closeExports(menu) {
  menu.open = false;
  menu.querySelector('summary').focus();
}

document.addEventListener('keydown', event => {
  const menu = event.target.closest('.review-exports[open]');
  if (!menu) return;
  if (event.key === 'Escape') return closeExports(menu);
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = [...menu.querySelectorAll('a, button')];
  const index = items.indexOf(event.target);
  const last = items.length - 1;
  if (event.key === 'Home') items[0].focus();
  else if (event.key === 'End') items[last].focus();
  else if (event.key === 'ArrowDown') (items[index + 1] ?? items[0]).focus();
  else (items[index - 1] ?? items[last]).focus();
});

document.addEventListener('click', event => {
  const menu = document.querySelector('.review-exports[open]');
  if (!menu) return;
  if (!menu.contains(event.target)) menu.open = false;
  else if (event.target.closest('a, button')) closeExports(menu);
});
document.addEventListener('focusin', event => {
  const menu = document.querySelector('.review-exports[open]');
  if (menu && !menu.contains(event.target)) menu.open = false;
});
