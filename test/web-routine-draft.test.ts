import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './web-dom.ts';
import {
  ROUTINE_DRAFT_KEY, routineDraftKey, readRoutineDraft, saveRoutineDraft, forgetRoutineDraft, type RoutineDraftState,
} from '../web/src/routine-draft.ts';

/**
 * The form's drafts in the browser (spec 6, D9): version 2 keeps one per destination and the
 * builder's fields; a version-1 draft is moved to `v2:new` with what it had, never lost. A broken
 * one is dropped, and a 401 (or «Descartar») forgets them all.
 */
const v1 = (over: Record<string, unknown> = {}) => ({
  v: 1, projectPath: '/w/blog', name: 'guardada', kind: 'text', prompt: 'lo de ayer', recipe: '', values: {}, attachments: [],
  indications: '', schedule: '30 7 * * *', notify: 'files', missed: 'skip', model: null, effort: null, permissionMode: null, where: 'main', ...over,
});
const v2 = (over: Partial<RoutineDraftState> = {}): RoutineDraftState => ({
  v: 2, projectPath: '/w/x', name: 'informe', kind: 'text', prompt: 'hazlo', recipe: '', values: {}, attachments: [], indications: '',
  schedule: '0 9 * * *', notify: 'files', missed: 'once', model: null, effort: null, permissionMode: null, where: 'main', assistant: null, ...over,
});

beforeEach(() => { forgetRoutineDraft(); });

test('a half-filled version 1 moves to v2:new with everything it had, and the old key goes', () => {
  localStorage.setItem(ROUTINE_DRAFT_KEY, JSON.stringify(v1()));
  const d = readRoutineDraft();
  assert.ok(d);
  assert.equal(d!.v, 2);
  assert.deepEqual(
    [d!.projectPath, d!.name, d!.prompt, d!.schedule, d!.missed],
    ['/w/blog', 'guardada', 'lo de ayer', '30 7 * * *', 'skip'],
    'the content is not lost',
  );
  assert.equal(localStorage.getItem(ROUTINE_DRAFT_KEY), null, 'the version-1 key is gone');
  assert.ok(localStorage.getItem(routineDraftKey('new')), 'and the draft lives in v2:new');
  assert.deepEqual(readRoutineDraft(), d, 'read again without migrating');
});

test('a broken version 1 is dropped, with no leftover', () => {
  localStorage.setItem(ROUTINE_DRAFT_KEY, '{not json');
  assert.equal(readRoutineDraft(), null);
  assert.equal(localStorage.getItem(ROUTINE_DRAFT_KEY), null);
});

test('one draft per destination; forgetting one leaves the other', () => {
  saveRoutineDraft(v2({ name: 'nueva' }));
  saveRoutineDraft(v2({ name: 'cambiada' }), 'r-r1');
  assert.equal(readRoutineDraft()?.name, 'nueva');
  assert.equal(readRoutineDraft('r-r1')?.name, 'cambiada');
  forgetRoutineDraft('r-r1');
  assert.equal(readRoutineDraft('r-r1'), null);
  assert.equal(readRoutineDraft()?.name, 'nueva');
});

test('the builder fields go and come back', () => {
  const d = v2({
    kind: 'script', command: ['node', 'x.mjs'], draftId: '00000000-0000-4000-8000-000000000090',
    baseline: { name: 'antes' }, changed: ['name'], undo: { proposalId: 'p1', before: { name: 'antes' } }, unseen: 2,
  });
  saveRoutineDraft(d);
  assert.deepEqual(readRoutineDraft(), d);
});

test('a broken version 2 is dropped without a word', () => {
  localStorage.setItem(routineDraftKey('new'), JSON.stringify({ ...v2(), kind: 'otra' }));
  assert.equal(readRoutineDraft(), null);
  assert.equal(localStorage.getItem(routineDraftKey('new')), null);
});

test('forgetting all clears every draft, the old key too (the 401 path)', () => {
  saveRoutineDraft(v2());
  saveRoutineDraft(v2(), 'r-r1');
  localStorage.setItem(ROUTINE_DRAFT_KEY, JSON.stringify(v1()));
  forgetRoutineDraft();
  assert.equal(localStorage.getItem(routineDraftKey('new')), null);
  assert.equal(localStorage.getItem(routineDraftKey('r-r1')), null);
  assert.equal(localStorage.getItem(ROUTINE_DRAFT_KEY), null);
});
