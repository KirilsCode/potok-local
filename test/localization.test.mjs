import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url));
test('English site uses local English images and local links resolve', () => {
  const files = readdirSync(new URL('../docs/en/', import.meta.url));
  for (const file of files.filter(f => f.endsWith('.html'))) {
    const html = read('docs/en/' + file).toString();
    assert.doesNotMatch(html, /[а-яё]/i, file);
    for (const [, path] of html.matchAll(/(?:src|href)="([^"]+\.png)"/g)) {
      assert.ok(files.includes(path), file + ' ' + path);
    }
  }
});

test('English app help and website use identical English assets', () => {
  const app = read('public/app.en.js').toString();
  assert.equal(app.match(/src="\/help-en-/g)?.length, 2);
  for (const file of readdirSync(new URL('../public/', import.meta.url))) {
    if (!/^help-(?!en-).*\.png$/.test(file)) continue;
    const localized = read('public/help-en-' + file.slice(5));
    assert.ok(localized.equals(read('docs/en/' + file.slice(5))), file);
    assert.ok(!localized.equals(read('public/' + file)), file);
  }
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
