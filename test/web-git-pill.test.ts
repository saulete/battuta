import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { button, fakeServer, later, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { ProjectView } from '../src/shared/api.ts';
import type { WorktreeView } from '../web/src/api.ts';

/**
 * Git in the session's header: a session in a worktree with something to bring into main shows a
 * pill, «14 sin commit ▾», instead of a block over the chat. It opens with the step that is due
 * (asking the session for it wears the accent and ✦, the AI rule; «Juntar con main», Battuta's own,
 * does not), «Ver cambios» and the branch with its facts as a note. Nothing to bring in, no pill. On
 * a header with no room for it (its own width, not the screen's) it moves into its «···». The same for every assistant.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const { worktreeEpoch } = await import('../web/src/worktree-facts.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const project: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
const WT = '/w/tienda/.claude/worktrees/limpia';
const wt = (over: Partial<WorktreeView> = {}): WorktreeView => ({
  path: WT, repo: '/w/tienda', branch: 'feat/limpia', locked: false, clean: false, merged: false, parked: false, trashedUntil: null,
  canMergeHere: false, mainProtected: false, changed: 14, ahead: 0, mergeBlock: { reason: 'uncommitted' }, session: { id: 'wt', name: 'limpia' }, ...over,
});
/** The project's list and, as the server does, each session's worktree alone (`?path=`, its folder or one inside). */
function serveWorktrees(list: WorktreeView[]) {
  server.routes['GET /api/projects/p1/worktrees'] = list;
  server.routes['GET /api/projects/p1/worktree'] = (c: { query: URLSearchParams }) => {
    const folder = c.query.get('path') ?? '';
    return list.find((w) => folder === w.path || folder.startsWith(`${w.path}/`)) ?? null;
  };
}
const wide = window.matchMedia;
let tabs: string[] = [];

async function open(s: SessionSummary, list: WorktreeView[]) {
  await act(async () => { render(null, box); });
  projects.value = [project];
  sessions.value = [s];
  tabs = [];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  serveWorktrees(list);
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: (tab: string) => { tabs.push(tab); }, onOpenSession: () => {} }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const inWt = (over: Partial<SessionSummary> = {}) => summaryOf({ id: 'wt', name: 'limpia', cwd: WT, projectPath: '/w/tienda', ...over });
const pill = () => box.querySelector<HTMLButtonElement>('.bt-session-head .git-pill');
const panel = () => box.querySelector<HTMLElement>('.git-pill-panel');

/**
 * jsdom lays nothing out: a header `line` px wide is made up here, its second line that wide and
 * the pill 70 px (the hook measures them when the header mounts). Undone after each test.
 */
let undoWidths: (() => void)[] = [];
function narrowHeader(line: number | (() => number)) {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const width = typeof line === 'number' ? () => line : line;
  for (const [prop, of] of [['clientWidth', (el: HTMLElement) => (el.classList.contains('bt-session-head-sub') ? width() : null)],
    ['offsetWidth', (el: HTMLElement) => (el.classList.contains('git-pill') ? 70 : null)]] as const) {
    const base = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop) ?? Object.getOwnPropertyDescriptor(Element.prototype, prop)!;
    const own = Object.hasOwn(proto, prop);
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get(this: HTMLElement) { return of(this) ?? base.get!.call(this); } });
    undoWidths.push(() => { if (own) Object.defineProperty(HTMLElement.prototype, prop, base); else delete proto[prop]; });
  }
}

afterEach(async () => {
  window.matchMedia = wide;
  globalThis.matchMedia = wide;
  for (const undo of undoWidths.splice(0)) undo();
  await act(async () => { render(null, box); });
});

