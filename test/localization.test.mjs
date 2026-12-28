import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url));
test('English site uses English text', () => {
  const files = readdirSync(new URL('../docs/en/', import.meta.url));
  for (const file of files.filter(f => f.endsWith('.html'))) {
    const html = read('docs/en/' + file).toString();
    const prose = html.replace(/<a\b[^>]*\bhreflang="ru"[^>]*>Русский<\/a>/g, '');
    assert.doesNotMatch(prose, /[а-яё]/i, file);
  }
});

test('every page offers both languages in the top navigation', () => {
  for (const directory of ['docs/', 'docs/en/']) {
    for (const file of readdirSync(new URL('../' + directory, import.meta.url)).filter(name => name.endsWith('.html'))) {
      const html = read(directory + file).toString();
      const topbar = html.match(/<header class="site-header">([\s\S]*?)<\/header>/)?.[1];
      assert.ok(topbar?.includes('data-language-menu'), directory + file);
      assert.match(topbar, /hreflang="ru"[^>]*>Русский<\/a>/, directory + file);
      assert.match(topbar, /hreflang="en"[^>]*>English<\/a>/, directory + file);
      assert.equal(topbar.match(/aria-current="true"/g)?.length, 1, directory + file);
    }
  }
});

test('only the two website home pages embed an application screenshot', () => {
  for (const directory of ['docs/', 'docs/en/']) {
    for (const file of readdirSync(new URL('../' + directory, import.meta.url)).filter(name => name.endsWith('.html'))) {
      const html = read(directory + file).toString();
      const embedded = [...html.matchAll(/<img\b[^>]+\bsrc="([^"]+)"/g)].map(([, src]) => src);
      assert.deepEqual(embedded, file === 'index.html' ? ['transfer.png'] : [], directory + file);
    }
  }
  for (const file of ['public/app.js', 'public/app.en.js']) assert.doesNotMatch(read(file).toString(), /\/help-.*\.png|data-shot/);
  for (const file of ['README.md', 'README.en.md']) assert.doesNotMatch(read(file).toString(), /!\[|<img\b/i);
});

test('both guide languages have working local links, assets and fragment targets', () => {
  const docs = new URL('../docs/', import.meta.url);
  for (const directory of [docs, new URL('en/', docs)]) {
    for (const name of readdirSync(directory).filter(file => file.endsWith('.html'))) {
      const current = new URL(name, directory);
      const html = readFileSync(current, 'utf8');
      for (const [, ref] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
        let target = new URL(ref, current);
        if (target.protocol !== 'file:') continue;
        const fragment = decodeURIComponent(target.hash.slice(1));
        target.hash = '';
        assert.ok(existsSync(target), `${current.pathname}: ${ref}`);
        if (statSync(target).isDirectory()) target = new URL('index.html', target);
        if (fragment && target.pathname.endsWith('.html')) {
          const ids = [...readFileSync(target, 'utf8').matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id);
          assert.ok(ids.includes(fragment), `${current.pathname}: ${ref}`);
        }
      }
    }
  }
});

test('review rows distinguish automatic and manual choices without color in both languages', async () => {
  const { runInNewContext } = await import('node:vm');
  for (const [file, labels] of [
    ['public/app.js', ['Найден', 'Выбран', 'Пропущен', 'Уже в плейлисте', 'Требует выбора', 'Не найден', 'Недоступен', 'Ошибка поиска']],
    ['public/app.en.js', ['Found', 'Selected', 'Skipped', 'Already in the playlist', 'Requires choice', 'Not found', 'Not available', 'Search error']]
  ]) {
    const source = read(file).toString();
    const render = runInNewContext(source.slice(source.indexOf('function trackCell'), source.indexOf('const selectedId')) +
      source.slice(source.indexOf('function choiceMeta'), source.indexOf('function recording')) + 'choiceMeta', { esc: String });
    const track = { title: 'Title', artist: 'Artist' };
    const states = ['matched', 'matched', 'matched', 'existing', 'review', 'missing', 'unavailable', 'searchFailed'];
    const symbols = states.map((status, i) => {
      const html = render({ status }, i < 2 ? track : null, i === 1 || i === 2);
      if (i < 2) assert.match(html, /Title.*Artist/);
      assert.ok(html.includes(labels[i]), html);
      return html.match(/aria-hidden="true">([^<]+)</)?.[1];
    });
    assert.ok(symbols.every(Boolean));
    assert.equal(new Set(symbols).size, states.length);
  }
});

test('finished and partial reports offer a restart without promising cancellation', () => {
  for (const [file, label] of [['public/app.js', 'Начать с начала'], ['public/app.en.js', 'Start over']]) {
    const source = read(file).toString();
    const report = source.slice(source.indexOf("if (draft.outcomes && (status === 'done'"), source.indexOf(' + transferResults(draft,'));
    assert.ok(report.includes(`data-action="start-over">${label}</button>`), file);
  }
});
