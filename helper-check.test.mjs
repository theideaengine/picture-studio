// Tests of helper-check.mjs against the real templates: which cards have a prompt helper that is on, and that freezing it
// leaves nothing that still writes text inside ComfyUI. Run: node --test helper-check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activeGenerators, freeze, helperSwitches, windows, writerJob } from './helper-check.mjs';

const T = JSON.parse(readFileSync(new URL('./templates.json', import.meta.url), 'utf8'));
const wfOf = (id) => structuredClone(T.find((t) => t.id === id).workflow);

test('cards whose helper is on are found, cards whose helper is off are not', () => {
  assert.deepEqual(helperSwitches(wfOf('image_minimax_h3_image_t2i')), ['23:22']);
  assert.deepEqual(helperSwitches(wfOf('image_moss_image_t2i')), ['18:16']);
  assert.deepEqual(helperSwitches(wfOf('video_ltx2_5_t2v')), []); // the enhance switch is off in the template
  assert.deepEqual(activeGenerators(wfOf('video_ltx2_5_t2v')), []);
  for (const id of ['image_z_image_turbo', 'flux_schnell', 'video_minimax_h3_t2v', 'utility_seedvr2_3b_int8_upscale_image']) assert.deepEqual(helperSwitches(wfOf(id)), [], id);
});

test('turning a switch on in Advanced makes the helper count', () => {
  const ltx = wfOf('video_ltx2_5_t2v');
  ltx['405:383'].inputs.value = true;
  assert.deepEqual(helperSwitches(ltx), ['405:382']);
  const edit = wfOf('image_minimax_h3_image_edit');
  assert.deepEqual(helperSwitches(edit), ['41']);
  edit['61'].inputs.value = false;
  assert.deepEqual(helperSwitches(edit), []);
  edit['61'].inputs.value = 'true'; // a string from the page counts as on
  assert.deepEqual(helperSwitches(edit), ['41']);
});

test('the helper job holds the switch and what it needs, and ends in a preview', () => {
  const wf = wfOf('image_moss_image_t2i');
  const job = writerJob(wf, '18:16');
  assert.ok(job['18:27'] && job['18:17'] && job['studio-helper-text']);
  assert.ok(!job['18:7'], 'the sampler is not part of the helper job');
  assert.deepEqual(job['studio-helper-text'].inputs.source, ['18:16', 0]);
});

test('after freezing, nothing writes text inside ComfyUI', () => {
  for (const id of ['image_minimax_h3_image_t2i', 'image_moss_image_t2i', 'image_minimax_h3_image_edit']) {
    const wf = wfOf(id);
    assert.ok(activeGenerators(wf).length > 0, id);
    for (const sw of helperSwitches(wf)) freeze(wf, sw, 'a blue door');
    assert.deepEqual(activeGenerators(wf), [], id);
  }
});

test('long text is read in overlapping pieces that together hold all of it', () => {
  const text = 'abcdefghij'.repeat(700); // 7000 characters
  const w = windows(text, 3000, 400);
  assert.ok(w.every((x) => x.length <= 3000));
  assert.equal(w[0].slice(0, 10), text.slice(0, 10));
  assert.ok(w.at(-1).endsWith(text.slice(-10)));
  assert.deepEqual(windows('short', 3000), ['short']);
});
