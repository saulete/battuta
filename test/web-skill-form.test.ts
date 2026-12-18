import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle, stateOf, text } from './web-dom.ts';

/**
 * The form of a skill or a recipe, apart from the editor (spec 6, «Automatizar» phases 2 and 3): it
 * holds nothing itself; it draws what it is given and says every change to its holder, so the editor
 * and a session's tab can each hold their own. Made-up data.
 */
const { appState, t } = await import('../web/src/store.ts');
const { SkillForm, draftsOf, fieldStateOf, blankField, nameOf, viewField } = await import('../web/src/components/SkillForm.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
appState.value = stateOf({ lang: 'es' });
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);
type State = import('../web/src/components/SkillForm.tsx').SkillFormState;
const blank = (over: Partial<State> = {}): State => ({ kind: 'recipe', name: '', title: '', description: '', instructions: '', fields: [], needsFiles: false, modelMayUse: false, ...over });

async function draw(form: State, extra: Record<string, unknown> = {}) {
  const changes: Partial<State>[] = [];
  const kinds: string[] = [];
  const names: string[] = [];
  await act(async () => { render(null, box); });
  await act(async () => {
    render(h(SkillForm, {
      form, onChange: (x: Partial<State>) => changes.push(x), onKind: (k: string) => kinds.push(k), onName: (n: string) => names.push(n),
      name: form.name, nameFixed: false, drafts: draftsOf(form.fields), recipesOn: true, tried: false, serverErrors: {}, ...extra,
    }), box);
  });
  await act(() => settle(5));
  return { changes, kinds, names };
}
const input = async (sel: string, value: string) => {
  const el = box.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel)!;
  await act(async () => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); });
};

test('it draws what it is given and says each change to its holder', async () => {
  const r = await draw(blank({ title: 'Cierre', description: 'Cierra el mes.' }));
  assert.equal(box.querySelector<HTMLInputElement>('#re-title')!.value, 'Cierre');
  await input('#re-desc', 'Cierra el mes y avisa.');
  assert.deepEqual(r.changes.at(-1), { description: 'Cierra el mes y avisa.' });
  await input('#re-name', 'cierre-mes');
  assert.deepEqual(r.names, ['cierre-mes']);
});

test('Skill / Receta goes to the holder; a recipe has fields and a skill does not', async () => {
  const r = await draw(blank());
  assert.ok(box.querySelector('#re-fields'), 'a recipe\'s fields');
  const skill = [...box.querySelectorAll<HTMLButtonElement>('.re-kind [role="radio"]')].find((b) => text(b) === tr()('recipes.editor.kindSkill'))!;
  await act(async () => { skill.click(); });
  assert.deepEqual(r.kinds, ['skill']);
  await draw(blank({ kind: 'skill' }));
  assert.equal(box.querySelector('#re-fields'), null);
  assert.equal(box.querySelector('#re-title'), null, 'a skill has no title of its own');
});

test('Recetas off: «Receta» cannot be chosen; a saved name is fixed and says so', async () => {
  await draw(blank({ kind: 'skill', name: 'informe' }), { recipesOn: false, nameFixed: true });
  const recipe = [...box.querySelectorAll<HTMLButtonElement>('.re-kind [role="radio"]')].find((b) => text(b) === tr()('recipes.editor.kindRecipe'))!;
  assert.equal(recipe.disabled, true);
  assert.equal(box.querySelector<HTMLInputElement>('#re-name')!.readOnly, true);
  assert.equal(text(box.querySelector('#re-name-help')), tr()('recipes.editor.nameFixed'));
});

test('a field\'s title can be put in the instructions with its chip; one not used is said', async () => {
  const fields = [fieldStateOf({ id: 'month', title: 'Mes' }), fieldStateOf({ id: 'bank', title: 'Banco' })];
  const r = await draw(blank({ fields, instructions: 'Usa el Mes.' }));
  assert.match(text(box), new RegExp(tr()('recipes.editor.unused', { list: 'Banco' })));
  const chip = [...box.querySelectorAll<HTMLButtonElement>('.ab-examples button')].find((b) => text(b) === 'Banco')!;
  await act(async () => { chip.click(); });
  assert.match(String(r.changes.at(-1)?.instructions), /Banco/);
});

test('the helpers: ids from titles, kept once saved and never lent; a name from a title; a field as shown', () => {
  const saved = fieldStateOf({ id: 'month', title: 'Mes', options: [{ value: 'oct', label: 'Octubre' }] });
  const fresh = { ...blankField(), title: 'Mes' };
  const drafts = draftsOf([saved, fresh], ['bank']);
  assert.equal(drafts[0]!.id, 'month');
  assert.notEqual(drafts[1]!.id, 'month', 'a new field never takes a saved id');
  assert.equal(draftsOf([{ ...blankField(), title: 'Banco' }], ['banco'])[0]!.id === 'banco', false, 'nor one a removed field had');
  assert.equal(nameOf('Cierre del Mes'), 'cierre-del-mes');
  assert.deepEqual(viewField(drafts[0]!).optionLabels, ['Octubre']);
});
