import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runDot, stateDot } from '../web/src/session-order.ts';
import { scrollToShow } from '../web/src/tab-scroll.ts';
import { fakeServer, failure, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * Layout rules that the new shell still has: the chat failing loudly instead of staying empty, the
 * background strip out of what scrolls, a session fetching its chat each time it opens, one source
 * for every state dot, and the workspace tabs on a narrow screen. The old rail's drag and the
 * context panel's 4-column widths left with the old shell (spec 9.4), so their rules are not here.
 * What components draw is drawn in jsdom against a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, go, tab } = await import('../web/src/store.ts');
const { sessions, shownChats, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { sessionSub } = await import('../web/src/components/ProjectSessions.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function draw(node: Parameters<typeof render>[0]) {
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function clear() { await act(async () => { render(null, box); }); }
/** The session workspace on `s`, as #/session/<id> opens it in the new shell. */
async function openSession(s: SessionSummary) {
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await act(async () => { go('session', s.id); });
  await settle();
  await draw(h(SessionsWorkspace, {}));
}

test('a chat that cannot load says so instead of staying empty in silence', async () => {
  const s = summaryOf({ id: 's-fail', state: 'idle' });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = failure(500, 'internal');
  await act(async () => { go('session', s.id); });
  await settle();
  await draw(h(SessionsWorkspace, {}));
  assert.match(text(box), /No se pudo cargar la conversación/);
  assert.equal(box.querySelector('.spinner, .chat-loading'), null, 'not a load that never ends');
  await clear();
});

test('a block that cannot be saved leaves no rejection and keeps what the page asked', async () => {
  const { saveUiPrefs } = await import('../web/src/ui-prefs.ts');
  appState.value = stateOf({ lang: 'es' });
  server.routes['POST /api/ui'] = () => failure(500, 'boom');
  saveUiPrefs({ recents: { hours: 24 } });
  await settle();
  assert.equal(appState.value?.ui.recents?.hours, 24, 'the choice is not undone by the failed save');
  assert.equal(appState.value?.ui.sidebar.width, 250, 'and the other blocks stay');
});

test('«En segundo plano» sits above the chat, out of what scrolls: it never covers «Ver mensajes anteriores»', async () => {
  // The strip is the chat's sibling, right before its body, not a row inside its scroller (the older
  // messages' button, first in the scroller: test/answer-foot.test.ts).
  await openSession(summaryOf({ id: 's1', state: 'running', tasks: [{ id: 't1', description: 'npm test -- --watch', startedAt: 1 }] }));
  const strip = box.querySelector('.task-strip');
  assert.ok(strip, 'the strip is there');
  assert.ok(strip!.parentElement?.classList.contains('bt-session-banners'), 'in the banner block, above the chat');
  assert.ok(strip!.parentElement!.nextElementSibling?.classList.contains('bt-session-chat-body'), 'right before the chat body');
  assert.equal(box.querySelector('.chat .task-strip'), null);
  await clear();
  // Nothing takes the strip out of the flow, where it could lie over the chat.
  for (const f of ['web/src/shell/shared.css', 'web/styles/session.css', 'web/styles/mobile.css']) {
    for (const m of (await readFile(f, 'utf8')).matchAll(/[^}]*\.task-strip[^{]*\{([^}]*)\}/g)) {
      assert.doesNotMatch(m[1]!, /position:\s*(sticky|absolute|fixed)|margin-bottom:\s*-/, f);
    }
  }
});

test('a session fetches its chat each time it opens', async () => {
  const s = summaryOf({ id: 's3' });
  await openSession(s);
  assert.equal(server.to('GET /api/sessions/s3').length, 1);
  await clear();
  await act(async () => { go('your-turn'); });
  await settle();
  await openSession(s);
  assert.equal(server.to('GET /api/sessions/s3').length, 2);
  await clear();
});

test('a chat says it is on screen while its pane is drawn, wherever it is drawn: a refresh fetches it again', async () => {
  const s = summaryOf({ id: 's4', projectPath: '/p/demo' });
  await openSession(s);
  assert.deepEqual(shownChats(), ['s4']);
  await clear();
  assert.deepEqual(shownChats(), [], 'gone with its pane');
});

type Dotted = Parameters<typeof stateDot>[0];
const open = (state: Dotted['state'], more: Partial<Dotted> = {}): Dotted => ({ status: 'open', state, asks: [], unseen: false, interrupted: null, lastTurnOk: null, tasks: [], ...more });

test('«Acabando fuera» is a grey dot with a ring, not the blue of «trabajando», wherever it shows', async () => {
  // The dot each list draws for a session, from one place.
  assert.equal(stateDot(open('orphan')), 'dot-orphan');
  assert.equal(stateDot(open('running')), 'dot-running');
  assert.equal(stateDot(open('requires_action')), 'dot-running');
  assert.equal(stateDot(open('starting')), 'dot-starting');
  assert.equal(stateDot(open('idle')), 'dot-idle');
  assert.equal(stateDot(open('orphan', { interrupted: 'restart' as never })), 'dot-yours', 'Te toca first, as the lists order them');
  assert.equal(stateDot(open('orphan', { unseen: true })), 'dot-see', 'then a finished turn to see');
  assert.equal(stateDot(open('idle', { status: 'closed' })), 'dot-closed');
  // En marcha: a turn pulses; one finishing outside does not.
  assert.equal(runDot({ state: 'running' }), 'dot-running pulse');
  assert.equal(runDot({ state: 'orphan' }), 'dot-orphan');
  // And that dot is grey with a ring, out of the blue ones.
  const app = await readFile('web/src/shell/shared.css', 'utf8');
  const accent = /\n(\.dot-running[^{]*)\{ background: var\(--brand-accent\); \}/.exec(app)?.[1] ?? '';
  assert.ok(accent, 'the blue dots are there');
  assert.doesNotMatch(accent, /dot-orphan/);
  assert.match(app, /\n\.dot-orphan \{ background: var\(--s-muted\); outline: 1\.5px solid var\(--s-muted\); outline-offset: 1\.5px; \}/);
  // A routine's run in a project takes it too, with its words.
  const run = summaryOf({ id: 'r1', origin: 'routine', state: 'orphan', createdAt: Date.now() });
  assert.deepEqual(sessionSub(run, [run]), { sub: `${tr('projects.runToday')} · ${tr('rail.state.orphan')}`, dot: 'dot-orphan' });
  assert.equal(sessionSub({ ...run, state: 'running' }, [run]).dot, 'dot-running');
  assert.deepEqual(sessionSub({ ...run, state: 'idle', unseen: true }, [run]), { sub: `${tr('projects.runToday')} · ${tr('rail.state.see')}`, dot: 'dot-see' });
  assert.deepEqual(sessionSub({ ...run, state: 'idle', unseen: true, lastTurnOk: false }, [run]), { sub: `${tr('projects.runToday')} · ${tr('rail.state.yours')}`, dot: 'dot-yours' });
  assert.match(sessionSub({ ...run, state: 'idle', unseen: true, withoutSettings: true }, [run]).sub, new RegExp(tr('folderTrust.routineMark')), 'a launch without its folder settings says so in the list');
});

test('on the phone the open tab of a bar wider than the screen is scrolled into view', async () => {
  const bar = { left: 12, right: 308 };
  // Already whole in view: no move.
  assert.equal(scrollToShow(bar, { left: 20, right: 90 }, 0), 0);
  // Cut on the right: the least move, with 8 px of room.
  assert.equal(scrollToShow(bar, { left: 250, right: 340 }, 0), 40);
  // Cut on the left (the bar was slid): back, never past the start.
  assert.equal(scrollToShow(bar, { left: -30, right: 40 }, 60), 10);
  assert.equal(scrollToShow(bar, { left: 4, right: 60 }, 5), 0);
  // At 320 px nothing goes past its card: «Pedir a … que haga el commit» wraps; in the header's
  // git panel, a long branch name breaks rather than widen it.
  const session = await readFile('web/styles/session.css', 'utf8');
  assert.match(session, /\n\.git-pill-note \{[^}]*overflow-wrap: anywhere;/);
  assert.match(session, /\n\.git-left \{ min-width: 0; \}\n\.git-ask-commit \{ max-width: 100%; \}/);
});

// The rename box takes the room left on its line and shrinks with it; when it does not fit, it
// goes to a line of its own instead of painting over the chips beside it.
test('the rename box shrinks with the header row and never overflows it', async () => {
  const session = await readFile('web/styles/session.css', 'utf8');
  const app = await readFile('web/src/shell/shared.css', 'utf8');
  const rule = (css: string, sel: string) => css.split('\n').find((l) => l.startsWith(`${sel} {`)) ?? '';
  assert.match(rule(session, '.rename'), /flex-wrap: wrap/);
  assert.match(rule(session, '.rename'), /flex: 1 1 16rem/);
  assert.match(rule(session, '.rename'), /max-width: 100%/);
  const input = rule(session, '.rename .ds-input');
  assert.doesNotMatch(input, /width: 18rem/, 'no fixed width');
  assert.match(input, /flex: 1 1 10rem/);
  assert.match(input, /min-width: 0/);
  assert.match(rule(session, '.rename .ds-btn'), /flex: none/);
  assert.equal(rule(app, '.rename'), '', 'one rule for the box, in session.css');
});

test('a toast sits above the session\'s box, so it never covers «Enviar»', async () => {
  const app = await readFile('web/src/shell/shared.css', 'utf8');
  const composer = await readFile('web/src/components/composer/ComposerFrame.tsx', 'utf8');
  assert.match(composer, /class="bt-composer-bar"/, 'the box\'s bar, as drawn');
  assert.match(app, /body:has\(\.bt-composer-bar\) \.toast \{ bottom: /, 'the toast looks for that bar');
  assert.doesNotMatch(app, /:has\(\.composer-bar\)/, 'not for the old one, which is gone');
});

test('on a sheet only the first heading loses its top margin; a later h1 keeps its room', async () => {
  const session = await readFile('web/styles/session.css', 'utf8');
  const rule = (sel: string) => session.split('\n').find((l) => l.startsWith(`${sel} {`)) ?? '';
  assert.match(rule('.files-main .ds-reading .doc h1'), /margin: 1\.9em 0 \.55em/, 'an h1 has room above it, as h2 does');
  assert.match(rule('.files-main .ds-reading .doc h1:first-child'), /margin-top: 0/, 'except the first');
});
