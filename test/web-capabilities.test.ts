import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buttons, fakeServer, settle, stateOf, stubModule, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { SessionSummary } from '../src/shared/api.ts';

stubModule(
  '@xterm/xterm',
  `export class Terminal {
    constructor() { this.cols = 80; this.rows = 24; }
    loadAddon() {} open() {} focus() {} write() {} dispose() {}
    onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; }
  }`,
);
stubModule('@xterm/addon-fit', 'export class FitAddon { fit() {} }');
stubModule(
  '/web/src/lib/editor.ts',
  'export function createEditor() { return { setText() {}, goTo() {}, spot: () => ({ anchor: 0, head: 0, top: 0 }), destroy() {} }; } export function createMerge() { return { text: () => "", left: () => 0, now: () => ({}), destroy() {} }; }',
);

/**
 * The page offers what the session's assistant can do (spec 5): Remote Control's chip, the
 * context meter and «Cancelar» on a message on its way each ask the capability table sent with the
 * state, on top of the conditions they already had. The chip lives in `SessionPane`, the meter in
 * the session's `Composer` and «Cancelar» in the chat (`ChatView`, inside `SessionPane`). Drawn in jsdom
 * against a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/drafts/s1': undefined });
const { appState, t } = await import('../web/src/store.ts');
const { sessions, chats } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const { can } = await import('../web/src/assistants.ts');
const box = document.createElement('div');
document.body.append(box);
const tr = () => t.value;
const ALL = { remoteControl: true, contextUsage: true, cancelQueued: true, routines: true, handOff: true, plan: true, contextLimit: true, ultracode: true, effortExact: true };
const withTable = (caps: Partial<typeof ALL>) => { appState.value = stateOf({ lang: 'es', assistants: { 'claude-code': { ...ALL, ...caps } } }); };

async function flush() { for (let i = 0; i < 8; i++) await act(async () => { await settle(); }); }

afterEach(async () => {
  await act(async () => { render(null, box); });
  sessions.value = [];
  chats.value = {};
  server.calls.length = 0;
});

async function open(s: SessionSummary, items: ChatItem[] = []) {
  await act(async () => { render(null, box); });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items, seq: 1 };
  server.routes[`GET /api/sessions/${s.id}/automation`] = { sessionId: s.id, draft: null, creations: [] };
  await act(async () => {
    render(
      h(SessionPane, {
        sessionId: s.id,
        activeWork: null,
        workTabs: [],
        splitNarrow: true,
        onSelectWork: () => {},
        onOpenSession: () => {},
      }),
      box,
    );
  });
  await flush();
}

test('can(): the table decides; no table (an older server) keeps Claude Code\'s; no assistant is Claude Code\'s', () => {
  withTable({ remoteControl: false });
  assert.equal(can({ assistant: 'claude-code' }, 'remoteControl'), false);
  assert.equal(can({ assistant: 'claude-code' }, 'ultracode'), true);
  assert.equal(can({}, 'contextUsage'), true, 'a session without the field');
  assert.equal(can({ assistant: 'someone-else' }, 'contextUsage'), false, 'an assistant the table does not have');
  assert.equal(can({ assistant: 'someone-else' }, 'ultracode'), false, 'no row, no capability');
  appState.value = stateOf({ lang: 'es' });
  assert.equal(can({ assistant: 'claude-code' }, 'remoteControl'), true);
  assert.equal(can({ assistant: 'someone-else' }, 'remoteControl'), false);
});

test('Remote Control\'s chip, in the session header: shown with the capability and a link, hidden without either', async () => {
  const s = summaryOf({ id: 's1', remoteUrl: 'https://claude.ai/code/x' });
  withTable({});
  await open(s);
  assert.ok(text(box).includes(tr()('remote.on')), 'with both');
  withTable({ remoteControl: false });
  await open(s);
  assert.ok(!text(box).includes(tr()('remote.on')), 'the assistant cannot');
  withTable({});
  await open(summaryOf({ id: 's1', remoteUrl: null }));
  assert.ok(!text(box).includes(tr()('remote.on')), 'can, but it is not on: today\'s condition still holds');
});

test('«Cancelar» on a message on its way only where the assistant can take it back', async () => {
  const items: ChatItem[] = [{ kind: 'user', id: 'local-a', text: 'en camino', origin: 'human', pending: true }];
  const s = summaryOf({ id: 's1', state: 'running' });
  withTable({});
  await open(s, items);
  assert.ok(buttons(box).some((b) => text(b) === tr()('session.cancelMessage')));
  withTable({ cancelQueued: false });
  await open(s, items);
  assert.ok(!buttons(box).some((b) => text(b) === tr()('session.cancelMessage')));
});

test('the context meter, in the chat composer, only where the assistant reports it', async () => {
  server.routes['GET /api/sessions/s1/context'] = { context: { used: 50_000, max: 200_000, percent: 25 } };
  const draw = async (s: SessionSummary) => {
    await act(async () => { render(null, box); });
    await act(async () => { render(h(Composer, { mode: 'session', session: s, splitNarrow: true }), box); });
    await flush();
  };
  withTable({});
  await draw(summaryOf({ id: 's1', state: 'idle', lastTurnAt: 1 }));
  assert.ok(box.querySelector('.bt-ctx-meter'), 'shown');
  withTable({ contextUsage: false });
  await draw(summaryOf({ id: 's1', state: 'idle', lastTurnAt: 1 }));
  assert.equal(box.querySelector('.bt-ctx-meter'), null, 'hidden');
  // The capability does not override today's conditions: a closed session asks for no meter.
  withTable({});
  await draw(summaryOf({ id: 's1', state: 'closed', status: 'closed', lastTurnAt: 1 }));
  assert.equal(box.querySelector('.bt-ctx-meter'), null, 'closed: hidden even if it can');
});
