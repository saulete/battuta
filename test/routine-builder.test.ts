import { test } from 'node:test';
import './web-dom.ts';
import assert from 'node:assert/strict';
const { applyProposal, undoChange, formOf, fieldLabel, labelsOf } = await import('../web/src/builder/routine-builder.ts');
import type { RoutineDraftState } from '../web/src/routine-draft.ts';
import type { RoutineDraft } from '../src/shared/chat.ts';
import type { RecipeView } from '../src/shared/api.ts';
import { makeT } from '../src/shared/i18n/t.ts';

/**
 * What a proposal does to the form (spec 6, D9): only what it says is written, the changed fields are
 * marked, and «Deshacer» puts back only those the person has not touched since. The labels are the
 * form's own words, never the internal names.
 */
const es = makeT('es');
const draft = (over: Partial<RoutineDraftState> = {}): RoutineDraftState => ({
  v: 2, projectPath: '/w/x', name: 'informe', kind: 'text', prompt: 'lo de antes', recipe: '', values: {}, attachments: [], indications: '',
  schedule: '0 9 * * *', notify: 'files', missed: 'once', model: null, effort: null, permissionMode: null, where: 'main', assistant: null, ...over,
});
const recipe = (over: Partial<RecipeView> = {}): RecipeView => ({
  layer: 'mia', layerKind: 'library', name: 'cierre', title: 'Cierre', description: '', invocation: '/battuta:cierre',
  writable: true, enabled: true, hint: false, modelMayUse: false, needsFiles: false, problems: [], canLaunch: true, fields: [], ...over,
});
const proposal = (d: Partial<RoutineDraft>): { id: string; draft: RoutineDraft } => ({ id: 'p1', draft: { name: 'informe', kind: 'ai', schedule: '0 9 * * *', ...d } as RoutineDraft });

test('only what the proposal says is written; the rest stays as the person had it', () => {
  const d = draft({ notify: 'always' });
  const next = applyProposal(d, proposal({ name: 'otro nombre', prompt: 'haz esto' }));
  assert.equal(next.name, 'otro nombre');
  assert.equal(next.prompt, 'haz esto');
  assert.equal(next.notify, 'always', 'not said: kept');
  assert.deepEqual(next.changed?.sort(), ['name', 'prompt']);
  assert.equal(next.appliedFrom, 'p1');
  assert.deepEqual(next.undo?.before, { name: 'informe', prompt: 'lo de antes' });
  assert.deepEqual(next.undo?.after, { name: 'otro nombre', prompt: 'haz esto' });
});

test('a recipe says which one and its data; a script says its order and clears the text', () => {
  const offered = [recipe()];
  const r = applyProposal(draft(), proposal({ recipe: { name: 'cierre', values: { mes: 'mayo' } } as RoutineDraft['recipe'] }), offered);
  assert.equal(r.kind, 'recipe');
  assert.equal(r.recipe, 'mia\u0000cierre');
  assert.deepEqual(r.values, { mes: 'mayo' });
  assert.ok(r.changed?.includes('kind') && r.changed?.includes('recipe'));
  const s = applyProposal(draft(), proposal({ kind: 'script', command: ['node', 'x.mjs'] }));
  assert.equal(s.kind, 'script');
  assert.deepEqual(s.command, ['node', 'x.mjs']);
  assert.equal(s.prompt, '');
});

test('a change that moves its routine writes the project, marked; «Deshacer» takes it back', () => {
  const moved = applyProposal(draft(), proposal({ prompt: 'lo de antes', replaces: 'r1', projectPath: '/w/otro' }));
  assert.equal(moved.projectPath, '/w/otro');
  assert.ok(moved.changed?.includes('projectPath'));
  assert.equal(formOf(moved).projectPath, '/w/otro', 'what «Guardar» sends');
  assert.equal(undoChange(moved).draft.projectPath, '/w/x');
  assert.equal(applyProposal(draft(), proposal({ prompt: 'x' })).projectPath, '/w/x', 'not said: kept');
});

test('undo puts back the fields the assistant changed and the person did not touch', () => {
  const applied = applyProposal(draft(), proposal({ name: 'otro', prompt: 'nuevo', notify: 'always' }));
  // The person edits the prompt after it was applied: that one stays.
  const touched = { ...applied, prompt: 'lo escribo yo' };
  const { draft: back, undone } = undoChange(touched);
  assert.equal(back.name, 'informe');
  assert.equal(back.notify, 'files');
  assert.equal(back.prompt, 'lo escribo yo', 'touched after: not undone');
  assert.deepEqual(undone.sort(), ['name', 'notify']);
  assert.equal(back.undo, undefined);
  assert.deepEqual(back.changed, ['prompt'], 'its mark stays while its value is the person\'s');
});

test('undo with nothing to undo leaves the draft as it is', () => {
  const d = draft();
  assert.deepEqual(undoChange(d), { draft: d, undone: [] });
});

test('E1: a proposal sets the routine it replaces, and one without it does not inherit the last one', () => {
  const changed = applyProposal(draft(), { id: 'p1', draft: proposal({ replaces: 'r-x' }).draft });
  assert.equal(changed.replaces, 'r-x');
  const next = applyProposal(changed, { id: 'p2', draft: proposal({ name: 'otra' }).draft });
  assert.equal(next.replaces, undefined, 'a new routine, never X again');
});

test('E1: undo puts back the routine it replaced and what was applied, and that proposal is not applied again', () => {
  const before = draft({ appliedFrom: 'p0' });
  const changed = applyProposal(before, { id: 'p1', draft: proposal({ name: 'vieja', replaces: 'r-x' }).draft });
  const { draft: back } = undoChange(changed);
  assert.equal(back.replaces, undefined, 'saving now makes a new routine');
  assert.equal(back.appliedFrom, 'p0');
  assert.deepEqual(back.declined, ['p1'], 'the undone proposal counts as said no to');
});

test('the labels are the form\'s words, and the list is what the card says', () => {
  assert.equal(fieldLabel('name', es), es('routines.editForm.name'));
  assert.equal(fieldLabel('prompt', es), es('routines.new.promptLabel'));
  assert.equal(fieldLabel('schedule', es), es('routines.when'));
  assert.equal(labelsOf(['name', 'name', 'schedule'], es), `${es('routines.editForm.name')}, ${es('routines.when')}`);
  for (const f of ['name', 'prompt', 'schedule', 'model', 'permissionMode', 'where', 'assistant'] as const) {
    assert.equal(fieldLabel(f, es).includes('_'), false, `${f}: no internal name`);
  }
});

test('formOf sends the form the route takes, with the recipe\'s data when there is one', () => {
  const text = formOf(draft({ name: 'x', prompt: 'p' }));
  assert.deepEqual(text, {
    projectPath: '/w/x', name: 'x', kind: 'text', prompt: 'p', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main',
  });
  const rec = formOf(draft({ kind: 'recipe', recipe: 'mia\u0000cierre', values: { mes: 'mayo' }, indications: 'con esto' }));
  assert.deepEqual(rec.recipe, { layer: 'mia', name: 'cierre', values: { mes: 'mayo' }, attachments: [], indications: 'con esto' });
  const script = formOf(draft({ kind: 'script', command: ['node', 'x.mjs'] }));
  assert.deepEqual(script.command, ['node', 'x.mjs']);
});
