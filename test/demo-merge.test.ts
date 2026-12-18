import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RETRY, mergeShotSteps } from '../scripts/demo-merge.ts';
import { merge3 } from '../web/src/file-merge.ts';

test('the demo\'s «Juntar» example gives one clash and two changes of theirs that go in by themselves', () => {
  const m = merge3(RETRY.base, RETRY.mine, RETRY.theirs);
  assert.equal(m.theirsIn, 2);
  assert.deepEqual(m.clashes.length, 1);
  // Yours stays where you both changed the comment, and your 8 goes in; their two changes are there.
  assert.match(m.text, /Client errors are not retried/);
  assert.match(m.text, /MAX_ATTEMPTS = 8;/);
  assert.match(m.text, /webhooks that fail/);
  assert.match(m.text, /export const jitter/);
  // Each text is a change of the version on disk, never the same one.
  assert.notEqual(RETRY.mine, RETRY.base);
  assert.notEqual(RETRY.theirs, RETRY.base);
});

test('the merge screenshot types the draft, has the session change the file, waits for the notice and presses «Juntar»', () => {
  const steps = mergeShotSteps(RETRY.message);
  assert.equal(steps.length, 4);
  assert.ok(steps.every((s, i) => s === '--eval' ? i % 2 === 0 : i % 2 === 1));
  const [draft, change] = [steps[1]!, steps[3]!];
  // The draft goes in as a paste into the editor (what a person does), never through CodeMirror's insides.
  assert.match(draft, /new ClipboardEvent\('paste'/);
  assert.match(draft, new RegExp(JSON.stringify(RETRY.mine).slice(1, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(draft, /cmTile|cmView/);
  // The session is asked with the page's own session, from the address of the route.
  assert.match(change, /localStorage\.getItem\('battuta\.session'\)/);
  assert.match(change, /\/messages/);
  // After the watch's first look, 3 s after the file opens, with room.
  assert.ok(change.indexOf('await wait(3500)') >= 0 && change.indexOf('await wait(3500)') < change.indexOf('fetch('));
  assert.match(change, /files-conflict/);
  assert.match(change, /files-merge-head/);
});
