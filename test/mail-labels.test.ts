import assert from 'node:assert/strict';
import test from 'node:test';
import { mailLabelOf, mailLabels } from '../src/shared/mail-labels.ts';

test('one function turns the saved categories into the labels and reasons the inbox shows', () => {
  assert.deepEqual(mailLabelOf('important'), { label: 'important', reason: null });
  assert.deepEqual(mailLabelOf('normal'), { label: 'normal', reason: null });
  assert.deepEqual(mailLabelOf('review'), { label: 'normal', reason: 'doubtful' }, 'a review waits, with the model\'s doubt');
  assert.deepEqual(mailLabelOf('review', 'normal'), { label: 'normal', reason: 'moved' }, 'a manual label takes it out of review');
  assert.deepEqual(mailLabelOf('normal', 'normal'), { label: 'normal', reason: 'moved' });
  assert.deepEqual(mailLabelOf('list'), { label: 'bulletin', reason: 'list' });
  assert.deepEqual(mailLabelOf('bulletin-manual'), { label: 'bulletin', reason: 'moved' });
  assert.deepEqual(mailLabelOf('notice'), { label: 'normal', reason: 'service' });
  assert.deepEqual(mailLabelOf('service'), { label: 'bulletin', reason: 'service' });
  assert.deepEqual(mailLabelOf('reply'), { label: 'normal', reason: 'reply' });
  assert.deepEqual(mailLabelOf('bounce'), { label: 'normal', reason: 'bounce' });
  assert.deepEqual(mailLabelOf('spam'), { label: 'spam', reason: 'server-spam' });
  assert.deepEqual(mailLabelOf('spam-manual'), { label: 'spam', reason: 'moved' });
  assert.deepEqual(mailLabelOf('auth'), { label: 'spam', reason: 'unverified' });
  assert.deepEqual(mailLabelOf('auth', 'important'), { label: 'important', reason: 'moved-unverified' });
  assert.deepEqual(mailLabelOf('blocked', 'normal'), { label: 'normal', reason: 'moved-blocked' });
  assert.deepEqual(mailLabelOf('blocked'), { label: 'spam', reason: 'blocked' });
  assert.deepEqual(mailLabelOf('self'), { label: 'normal', reason: 'own' });
  assert.deepEqual(mailLabelOf('imported'), { label: 'normal', reason: 'imported' });
});

test('a category an older version wrote is still read as the same label it had', () => {
  assert.deepEqual(mailLabelOf('auto'), { label: 'bulletin', reason: 'automatic' }, 'the old «automático» stays a bulletin, without calling it a list');
});

test('a missing or unknown category falls back to normal, never to important', () => {
  assert.deepEqual(mailLabelOf(undefined), { label: 'normal', reason: null });
  assert.deepEqual(mailLabelOf(null), { label: 'normal', reason: null });
  assert.deepEqual(mailLabelOf(''), { label: 'normal', reason: null });
  assert.deepEqual(mailLabelOf('from-the-future'), { label: 'normal', reason: null });
});

test('the four visible labels are the ones the screen can filter by', () => {
  assert.deepEqual(mailLabels, ['important', 'normal', 'bulletin', 'spam']);
});
