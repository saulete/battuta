import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * A project's description on its page: rendered and sanitised like the chat; Mi Espacio
 * and the demo with their own text until one is written; an emptied one shows nothing; the dialog
 * with its label, preview, limit, «Guardar» and Escape. Made-up data.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/projects/p1': null });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProjectDescription, DescriptionDialog, describing, DESCRIPTION_MAX } = await import('../web/src/components/ProjectDescription.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const project = (over: Partial<ProjectView> = {}): ProjectView => ({ id: 'p1', path: '/w/tienda', name: 'Tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, ...over });
const box = document.createElement('div');
document.body.append(box);
async function show(node: Parameters<typeof render>[0]): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(() => settle(10));
}
const said = (description: string | null) => { server.routes['GET /api/projects/p1/description'] = { description }; };

test('shown rendered and sanitised; Mi Espacio and the demo have their own; an emptied one or none invites to write one', async () => {
  said('# Tienda\n\nLos **pedidos**.<img src=x onerror="alert(1)"><script>alert(2)</script>');
  await show(h(ProjectDescription, { p: project() }));
  const section = box.querySelector('.bt-project-desc-text')!;
  assert.equal(section.getAttribute('aria-label'), tr('projects.description.label'));
  assert.equal(text(section.querySelector('strong')), 'pedidos');
  assert.equal(section.querySelector('script'), null);
  assert.equal(section.querySelector('[onerror]'), null);
  const edit = box.querySelector<HTMLButtonElement>('.bt-project-desc-edit')!;
  assert.equal(edit.getAttribute('aria-label'), tr('projects.head.editDescription'));
  await act(async () => { edit.click(); });
  assert.equal(describing.value, 'p1', '«Editar» opens the dialog');
  describing.value = null;
  said(null);
  await show(h(ProjectDescription, { p: project() }));
  assert.equal(box.querySelector('.bt-project-desc-text'), null, 'a project without one shows no text');
  assert.equal(text(box.querySelector('.bt-project-desc-add')), tr('projects.head.addDescription'), 'but an invitation');
  await show(h(ProjectDescription, { p: project({ space: true }) }));
  assert.match(text(box.querySelector('.bt-project-desc-text')), /Mi Espacio/);
  await show(h(ProjectDescription, { p: project({ demo: true }) }));
  assert.match(text(box.querySelector('.bt-project-desc-text')), /Papelería Alba/);
  said('');
  await show(h(ProjectDescription, { p: project({ space: true }) }));
  assert.equal(box.querySelector('.bt-project-desc-text'), null, 'emptied stays empty');
});

test('in English, Mi Espacio and the demo have their own text too', async () => {
  appState.value = stateOf({ lang: 'en' });
  said(null);
  await show(h(ProjectDescription, { p: project({ space: true }) }));
  assert.match(text(box.querySelector('.bt-project-desc-text')), /My Space/);
  await show(h(ProjectDescription, { p: project({ demo: true }) }));
  assert.match(text(box.querySelector('.bt-project-desc-text')), /Alba Stationery/);
  appState.value = stateOf({ lang: 'es' });
});

test('a description that cannot be read is never wiped: no box to type in, «Guardar» off', async () => {
  server.routes['GET /api/projects/p1/description'] = () => new Response('{"error":"boom"}', { status: 500, headers: { 'content-type': 'application/json' } });
  await show(h(DescriptionDialog, { p: project() }));
  await act(async () => { describing.value = 'p1'; });
  for (let i = 0; i < 4; i++) await act(() => settle(10));
  assert.equal(text(box.querySelector('[role="dialog"] [role="alert"]')), tr('projects.description.loadFailed'));
  assert.equal(box.querySelector('[role="dialog"] textarea'), null);
  assert.equal(Array.from(box.querySelectorAll('button')).find((b) => text(b) === tr('projects.description.save'))!.disabled, true);
  await act(async () => { describing.value = null; });
});

test('the dialog: labelled, a preview, the limit said and enforced, «Guardar» saves, Escape discards', async () => {
  said(null);
  const p = project({ space: true });
  await show(h(DescriptionDialog, { p }));
  assert.equal(box.querySelector('[role="dialog"]'), null, 'closed until asked');
  await act(async () => { describing.value = 'p1'; });
  for (let i = 0; i < 4; i++) await act(() => settle(10));
  const dialog = box.querySelector('[role="dialog"]')!;
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  const area = dialog.querySelector('textarea')!;
  assert.ok(area.labels?.[0] && text(area.labels[0]).startsWith(tr('projects.description.label')));
  assert.match(area.value, /Mi Espacio/, 'starts from what the page shows');
  const type = async (v: string) => { await act(async () => { area.value = v; area.dispatchEvent(new Event('input', { bubbles: true })); }); };
  await type('Hola **tú**');
  const saveButton = () => Array.from(box.querySelectorAll('button')).find((b) => text(b) === tr('projects.description.save'))!;
  // Preview: the same rendering.
  await act(async () => { (Array.from(box.querySelectorAll('[role="radio"]'))[1] as HTMLElement).click(); });
  for (let i = 0; i < 3; i++) await act(() => settle(10));
  assert.equal(text(box.querySelector('.description-preview strong')), 'tú');
  await act(async () => { (Array.from(box.querySelectorAll('[role="radio"]'))[0] as HTMLElement).click(); });
  // Over the limit: said, and «Guardar» off.
  const field = () => box.querySelector('textarea')!;
  await act(async () => { field().value = 'x'.repeat(DESCRIPTION_MAX + 1); field().dispatchEvent(new Event('input', { bubbles: true })); });
  const alert = () => text(box.querySelector('[role="dialog"] .ds-field-help--error'));
  assert.equal(alert(), tr('projects.description.overLimit'), 'the alert is the fixed over-limit text');
  assert.match(text(box.querySelector('[role="dialog"] .ds-field-label')), new RegExp(`${DESCRIPTION_MAX + 1} de ${DESCRIPTION_MAX}`), 'the count stays in the label');
  await act(async () => { field().value = 'x'.repeat(DESCRIPTION_MAX + 2); field().dispatchEvent(new Event('input', { bubbles: true })); });
  assert.equal(alert(), tr('projects.description.overLimit'), 'typing on does not change the alert text');
  assert.equal(saveButton().disabled, true);
  await act(async () => { field().value = 'Nueva'; field().dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { saveButton().click(); });
  for (let i = 0; i < 3; i++) await act(() => settle(10));
  assert.deepEqual(server.to('POST /api/projects/p1').map((c) => c.body), [{ description: 'Nueva' }]);
  assert.equal(describing.value, null, 'closed once saved');
  // Escape discards.
  await act(async () => { describing.value = 'p1'; });
  for (let i = 0; i < 3; i++) await act(() => settle(10));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(describing.value, null);
  assert.equal(server.to('POST /api/projects/p1').length, 1);
});
