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
