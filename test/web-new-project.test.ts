import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, later, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * «Añadir un proyecto › Nuevo» and «Cambiar el nombre» on the list, in jsdom against a
 * fake server. Made-up projects only.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, routeId, route } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const tr = t.value;

const built = MODULES.map((m) => m.id);
const withModules = (on: string[]) => stateOf({ lang: 'es', modules: { profile: 'custom', start: 'development', on, ask: false } });
const project = (over: Partial<ProjectView>): ProjectView => ({ id: 'p1', path: '/w/informes', name: 'informes', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, ...over });

const box = document.createElement('div');
document.body.append(box);
async function show(add: boolean): Promise<void> {
  await act(async () => { render(null, box); });
  route.value = 'projects';
  routeId.value = add ? 'add' : null;
  server.calls.length = 0;
  await act(async () => { render(h(Projects, {}), box); });
  await act(() => settle(20));
}
const tabs = () => Array.from(box.querySelectorAll('[role=radio]')).map(text);
const nameInput = () => [...box.querySelectorAll<HTMLInputElement>('.add-dialog input')].find((i) => !!i.labels?.[0] && text(i.labels[0]) === tr('projects.newName'))!;
async function type(input: HTMLInputElement, value: string) {
  await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function key(el: Element, k: string) {
  await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
  await act(() => settle(20));
}
async function click(el: Element) {
  await act(async () => { (el as HTMLElement).click(); });
  await act(() => settle(20));
}

test('«Nuevo» is the third way, also without Control de versiones (then without Clonar and without «Iniciar git»)', async () => {
  server.routes['GET /api/projects/new'] = { dir: '/w/work', realDir: '/w/work', exists: true, refused: null, gitIdentity: true, insideRepo: false };
  appState.value = withModules(built);
  await show(true);
  assert.deepEqual(tabs(), [tr('projects.modeFolder'), tr('projects.modeClone'), tr('projects.modeNew')]);
  await click(button(box, tr('projects.modeNew')));
  assert.ok(box.querySelector('.new-git input[type=checkbox]'), '«Iniciar git» with the module on');
  assert.equal(box.querySelector<HTMLInputElement>('.new-git input')!.checked, true, 'checked to start with');

  appState.value = withModules(built.filter((m) => m !== 'vcs' && m !== 'worktrees'));
  await show(true);
  assert.deepEqual(tabs(), [tr('projects.modeFolder'), tr('projects.modeNew')]);
  await click(button(box, tr('projects.modeNew')));
  assert.equal(box.querySelector('.new-git'), null, 'no «Iniciar git» with the module off');
  await type(nameInput(), 'Consultas Q4 & docs');
  server.routes['POST /api/projects/new'] = { ...project({ id: 'p9', path: '/w/work/consultas-q4-docs', name: 'Consultas Q4 & docs' }), gitInit: null };
  await click(button(box, tr('projects.newCreate')));
  assert.deepEqual(server.to('POST /api/projects/new').map((c) => c.body), [{ name: 'Consultas Q4 & docs' }], 'no git field at all');
});

test('the folder field has its label and its error under it', async () => {
  appState.value = withModules(built);
  await show(true);
  await click(button(box, tr('projects.modeFolder')));
  const field = [...box.querySelectorAll<HTMLInputElement>('.add-dialog input')].find((i) => !!i.labels?.[0] && text(i.labels[0]) === tr('projects.folder'))!;
  assert.ok(field, 'the folder field has its label');
  await type(field, '/no/existe/battuta');
  server.routes['POST /api/projects'] = failure(400, 'bad-folder');
  await click(button(box, tr('projects.addAndOpen')));
  await act(() => settle(20));
  assert.equal(text(box.querySelector('.add-dialog .ds-field-help--error')), tr('projects.badFolder'), 'the error is the field\'s own');
  assert.equal(field.getAttribute('aria-invalid'), 'true');
});

test('where it goes, live as it is typed; the projects folder to be made is said; a name with nothing usable is said', async () => {
  appState.value = withModules(built);
  server.routes['GET /api/projects/new'] = { dir: '/w/fresh/work', realDir: '/w/fresh/work', exists: false, refused: null, gitIdentity: true, insideRepo: false };
  await show(true);
  await click(button(box, tr('projects.modeNew')));
  await type(nameInput(), 'Consultas Q4 & docs');
  assert.equal(text(box.querySelector('.new-where')), tr('projects.newWhere', { path: '/w/fresh/work/consultas-q4-docs' }));
  assert.ok(text(box.querySelector('.add-dialog')).includes(tr('projects.newMakesDir', { dir: '/w/fresh/work' })));
  await type(nameInput(), '🚀✨');
  assert.equal(text(box.querySelector('.new-where')), tr('projects.newBadName'));
  assert.equal(button(box, tr('projects.newCreate')).disabled, true);
  assert.equal(box.querySelector('.new-git-note'), null, 'git knows its author: nothing to say');
  // Reached through a link: the real place too; git without an author: said before, the box still checked.
  server.routes['GET /api/projects/new'] = { dir: '/w/link/work', realDir: '/w/real/work', exists: true, refused: null, gitIdentity: false, insideRepo: false };
  await show(true);
  await click(button(box, tr('projects.modeNew')));
  await type(nameInput(), 'Notas');
  assert.equal(text(box.querySelector('.new-where')), `${tr('projects.newWhere', { path: '/w/link/work/notas' })} ${tr('projects.newReal', { path: '/w/real/work/notas' })}`);
  assert.equal(text(box.querySelector('.new-git-note')), tr('projects.newGitNoAuthor'));
  assert.equal(box.querySelector<HTMLInputElement>('.new-git input')!.checked, true);
  await click(box.querySelector('.new-git input')!);
  assert.equal(box.querySelector('.new-git-note'), null, 'unchecked: nothing to warn about');
  // Inside a repository: that is said, before creating, whoever git would sign as.
  for (const gitIdentity of [true, false]) {
    server.routes['GET /api/projects/new'] = { dir: '/w/repo/work', realDir: '/w/repo/work', exists: true, refused: null, gitIdentity, insideRepo: true };
    await show(true);
    await click(button(box, tr('projects.modeNew')));
    assert.equal(text(box.querySelector('.new-git-note')), tr('projects.newGitInsideRepoBefore'));
    assert.equal(box.querySelector<HTMLInputElement>('.new-git input')!.checked, true);
  }
  // With Control de versiones off there is no box, and no line.
  appState.value = withModules(built.filter((m) => m !== 'vcs' && m !== 'worktrees'));
  await show(true);
  await click(button(box, tr('projects.modeNew')));
  assert.equal(box.querySelector('.new-git-note'), null);
  appState.value = withModules(built);
  // A projects folder that cannot be used: said, and nothing to create.
  server.routes['GET /api/projects/new'] = { dir: '/w/secret', realDir: null, exists: true, refused: 'forbidden', gitIdentity: false, insideRepo: false };
  await show(true);
  await click(button(box, tr('projects.modeNew')));
  await type(nameInput(), 'Uno');
  assert.ok(text(box.querySelector('.add-dialog')).includes(tr('projects.newForbidden')));
  assert.equal(button(box, tr('projects.newCreate')).disabled, true);
});

test('a folder already there: «Usar <name>-2» creates that one with the typed name, «Abrir la que hay» adds the existing one', async () => {
  appState.value = withModules(built);
  server.routes['GET /api/projects/new'] = { dir: '/w/work', realDir: '/w/work', exists: true, refused: null, gitIdentity: true, insideRepo: false };
  server.routes['POST /api/projects/new'] = (c: { body: { folder?: string } }) => (c.body.folder
    ? { ...project({ id: 'p2', path: `/w/work/${c.body.folder}`, name: 'Informe' }), gitInit: 'ok' }
    : failure(409, 'exists', { suggestion: 'informe-2', existingPath: '/w/work/informe' }));
  server.routes['POST /api/projects'] = project({ id: 'p3', path: '/w/work/informe' });
  await show(true);
  await click(button(box, tr('projects.modeNew')));
  await type(nameInput(), 'Informe');
  await key(nameInput(), 'Enter');
  assert.ok(text(box.querySelector('.add-note')).includes(tr('projects.newTaken', { path: '/w/work/informe' })));
  assert.equal(button(box, tr('projects.newCreate')).disabled, true, 'one way at a time: the offer');
  await click(button(box, tr('projects.newOpenExisting')));
  assert.deepEqual(server.to('POST /api/projects').map((c) => c.body), [{ path: '/w/work/informe' }]);

  await show(true);
  await click(button(box, tr('projects.modeNew')));
  await type(nameInput(), 'Informe');
  await click(button(box, tr('projects.newCreate')));
  await click(button(box, tr('projects.newUse', { name: 'informe-2' })));
  assert.deepEqual(server.to('POST /api/projects/new').map((c) => c.body), [{ name: 'Informe', git: true }, { name: 'Informe', git: true, folder: 'informe-2' }]);
  // Typing again forgets the offer.
  await show(true);
  await click(button(box, tr('projects.modeNew')));
  await type(nameInput(), 'Informe');
  await click(button(box, tr('projects.newCreate')));
  assert.ok(box.querySelector('.add-note'));
  await type(nameInput(), 'Informe nuevo');
  assert.equal(box.querySelector('.add-note'), null);
});

test('«Cambiar el nombre» on a card and on a quiet row: Intro saves, Esc leaves it, empty goes back to the default; the folder is not touched', async () => {
  appState.value = withModules(built);
  const now = Date.now();
  projects.value = [project({ id: 'p1', name: 'Informes', starred: true, lastActivity: now }), project({ id: 'q1', path: '/w/viejo', name: 'Viejo', lastActivity: now - 90 * 864e5 })];
  server.routes['POST /api/projects/p1'] = undefined;
  server.routes['POST /api/projects/q1'] = undefined;
  server.routes['GET /api/projects'] = projects.value;
  await show(false);
  const renameCard = box.querySelector<HTMLButtonElement>(`.pcard [aria-label="${tr('projects.renameOf', { name: 'Informes' })}"]`)!;
  assert.ok(renameCard, 'a button on the card, with a name for screen readers');
  // A key on the button stays in it: the card around it opens on Intro.
  await key(renameCard, 'Enter');
  assert.equal(route.value, 'projects', 'Intro on the button did not open the card');
  await click(renameCard);
  assert.equal(route.value, 'projects', 'the card did not open');
  let field = box.querySelector<HTMLInputElement>('.pcard input.rename-input')!;
  assert.equal(document.activeElement, field, 'the field has the focus');
  await type(field, 'Informes trimestrales');
  await key(field, 'Enter');
  assert.deepEqual(server.to('POST /api/projects/p1').map((c) => c.body), [{ name: 'Informes trimestrales' }]);
  assert.equal(route.value, 'projects', 'Intro in the field did not open the card');
  assert.equal(box.querySelector('.pcard input.rename-input'), null);
  assert.equal(document.activeElement, box.querySelector(`.pcard [aria-label="${tr('projects.renameOf', { name: 'Informes' })}"]`), 'the focus back on its button');

  // Esc: nothing sent.
  await click(box.querySelector(`.pcard [aria-label="${tr('projects.renameOf', { name: 'Informes' })}"]`)!);
  field = box.querySelector<HTMLInputElement>('.pcard input.rename-input')!;
  await type(field, 'Otra cosa');
  await key(field, 'Escape');
  assert.equal(server.to('POST /api/projects/p1').length, 1);

  // The quiet row: next to «Ocultar»; empty goes back to the default name.
  const renameRow = box.querySelector<HTMLButtonElement>(`.quiet-row [aria-label="${tr('projects.renameOf', { name: 'Viejo' })}"]`)!;
  assert.ok(renameRow);
  await click(renameRow);
  field = box.querySelector<HTMLInputElement>('.quiet-row input.rename-input')!;
  await type(field, '   ');
  await key(field, 'Enter');
  assert.deepEqual(server.to('POST /api/projects/q1').map((c) => c.body), [{ name: '' }]);
  assert.ok(server.calls.every((c) => !c.path.includes('/files') && !c.path.endsWith('/new')), 'only the name');
});

test('a quiet row says its folder, and «recién añadido» only from a fresh addedAt', async () => {
  appState.value = withModules(built);
  const now = Date.now();
  projects.value = [
    // Added an hour ago (its conversations are older): «recién añadido».
    project({ id: 'a2', path: '/w/work/consultas-q4-docs-2', name: 'Consultas Q4 & docs', lastActivity: now - 8 * 864e5, addedAt: now - 3600e3 }),
    project({ id: 'a1', path: '/w/work/consultas-q4-docs', name: 'Consultas Q4 & docs', lastActivity: now - 40 * 864e5 }),
    // Old, without addedAt and with no activity: its folder, never «recién añadido».
    project({ id: 'a3', path: '/w/work/consultas-q4-docs-3', name: 'Consultas Q4 & docs', lastActivity: 0 }),
  ];
  await show(false);
  const rows = Array.from(box.querySelectorAll('.quiet-row .quiet-name'));
  assert.deepEqual(rows.map((r) => text(r.querySelector('.name'))), ['Consultas Q4 & docs', 'Consultas Q4 & docs', 'Consultas Q4 & docs'], 'the same name written three times');
  const metas = rows.map((r) => text(r.querySelector('.meta')));
  assert.equal(metas[0], `consultas-q4-docs-2 · ${tr('projects.recentlyAdded')}`);
  assert.ok(metas[1]!.startsWith('consultas-q4-docs · '), `its folder, then when: ${metas[1]}`);
  assert.equal(metas[2], 'consultas-q4-docs-3', 'nothing known about it: no made-up date');
  assert.ok(!metas[2]!.includes(tr('projects.recentlyAdded')));
  assert.equal(rows[1]!.getAttribute('title'), '/w/work/consultas-q4-docs', 'the whole path, in the title');
});

test('«Cancelar» is off while the project is being made: closing the box would not stop it', async () => {
  appState.value = withModules(built);
  server.routes['GET /api/projects/new'] = { dir: '/w/work', realDir: '/w/work', exists: true, refused: null, gitIdentity: true, insideRepo: false };
  const slow = later<unknown>();
  server.routes['POST /api/projects/new'] = () => slow.promise;
  await show(true);
  await click(button(box, tr('projects.modeNew')));
  await type(nameInput(), 'Informe');
  await act(async () => { button(box, tr('projects.newCreate')).click(); });
  await act(() => settle(10));
  assert.equal(button(box, tr('common.cancel')).disabled, true, 'off while it is made');
  slow.resolve({ ...project({ id: 'p7', path: '/w/work/informe', name: 'Informe' }), gitInit: 'ok' });
  await act(() => settle(40));
  assert.equal(route.value, 'project', 'made, it opened it');
  assert.equal(routeId.value, 'p7');
});
