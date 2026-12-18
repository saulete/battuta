import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Instrucciones» out of the tab bar, into the «…» menus: always in a project's while its
 * folder is there, and in a session's only when it works in its own folder (a worktree). The editor
 * says what it does and which sessions a change reaches. Made-up projects and sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, tab, go, route, routeId, routeRest } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { projectEntries } = await import('../web/src/components/ProjectActions.tsx');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { ProjectHome } = await import('../web/src/screens/ProjectHome.tsx');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const { InstructionsPanel } = await import('../web/src/panels/InstructionsPanel.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };

const allOn = MODULES.map((m) => m.id);
function setState(o: { office?: boolean; off?: string[] } = {}) {
  const on = allOn.filter((m) => !(o.off ?? []).includes(m));
  appState.value = stateOf({ lang: 'es', modules: { profile: o.office ? 'office' : 'development', start: o.office ? 'office' : 'development', on, ask: false } });
}
const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };
const inWorktree = (over: Partial<SessionSummary> = {}) => summaryOf({ id: 'wt1', cwd: '/w/demo/.claude/worktrees/rama', projectPath: '/w/demo', ...over });
const inMain = (over: Partial<SessionSummary> = {}) => summaryOf({ id: 'm1', ...over });
const labels = (items: { label: string }[]) => items.map((i) => i.label);
const entry = tr('tabs.instructions');
const pane = (id: string) => h(SessionPane, { sessionId: id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} });
/** The session's `···`, as the page draws it: the labels it offers. */
async function menuLabels(s: SessionSummary): Promise<string[]> {
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await act(async () => { render(null, box); });
  await act(async () => { render(pane(s.id), box); });
  await flush();
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
  await flush();
  const out = [...box.querySelectorAll<HTMLElement>('.ds-popover .menu-item')].map((e) => text(e));
  await act(async () => { render(null, box); });
  return out;
}

