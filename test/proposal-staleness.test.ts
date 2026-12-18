import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isObsolete, pieceStaleness, routineStaleness } from '../src/shared/proposal-staleness.ts';
import type { RoutineDraft } from '../src/shared/chat.ts';
import type { RoutineView, SkillDraft } from '../src/shared/api.ts';

/**
 * A proposal nobody has to answer: a routine it would create is already there, or a change is
 * applied whole or in part. The card and Te toca say so, and only «Descartar» or «lo que falta»
 * waits; nothing is discarded by itself.
 */
const routine = (x: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'Informe', projectPath: '/w/tienda', kind: 'ai', prompt: 'Resume el día', schedule: '0 9 * * *',
  missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...x,
});
const draft = (x: Partial<RoutineDraft> = {}): RoutineDraft => ({ name: 'Informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'Resume el día', ...x });

test('a new routine says «Ya existe» when one with its name and project, or its command and schedule, is there', () => {
  const rs = [routine()];
  assert.equal(routineStaleness(draft(), rs, '/w/tienda')?.state, 'exists');
  assert.equal(routineStaleness(draft({ name: 'Otro' }), rs, '/w/tienda')?.state, 'exists', 'another name, the same work and schedule in the same project: it is the same routine');
  // Which one it is, and why, so Te toca can say so and open it.
  assert.deepEqual(routineStaleness(draft(), rs, '/w/tienda')?.existing, { id: 'r1', by: 'name' });
  assert.deepEqual(routineStaleness(draft({ name: 'Otro' }), rs, '/w/tienda')?.existing, { id: 'r1', by: 'work' });
  assert.equal(routineStaleness(draft({ name: 'Otro', prompt: 'Otra cosa' }), rs, '/w/tienda'), null);
  assert.equal(routineStaleness(draft({ name: 'Otro' }), rs, '/w/otro'), null, 'the same work in another project is another routine');
  // A script: the same command and schedule, in the same project, is the same routine, whatever its name.
  const scripts = [routine({ kind: 'script', command: ['cp', 'a', 'b'], prompt: undefined })];
  assert.equal(routineStaleness(draft({ name: 'Copia', kind: 'script', command: ['cp', 'a', 'b'], prompt: undefined }), scripts, '/w/tienda')?.state, 'exists');
  assert.equal(routineStaleness(draft({ name: 'Copia', kind: 'script', command: ['cp', 'a', 'b'], prompt: undefined }), scripts, '/w/otro'), null, 'another project, another routine');
  assert.equal(routineStaleness(draft({ name: 'Copia', kind: 'script', command: ['cp', 'a', 'c'], prompt: undefined }), scripts, '/w/tienda'), null);
});

test('a change is «Ya aplicada» when nothing differs, and says what is missing when only part is applied', () => {
  const r = routine();
  const rs = [r];
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1' }), rs, '/w/tienda'), { state: 'applied', missing: [] });
  // The same name and prompt, another hour: only the hour is left.
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1', schedule: '0 10 * * *' }), rs, '/w/tienda'), { state: 'partial', missing: ['schedule'] });
  // What a change may carry besides: only the fields it says are compared.
  assert.deepEqual(
    routineStaleness(draft({ replaces: 'r1', name: 'Informe nuevo', notify: 'always', missed: 'skip', model: 'claude/haiku', where: 'worktree' }), rs, '/w/tienda'),
    { state: 'partial', missing: ['name', 'notify', 'missed', 'model', 'where'] },
  );
  // A change whose routine was removed says nothing: its card already says it is gone.
  assert.equal(routineStaleness(draft({ replaces: 'gone' }), rs, '/w/tienda'), null);
});

test('a change of a recipe compares its values, attachments and indications', () => {
  const ref = { layer: 'user-local', name: 'kit-informe', values: { dia: 'lunes' }, attachments: [{ path: 'datos.csv', folder: false }], indications: 'Breve' };
  const rs = [routine({ recipe: ref, prompt: undefined })];
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1', recipe: ref, prompt: undefined }), rs, '/w/tienda'), { state: 'applied', missing: [] });
  assert.deepEqual(
    routineStaleness(draft({ replaces: 'r1', recipe: { ...ref, values: { dia: 'martes' } }, prompt: undefined }), rs, '/w/tienda'),
    { state: 'partial', missing: ['recipe'] },
  );
  // Removing the recipe from a routine that has one is a change too.
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1' }), rs, '/w/tienda'), { state: 'partial', missing: ['prompt', 'recipe'] });
});

const change = (x: Partial<SkillDraft> = {}): SkillDraft => ({
  name: 'resumen', description: 'Resume', instructions: '# R\n\nHazlo.', replaces: true,
  before: { description: 'Resume', instructions: '# R\n\nHazlo.' }, ...x,
});

test('a skill or recipe already saved says «Ya aplicada»; a part still missing is named', () => {
  assert.deepEqual(pieceStaleness(change()), { state: 'applied', missing: [] });
  assert.deepEqual(pieceStaleness(change({ instructions: '# R\n\nHazlo mejor.' })), { state: 'partial', missing: ['instructions'] });
  assert.deepEqual(pieceStaleness(change({ description: 'Otra' })), { state: 'partial', missing: ['description'] });
  // A new one, or one whose snapshot is not there, says nothing.
  assert.equal(pieceStaleness(change({ replaces: false, before: undefined })), null);
  assert.equal(pieceStaleness(change({ before: undefined })), null);
});

test('a recipe change compares its title, form and files; the model switch is not part of it', () => {
  const fields = [{ id: 'tema', title: 'Tema', required: true }];
  const before = { description: 'Resume', instructions: '# R', recipe: { title: 'Resumir', fields, needsFiles: false } };
  const draft: SkillDraft = { name: 'kit-resumir', description: 'Resume', instructions: '# R', replaces: true, before, recipe: { title: 'Resumir', fields, needsFiles: false, modelMayUse: true } };
  assert.deepEqual(pieceStaleness(draft), { state: 'applied', missing: [] });
  assert.deepEqual(pieceStaleness({ ...draft, recipe: { ...draft.recipe!, title: 'Resumir mejor' } }), { state: 'partial', missing: ['title'] });
  assert.deepEqual(pieceStaleness({ ...draft, recipe: { ...draft.recipe!, fields: [] } }), { state: 'partial', missing: ['fields'] });
  assert.deepEqual(pieceStaleness({ ...draft, recipe: { ...draft.recipe!, needsFiles: true } }), { state: 'partial', missing: ['needsFiles'] });
  // The piece is a skill now: the form it would have is not there.
  assert.deepEqual(pieceStaleness({ ...draft, before: { description: 'Resume', instructions: '# R' } }), { state: 'partial', missing: ['title', 'fields', 'needsFiles'] });
});

test('only «Ya existe» and «Ya aplicada» are obsolete: a part still waits for a yes', () => {
  assert.equal(isObsolete({ state: 'exists', missing: [] }), true);
  assert.equal(isObsolete({ state: 'applied', missing: [] }), true);
  assert.equal(isObsolete({ state: 'partial', missing: ['schedule'] }), false);
  assert.equal(isObsolete(null), false);
});

test('a routine saved without an assistant is Claude Code\'s: a change to Claude Code is applied, one to OpenCode is missing', () => {
  const old = [routine()];
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1', assistant: 'claude-code' }), old, '/w/tienda'), { state: 'applied', missing: [] });
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1', assistant: 'opencode' }), old, '/w/tienda'), { state: 'partial', missing: ['assistant'] });
  const oc = [routine({ assistant: 'opencode' })];
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1', assistant: 'opencode' }), oc, '/w/tienda'), { state: 'applied', missing: [] });
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1', assistant: 'claude-code' }), oc, '/w/tienda'), { state: 'partial', missing: ['assistant'] });
  assert.deepEqual(routineStaleness(draft({ replaces: 'r1' }), oc, '/w/tienda'), { state: 'applied', missing: [] }, 'a change that does not say its assistant');
});
