import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatReport, reportTracks } from '../lib/transfer-report.mjs';

const row = (id, title) => {
  const target = { id, title };
  return { source: { id: 'source-' + id, title, artist: 'Example artist' }, match: target, options: [target], status: 'matched' };
};
const draft = {
  id: 'draft', source: 'csv', dest: 'youtube', status: 'partial', total: 7, added: 2,
  name: 'Example <playlist>', choices: { 1: 'manual', 4: null },
  rows: [row('auto', 'Automatic'), row('manual', '=1+2'), row('failed', 'A | B'),
    row('retried', 'After retry'), row('skipped', 'Skip me'), { ...row('unknown', 'Unknown'), status: 'missing' }],
  outcomes: ['added', 'added', 'unverified', 'unverified', 'skipped', 'missing', 'pending'],
  events: [
    { requestedIds: ['failed', 'retried'] },
    { id: 'failed', error: 'Write failed' },
    { id: 'retried', error: 'Old write failure' },
    { requestedIds: ['retried'] },
  ],
};

test('reports classify confirmed choices, distinguish write errors and keep source positions', () => {
  const tracks = reportTracks(draft);
  assert.deepEqual(tracks.map(track => track.result),
    ['addedAutomatic', 'addedManual', 'writeError', 'unverified', 'skipped', 'missing', 'pending']);
  assert.equal(tracks[2].error, 'Write failed');
  assert.equal(tracks[3].error, undefined);
  assert.deepEqual(tracks[6], { position: 7, result: 'pending' });
  assert.equal(reportTracks({ ...draft, choices: undefined })[0].result, 'addedAutomatic');
});

test('JSON, CSV and Markdown carry the same report categories and safely encode title text', () => {
  const labels = { addedManual: 'Added manually' };
  const json = formatReport(draft, 'json', labels, 'en');
  assert.deepEqual(JSON.parse(json.body).tracks, JSON.parse(JSON.stringify(reportTracks(draft))));
  const csv = formatReport(draft, 'csv', labels, 'en');
  assert.match(csv.body, /"'=1\+2"/);
  assert.match(csv.body, /"writeError","Write failed"/);
  const markdown = formatReport(draft, 'md', labels, 'en');
  assert.match(markdown.body, /Example &lt;playlist&gt;/);
  assert.ok(markdown.body.includes('A \\| B'));
  assert.match(markdown.body, /Added manually/);
});
