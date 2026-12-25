import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { button, failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { LibraryView, ProposalView, SessionProposalView, SessionSummary, SkillProposalView } from '../src/shared/api.ts';

/**
 * Proposals that wait for the user, always in sight: one line above the box while a
 * session has proposals of its own to answer (a session, a routine, a skill), that takes the chat
 * to the oldest card and puts the focus on it. The line never counts a card that can no longer be
 * answered. Drawn in jsdom against a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { sessionProposals } = await import('../web/src/session-proposals.ts');
const { libraryView } = await import('../web/src/library.ts');
const { pendingProposals } = await import('../web/src/pending-proposals.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);

const SID = 's1';
/** A card's primary action: the design system's button, or the older one some cards still draw. */
const PRIMARY = '.ds-btn--primary, .btn-primary';
const primaryIn = (id: string) => `[data-proposal-id="${id}"] .ds-btn--primary, [data-proposal-id="${id}"] .btn-primary`;
const routine = (id: string, createdAt: number, sessionId = SID): ProposalView => ({ id, sessionId, projectPath: '/w/demo', createdAt, draft: { name: `Rutina ${id}`, kind: 'ai', schedule: '0 9 * * *', prompt: 'Haz algo' } as ProposalView['draft'] });
const child = (id: string, createdAt: number, sessionId = SID): SessionProposalView => ({ id, sessionId, projectPath: '/w/demo', createdAt, draft: { prompt: 'Revisa los textos', name: `Hija ${id}` } });
const skill = (id: string, createdAt: number, sessionId = SID): SkillProposalView => ({ id, sessionId, createdAt, draft: { name: `skill-${id}`, description: 'Una skill', instructions: 'Hazlo así.', replaces: false } });
const library = (proposals: SkillProposalView[]): LibraryView => ({ layers: [], proposals, bridge: { state: 'ok' } as LibraryView['bridge'] });
const filler = (n: number): ChatItem[] => Array.from({ length: n }, (_, i) => ({ kind: 'assistant', id: `a${i}`, text: `respuesta ${i}`, streaming: false }));

async function flush() { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); }
async function open(items: ChatItem[], s: SessionSummary = summaryOf({ id: SID })) {
  await act(async () => { render(null, box); });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items, seq: 1 };
  server.routes['GET /api/library'] = libraryView.value ?? library([]);
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
}
function lists(r: ProposalView[] = [], k: SkillProposalView[] = [], c: SessionProposalView[] = []) {
  routinesView.value = { routines: [], scheduled: [], proposals: r, attention: [] };
  libraryView.value = library(k);
  sessionProposals.value = c;
}
const line = () => box.querySelector('.bt-session-composer-area .ds-banner[role="status"]');
const tr = () => t.value;

test('no proposal waiting: no line', async () => {
  lists();
  await open([]);
  assert.equal(line(), null);
});

test('one proposal: «1 propuesta espera tu respuesta», above the box and next to the queue', async () => {
  lists([], [], [child('c1', 5)]);
  await open([{ kind: 'session-proposal', id: 'c1', draft: child('c1', 5).draft, status: 'waiting' }]);
  assert.ok(line());
  assert.equal(text(line()!.querySelector('button')), tr()('session.proposalsOne'));
  assert.ok(line()!.closest('.bt-session-composer-area'), 'in the area of the box');
  assert.ok(line()!.closest('[role="status"]'), 'said by a screen reader when it appears');
});

test('the three kinds count together; another session\'s do not', async () => {
  lists([routine('r1', 3), routine('rx', 1, 'other')], [skill('k1', 2)], [child('c1', 5), child('cx', 0, 'other')]);
  await open([]);
  assert.equal(text(line()!.querySelector('button')), tr()('session.proposalsMany', { n: 3 }));
});

test('pressing the line goes to the oldest card, puts the focus on it and lights it for a moment', async () => {
  lists([routine('r1', 3)], [skill('k1', 2)], [child('c1', 5)]);
  await open([
    { kind: 'session-proposal', id: 'c1', draft: child('c1', 5).draft, status: 'waiting' },
    { kind: 'proposal', id: 'r1', routine: routine('r1', 3).draft, status: 'waiting' },
    { kind: 'skill-proposal', id: 'k1', skill: skill('k1', 2).draft, status: 'waiting' },
    ...filler(20),
  ]);
  await act(async () => { button(box, tr()('session.proposalsMany', { n: 3 })).click(); });
  await flush();
  const card = box.querySelector<HTMLElement>('[data-proposal-id="k1"]');
  assert.ok(card, 'the skill card is drawn');
  assert.equal(document.activeElement, card, 'the oldest (the skill) has the focus');
  assert.ok(card.classList.contains('proposal-flash'));
  assert.equal(box.querySelectorAll('[data-proposal-id="k1"]').length, 1, 'the card is not duplicated');
});

