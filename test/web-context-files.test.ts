import { test, afterEach, mock } from 'node:test';
import { claudeTool } from './claude-tool.ts';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, stubModule, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';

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
 * What the old session panel kept of the work, in the redesign: the drawer of details does not
 * list the files the session wrote — what matters is in Entregables — and asks no generated-files
 * list; a message left scheduled is drawn above the composer, only when there is one.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/sessions/*/context': { context: null } });
const { appState, t } = await import('../web/src/store.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { DetailsDrawer } = await import('../web/src/shell/DetailsDrawer.tsx');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const tr = t.value;
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); }
afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  sessions.value = [];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
});

const edit = (path: string): ChatItem => ({ kind: 'tool', id: `e-${path}`, ...claudeTool('Edit', { file_path: path, old_string: 'a', new_string: 'b' }), running: false, result: { text: 'ok', isError: false } });
const s = () => summaryOf({ id: 's1', cwd: '/w/p', state: 'idle', lastTurnAt: 1 });

test('the drawer of details lists no «Ficheros que escribió» and asks for no generated files: that is in Entregables', async () => {
  await act(async () => {
    render(h(DetailsDrawer, { session: s(), open: true, onClose: () => {} }), box);
  });
  await flush();
  assert.ok(!(box.textContent ?? '').includes('Ficheros que escribió'));
  assert.equal(server.calls.filter((c) => c.path.includes('/generated')).length, 0, 'nothing asked for it');
});

test('a message left scheduled is drawn above the composer only when there is one', async () => {
  sessions.value = [s()];
  server.routes['GET /api/sessions/s1'] = { summary: s(), items: [edit('/w/p/src/f.ts')], seq: 1 };
  server.routes['GET /api/sessions/s1/automation'] = { sessionId: 's1', draft: null, creations: [] };
  await act(async () => {
    render(
      h(SessionPane, {
        sessionId: 's1',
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
  assert.equal(box.querySelector('.scheduled-card'), null, 'nothing scheduled: no card');
  assert.ok(!text(box).includes('revisa la CI'));

  routinesView.value = {
    routines: [],
    scheduled: [{ id: 'm1', sessionId: 's1', text: 'revisa la CI', at: Date.now() + 3_600_000, createdAt: 1, attempts: 0 }],
    proposals: [],
    attention: [],
  };
  await flush();
  const card = box.querySelector('.scheduled-card');
  assert.ok(card, 'the card, when it has something');
  assert.match(text(card), /revisa la CI/);
  assert.ok([...card!.querySelectorAll('button')].some((b) => text(b) === tr('routines.sendNow')), 'with «Enviar ahora»');
});
