import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, later, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { DeletePlanView, ProjectView } from '../src/shared/api.ts';

/**
 * «Quitar de la lista» and «Borrar el proyecto…» on the page, in jsdom against a fake
 * server: the «⋯» of a card and of a row, the «Quitados» list, and the dialog that asks for the name.
 * Made-up projects only.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, routeId, route } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const { DeleteProjectDialog, deletingProject } = await import('../web/src/components/ProjectActions.tsx');
const tr = t.value;

const project = (over: Partial<ProjectView>): ProjectView => ({ id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, ...over });
const plan = (over: Partial<DeletePlanView> = {}): DeletePlanView => ({
  id: 'p1', name: 'tienda', path: '/w/tienda', refused: null, inside: [], to: 'system-trash', git: true,
  dirty: [{ path: '/w/tienda', files: 3 }, { path: '/w/tienda/.claude/worktrees/wt', files: 1 }],
  unpushed: [{ branch: 'main', commits: 2, upstream: 'origin/main' }, { branch: 'idea', commits: 1, upstream: null }],
  worktrees: [{ path: '/w/tienda/.claude/worktrees/wt', branch: 'wt', inside: true }, { path: '/w/otra/wt2', branch: 'wt2', inside: false }],
  sessions: [{ id: 's1', name: 'arreglar-carrito', working: true }, { id: 's2', name: 'notas', working: false }],
  detached: [], stashes: 0, branchesCut: false, unchecked: [],
  total: 5, routines: [{ id: 'r1', name: 'resumen diario' }], outside: [], fingerprint: 'fp-1', ...over,
});

const box = document.createElement('div');
document.body.append(box);
async function show(list: ProjectView[]): Promise<void> {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es' });
  route.value = 'projects';
  routeId.value = null;
  projects.value = list;
  server.routes['GET /api/projects'] = list;
  server.routes['GET /api/projects/forbidden'] = { count: 0, projects: [] };
  server.calls.length = 0;
  await act(async () => { render(h('div', {}, h(Projects, {}), h(DeleteProjectDialog, {})), box); });
  await act(() => settle(20));
}
async function click(el: Element) {
  await act(async () => { (el as HTMLElement).click(); });
  await act(() => settle(30));
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
}
const dialog = () => box.querySelector('.delete-dialog');
const menuOf = (sel: string) => box.querySelector<HTMLButtonElement>(`${sel} .more-act`)!;

test('the «⋯» of a card and of a row: «Quitar de la lista» (with Deshacer) and «Borrar el proyecto…»; a click in it never opens the card', async () => {
  const now = Date.now();
  await show([project({ id: 'p1', name: 'tienda', starred: true, lastActivity: now }), project({ id: 'q1', path: '/w/viejo', name: 'viejo', lastActivity: now - 90 * 864e5 })]);
  await click(menuOf('.pcard'));
  assert.equal(route.value, 'projects', 'the card did not open');
  const items = Array.from(box.querySelectorAll('.pcard .project-menu [role=menuitem]')).map(text);
  // Its instructions first, while its folder is there.
  assert.deepEqual(items, [tr('tabs.instructions'), tr('projects.remove'), tr('projects.deleteProject')]);
  server.routes['POST /api/projects/p1'] = () => undefined;
  await click(button(box, tr('projects.remove')));
  assert.deepEqual(server.to('POST /api/projects/p1').map((c) => c.body), [{ hidden: true }], 'only marked: nothing on disk');
  assert.equal(toast.value?.text, tr('projects.removedToast', { name: 'tienda' }));
  assert.ok(toast.value?.undo, 'with Deshacer');
  // The row has the same «⋯»; no «Ocultar» any more.
  assert.equal(box.querySelector('.quiet-row')?.textContent?.includes('Ocultar'), false);
  await click(menuOf('.quiet-row'));
  await click(button(box, tr('projects.deleteProject')));
  assert.equal(deletingProject.value?.id, 'q1');
  await act(async () => { deletingProject.value = null; });
});

test('a card whose folder is gone stays readable: a dashed border marks it, its words are not faded', async () => {
  await show([project({ id: 'p1' }), project({ id: 'g1', path: '/w/ido', name: 'ido', exists: false, lastActivity: Date.now() })]);
  const card = [...box.querySelectorAll('.pcard')].find((c) => text(c.querySelector('.pcard-name')) === 'ido')!;
  assert.ok(card.classList.contains('missing'), 'marked as gone');
  assert.match(text(card), new RegExp(tr('projects.missing')), 'and it says so');
  const { readFileSync } = await import('node:fs');
  assert.ok(card.closest('.bt-projects-page'), 'drawn in the page whose card rule sets the border');
  const css = ['../web/styles/projects.css', '../web/src/screens/projects-home.css'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
  for (const m of css.matchAll(/\.pcard\.missing \{([^}]*)\}/g)) assert.doesNotMatch(m[1]!, /opacity/, 'fading the whole card left «La carpeta ya no existe» under 4.5:1');
  // `.bt-projects-page .pcard` sets the border, loaded after projects.css: the mark must be as specific.
  const mark = /\.bt-projects-page \.pcard\.missing \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(mark, /border-style:\s*dashed/, 'the card still looks different');
});

test('removed projects: «Quitados · N» at the end, with «Devolver»; not openable', async () => {
  await show([project({ id: 'p1' }), project({ id: 'r1', path: '/w/viejo', name: 'viejo', hidden: true }), project({ id: 'r2', path: '/w/ido', name: 'ido', hidden: true, exists: false })]);
  const link = button(box, tr('projects.removedN', { n: 2 }));
  await click(link);
  const rows = Array.from(box.querySelectorAll('.removed-row'));
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.querySelector('.row-item'), null, 'not a link to the project');
  assert.equal(rows[1]!.querySelector('.more-act'), null, 'its folder is gone: nothing to delete');
  server.routes['POST /api/projects/r1'] = () => undefined;
  await click(button(rows[0]!, tr('projects.bringBack')));
  assert.deepEqual(server.to('POST /api/projects/r1').map((c) => c.body), [{ hidden: false }]);
});

test('the dialog: what would be lost, the name typed to confirm, the button off until it matches; the delete sends the name', async () => {
  await show([project({ id: 'p1', starred: true, lastActivity: Date.now() })]);
  server.routes['GET /api/projects/p1/delete-plan'] = plan();
  await act(async () => { deletingProject.value = projects.value[0]!; });
  await act(() => settle(30));
  const d = dialog()!;
  assert.ok(d, 'open');
  assert.equal(text(d.querySelector('.ds-dialog-title')), tr('projects.delTitle', { name: 'tienda' }));
  const losses = Array.from(d.querySelectorAll('.delete-loss-list li')).map(text);
  assert.deepEqual(losses, [
    tr('projects.delDirty', { n: 3, path: '/w/tienda' }), tr('projects.delDirtyOne', { path: '/w/tienda/.claude/worktrees/wt' }),
    tr('projects.delUnpushed', { n: 2, branch: 'main' }), tr('projects.delUnpushedOne', { branch: 'idea' }),
    tr('projects.delWorktreeIn', { path: '/w/tienda/.claude/worktrees/wt', branch: 'wt' }), tr('projects.delWorktreeOut', { path: '/w/otra/wt2', branch: 'wt2' }),
    tr('projects.delOpen', { names: `${tr('projects.delWorking', { name: 'arreglar-carrito' })}, notas` }),
    tr('projects.delSessions', { n: 5 }), tr('projects.delRoutinesOne', { names: 'resumen diario' }),
  ]);
  assert.ok(text(d).includes(tr('projects.delToSystem', { path: '/w/tienda' })), 'where it goes: the Mac\'s Trash');
  const go = button(d, tr('projects.delAction'));
  const field = d.querySelector<HTMLInputElement>('input.delete-name')!;
  assert.equal(document.activeElement, field, 'the field has the focus');
  assert.equal(go.disabled, true, 'off with nothing typed');
  for (const wrong of ['tiend', 'Tienda', 'tienda!', '   ']) {
    await type(field, wrong);
    assert.equal(go.disabled, true, JSON.stringify(wrong));
  }
  // Intro with a wrong name does nothing either.
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  assert.equal(server.to('POST /api/projects/p1/delete').length, 0);
  await type(field, ' tienda ');
  assert.equal(go.disabled, false);
  server.routes['POST /api/projects/p1/delete'] = { to: 'system-trash', trashId: null, sessions: 5, sessionsLeft: 0, paused: 1 };
  await click(go);
  assert.deepEqual(server.to('POST /api/projects/p1/delete').map((c) => c.body), [{ confirm: ' tienda ', fingerprint: 'fp-1' }], 'with the plan it showed');
  assert.equal(dialog(), null, 'closed');
  assert.equal(toast.value?.text, `${tr('projects.delDoneSystem', { name: 'tienda' })} · ${tr('projects.delPaused', { n: 1 })}`);
});

test('the dialog: a refusal says why and offers nothing to type; a Trash that fails says why and that nothing was deleted; Esc closes it', async () => {
  await show([project({ id: 'p1' })]);
  server.routes['GET /api/projects/p1/delete-plan'] = plan({ refused: 'contains-projects', inside: ['/w/tienda/blog'] });
  await act(async () => { deletingProject.value = projects.value[0]!; });
  await act(() => settle(30));
  let d = dialog()!;
  assert.equal(text(d.querySelector('.delete-refused')), tr('projects.delWhy.contains-projects', { list: '/w/tienda/blog' }));
  assert.equal(d.querySelector('input.delete-name'), null);
  assert.equal(Array.from(d.querySelectorAll('button')).some((b) => text(b) === tr('projects.delAction')), false);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  assert.equal(dialog(), null, 'Esc closed it');

  server.routes['GET /api/projects/p1/delete-plan'] = plan({ to: 'battuta-trash', git: false, dirty: [], unpushed: [], worktrees: [], sessions: [], total: 0, routines: [] });
  server.routes['POST /api/projects/p1/delete'] = failure(409, 'trash-failed', { detail: 'Finder: -1743', closed: 2 });
  await act(async () => { deletingProject.value = projects.value[0]!; });
  await act(() => settle(30));
  d = dialog()!;
  assert.ok(text(d).includes(tr('projects.delNoGit')));
  assert.ok(text(d).includes(tr('projects.delToBattuta', { path: '/w/tienda' })));
  await type(d.querySelector<HTMLInputElement>('input.delete-name')!, 'tienda');
  await click(button(d, tr('projects.delAction')));
  assert.ok(dialog(), 'still open');
  assert.equal(text(dialog()!.querySelector('.error')), `${tr('projects.delWhy.trash-failed', { detail: 'Finder: -1743' })} ${tr('projects.delNotDeleted')} ${tr('projects.delClosedNote')}`, 'and that the open sessions were closed');
  await click(button(dialog()!, tr('life.cancel')));
  assert.equal(dialog(), null);
});

test('the dialog: what git could not check is said, never «nothing uncommitted»; a name in another Unicode form matches', async () => {
  await show([project({ id: 'p1', name: 'Año' })]);
  server.routes['GET /api/projects/p1/delete-plan'] = plan({ name: 'Año', dirty: [], unpushed: [], worktrees: [], unchecked: ['dirty', 'unpushed'], stashes: 2, detached: [{ path: '/w/tienda', commits: 3 }], branchesCut: true });
  await act(async () => { deletingProject.value = projects.value[0]!; });
  await act(() => settle(30));
  const d = dialog()!;
  const all = text(d);
  for (const k of ['projects.delUncheckedDirty', 'projects.delUncheckedUnpushed', 'projects.delBranchesCut'] as const) assert.ok(all.includes(tr(k)), k);
  assert.equal(all.includes(tr('projects.delGitClean')), false, 'never «nothing to lose»');
  assert.ok(all.includes(tr('projects.delStashes', { n: 2 })) && all.includes(tr('projects.delDetached', { n: 3, path: '/w/tienda' })));
  await type(d.querySelector<HTMLInputElement>('input.delete-name')!, 'An\u0303o');
  assert.equal(button(d, tr('projects.delAction')).disabled, false, 'n + combining tilde is «ñ»');
  // Git itself could not be asked: not «not a repository».
  await act(async () => { deletingProject.value = null; });
  server.routes['GET /api/projects/p1/delete-plan'] = plan({ git: false, dirty: [], unpushed: [], worktrees: [], unchecked: ['git'] });
  await act(async () => { deletingProject.value = projects.value[0]!; });
  await act(() => settle(30));
  assert.ok(text(dialog()!).includes(tr('projects.delUncheckedGit')));
  assert.equal(text(dialog()!).includes(tr('projects.delNoGit')), false);
  await act(async () => { deletingProject.value = null; });
});

test('the dialog: a list that changed is shown again and the name asked again; Esc or a click outside never closes it while deleting', async () => {
  await show([project({ id: 'p1' })]);
  server.routes['GET /api/projects/p1/delete-plan'] = plan();
  await act(async () => { deletingProject.value = projects.value[0]!; });
  await act(() => settle(30));
  server.routes['GET /api/projects/p1/delete-plan'] = plan({ fingerprint: 'fp-2', dirty: [{ path: '/w/tienda', files: 4 }] });
  server.routes['POST /api/projects/p1/delete'] = failure(409, 'plan-changed', { closed: 0 });
  await type(dialog()!.querySelector<HTMLInputElement>('input.delete-name')!, 'tienda');
  await click(button(dialog()!, tr('projects.delAction')));
  let d = dialog()!;
  assert.equal(text(d.querySelector('.delete-plan-changed')), tr('projects.delPlanChanged'));
  assert.ok(text(d).includes(tr('projects.delDirty', { n: 4, path: '/w/tienda' })), 'the new list');
  assert.equal(d.querySelector<HTMLInputElement>('input.delete-name')!.value, '', 'the name asked again');
  assert.equal(button(d, tr('projects.delAction')).disabled, true);
  // Slow delete: Esc and a click outside wait for it.
  const slow = later<unknown>();
  server.routes['POST /api/projects/p1/delete'] = () => slow.promise;
  await type(d.querySelector<HTMLInputElement>('input.delete-name')!, 'tienda');
  await act(async () => { button(d, tr('projects.delAction')).click(); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(async () => { (box.querySelector('.ds-dialog-back') as HTMLElement).click(); });
  assert.ok(dialog(), 'still open while deleting');
  assert.equal(server.to('POST /api/projects/p1/delete').at(-1)!.body && (server.to('POST /api/projects/p1/delete').at(-1)!.body as { fingerprint: string }).fingerprint, 'fp-2');
  slow.resolve(failure(409, 'changed', { closed: 0 }));
  await act(() => settle(30));
  d = dialog()!;
  assert.ok(d, 'the answer is seen');
  assert.equal(text(d.querySelector('.error')), `${tr('projects.delWhy.changed')} ${tr('projects.delNotDeleted')}`);
  await act(async () => { deletingProject.value = null; });
});

test('«Quitados»: a deleted one says where it went, with «Restaurar» while in Battuta\'s trash and «Olvidar»; never «Devolver» to a folder that is not there', async () => {
  server.routes['GET /api/trash'] = [{ id: 'file-9-9', kind: 'file', sessionId: '/w/ido', name: '/w/ido', at: 1, expires: 2, taken: false, outside: false }];
  await show([
    project({ id: 'p1' }),
    project({ id: 'd1', path: '/w/ido', name: 'ido', hidden: true, exists: false, deleted: { to: 'battuta-trash', trashId: 'file-9-9' } }),
    project({ id: 'd2', path: '/w/viejo', name: 'viejo', hidden: true, exists: false, deleted: { to: 'battuta-trash', trashId: 'file-1-1' } }),
    project({ id: 'd3', path: '/w/mac', name: 'mac', hidden: true, exists: false, deleted: { to: 'system-trash', trashId: null } }),
  ]);
  await click(button(box, tr('projects.removedN', { n: 3 })));
  await act(() => settle(30));
  const rows = Array.from(box.querySelectorAll('.removed-row'));
  const labels = (r: Element) => Array.from(r.querySelectorAll('button')).map(text);
  assert.ok(text(rows[0]!).includes(tr('projects.deletedBattuta')));
  assert.deepEqual(labels(rows[0]!), [tr('projects.restore'), tr('projects.forget')]);
  assert.ok(text(rows[1]!).includes(tr('projects.deletedGone')), 'purged from the trash already');
  assert.deepEqual(labels(rows[1]!), [tr('projects.forget')]);
  assert.ok(text(rows[2]!).includes(tr('projects.deletedSystem')));
  assert.deepEqual(labels(rows[2]!), [tr('projects.forget')]);
  server.routes['POST /api/trash/file-9-9/restore'] = { id: null };
  await click(button(rows[0]!, tr('projects.restore')));
  assert.equal(server.to('POST /api/trash/file-9-9/restore').length, 1);
  server.routes['POST /api/projects/d3'] = () => undefined;
  await click(button(box.querySelectorAll('.removed-row')[2]!, tr('projects.forget')));
  assert.deepEqual(server.to('POST /api/projects/d3').map((c) => c.body), [{ forgotten: true }]);
});

test('with Control de versiones off, deleting a project says the loss in plain words and no git word', async () => {
  await show([project({ id: 'p1', starred: true, lastActivity: Date.now() })]);
  const core = ['sessions', 'yourTurn', 'projects', 'files', 'search', 'outside', 'remoteControl', 'models', 'usage', 'notifications', 'trash', 'settings'];
  appState.value = { ...appState.value!, modules: { profile: 'office', start: 'office', on: core, ask: false } };
  server.routes['GET /api/projects/p1/delete-plan'] = plan();
  await act(async () => { deletingProject.value = projects.value[0]!; });
  await act(() => settle(30));
  const d = dialog()!;
  assert.ok(d, 'open');
  const body = text(d);
  for (const word of ['commit', 'stash', 'worktree', 'repositorio git', 'main']) {
    assert.equal(body.includes(word), false, `no «${word}»`);
  }
  const losses = Array.from(d.querySelectorAll('.delete-loss-list li')).map(text);
  assert.deepEqual(losses, [tr('projects.delPlain'), tr('projects.delOpen', { names: `${tr('projects.delWorking', { name: 'arreglar-carrito' })}, notas` }), tr('projects.delSessions', { n: 5 }), tr('projects.delRoutinesOne', { names: 'resumen diario' })], 'the unsaved work is the first of what is lost, in plain words');
});

test('with Control de versiones off and nothing but unsaved work, the warning is still the list of what is lost', async () => {
  await show([project({ id: 'p1', starred: true, lastActivity: Date.now() })]);
  const core = ['sessions', 'yourTurn', 'projects', 'files', 'search', 'outside', 'remoteControl', 'models', 'usage', 'notifications', 'trash', 'settings'];
  appState.value = { ...appState.value!, modules: { profile: 'office', start: 'office', on: core, ask: false } };
  const open = async (over: Partial<DeletePlanView>) => {
    await act(async () => { deletingProject.value = null; });
    server.routes['GET /api/projects/p1/delete-plan'] = plan({ sessions: [], total: 0, routines: [], worktrees: [], ...over });
    await act(async () => { deletingProject.value = projects.value[0]!; });
    await act(() => settle(30));
    const d = dialog()!;
    return { title: d.querySelector('.delete-loses-title'), losses: Array.from(d.querySelectorAll('.delete-loss-list li')).map(text) };
  };
  let shown = await open({ unpushed: [] });
  assert.ok(shown.title, 'under «Se pierde»');
  assert.deepEqual(shown.losses, [tr('projects.delPlain')]);
  shown = await open({ dirty: [], unpushed: [], unchecked: ['git'] });
  assert.deepEqual(shown.losses, [tr('projects.delPlainUnchecked')], 'what git could not answer is said as such');
  shown = await open({ dirty: [], unpushed: [] });
  assert.deepEqual(shown.losses, [], 'nothing unsaved, nothing said');
});