test('a card older than the page of the chat shown is loaded and reached', async () => {
  // A session of its own: one opened before keeps drawing from its first row while messages come in.
  lists([], [], [child('c1', 5, 'long')]);
  await open([{ kind: 'session-proposal', id: 'c1', draft: child('c1', 5).draft, status: 'waiting' }, ...filler(200)], summaryOf({ id: 'long' }));
  assert.equal(box.querySelector('[data-proposal-id="c1"]'), null, 'out of the page at first');
  await act(async () => { button(box, tr()('session.proposalsOne')).click(); });
  await flush();
  assert.equal(document.activeElement, box.querySelector('[data-proposal-id="c1"]'));
});

test('a proposal with no card in the chat (history read again) is reached on its card after the last message', async () => {
  lists([routine('r1', 3)]);
  await open(filler(10));
  await act(async () => { button(box, tr()('session.proposalsOne')).click(); });
  await flush();
  const card = box.querySelector<HTMLElement>('[data-proposal-id="r1"]');
  assert.ok(card);
  assert.equal(document.activeElement, card);
});

test('launched, discarded or gone: the line goes by itself', async () => {
  lists([], [], [child('c1', 5)]);
  await open([{ kind: 'session-proposal', id: 'c1', draft: child('c1', 5).draft, status: 'waiting' }]);
  assert.ok(line());
  await act(async () => { sessionProposals.value = []; });
  await flush();
  assert.equal(line(), null);
});

test('the line and the cards agree: a card that can no longer be answered neither counts nor is a target', async () => {
  // c1 is still on the server's list a moment after its card said «Lanzada»; c2 is on the
  // chat as waiting but Battuta no longer has it (it restarted). Only r1 can be answered.
  lists([routine('r1', 9)], [], [child('c1', 1)]);
  await open([
    { kind: 'session-proposal', id: 'c1', draft: child('c1', 1).draft, status: 'launched' },
    { kind: 'session-proposal', id: 'c2', draft: child('c2', 0).draft, status: 'waiting' },
    { kind: 'proposal', id: 'r1', routine: routine('r1', 9).draft, status: 'waiting' },
  ]);
  assert.equal(text(line()!.querySelector('button')), tr()('session.proposalsOne'));
  for (const id of ['c1', 'c2']) {
    const card = box.querySelector(`[data-proposal-id="${id}"]`);
    assert.ok(card, `${id} is drawn`);
    assert.equal(card.querySelector(PRIMARY), null, `${id} has nothing to press`);
  }
  await act(async () => { button(box, tr()('session.proposalsOne')).click(); });
  await flush();
  assert.equal(document.activeElement, box.querySelector('[data-proposal-id="r1"]'), 'the jump goes to the card that can be answered');
  // Every card the line counts has its buttons.
  for (const p of pendingProposals(SID, [
    { kind: 'session-proposal', id: 'c1', draft: child('c1', 1).draft, status: 'launched' },
    { kind: 'proposal', id: 'r1', routine: routine('r1', 9).draft, status: 'waiting' },
  ])) assert.ok(box.querySelector(primaryIn(p.id)), `${p.id} can be answered`);
});

test('a module off: its proposals do not count', async () => {
  appState.value = stateOf({ lang: 'es', modules: { on: [], available: [] } as never });
  try {
    lists([routine('r1', 3)], [skill('k1', 2)], [child('c1', 5)]);
    await open([]);
    assert.equal(text(line()!.querySelector('button')), tr()('session.proposalsOne'), 'only the session proposal, which has no module');
  } finally {
    appState.value = stateOf({ lang: 'es' });
  }
});

test('in English', async () => {
  const { dictionaries } = await import('../src/shared/i18n/t.ts');
  const en = dictionaries.en as { session: Record<string, string> };
  const es = dictionaries.es as { session: Record<string, string> };
  assert.equal(en.session.proposalsOne, '1 proposal waits for your answer');
  assert.equal(en.session.proposalsMany, '{n} proposals wait for your answer');
  assert.equal(es.session.proposalsOne, '1 propuesta espera tu respuesta');
  assert.equal(es.session.proposalsMany, '{n} propuestas esperan tu respuesta');
});