test('project «…»: «Instrucciones» while its folder is there, opening the editor; not for a folder that is gone, nor with Ficheros off', () => {
  setState();
  const items = projectEntries(project);
  const it = items.find((i) => i.label === entry);
  assert.ok(it, labels(items).join(' | '));
  assert.equal(items[0], it, 'first, apart from removing and deleting');
  assert.ok(items[1]!.sep, 'a line between it and «Quitar»');
  it.run!();
  assert.match(location.hash, /^#\/project\/p1\/instructions$/);
  assert.ok(!labels(projectEntries({ ...project, exists: false })).includes(entry), 'no folder');
  setState({ off: ['files'] });
  assert.ok(!labels(projectEntries(project)).includes(entry), 'Ficheros off');
});

test('Instrucciones has one name', async () => {
  assert.equal(entry, 'Instrucciones');
  for (const office of [false, true]) {
    for (const off of [[], ['vcs', 'worktrees', 'terminal']]) {
      setState({ office, off });
      const why = `start ${office ? 'office' : 'development'}, off: ${off.join(',') || 'none'}`;
      assert.equal(labels(projectEntries(project))[0], entry, `project «…», ${why}`);
      assert.ok((await menuLabels(inWorktree())).includes(entry), `session «…», ${why}`);
    }
  }
  // The project's tab bar says it the same way.
  setState({ office: true, off: ['vcs', 'worktrees', 'terminal'] });
  projects.value = [project];
  server.routes['GET /api/projects/p1/placement'] = { busyBy: null, existing: [], git: false };
  await act(async () => { route.value = 'project'; routeId.value = 'p1'; tab.value = 'chat'; routeRest.value = ''; });
  await act(async () => { render(h(ProjectHome, {}), box); });
  await flush();
  const tabs = [...box.querySelectorAll('[role="tab"]')].map((b) => text(b));
  assert.ok(tabs.includes(entry), tabs.join(' | '));
  assert.ok(!tabs.some((x) => x.includes('del proyecto')), tabs.join(' | '));
  await act(async () => { render(null, box); });
});

test('session «…»: «Instrucciones» only when it works in its own folder, by where it works and not by the name asked', async () => {
  setState();
  const has = async (s: SessionSummary) => (await menuLabels(s)).includes(entry);
  assert.ok(await has(inWorktree()), 'its own worktree');
  assert.ok(await has(inWorktree({ worktree: null })), 'a worktree without the name (one taken over)');
  assert.ok(!await has(inMain()), 'the main copy');
  assert.ok(!await has(inMain({ worktree: 'rama' })), 'asked for a worktree but not started in it yet');
  assert.ok(await has(inWorktree({ status: 'closed', state: 'closed' })), 'closed, read only');
  assert.ok(await has(inWorktree({ origin: 'routine', routineId: 'r1' })), 'a routine\'s run');
  assert.ok(!await has(inWorktree({ state: 'orphan' })), 'never in an orphan\'s');
  assert.ok(!await has(inWorktree({ alsoOutside: true })), 'nor in one open outside too');
  assert.ok(!await has(inMain({ cwd: '/w/demo/docs' })), 'a subfolder of the project is not a worktree');
  assert.ok(await has(inMain({ cwd: '/w/demo-rama' })), 'a git worktree outside the project, joined to it');
  assert.ok(!await has(inMain({ cwd: 'C:\\W\\Demo\\', projectPath: 'c:/w/demo' })), 'the same folder written another way (Windows)');
  setState({ off: ['files'] });
  assert.ok(!await has(inWorktree()), 'Ficheros off');
  setState();
  sessions.value = [inWorktree()];
  await act(async () => { go('session', 'wt1'); });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  await flush();
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
  await flush();
  const it = [...box.querySelectorAll<HTMLButtonElement>('.ds-popover .menu-item')].find((b) => text(b) === entry)!;
  await act(async () => { it.click(); });
  assert.match(location.hash, /^#\/session\/wt1\/instructions$/);
  await act(async () => { render(null, box); });
});

const disk = { writable: true, files: [{ name: 'AGENTS.md', kind: 'file', text: '# Reglas', etag: 'e1' }, { name: 'CLAUDE.md', kind: 'none', text: null, etag: null }] };
server.routes['GET /api/panel/project/p1/instructions'] = disk;
server.routes['GET /api/panel/session/wt1/instructions'] = disk;
server.routes['GET /api/panel/session/m1/instructions'] = disk;

test('the editor says what it does and which sessions it reaches; a worktree session\'s, that they are its worktree\'s and join with the branch', async () => {
  setState();
  await act(async () => { render(h(InstructionsPanel, { kind: 'project', id: 'p1', writable: true }), box); });
  await flush();
  assert.ok(text(box).includes(tr('instructions.intro')), text(box));
  assert.ok(text(box).includes('AGENTS.md'));
  assert.ok(!text(box).includes(tr('instructions.introWorktree')));
  await act(async () => { render(null, box); });
  await act(async () => { render(h(InstructionsPanel, { kind: 'session', id: 'wt1', writable: true, worktree: true }), box); });
  await flush();
  assert.ok(text(box).includes(tr('instructions.intro')));
  assert.ok(text(box).includes(tr('instructions.introWorktree')), text(box));
  await act(async () => { render(null, box); });
});

test('the instructions panel shows file names only with version control on', async () => {
  // The module decides, never the start: version control off is the plain line, with no file
  // names and «worktree» never said, whatever the start.
  for (const office of [false, true]) {
    setState({ office, off: ['vcs', 'worktrees'] });
    await act(async () => { render(h(InstructionsPanel, { kind: 'session', id: 'wt1', writable: true, worktree: true }), box); });
    await flush();
    const intro = box.querySelector('.instr-intro')!;
    assert.ok(text(intro).includes(tr('instructions.introOffice')), text(intro));
    assert.ok(text(intro).includes(tr('instructions.introWorktreeOffice')));
    assert.ok(!/AGENTS\.md|worktree/i.test(text(intro)), text(intro));
    assert.equal(box.querySelector('.instr-readers'), null, 'no «Lo leen…» line');
    await act(async () => { render(null, box); });
  }
  // Version control on: file names and the worktree said, also for one that started without developer tools.
  setState({ office: true });
  await act(async () => { render(h(InstructionsPanel, { kind: 'session', id: 'wt1', writable: true, worktree: true }), box); });
  await flush();
  const intro = box.querySelector('.instr-intro')!;
  assert.ok(text(intro).includes(tr('instructions.intro')), text(intro));
  assert.ok(text(intro).includes(tr('instructions.introWorktree')));
  assert.ok(text(box).includes('AGENTS.md'));
  await act(async () => { render(null, box); });
});

test('«Cerrar» goes back to the chat', async () => {
  setState();
  const s = inWorktree();
  sessions.value = [s];
  server.routes['GET /api/sessions/wt1'] = { summary: s, items: [], seq: 1 };
  await act(async () => { go('session', 'wt1', 'instructions'); });
  await settle();
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  await flush();
  assert.ok(box.querySelector('.instr-tab'), 'the editor is open');
  assert.equal(box.querySelector('.ds-work-tab[aria-selected="true"]')?.getAttribute('aria-label'), tr('tabs.instructions'), 'its work tab, in front');
  const close = [...box.querySelectorAll('button')].find((b) => text(b) === tr('instructions.close'))!;
  assert.ok(close, 'a «Cerrar»');
  await act(async () => { close.click(); });
  await flush();
  assert.match(location.hash, /^#\/session\/wt1$/);
  assert.equal(box.querySelector('.instr-tab'), null);
  assert.ok(box.querySelector('.bt-session-more-btn'), 'the «…» is back in the chat');
  await act(async () => { render(null, box); });
});

test('an old link to a main-copy session\'s instructions shows its chat, with no work panel', async () => {
  setState();
  const s = inMain();
  sessions.value = [s];
  server.routes['GET /api/sessions/m1'] = { summary: s, items: [], seq: 1 };
  await act(async () => { go('session', 'm1', 'instructions'); });
  await settle();
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  await flush();
  assert.equal(box.querySelector('.instr-tab'), null, 'no editor');
  assert.ok(box.querySelector('.bt-composer-textarea'), 'the chat and its box');
  await act(async () => { render(null, box); });
});

test('project page: the «…» opens the editor; «Cerrar» goes back to the summary', async () => {
  setState();
  projects.value = [project];
  sessions.value = [];
  route.value = 'project';
  routeId.value = 'p1';
  routeRest.value = '';
  tab.value = 'chat';
  await act(async () => { render(h(ProjectHome, {}), box); });
  await flush();
  await act(async () => { box.querySelector<HTMLElement>(`[aria-label="${tr('projects.more')}"]`)!.click(); });
  const item = [...box.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => text(b) === entry)!;
  assert.ok(item, `in the menu: ${[...box.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((b) => text(b)).join(' | ')}`);
  await act(async () => { item.click(); });
  assert.match(location.hash, /^#\/project\/p1\/instructions$/);
  await flush();
  assert.ok(box.querySelector('.instr-tab'), 'the editor');
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === tr('instructions.close'))!.click(); });
  assert.match(location.hash, /^#\/project\/p1$/);
  await act(async () => { render(null, box); });
});

test('old links follow the menu: an orphan\'s opens its chat; a project whose folder is gone, its summary', async () => {
  setState();
  const s = inWorktree({ id: 'or1', state: 'orphan' });
  sessions.value = [s];
  server.routes['GET /api/sessions/or1'] = { summary: s, items: [], seq: 1 };
  server.routes['GET /api/panel/session/or1/instructions'] = disk;
  await act(async () => { go('session', 'or1', 'instructions'); });
  await settle();
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  await flush();
  assert.equal(box.querySelector('.instr-tab'), null, 'no editor for an orphan');
  await act(async () => { render(null, box); });
  projects.value = [{ ...project, exists: false }];
  route.value = 'project';
  routeId.value = 'p1';
  routeRest.value = '';
  tab.value = 'instructions';
  await act(async () => { render(h(ProjectHome, {}), box); });
  await flush();
  assert.equal(box.querySelector('.instr-tab'), null, 'no editor for a folder that is gone');
  await act(async () => { render(null, box); });
  projects.value = [project];
});

test('opened from the «…», the focus goes to the editor\'s heading', async () => {
  setState();
  (document.activeElement as HTMLElement | null)?.blur();
  await act(async () => { render(h(InstructionsPanel, { kind: 'project', id: 'p1', writable: true, onClose: () => {} }), box); });
  await flush();
  assert.equal(document.activeElement?.textContent, tr('instructions.title'));
  await act(async () => { render(null, box); });
});
