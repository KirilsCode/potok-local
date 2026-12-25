import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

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