test('the light on the card stays still when the system asks for less motion', async () => {
  const css = await readFile('web/styles/session.css', 'utf8');
  assert.match(css, /\.proposal-flash/);
  assert.match(css, /prefers-reduced-motion: reduce\)[^{]*\{[^}]*\.proposal-flash[^}]*animation: none/);
});

test('lists not read yet: the line counts the cards the chat shows waiting, as the cards do', async () => {
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  libraryView.value = null;
  sessionProposals.value = null;
  const items: ChatItem[] = [
    { kind: 'session-proposal', id: 'c1', draft: child('c1', 0).draft, status: 'waiting' },
    { kind: 'skill-proposal', id: 'k1', skill: skill('k1', 0).draft, status: 'waiting' },
    { kind: 'session-proposal', id: 'c2', draft: child('c2', 0).draft, status: 'discarded' },
  ];
  await act(async () => { render(null, box); });
  sessions.value = [summaryOf({ id: SID })];
  server.routes[`GET /api/sessions/${SID}`] = { summary: summaryOf({ id: SID }), items, seq: 1 };
  server.routes['GET /api/library'] = () => failure(500, 'down');
  await act(async () => { go('session', SID); });
  await act(async () => { render(h(SessionPane, { sessionId: SID, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
  assert.equal(libraryView.value, null, 'the Library could not be read');
  assert.equal(text(line()!.querySelector('button')), tr()('session.proposalsMany', { n: 2 }));
  for (const id of ['c1', 'k1']) assert.ok(box.querySelector(primaryIn(id)), `${id} looks answerable, and is counted`);
  await act(async () => { button(box, tr()('session.proposalsMany', { n: 2 })).click(); });
  await flush();
  assert.equal(document.activeElement, box.querySelector('[data-proposal-id="c1"]'), 'the first in the chat');
});

test('Biblioteca off: a skill card waiting in the chat has nothing to press, and does not count', async () => {
  appState.value = stateOf({ lang: 'es', modules: { on: ['routines'], available: [] } as never });
  try {
    lists([], [skill('k1', 2)]);
    await open([{ kind: 'skill-proposal', id: 'k1', skill: skill('k1', 2).draft, status: 'waiting' }]);
    assert.equal(line(), null);
    assert.ok(box.querySelector('[data-proposal-id="k1"]'), 'the card is still drawn');
    assert.equal(box.querySelector(primaryIn('k1')), null);
  } finally {
    appState.value = stateOf({ lang: 'es' });
  }
});

test('a second press lights the card again for the whole moment', async () => {
  lists([routine('r1', 3)]);
  await open([{ kind: 'proposal', id: 'r1', routine: routine('r1', 3).draft, status: 'waiting' }]);
  mock.timers.reset();
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  try {
    await act(async () => { button(box, tr()('session.proposalsOne')).click(); });
    mock.timers.tick(1500);
    await act(async () => { button(box, tr()('session.proposalsOne')).click(); });
    mock.timers.tick(1000);
    const card = box.querySelector('[data-proposal-id="r1"]')!;
    assert.ok(card.classList.contains('proposal-flash'), 'the first press does not cut the second short');
    mock.timers.tick(1500);
    assert.ok(!card.classList.contains('proposal-flash'));
  } finally {
    mock.timers.reset();
    mock.timers.enable({ apis: ['setInterval'] });
  }
});

test('the card the focus goes to has a name for a screen reader, and the line is announced', async () => {
  lists([], [], [child('c1', 5)]);
  await open([{ kind: 'session-proposal', id: 'c1', draft: child('c1', 5).draft, status: 'waiting' }]);
  const card = box.querySelector('[data-proposal-id="c1"]')!;
  assert.equal(card.getAttribute('role'), 'group');
  assert.equal(card.getAttribute('aria-label'), 'Hija c1');
  assert.equal(line()?.getAttribute('role'), 'status');
  await act(async () => { sessionProposals.value = []; });
  await flush();
  assert.equal(line(), null);
});

test('drawn in English', async () => {
  appState.value = stateOf({ lang: 'en' });
  try {
    lists([routine('r1', 3)], [], [child('c1', 5)]);
    await open([]);
    assert.equal(text(line()!.querySelector('button')), '2 proposals wait for your answer');
  } finally {
    appState.value = stateOf({ lang: 'es' });
  }
});
