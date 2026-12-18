import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_STATE_ROUTES, fakeServer, settle, sseStream, stateOf, summaryOf } from './web-dom.ts';
import type { AppState, SessionSummary } from '../src/shared/api.ts';

/**
 * The browser notice of a draft's trial that asks a permission (web/src/events.ts): it is silent
 * only when the trial's card is really in sight in the session whose draft it runs; that session on
 * screen with the card away (another tab of the panel, Chat on a phone, scrolled off) still tells.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const streams: ReturnType<typeof sseStream>[] = [];
server.routes['GET /api/events'] = () => { const s = sseStream(); streams.push(s); return s.response; };
const stream = () => streams.at(-1)!;
const state: AppState = stateOf({ boot: 'boot-1', seq: 5, notifications: 'on' });
server.routes['GET /api/state'] = () => state;
const { connect, TRIAL_SIGHT_MS } = await import('../web/src/events.ts');
const { appState } = await import('../web/src/store.ts');

test('a trial\'s permission notice: told while its card is not in sight, silent once it is', async () => {
  const shown: { title: string; tag?: string }[] = [];
  class FakeNotification {
    static permission = 'granted';
    onclick?: () => void;
    title: string; tag?: string;
    constructor(title: string, o: { tag?: string }) { this.title = title; this.tag = o.tag; shown.push(this); }
    close() {}
  }
  Object.assign(window, { Notification: FakeNotification });
  Object.assign(globalThis, { Notification: FakeNotification });
  void connect();
  await settle();
  stream().send('hello', { seq: 5, boot: 'boot-1' });
  await settle();
  assert.equal(appState.value?.notifications, 'on');
  const ask = (id: string) => ({ id, ask: 'permission', toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: 1 }) as SessionSummary['asks'][number];
  stream().send('session', summaryOf({ id: 's1', updatedAt: 10 }), 6);
  stream().send('session', summaryOf({ id: 't1', updatedAt: 10, asks: [ask('a1'), ask('a2'), ask('a3')], automation: { role: 'trial', sessionId: 's1', kind: 'routine' } as never }), 7);
  location.hash = '#/session/s1';
  await settle();
  const rect = (top: number, bottom: number) => () => ({ x: 0, y: top, top, left: 0, bottom, right: 300, width: 300, height: bottom - top, toJSON() {} }) as DOMRect;
  const decided = () => new Promise<void>((r) => setTimeout(r, TRIAL_SIGHT_MS + 100));
  // The session whose draft it runs is on screen, but its card is not drawn (Chat, another tab).
  stream().send('notify', { sessionId: 't1', askId: 'a1', title: 'Prueba', body: 'Bash' }, 8);
  await settle();
  assert.deepEqual(shown.map((n) => n.tag), [], 'not decided before the card had time to come into view');
  await decided();
  assert.deepEqual(shown.map((n) => n.tag), ['a1'], 'told: the card is not in sight');
  // The card drawn, but scrolled out of the panel that clips it: still told.
  const panel = document.createElement('div');
  panel.style.overflow = 'auto';
  panel.getBoundingClientRect = rect(0, 100);
  const card = document.createElement('section');
  card.setAttribute('data-trial-session', 't1');
  card.getBoundingClientRect = rect(400, 600);
  panel.append(card);
  document.body.append(panel);
  stream().send('notify', { sessionId: 't1', askId: 'a2', title: 'Prueba', body: 'Bash' }, 9);
  await decided();
  assert.deepEqual(shown.map((n) => n.tag), ['a1', 'a2'], 'told: the card is outside the panel\'s view');
  // In the panel's view once the scroll ended: silent.
  card.getBoundingClientRect = rect(10, 90);
  stream().send('notify', { sessionId: 't1', askId: 'a3', title: 'Prueba', body: 'Bash' }, 10);
  await decided();
  assert.deepEqual(shown.map((n) => n.tag), ['a1', 'a2'], 'silent: the card is in sight');
  panel.remove();
});

test('bringing a card into view: without animation when the person asks for less motion', async () => {
  const { bringIntoView } = await import('../web/src/builder/trial-sight.ts');
  const card = document.createElement('section');
  card.tabIndex = -1;
  document.body.append(card);
  const seen: unknown[] = [];
  card.scrollIntoView = ((o?: unknown) => { seen.push(o); }) as never;
  const before = window.matchMedia;
  try {
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q })) as never;
    bringIntoView(card);
    window.matchMedia = ((q: string) => ({ matches: false, media: q })) as never;
    bringIntoView(card);
    assert.deepEqual(seen.map((o) => (o as { behavior: string }).behavior), ['auto', 'smooth']);
  } finally { window.matchMedia = before; card.remove(); }
});