test('uncommitted files: a short pill on the header\'s second line, «±14», «14 sin commit» in its name and tooltip, and no block over the chat', async () => {
  await open(inWt(), [wt()]);
  assert.ok(pill(), 'in the header');
  assert.ok(pill()!.closest('.bt-session-head-sub'), 'on the second line');
  assert.equal(text(pill()), tr('git.pillShortUncommitted', { n: 14 }));
  assert.equal(tr('git.pillShortUncommitted', { n: 14 }), '±14');
  assert.equal(tr('git.pillUncommitted', { n: 14 }), '14 sin commit');
  assert.equal(pill()!.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(pill()!.getAttribute('aria-expanded'), 'false');
  assert.equal(pill()!.getAttribute('aria-label'), `${tr('tabs.git')}: ${tr('git.pillUncommitted', { n: 14 })}`, 'its name says what it is, in whole words');
  assert.equal(pill()!.getAttribute('data-tip'), pill()!.getAttribute('aria-label'), 'the same words in its tooltip');
  assert.ok(pill()!.querySelector('.ds-badge-dot'), 'with its dot');
  assert.equal(box.querySelector('.merge-line'), null, 'no block over the chat');
  assert.equal(box.querySelector('.bt-session-banners')?.textContent?.includes('feat/limpia'), false);
});

test('open: asking the session for the commit (accent and ✦), «Ver cambios», and the branch with its facts', async () => {
  let asked: unknown = null;
  server.routes['POST /api/worktrees/ask'] = (c: { body: unknown }) => { asked = c.body; return { sessionId: 'wt' }; };
  await open(inWt(), [wt({ ahead: 3 })]);
  await act(async () => { pill()!.click(); });
  assert.equal(pill()!.getAttribute('aria-expanded'), 'true');
  const p = panel()!;
  assert.ok(p, 'the panel opens');
  assert.equal(p.closest('[role="dialog"]')?.getAttribute('aria-label'), tr('tabs.gitTitle'));
  const ask = button(p, tr('worktree.askCommitOf', { name: 'limpia' }));
  assert.ok(ask.classList.contains('ds-menu-item--ai'), 'the AI rule: accent');
  assert.ok(ask.querySelector('.ds-ai-icon'), 'and ✦');
  const note = text(p.querySelector('.git-pill-note'));
  assert.match(note, /feat\/limpia/);
  assert.match(note, new RegExp(tr('worktree.aheadN', { n: 3 })));
  assert.match(note, new RegExp(tr('worktree.changedN', { n: 14 })));
  await act(async () => { ask.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(asked, { repo: '/w/tienda', path: WT, kind: 'commit' });
  await act(async () => { pill()!.click(); });
  await act(async () => { button(panel()!, tr('card.seeChanges')).click(); });
  assert.deepEqual(tabs, ['git'], '«Ver cambios» opens the version panel');
  assert.equal(panel(), null, 'and the panel closes');
});

test('commits only, mergeable here: «↑3» (3 commits fuera de main), «Juntar con main» without the ✦ (Battuta does it, no AI)', async () => {
  await open(inWt(), [wt({ changed: 0, clean: true, ahead: 3, canMergeHere: true, mergeBlock: null })]);
  assert.equal(text(pill()), '↑3');
  assert.equal(pill()!.getAttribute('aria-label'), `${tr('tabs.git')}: ${tr('worktree.aheadN', { n: 3 })}`);
  assert.equal(pill()!.querySelector('.ds-badge-dot'), null, 'nothing uncommitted: no dot');
  await act(async () => { pill()!.click(); });
  const merge = button(panel()!, tr('worktree.mergeHere'));
  assert.equal(merge.classList.contains('ds-menu-item--ai'), false);
  assert.equal(merge.querySelector('.ds-ai-icon'), null);
});

test('one file: in the singular', async () => {
  await open(inWt(), [wt({ changed: 1 })]);
  assert.equal(pill()!.getAttribute('aria-label'), `${tr('tabs.git')}: ${tr('git.pillUncommitted1')}`);
  assert.equal(tr('git.pillUncommitted1'), '1 sin commit');
});

test('a step that cannot be taken yet says why in the panel, with what can be asked', async () => {
  await open(inWt(), [wt({ changed: 0, clean: true, ahead: 2, mergeBlock: { reason: 'conflicts' } })]);
  await act(async () => { pill()!.click(); });
  assert.match(text(panel()), new RegExp(tr('worktree.reasonConflicts').slice(0, 20)));
  // Its own line, across the whole panel: never beside the branch or a button.
  const why = panel()!.querySelector(':scope > .merge-why');
  assert.ok(why, 'a line of its own, straight in the panel');
  assert.equal(why!.tagName, 'P');
  const css = await readFile('web/styles/session.css', 'utf8');
  assert.match(/\.git-pill-panel \.merge-why \{([^}]*)\}/.exec(css)?.[1] ?? '', /max-width: none/, 'not capped by the general reason rule');
  assert.ok(button(panel()!, tr('worktree.askUpdateOf', { name: 'limpia' })).classList.contains('ds-menu-item--ai'));
});

test('nothing to bring into main: no pill; nor for a session in the project folder', async () => {
  await open(inWt(), [wt({ changed: 0, clean: true, ahead: 0, merged: true, mergeBlock: null })]);
  assert.equal(pill(), null);
  await open(summaryOf({ id: 'main', cwd: '/w/tienda', projectPath: '/w/tienda' }), [wt()]);
  assert.equal(pill(), null);
});

test('a narrow header (on a wide screen): the pill gives way; its entry heads the «···» and opens the same panel', async () => {
  narrowHeader(100);
  await open(inWt(), [wt()]);
  assert.ok(pill()?.closest('.bt-head-measure[aria-hidden="true"]'), 'the pill only drawn hidden, to be measured');
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
  const items = [...box.querySelectorAll('.bt-session-menu [role="menuitem"]')];
  assert.equal(text(items[0]), `${tr('tabs.git')}: ${tr('git.pillUncommitted', { n: 14 })}`, 'first in the menu, saying what it is');
  assert.ok(box.querySelector('.bt-session-menu .menu-sep'), 'a line after it');
  await act(async () => { (items[0] as HTMLElement).click(); });
  const p = panel()!;
  assert.ok(p, 'the same panel');
  assert.equal(p.closest('[role="dialog"]')?.getAttribute('aria-label'), tr('tabs.gitTitle'));
  assert.ok(button(p, tr('worktree.askCommitOf', { name: 'limpia' })));
  assert.ok(button(p, tr('card.seeChanges')));
});

test('asked once: reopened, the step already asked cannot be sent again until the worktree moves on', async () => {
  let asks = 0;
  server.routes['POST /api/worktrees/ask'] = () => { asks++; return { sessionId: 'wt' }; };
  await open(inWt(), [wt()]);
  const ask = () => button(panel()!, tr('worktree.askCommitOf', { name: 'limpia' }));
  await act(async () => { pill()!.click(); });
  await act(async () => { ask().click(); });
  await act(async () => { await settle(); });
  await act(async () => { pill()!.click(); });
  assert.equal(ask().disabled, true, 'still asked');
  await act(async () => { ask().click(); });
  await act(async () => { await settle(); });
  assert.equal(asks, 1, 'sent once');
  // The session made one commit of two: the next step can be asked.
  serveWorktrees([wt({ changed: 7 })]);
  await act(async () => { worktreeEpoch.value++; });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(text(pill()), tr('git.pillShortUncommitted', { n: 7 }));
  // Still open (an option that is off does not close it).
  assert.ok(panel());
  assert.equal(ask().disabled, false);
});

test('what reaches the server waits, off, while Battuta cannot be reached', async () => {
  await open(inWt(), [wt()]);
  await act(async () => { pill()!.click(); });
  assert.ok(button(panel()!, tr('worktree.askCommitOf', { name: 'limpia' })).classList.contains('ds-menu-item--server'));
  await open(inWt(), [wt({ changed: 0, clean: true, ahead: 3, canMergeHere: true, mergeBlock: null })]);
  await act(async () => { pill()!.click(); });
  assert.ok(button(panel()!, tr('worktree.mergeHere')).classList.contains('ds-menu-item--server'));
});

test('the pill\'s panel open when the header narrows: it closes, the hidden pill is inert, and the focus goes to «···», never to the page', async () => {
  // A ResizeObserver the test can fire (jsdom has none that reports).
  const fire: (() => void)[] = [];
  const before = globalThis.ResizeObserver;
  class FiredObserver { constructor(cb: () => void) { fire.push(cb); } observe() {} unobserve() {} disconnect() {} }
  const setRO = (v: unknown) => { (window as unknown as Record<string, unknown>).ResizeObserver = v; (globalThis as unknown as Record<string, unknown>).ResizeObserver = v; };
  setRO(FiredObserver);
  // The hook measures in the next frame; this document's frames run on timers the test holds.
  const raf = globalThis.requestAnimationFrame;
  const setRaf = (v: unknown) => { (window as unknown as Record<string, unknown>).requestAnimationFrame = v; (globalThis as unknown as Record<string, unknown>).requestAnimationFrame = v; };
  setRaf((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  undoWidths.push(() => { setRO(before); setRaf(raf); });
  let line = 1000;
  narrowHeader(() => line);
  await open(inWt(), [wt()]);
  assert.equal(pill()!.closest('.bt-head-measure'), null, 'wide: the pill on the line');
  await act(async () => { pill()!.click(); });
  const inPanel = panel()!.querySelector<HTMLButtonElement>('button:not([disabled])')!;
  inPanel.focus();
  assert.equal(document.activeElement, inPanel, 'the focus in the panel');
  line = 100;
  await act(async () => { for (const f of fire) f(); await new Promise((r) => setTimeout(r, 50)); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(panel(), null, 'the panel closed with the pill moving away');
  assert.ok(pill()!.closest('.bt-head-measure')?.hasAttribute('inert'), 'the hidden pill is inert: out of the focus and of any trap');
  assert.ok(document.activeElement?.classList.contains('bt-session-more-btn'), `the focus on «···», where git is now (it is on ${document.activeElement?.className})`);
});

test('the «···» view of git closes when there is nothing left to bring in, never an empty dialog', async () => {
  narrowHeader(100);
  await open(inWt(), [wt()]);
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
  await act(async () => { box.querySelector<HTMLElement>('.bt-session-menu [role="menuitem"]')!.click(); });
  assert.ok(panel());
  serveWorktrees([wt({ changed: 0, clean: true, ahead: 0, merged: true, mergeBlock: null })]);
  await act(async () => { worktreeEpoch.value++; });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(panel(), null);
  assert.equal(box.querySelector('.bt-session-menu'), null, 'the menu closed');
});

test('no pill for a routine\'s session, an orphan, or an older server that does not say what can be done', async () => {
  await open(inWt({ origin: 'routine' }), [wt()]);
  assert.equal(pill(), null);
  await open(inWt({ state: 'orphan' }), [wt()]);
  assert.equal(pill(), null);
  const older = wt();
  delete older.mergeBlock;
  await open(inWt(), [older]);
  assert.equal(pill(), null);
});

test('the session asks the server for its own worktree only, once for all that show it, and again at a turn\'s end, not at every change of state', async () => {
  const s = inWt({ state: 'idle', lastTurnAt: 100 });
  const from = server.calls.length;
  const since = (key: string) => server.calls.slice(from).filter((c) => `${c.method} ${c.path}` === key);
  await open(s, [wt()]);
  assert.ok(pill());
  const asked = () => since('GET /api/projects/p1/worktree');
  assert.equal(since('GET /api/projects/p1/worktrees').length, 0, 'never the whole list of the project');
  assert.equal(asked().length, 1, 'the pill, the finished card and the git panel share one answer');
  assert.equal(asked()[0]!.query.get('path'), WT);
  const at = (over: Partial<SessionSummary>) => act(async () => { sessions.value = [{ ...sessions.value[0]!, ...over }]; await settle(); });
  // A turn: starting, working, a permission, working again. Nothing about git changes on the way.
  await at({ state: 'starting' });
  await at({ state: 'running' });
  await at({ state: 'requires_action' });
  await at({ state: 'running' });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.ok(asked().length <= 2, `${asked().length} asks during one turn`);
  const before = asked().length;
  // The turn ends: its commits may have changed what the pill says.
  await at({ state: 'idle', lastTurnAt: 200 });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.equal(asked().length, before + 1, 'asked once more when the turn ended');
});

test('a refresh asked after a change never takes the answer of an ask that was already on its way', async () => {
  await open(inWt(), [wt()]);
  assert.equal(text(pill()), tr('git.pillShortUncommitted', { n: 14 }));
  // A slow ask is out (with what the worktree was then)…
  const slow = later<WorktreeView>();
  server.routes['GET /api/projects/p1/worktree'] = () => slow.promise;
  await act(async () => { worktreeEpoch.value++; });
  // …the session commits, and the pill is asked to look again: a new ask, with what it is now.
  serveWorktrees([wt({ changed: 7 })]);
  await act(async () => { worktreeEpoch.value++; });
  slow.resolve(wt());
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(text(pill()), tr('git.pillShortUncommitted', { n: 7 }));
});
