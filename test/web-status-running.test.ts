import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { claudeTool } from './claude-tool.ts';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * The line by the box does not say twice what the chat already shows: while the command that runs
 * is in sight in the chat (its row says «En marcha»), the line says only «Trabajando · 4:55». Out of
 * sight (scrolled up), or thinking with no command, it keeps the description. Pressing the line
 * takes the chat to the running command and unfolds it. The same for every assistant.
 */
mock.timers.enable({ apis: ['setInterval'] });

/** An IntersectionObserver the test drives: what is watched, and whether it is in sight. */
const watchers: { el: Element; cb: (entries: { target: Element; isIntersecting: boolean; intersectionRatio: number }[]) => void }[] = [];
class Watch {
  cb: (typeof watchers)[number]['cb'];
  constructor(cb: (typeof watchers)[number]['cb']) { this.cb = cb; }
  observe(el: Element) { watchers.push({ el, cb: this.cb }); }
  unobserve(el: Element) { const i = watchers.findIndex((w) => w.el === el && w.cb === this.cb); if (i >= 0) watchers.splice(i, 1); }
  disconnect() { for (let i = watchers.length - 1; i >= 0; i--) if (watchers[i]!.cb === this.cb) watchers.splice(i, 1); }
  takeRecords() { return []; }
}
const server = fakeServer(EMPTY_STATE_ROUTES);
(window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = Watch;
(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = Watch;
const { appState, t, go, now, chatAnchor, revealTool } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const DESC = 'Measure ratios and run the test under CPU load';
const input = { command: 'node --test test/ratios.test.ts', description: DESC };
const running: ChatItem = { kind: 'tool', id: 'b1', ...claudeTool('Bash', input), running: true };
const busy = (over: Partial<SessionSummary> = {}) => summaryOf({ id: 'run', state: 'running', busySince: now.value - 295_000, activity: { id: 'b1', ...claudeTool('Bash', input) }, ...over });

async function open(s: SessionSummary, items: ChatItem[]) {
  await act(async () => { render(null, box); });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items, seq: 1 };
  await act(async () => { go('session', s.id); });
  await settle();
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const work = () => box.querySelector('.status-row .status-work')!;
const row = () => box.querySelector('.chat [data-tool-id="b1"]');
/** The chat tells whether the running command's row is in sight. */
const sight = async (inView: boolean) => {
  const w = watchers.filter((x) => x.el === row()?.querySelector('.tool-row'));
  assert.ok(w.length, 'its row is watched, by its head line');
  await act(async () => { for (const x of w) x.cb([{ target: x.el, isIntersecting: inView, intersectionRatio: inView ? 1 : 0 }]); });
};

test('the running command in sight: the line says only «Trabajando · 4:55»', async () => {
  await open(busy(), [running]);
  assert.match(text(work()), new RegExp(DESC), 'until it is known to be in sight, the description');
  await sight(true);
  assert.equal(text(work().querySelector('.status-work-text')), tr('state.workingShort'));
  assert.equal(text(work().querySelector('.status-clock')), '· 4:55');
  assert.doesNotMatch(text(work()), new RegExp(DESC));
});

test('scrolled out of sight: the description comes back', async () => {
  await open(busy(), [running]);
  await sight(true);
  await sight(false);
  assert.match(text(work()), new RegExp(tr('session.workingLine', { what: DESC })));
});

test('thinking with no command: «Trabajando: Pensando», and nothing to press', async () => {
  await open(busy({ activity: null }), [running]);
  assert.match(text(work()), new RegExp(tr('session.workingLine', { what: tr('doing.thinking') })));
  assert.equal(work().getAttribute('aria-disabled'), 'true', 'off: no command to go to');
  await act(async () => { (work() as HTMLElement).click(); });
  assert.equal(revealTool.value, null);
});

test('the command ends with the focus on the line: the focus stays where it was', async () => {
  const s = busy();
  await open(s, [running]);
  const line = work() as HTMLElement;
  line.focus();
  await act(async () => { sessions.value = [{ ...s, activity: null }]; });
  assert.equal(work(), line, 'the same element');
  assert.equal(document.activeElement, line);
});

test('a new command already in sight: said short at once, never with its description for a moment', async () => {
  const real = Element.prototype.getBoundingClientRect;
  // A laid-out chat 500 px tall with every row inside it.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = this.classList.contains('chat') ? { top: 0, bottom: 500, height: 500 } : { top: 100, bottom: 130, height: 30 };
    return { ...box, left: 0, right: 600, width: 600, x: 0, y: box.top, toJSON() { return box; } } as DOMRect;
  };
  try {
    const s = busy();
    await open(s, [running]);
    assert.equal(text(work().querySelector('.status-work-text')), tr('state.workingShort'), 'measured at once');
    const next: ChatItem = { kind: 'tool', id: 'b2', ...claudeTool('Bash', { command: 'node b2.ts', description: 'Second' }), running: true };
    server.routes['GET /api/sessions/run'] = { summary: s, items: [{ ...running, running: false, result: { text: 'ok', isError: false } }, { kind: 'assistant', id: 'a#1', text: 'Y ahora la segunda.', streaming: false }, next], seq: 2 };
    const { loadChat } = await import('../web/src/sessions.ts');
    await act(async () => { await loadChat('run'); });
    const texts: string[] = [];
    const mo = new MutationObserver(() => { texts.push(text(box.querySelector('.status-row .status-work-text'))); });
    mo.observe(box, { subtree: true, childList: true, characterData: true });
    await act(async () => { sessions.value = [{ ...s, activity: { id: 'b2', ...claudeTool('Bash', { command: 'node b2.ts', description: 'Second' }) } }]; });
    for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
    mo.disconnect();
    assert.equal(text(work().querySelector('.status-work-text')), tr('state.workingShort'));
    assert.ok(!texts.some((x) => x.includes('Second')), 'its description never shows');
  } finally {
    Element.prototype.getBoundingClientRect = real;
  }
});

test('pressing the line takes the chat to the running command and unfolds it', async () => {
  await open(busy(), [{ kind: 'assistant', id: 'a#0', text: 'Mido.', streaming: false }, running]);
  assert.equal(work().tagName, 'BUTTON');
  assert.equal(work().getAttribute('aria-label'), `${tr('session.workingLine', { what: DESC })}. ${tr('session.toRunning')}`, 'its name says where it goes, never the ticking clock');
  const seen: (typeof chatAnchor.value)[] = [];
  const stop = chatAnchor.subscribe((v) => { seen.push(v); });
  await act(async () => { (work() as HTMLElement).click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  stop();
  assert.ok(seen.some((v) => v?.sessionId === 'run' && v.itemId === 'b1'), 'the chat goes to it');
  assert.ok(row()?.querySelector('.tool-out'), 'unfolded');
  assert.equal(revealTool.value, null, 'asked once, then forgotten');
});
