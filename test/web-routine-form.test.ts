import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';
import type { RoutineFormChange, RoutineFormDraft } from '../web/src/builder/form-model.ts';

/**
 * The routine's form on its own (spec 6): the three steps out of «Nueva rutina», so the builder can
 * use the same fields with the form locked while the assistant answers, the fields it changed
 * marked, and a script's order shown but never editable.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/routines/preview': { valid: true, next: [] } });
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { RoutineForm } = await import('../web/src/components/RoutineForm.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const p1: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
projects.value = [p1];
const box = document.createElement('div');
document.body.append(box);

const draft = (over: Partial<RoutineFormDraft> = {}): RoutineFormDraft => ({
  projectPath: '/w/tienda', name: 'informe', kind: 'text', prompt: 'hazlo', recipe: '', values: {}, attachments: [], indications: '',
  schedule: '0 9 * * *', notify: 'files', missed: 'once', model: null, effort: null, permissionMode: null, where: 'main', assistant: null, ...over,
});
const draw = async (props: Record<string, unknown> = {}): Promise<RoutineFormChange[]> => {
  const changes: RoutineFormChange[] = [];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(RoutineForm, { draft: draft(), onChange: (p: RoutineFormChange) => { changes.push(p); }, ...props }), box); });
  await act(async () => { await settle(); });
  return changes;
};

test('the three steps are one named fieldset, so it can be disabled and explained', async () => {
  await draw();
  const fs = box.querySelector('fieldset');
  assert.ok(fs, 'the steps are a fieldset');
  assert.equal(fs.disabled, false);
  assert.ok(fs.getAttribute('aria-label'), 'the group has a name');
  assert.ok(box.querySelector('#rn-name'), 'the fields are inside it');
  assert.ok(box.querySelector('#rn-sched') || box.querySelector('[id^="rn-sched"]'), 'and the schedule too');
});

test('locked disables the fieldset and points at the note that says why, which lives outside it', async () => {
  await draw({ locked: true, lockedNote: 'builder-locked' });
  const fs = box.querySelector('fieldset')!;
  assert.equal(fs.disabled, true);
  assert.equal(fs.getAttribute('aria-describedby'), 'builder-locked');
  assert.ok(fs.querySelector('#rn-name'), 'the fields go with it');
  assert.equal(box.querySelector('#builder-locked'), null, 'the note is the caller\'s, outside the fieldset');
});

test('changed marks those fields with a class and a label, and no others', async () => {
  await draw({ changed: ['name', 'prompt'] });
  const name = box.querySelector('#rn-name')!.closest('.ds-field')!;
  const prompt = box.querySelector('#rn-prompt')!.closest('.ds-field')!;
  assert.ok(name.classList.contains('bd-new'));
  assert.ok(prompt.classList.contains('bd-new'));
  assert.match(text(name), new RegExp(tr('builder.fieldChanged')));
  assert.match(text(prompt), new RegExp(tr('builder.fieldChanged')));
  assert.equal(box.querySelectorAll('.bd-new').length, 2, 'no other field is marked');
});

test('a script shows its order read only, with what it was tested to do; no field changes it', async () => {
  await draw({ draft: draft({ kind: 'script', command: ['node', 'scripts/informe.mjs', '--mes', 'a b'], tested: 'dejó dos ficheros', sends: false }) });
  assert.match(text(box), /node scripts\/informe\.mjs --mes "a b"/, 'the order as it would run');
  assert.ok(box.querySelector('.rn-command'), 'in its own read-only block');
  assert.equal(box.querySelector('#rn-prompt'), null, 'no prompt');
  assert.equal(box.querySelector('#rn-recipe'), null, 'no recipe');
  assert.match(text(box), new RegExp(tr('routines.proposal.tested', { what: 'dejó dos ficheros' }).slice(0, 20)));

  await draw({ draft: draft({ kind: 'script', command: ['node', 'x.mjs'], sends: true }) });
  assert.match(text(box), new RegExp(tr('routines.proposal.sends').slice(0, 20)));
});

test('an error says why next to its field, associated with it', async () => {
  await draw({ errors: { name: 'Ponle un nombre.', prompt: 'Escribe qué hace.' } });
  const name = box.querySelector('#rn-name')!;
  assert.equal(name.getAttribute('aria-invalid'), 'true');
  assert.equal(name.getAttribute('aria-describedby'), 'rn-name-help');
  assert.equal(text(box.querySelector('#rn-name-help')!), 'Ponle un nombre.');
  // Fixed, the message goes and the field is no longer invalid.
  await draw({ errors: { prompt: 'Escribe qué hace.' } });
  assert.equal(box.querySelector('#rn-name')!.getAttribute('aria-invalid'), null);
  assert.equal(box.querySelector('#rn-name-help'), null);
});

test('what the person changes is handed back as a patch', async () => {
  const changes = await draw();
  const name = box.querySelector<HTMLInputElement>('#rn-name')!;
  await act(async () => { name.value = 'otro nombre'; name.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.deepEqual(changes.at(-1), { name: 'otro nombre' });
});

void server;

test('«Pregunta antes» says it waits for an answer, and «Edita sin preguntar» changes the mode', async () => {
  const changes = await draw({ draft: draft({ permissionMode: 'default' }) });
  assert.match(text(box), /Si pide permiso, esperará a que contestes/);
  const edit = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).trim() === tr('modes.acceptEdits'))!;
  assert.ok(edit, 'the option, next to it');
  await act(async () => { edit.click(); });
  assert.deepEqual(changes.at(-1), { permissionMode: 'acceptEdits' });
});
