import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {installExtension} from '../lib/extension-update.mjs';

function fixture(t) {
  const local = fs.mkdtempSync(join(tmpdir(),'potok-test-'));
  t.after(()=>fs.rmSync(local,{recursive:true,force:true}));
  const version = JSON.parse(fs.readFileSync('package.json')).version;
  const install = move => installExtension('spotify-browser',local,version,move);
  assert.equal(install(),'installed');
  const manifest = join(local,'spotify-browser','manifest.json');
  return {install,local,manifest,version};
}
test('stable extension folder is reused across launches',t=>{
  const {install}=fixture(t);
  assert.equal(install(),'current');
});
test('failed replacement restores previous files',t=>{
  const {install,manifest}=fixture(t);
  fs.writeFileSync(manifest,'{"version":"1.0.0"}');
  const result=install((from,to)=>{
    if(from.endsWith('.staging')) throw Error('locked');
    fs.renameSync(from,to);
  });
  assert.equal(result,'retained');
  assert.equal(JSON.parse(fs.readFileSync(manifest)).version,'1.0.0');
  assert.equal(install(),'installed');
});
test('invalid update leaves the live folder untouched',t=>{
  const {local,manifest,version}=fixture(t);
  assert.equal(installExtension('spotify-browser',local,'99.0.0'),'retained');
  assert.equal(JSON.parse(fs.readFileSync(manifest)).version,version);
});
