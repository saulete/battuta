import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import { ASSISTANTS } from '../src/shared/assistants.ts';
import type { AskView, SessionSummary } from '../src/shared/api.ts';

/**
 * The top of an open chat: nothing says «it finished» over the answer being read (what asks for
 * something stays), «···» always reaches Archivar and Borrar, and «Retomar» shows once.
 * Made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, now } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };

const setState = (lang: 'es' | 'en' = 'es', profile: 'development' | 'office' = 'development') => {
  const off = profile === 'office' ? ['vcs', 'worktrees', 'terminal'] : [];
  appState.value = stateOf({ lang, modules: { profile, start: profile, on: MODULES.map((m) => m.id).filter((m) => !off.includes(m)), ask: false } });
};

async function open(s: SessionSummary, others: SessionSummary[] = []): Promise<void> {
  sessions.value = [s, ...others];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
}
const close = () => act(async () => { render(null, box); });
const banners = () => text(box.querySelector('.bt-session-banners')!);
const buttons = (root: ParentNode, words: string) => [...root.querySelectorAll<HTMLElement>('button')].filter((b) => text(b) === words);
const label = (b: Element) => {
  const copy = b.cloneNode(true) as Element;
  copy.querySelector('.menu-note')?.remove();
  return text(copy);
};
const items = () => [...box.querySelectorAll<HTMLElement>('.ds-popover [role="menuitem"]')];
const item = (words: string) => items().find((b) => label(b) === words);
const labels = () => items().map(label);
const press = async (el: HTMLElement | null | undefined) => { assert.ok(el, 'something to press'); await act(async () => { el.click(); }); await flush(); };
const menu = () => press(box.querySelector<HTMLElement>('.bt-session-more-btn'));

const ended = (over: Partial<SessionSummary> = {}) => summaryOf({ id: 'e1', name: 'informe', unseen: true, lastTurnOk: true, lastTurnAt: now.value - 60_000, ...over });
const permission: AskView = { id: 'a1', ask: 'permission', toolName: 'Bash', input: { command: 'npm test' }, createdAt: 1 } as unknown as AskView;

test('a turn that ended well has no strip over the chat, with either assistant, in both languages and profiles', async () => {
  for (const assistant of ASSISTANTS) {
    for (const [lang, profile] of [['es', 'development'], ['en', 'office']] as const) {
      setState(lang, profile);
      await open(ended({ assistant }));
      assert.equal(banners(), '', `${assistant}, ${lang}, ${profile}`);
    }
  }
  setState();
  await close();
});

test('what asks for something keeps its strip: a turn that failed, one that was cut', async () => {
  setState();
  await open(ended({ lastTurnOk: false }));
  assert.ok(banners().includes('Esperando tu respuesta'), banners());
  assert.equal(buttons(box.querySelector('.bt-session-banners')!, 'Listo').length, 1);
  await open(ended({ interrupted: 'cut' as never, lastTurnOk: false }));
  assert.ok(banners().length > 0, 'the cut turn');
  assert.ok(!banners().includes('Esperando tu respuesta'));
  await close();
});

test('«Para luego» and «Listo» are in «···» while the turn is to see, and set it aside or end it', async () => {
  setState();
  server.routes['POST /api/sessions/e1/seen'] = { before: 1, unanswered: null };
  const calls = () => server.to('POST /api/sessions/e1/seen').map((c) => c.body as { left?: boolean });
  await open(ended());
  await menu();
  assert.ok(item('Para luego') && item('Listo'), labels().join(' | '));
  await press(item('Para luego'));
  assert.equal(calls().at(-1)?.left, true, 'set aside');
  await open(ended());
  await menu();
  await press(item('Listo'));
  assert.equal(calls().length, 2);
  assert.equal(calls().at(-1)?.left, undefined, 'done');
  // One finishing outside Battuta has them too, as its strip had.
  await open(ended({ state: 'orphan' }));
  await menu();
  assert.ok(item('Para luego') && item('Listo'), labels().join(' | '));
  // Read already, failed, or with a question open: the menu does not offer what does not apply.
  for (const s of [ended({ unseen: false }), ended({ lastTurnOk: false }), ended({ asks: [permission], state: 'requires_action' })]) {
    await open(s);
    await menu();
    assert.ok(!item('Para luego') && !item('Listo'), labels().join(' | '));
  }
  await close();
});

test('«···» shows working with others and Automatizar at once, with nothing to open first', async () => {
  setState();
  const s = summaryOf({ id: 'm1', name: 'informe' });
  await open(s, [summaryOf({ id: 'm2', name: 'otra' })]);
  await menu();
  const main = labels();
  for (const words of ['Que responda a otra sesión…', 'Coordinar otra sesión…', 'Convertir esta sesión en tarea', 'Proponme qué automatizar']) assert.ok(item(words), `${words}: ${main.join(' | ')}`);
  assert.deepEqual(main.slice(-3), ['Cerrar la sesión', 'Archivar', 'Borrar…']);
  // The list of sessions to answer to goes back to the menu.
  await press(item('Que responda a otra sesión…'));
  await press([...box.querySelectorAll<HTMLElement>('.ds-popover button')].find((x) => text(x) === 'Volver'));
  assert.deepEqual(labels(), main);
  await close();
});

test('the life of the session stays at the foot of «···», out of what scrolls', async () => {
  setState();
  await open(summaryOf({ id: 'm3' }));
  await menu();
  const foot = box.querySelector('.ds-popover .menu-foot');
  assert.ok(foot, 'the foot');
  assert.deepEqual([...foot.querySelectorAll('[role="menuitem"]')].map((b) => (b.firstChild?.textContent ?? '')), ['Cerrar la sesión', 'Archivar', 'Borrar…']);
  // A closed one: Archivar and Borrar, both of use.
  await open(summaryOf({ id: 'm4', status: 'closed', state: 'closed' }));
  await menu();
  assert.deepEqual([...box.querySelectorAll('.ds-popover .menu-foot [role="menuitem"]')].map((b) => (b.firstChild?.textContent ?? '')), ['Archivar', 'Borrar…']);
  await close();
});

test('a closed or archived session offers «Retomar» once on screen, and in «···»', async () => {
  setState();
  for (const status of ['closed', 'archived'] as const) {
    await open(summaryOf({ id: `r-${status}`, status, state: 'closed' }));
    assert.equal(buttons(box, 'Retomar').length, 1, status);
    await menu();
    assert.ok(item('Retomar'), status);
  }
  await close();
});

test('on a phone the header leaves its room to the state: «Buscar en el chat» is in «···»', async () => {
  setState();
  const before = window.matchMedia;
  try {
    await open(summaryOf({ id: 'p1' }));
    assert.ok(box.querySelector('.bt-session-find-btn'), 'a computer keeps the button');
    await open(summaryOf({ id: 'p4', state: 'requires_action', asks: [permission] }));
    assert.equal(text(box.querySelector('.bt-session-state')!), 'Te toca · pide permiso');
    await open(summaryOf({ id: 'p1' }));
    await menu();
    assert.ok(!item('Buscar en el chat'), 'and does not repeat it');
    window.matchMedia = ((q: string) => ({ matches: q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
    await open(summaryOf({ id: 'p2' }));
    assert.equal(box.querySelector('.bt-session-find-btn'), null);
    await menu();
    assert.ok(item('Buscar en el chat'), labels().join(' | '));
    // What it asks for is said whole: «Te toca» is the amber of the pill, its words the request's.
    await open(summaryOf({ id: 'p3', state: 'requires_action', asks: [permission] }));
    assert.equal(text(box.querySelector('.bt-session-state')!), 'Pide permiso');
  } finally {
    window.matchMedia = before;
  }
  await close();
});
