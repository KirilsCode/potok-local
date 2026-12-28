import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('macOS keeps native controls and reserves space only for a flush client area', () => {
  const source = readFileSync(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
  const options = source.match(/win = new BrowserWindow\(([\s\S]*?)\);/)[1];
  const config = mac => runInNewContext('(' + options + ')', {mac, join:()=>'', process:{}});
  assert.equal(config(true).frame, true);
  assert.equal(config(true).titleBarStyle, 'default');
  assert.equal(config(true).titleBarOverlay, false);
  assert.equal(config(false).titleBarStyle, undefined);
  const guard = source.slice(source.lastIndexOf('  if (mac) {'), source.indexOf('  await win.loadURL'));
  for (const [mac, inset, full, expected] of [[true,28,false,0],[true,0,false,1],[true,0,true,0],[false,0,false,0]]) {
    const styles = [];
    const win = { getBounds:()=>({y:120}), getContentBounds:()=>({y:120+inset}), isFullScreen:()=>full,
      webContents:{ on:(name,fn)=>fn(), insertCSS:async css=>styles.push(css) } };
    runInNewContext(guard, {win,mac});
    assert.equal(styles.length, expected);
    if (expected) assert.match(styles[0], /\.topbar.*padding-block-start: 38px/);
  }
});
