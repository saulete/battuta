import { beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AppState, ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * Sesiones as a section: `#/sessions` draws the column and, beside it, what works (En marcha,
 * until the control room arrives); a session without an origin opens inside it, its row marked, the
 * chat at the right and «‹ Sesiones» to come back — one step back when it was opened from the
 * section, the address replaced otherwise. Opening never takes the focus from the column. J and K
 * move through the column's order and take the focus to the new row. Drawn in jsdom; made-up sessions.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, route, go } = await import('../web/src/store.ts');
const { sessions, chats, projects, externalLive, sessionsLoaded } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { leaveAllSessions } = await import('../web/src/all-sessions-place.ts');
const { sessionsFilter } = await import('../web/src/components/SessionsColumn.tsx');

const HOUR = 3_600_000;
const NOW = Date.now();
const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'Demo', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 1, lastActivity: NOW, space: true };
const at = (id: string, s: Partial<SessionSummary> = {}) => summaryOf({ id, name: id, projectPath: '/w/demo', cwd: '/w/demo', createdAt: 1, lastTurnAt: NOW - HOUR, ...s });
const ask = (id: string) => at(id, {
  state: 'requires_action',
  asks: [{ id: `ask-${id}`, ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW - 1000 }],
});
const appWith = (letters = true): AppState => stateOf({ lang: 'es', ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, pins: [], recents: { hours: 20 }, keys: { letters } } as never });

const box = document.createElement('div');
document.body.append(box);
async function at_(hash: string) {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
}
async function draw() {
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function key(k: string, target: EventTarget = window) {
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const rows = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-sessions-col .bt-sc-row')];
const nameOf = (r: Element) => text(r.querySelector('.ds-row-title'));
const team = () => {
  const list = [ask('pide'), at('trabaja-1', { state: 'running', busySince: NOW - 60_000 }), at('trabaja-2', { state: 'running', busySince: NOW - 120_000 })];
  for (const s of list) server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  return list;
};

beforeEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = appWith();
  sessions.value = team();
  chats.value = {};
  sessionsLoaded.value = true;
  projects.value = [project];
  externalLive.value = [];
  sessionsFilter.value = '';
  document.body.focus();
});

describe('Sesiones, the section', () => {
  it('#/sessions: the column, its h1, and the control room beside it', async () => {
    await at_('#/sessions');
    await draw();
    assert.ok(box.querySelector('.bt-sessions-col'), 'the column');
    assert.deepEqual([...box.querySelectorAll('h1')].map((x) => text(x)), [t.value('sessions.title')], 'one h1: the column\'s');
    const room = box.querySelector('.bt-sessions-room .bt-room');
    assert.ok(room, 'the control room');
    assert.equal(text(room!.querySelector('h2')), t.value('sessions.room.title'));
    assert.deepEqual([...room!.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['pide', 'trabaja-2', 'trabaja-1'], 'what waits first');
    assert.equal(box.querySelector('.bt-session-pane'), null, 'no session open');
  });

  it('«Todas las sesiones · N ›» under the filter goes to its page; with no sessions, no line', async () => {
    await at_('#/sessions');
    await draw();
    const line = box.querySelector<HTMLAnchorElement>('.bt-sessions-col .ds-col-head a.bt-sc-all')!;
    assert.equal(text(line), 'Todas las sesiones · 3');
    assert.equal(line.getAttribute('href'), '#/sessions/all');
    await act(async () => { sessions.value = []; });
    assert.equal(box.querySelector('a.bt-sc-all'), null);
  });

  it('a session opened from «Todas las sesiones» keeps the column and goes back to that page, straight when it was opened there', async () => {
    await at_('#/sessions/all?only=open');
    leaveAllSessions('trabaja-1', { id: 'trabaja-1', shown: 100, top: 0 });
    await settle();
    await draw();
    assert.ok(box.querySelector('.bt-sessions-col'), 'the column beside it');
    const back = () => box.querySelector<HTMLAnchorElement>('a.bt-session-back')!;
    assert.match(text(back()), /‹\s*Todas las sesiones/);
    // Another one from the column: no longer from that page, and its way back is Sesiones.
    await act(async () => { rows().find((r) => nameOf(r) === 'trabaja-2')!.click(); });
    await settle();
    await draw();
    assert.equal(location.hash, '#/session/trabaja-2');
    assert.match(text(back()), /‹\s*Sesiones/);
    await act(async () => { back().click(); });
    await settle();
    assert.equal(location.hash, '#/sessions', 'never the other page under that name');
    // Straight back from the first one: the page's own entry, with its filter.
    await at_('#/sessions/all?only=open');
    leaveAllSessions('trabaja-1', { id: 'trabaja-1', shown: 100, top: 0 });
    await settle();
    await draw();
    const popped = new Promise((r) => window.addEventListener('popstate', r, { once: true }));
    await act(async () => { back().click(); });
    await popped;
    await settle();
    assert.equal(location.hash, '#/sessions/all?only=open');
  });

  it('a project chosen from its head in the column: the room shows only it; again, or «×», back to all', async () => {
    const other: ProjectView = { ...project, id: 'p2', path: '/w/otro', name: 'Otro', space: undefined };
    projects.value = [project, other];
    sessions.value = [...team(), at('lejos', { projectPath: '/w/otro', cwd: '/w/otro', state: 'running', busySince: NOW - 1000 })];
    await at_('#/sessions');
    await draw();
    const head = (name: string) => [...box.querySelectorAll<HTMLButtonElement>('.ds-group-head-button')].find((b) => text(b).includes(name))!;
    await act(async () => { head('Otro').click(); });
    await settle();
    assert.equal(location.hash, '#/sessions?project=p2');
    await draw();
    assert.equal(head('Otro').getAttribute('aria-pressed'), 'true');
    assert.deepEqual([...box.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['lejos']);
    assert.match(text(box.querySelector('.bt-room-chip')), /Otro/);
    await act(async () => { head('Otro').click(); });
    await settle();
    assert.equal(location.hash, '#/sessions', 'pressed again: all of them');
  });

  it('a tile opened with a project chosen keeps it: «‹ Sesiones» comes back to that project, a tab keeps it too', async () => {
    await at_('#/sessions?project=p1');
    await draw();
    await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.bt-room-tile-name')].find((b) => text(b) === 'trabaja-1')!.click(); });
    await settle();
    assert.equal(location.hash, '#/session/trabaja-1?room=p1');
    await draw();
    const back = box.querySelector<HTMLAnchorElement>('a.bt-session-back')!;
    assert.equal(back.getAttribute('href'), '#/sessions?project=p1');
    assert.match(text(back), /‹\s*Sesiones/);
    await act(async () => { go('session', 'trabaja-1', 'files'); });
    await settle();
    assert.equal(location.hash, '#/session/trabaja-1/files?room=p1', 'another tab of the same session keeps the project');
  });

  it('a session without an origin opens inside it: its row marked, the chat, «‹ Sesiones», the focus left alone', async () => {
    await at_('#/session/trabaja-1');
    await draw();
    const marked = rows().filter((r) => r.getAttribute('aria-current'));
    assert.deepEqual(marked.map(nameOf), ['trabaja-1']);
    assert.ok(box.querySelector('.bt-session-pane'), 'the chat');
    const back = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.equal(back?.getAttribute('href'), '#/sessions');
    assert.match(text(back), /‹\s*Sesiones/);
    assert.ok(!document.activeElement?.className.includes('name-btn'), 'the keyboard is not taken to the chat');
  });

  it('«‹ Sesiones» goes one step back when the session was opened from the section, and replaces the address otherwise', async () => {
    await at_('#/sessions');
    await draw();
    await act(async () => { rows().find((r) => nameOf(r) === 'trabaja-2')!.click(); });
    await settle();
    assert.equal(location.hash, '#/session/trabaja-2');
    await draw();
    const back = mock.method(history, 'go', () => {});
    try {
      await act(async () => { box.querySelector<HTMLAnchorElement>('a.bt-session-back')!.click(); });
      assert.deepEqual(back.mock.calls.map((c) => c.arguments[0]), [-1], 'one step back, no new entry');
    } finally { back.mock.restore(); }

    // Arrived from a link: nothing of the section behind it, so the address is replaced.
    history.replaceState(null, '', '#/session/trabaja-1');
    await at_('#/session/trabaja-1');
    await draw();
    const length = history.length;
    await act(async () => { box.querySelector<HTMLAnchorElement>('a.bt-session-back')!.click(); });
    await settle();
    assert.equal(location.hash, '#/sessions');
    assert.equal(history.length, length, 'replaced, not pushed');
  });

  it('two sessions opened from the section: back goes to the section in one go', async () => {
    await at_('#/sessions');
    await draw();
    await act(async () => { rows().find((r) => nameOf(r) === 'trabaja-1')!.click(); });
    await settle();
    await draw();
    await act(async () => { rows().find((r) => nameOf(r) === 'trabaja-2')!.click(); });
    await settle();
    await draw();
    const back = mock.method(history, 'go', () => {});
    try {
      await act(async () => { box.querySelector<HTMLAnchorElement>('a.bt-session-back')!.click(); });
      assert.deepEqual(back.mock.calls.map((c) => c.arguments[0]), [-2]);
    } finally { back.mock.restore(); }
  });

  it('J and K follow the column\'s order and take the focus to the new row', async () => {
    await at_('#/sessions');
    await draw();
    const order = rows().map(nameOf);
    await key('j');
    assert.equal(location.hash, `#/session/${order[0]}`, 'nothing chosen: J takes the first');
    await draw();
    await key('j');
    assert.equal(location.hash, `#/session/${order[1]}`);
    await draw();
    assert.equal(document.activeElement && nameOf(document.activeElement), order[1], 'the focus on the marked row');
    await key('k');
    assert.equal(location.hash, `#/session/${order[0]}`);
  });

  it('J does nothing while typing, with the letters off, or with a dialog open', async () => {
    await at_('#/sessions');
    await draw();
    const field = box.querySelector<HTMLInputElement>('input.bt-sc-filter')!;
    field.focus();
    await key('j', field);
    assert.equal(location.hash, '#/sessions', 'typing in the filter');
    field.blur();

    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    await key('j');
    assert.equal(location.hash, '#/sessions', 'a dialog covers the page');
    dialog.remove();

    appState.value = appWith(false);
    await draw();
    await key('j');
    assert.equal(location.hash, '#/sessions', 'the letters off in Ajustes › Atajos');
  });

  it('on a phone, the tiles go in a strip above the column, and a session says «‹ Sesiones»', async () => {
    const was = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
    try {
      await at_('#/sessions');
      await draw();
      const strip = box.querySelector('.bt-sessions-col .bt-room-strip');
      assert.ok(strip, 'the strip, above the projects');
      assert.deepEqual([...strip!.querySelectorAll('.bt-room-tile-name')].map((x) => text(x)), ['pide', 'trabaja-2', 'trabaja-1']);
      assert.ok(box.querySelector('.bt-sessions-col .bt-sc-project'), 'and the projects under it');
      // A project chosen on the phone: the strip shows only it, with «×» to see them all.
      sessions.value = [...team(), at('lejos', { projectPath: '/w/otro', cwd: '/w/otro', state: 'running', busySince: NOW - 1000 })];
      projects.value = [project, { ...project, id: 'p2', path: '/w/otro', name: 'Otro', space: undefined }];
      await at_('#/sessions?project=p2');
      await draw();
      assert.deepEqual([...box.querySelectorAll('.bt-room-strip .bt-room-tile-name')].map((x) => text(x)), ['lejos']);
      assert.match(text(box.querySelector('.bt-sessions-col .bt-room-chip')), /Otro/);
      await at_('#/session/trabaja-1');
      await draw();
      assert.equal(box.querySelector('.bt-session-pane .bt-mobile-back-btn')?.getAttribute('aria-label'), 'Volver a Sesiones');
    } finally { window.matchMedia = was; }
  });

  it('a session asked for from the chat opens in Sesiones too', async () => {
    const mother = at('madre', { state: 'running', busySince: NOW - 1000 });
    const child = at('hija', { parentId: 'madre', state: 'running', busySince: NOW - 1000 });
    sessions.value = [mother, child];
    server.routes['GET /api/sessions/hija'] = { summary: child, items: [], seq: 1 };
    server.routes['GET /api/sessions/madre'] = { summary: mother, items: [], seq: 1 };
    await at_('#/session/hija');
    await draw();
    const toMother = [...box.querySelectorAll<HTMLButtonElement>('.bt-session-pane button')].find((b) => text(b).includes('madre') && !b.closest('.bt-sessions-col'));
    assert.ok(toMother, 'the link to its coordinator');
    await act(async () => { toMother!.click(); });
    await settle();
    assert.equal(location.hash, '#/session/madre', 'no origin: Sesiones');
    assert.equal(route.value, 'session');
  });
});
