import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer, settle, stateOf, text } from './web-dom.ts';
import * as preact from 'preact';
import { act } from 'preact/test-utils';
import type { ActivityActor, ActivityView } from '../src/shared/activity.ts';

/**
 * Actividad in jsdom: the lanes view with a synthetic model, filters, a signal that
 * filters, selection and «Ver en el chat». The activity route is the only network it needs.
 */
const T0 = Date.parse('2026-11-12T11:00:00Z');
const actor = (id: string, kind: ActivityActor['kind'], name: string, from: number, to: number): ActivityActor => ({
  id, kind, name, depth: kind === 'agent' ? 2 : kind === 'session' ? 1 : 0, from, to, durationMs: to - from,
  status: 'done', counts: { skills: 0, hooks: 0, tools: 0, messages: 0 }, tokens: { input: 10, output: 2, cacheRead: 0, cacheCreation: 0 },
});
const view = (): ActivityView => ({
  sessionId: 's1', revision: 'r1', generatedAt: T0, range: { from: T0, to: T0 + 600_000 },
  coverage: { complete: true, sources: 1 },
  totals: { skills: 2, subagents: 1, hooks: 2, messages: 2, durationMs: 600_000, tokens: { input: 10, output: 2, cacheRead: 0, cacheCreation: 0 }, errors: 1, permissions: 0, battutaHooks: 1 },
  actors: [actor('you', 'you', 'you', T0, T0 + 600_000), actor('session', 'session', 'session', T0, T0 + 600_000), actor('agent:a1', 'agent', 'revisor', T0 + 90_000, T0 + 300_000)],
  events: [
    { id: 'm1', kind: 'message', actorId: 'you', at: T0, text: 'Revisa el cambio', origin: 'human', messageId: 'msg1', turn: 1 },
    { id: 'm2', kind: 'message', actorId: 'you', at: T0 + 30_000, text: 'La sesión «Otra» (que te responde) ha terminado: hecho.', origin: 'peer', messageId: 'msg2', turn: null },
    { id: 's1', kind: 'skill', actorId: 'session', at: T0 + 60_000, name: 'code-review', fullName: 'superpowers:code-review', toolUseId: 't1', turn: 1, tokens: { input: 10, output: 2, cacheRead: 0, cacheCreation: 0 }, tokensScope: 'message' },
    { id: 'a1', kind: 'agent', actorId: 'session', at: T0 + 90_000, agentType: 'general-purpose', description: 'revisor', toolUseId: 'agent1', turn: 1 },
    { id: 'h1', kind: 'hook', actorId: 'session', at: T0 + 90_000, hookEvent: 'PreToolUse', hookName: 'guard', command: 'guard.js', durationMs: 5000, status: 'timeout', toolUseId: 't1', turn: 1 },
    { id: 'b1', kind: 'hook', actorId: 'session', at: T0 + 95_000, hookEvent: 'Stop', hookName: 'callback', command: 'callback', durationMs: 5, status: 'ok', owner: 'battuta', turn: 1 },
    { id: 's2', kind: 'skill', actorId: 'agent:a1', at: T0 + 120_000, name: 'code-review', fullName: 'superpowers:code-review', toolUseId: 't2', parentToolUseId: 'agent1', turn: 1 },
    { id: 'e1', kind: 'error', actorId: 'session', at: T0 + 100_000, message: 'Boom: la llamada falló', source: 'tool', errorKind: 'tool', turn: 1 },
  ],
  turns: [{ index: 1, start: T0, end: T0 + 600_000, messageId: 'msg1', text: 'Revisa el cambio', origin: 'human', actorId: 'you', tokens: { input: 10, output: 2, cacheRead: 0, cacheCreation: 0 } }],
  signals: [{
    id: 'slow-hook:h1', kind: 'slow-hook', severity: 'bad', at: T0 + 90_000,
    titleKey: 'activity.signals.slowHook.title', detailKey: 'activity.signals.hookGroup.detail',
    params: { event: 'PreToolUse', name: 'guard', duration: 5000, status: 'timeout' }, eventIds: ['h1'], actorId: 'session',
    action: { kind: 'filter', types: ['hook'], actorId: 'session', from: T0 + 30_000, to: T0 + 150_000 },
  }, {
    id: 'slow-hook:b1', kind: 'slow-hook', severity: 'warn', at: T0 + 95_000,
    titleKey: 'activity.signals.slowHook.title', detailKey: 'activity.signals.hookGroup.detail',
    params: { event: 'Stop', name: 'callback', duration: 5, status: 'ok', count: 1 }, eventIds: ['b1'], actorId: 'session',
    action: { kind: 'filter', types: ['hook'], actorId: 'session', from: T0 + 60_000, to: T0 + 120_000 },
  }],
  highlights: [{
    id: 'top-skill', kind: 'top-skill', at: T0 + 60_000,
    titleKey: 'activity.highlights.topSkill.title', detailKey: 'activity.highlights.topSkill.detail',
    params: { name: 'code-review', count: 2 }, eventIds: ['s1', 's2'], actorId: 'session',
  }],
  refresh: { mode: 'manual', afterMs: 0 },
});

const server = fakeServer({ 'GET /api/sessions/s1/activity': view() });
const { appState, chatAnchor } = await import('../web/src/store.ts');
const { ActivityPanel } = await import('../web/src/panels/ActivityPanel.tsx');
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); }

/**
 * The Actividad tab on a clock the test moves: every ask, last ask and announcement waits for
 * `advance`, never for the real clock, so a busy machine cannot make a step early or late.
 */
async function withFakeClock(fn: (advance: (ms: number) => Promise<void>) => Promise<void>): Promise<void> {
  const { liveClock } = await import('../web/src/activity-live.ts');
  const saved = { ...liveClock };
  let t = T0 + 1_000_000;
  let next = 1;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  Object.assign(liveClock, {
    now: () => t,
    set: (f: () => void, ms: number) => { const id = next++; timers.push({ at: t + Math.max(0, ms), fn: f, id }); return id; },
    clear: (id: unknown) => { timers = timers.filter((x) => x.id !== id); },
  });
  const advance = async (ms: number) => {
    const end = t + ms;
    await flush();
    for (;;) {
      const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      timers = timers.filter((x) => x !== due);
      t = due.at;
      await act(async () => { due.fn(); });
      await flush();
    }
    t = end;
    await flush();
  };
  try {
    await fn(advance);
  } finally {
    // Unmounted on this clock, so the panel's clean-up clears the timers it set here.
    await act(async () => { preact.render(null, box); });
    Object.assign(liveClock, saved);
  }
}
afterEach(async () => { await act(async () => { preact.render(null, box); }); server.calls.length = 0; chatAnchor.value = null; });

test('Actividad draws the lanes, filters, pins a detail and selects', async () => {
  await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1' }), box); });
  await flush();
  assert.equal(box.querySelector('.act-panel')!.getAttribute('aria-label'), 'Actividad');
  assert.match(text(box), /code-review/);
  assert.match(text(box), /revisor/);
  assert.match(text(box), /El hook PreToolUse tardó 5,0 s/);

  // A type chip isolates that type; pressed again, it goes back to Todo.
  const skillsChip = box.querySelector<HTMLButtonElement>('.act-fchip[data-filter="skill"]')!;
  await act(async () => { skillsChip.click(); });
  await flush();
  assert.ok(box.querySelectorAll('.act-chip.skill').length > 0);
  assert.equal(box.querySelectorAll('.act-hook').length, 0, 'only skills are shown');
  await act(async () => { skillsChip.click(); });
  await flush();
  assert.ok(box.querySelectorAll('.act-hook').length > 0, 'Todo is back');

  // An error is a small mark on the sub-line, not a top-level chip, and its message can be read.
  const error = box.querySelector<HTMLButtonElement>('.act-error.tool')!;
  assert.ok(error, 'the error has a mark');
  await act(async () => { error.click(); });
  await flush();
  assert.match(text(box.querySelector('.act-tip')!), /Boom/);
  await act(async () => { (box.querySelector('.act-tip .act-x') as HTMLButtonElement).click(); });
  await flush();

  // A forwarded answer is a message with its own icon, not a numbered turn.
  assert.ok(box.querySelector('.act-msg.peer'), 'the peer notice has its own icon');
  assert.equal(box.querySelectorAll('.act-turnband').length, 1, 'only the human message opens a band');

  // Battuta's own hook is hidden by default and comes back with the switch; the figure follows.
  assert.equal(box.querySelectorAll('.act-hook').length, 1, 'only the important hook is painted');
  assert.doesNotMatch(text(box), /El hook Stop/, 'a card about a hidden Battuta hook is not shown');
  assert.match(text(box.querySelector('.act-fchip')!), /7/, 'Todo counts the paintable events');
  const battuta = [...box.querySelectorAll<HTMLButtonElement>('.act-tool')].find((b) => b.getAttribute('aria-label') === 'Hooks de Battuta')!;
  assert.equal(battuta.getAttribute('aria-pressed'), 'false');
  await act(async () => { battuta.click(); });
  await flush();
  assert.equal(battuta.getAttribute('aria-pressed'), 'true');
  assert.ok(box.querySelector('.act-hookgroup.battuta'), 'the Battuta hook appears, folded as a group');
  assert.match(text(box), /El hook Stop/, 'the card comes back with the switch');
  assert.match(text(box.querySelector('.act-fchip')!), /8/);
  await act(async () => { battuta.click(); });
  await flush();

  // The errors chip filters them in and out like any other type.
  const errorChip = box.querySelector<HTMLButtonElement>('.act-fchip[data-filter="error"]')!;
  await act(async () => { errorChip.click(); });
  await flush();
  assert.ok(box.querySelector('.act-error'), 'the error is still there');
  assert.equal(box.querySelectorAll('.act-chip.skill').length, 0, 'skills are filtered out');
  await act(async () => { (box.querySelector('.act-fchip[data-filter="error"]') as HTMLButtonElement).click(); });
  await flush();

  // The signal filters the lanes to hooks of that actor and opens the window.
  const card = box.querySelector<HTMLButtonElement>('.act-card.bad')!;
  await act(async () => { card.click(); });
  await flush();
  assert.match(text(box), /Ventana:/);
  assert.equal(box.querySelectorAll('.act-chip.skill').length, 0, 'skills are filtered out');
  assert.equal(box.querySelector('.act-now'), null, 'a stopped session keeps today’s view: no «go to now»');
  assert.equal(box.querySelector('.act-live'), null, 'nor «live»');
  assert.equal((box.querySelector<HTMLSelectElement>('.act-select')!).value, 'session');
  assert.ok(box.querySelector('.act-select')!.classList.contains('ds-select'), 'the actor filter is the design Select');

  // All again, then a skill: its detail and «Ver en el chat».
  const all = [...box.querySelectorAll<HTMLButtonElement>('.act-fchip')].find((b) => text(b).startsWith('Todo'))!;
  await act(async () => { all.click(); });
  await flush();
  const skill = box.querySelector<HTMLButtonElement>('.act-chip.skill')!;
  await act(async () => { skill.click(); });
  await flush();
  const tip = box.querySelector('.act-tip')!;
  assert.match(text(tip), /code-review/);
  assert.match(text(tip), /Ver en el chat/);
  const go = [...tip.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes('Ver en el chat'))!;
  await act(async () => { go.click(); });
  await flush();
  assert.equal(location.hash, '#/session/s1');
  assert.deepEqual(chatAnchor.value, { sessionId: 's1', itemId: 't1' });

  // Refresh asks again.
  const before = server.calls.filter((c) => c.path === '/api/sessions/s1/activity').length;
  const refresh = [...box.querySelectorAll<HTMLButtonElement>('.act-tool')].find((b) => b.getAttribute('aria-label') === 'Actualizar')!;
  await act(async () => { refresh.click(); });
  await flush();
  assert.ok(server.calls.filter((c) => c.path === '/api/sessions/s1/activity').length > before);
});

test('the stat chips say the short text on one line, with the base only in the title', async () => {
  await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1', costUsd: 4.2 }), box); });
  await flush();
  const time = [...box.querySelectorAll<HTMLElement>('.act-stat.time')];
  const [duration, tokens, cost] = time;
  assert.ok(duration && tokens && cost);
  assert.equal(text(duration.querySelector('b')!), '10 min');
  assert.equal(duration.querySelector('span')!.textContent, '', 'no «de sesión»');
  assert.doesNotMatch(text(duration), /de sesión/);
  assert.equal(text(tokens.querySelector('b')!), '12');
  assert.equal(text(tokens.querySelector('span')!), 'tokens', 'no « · sesión + subagentes»');
  assert.match(tokens.getAttribute('title')!, /sesión \+ subagentes/, 'the base stays in the title');
  assert.equal(text(cost.querySelector('b')!), '4,20 $');
  assert.equal(text(cost.querySelector('span')!), 'coste');
  for (const chip of box.querySelectorAll<HTMLElement>('.act-stat')) {
    assert.doesNotMatch(chip.textContent ?? '', /\n/, 'the chip is one line');
  }
  // The stylesheet keeps the row and every chip on one line, ellipsis on the label.
  const css = await readFile(new URL('../web/styles/activity.css', import.meta.url), 'utf8');
  assert.match(css, /\.act-stats \{[^}]*flex-wrap: nowrap/);
  assert.match(css, /\.act-stat \{[^}]*white-space: nowrap/);
  assert.match(css, /\.act-stat span \{[^}]*text-overflow: ellipsis/);
});

test('the detail opens on click, stays pinned and closes with x, Escape or a click outside', async () => {
  await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1' }), box); });
  await flush();
  const chip = box.querySelector<HTMLButtonElement>('.act-chip.skill')!;
  // Hovering never opens anything; the browser title is all there is.
  await act(async () => { chip.dispatchEvent(new MouseEvent('mouseenter')); chip.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
  await flush();
  assert.equal(box.querySelector('.act-tip'), null, 'hover does not open the card');
  // A click pins it, and the pointer leaving the chip does not close it.
  await act(async () => { chip.click(); });
  await flush();
  const tip = box.querySelector<HTMLElement>('.act-tip')!;
  assert.ok(tip, 'the click opens the card');
  assert.equal(tip.getAttribute('role'), 'dialog');
  assert.match(text(tip), /code-review/);
  await act(async () => { chip.dispatchEvent(new MouseEvent('mouseleave')); });
  await flush();
  assert.equal(box.querySelector('.act-tip'), tip, 'the card stays after the pointer leaves');
  // Escape closes it and the focus goes back to the chip that opened it.
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await flush();
  assert.equal(box.querySelector('.act-tip'), null);
  assert.equal(document.activeElement, chip, 'Escape returns the focus to the chip');
  // × closes it too.
  await act(async () => { chip.click(); });
  await flush();
  await act(async () => { (box.querySelector('.act-tip .act-x') as HTMLButtonElement).click(); });
  await flush();
  assert.equal(box.querySelector('.act-tip'), null);
  // A click outside closes it, but one inside (a link) does not.
  await act(async () => { chip.click(); });
  await flush();
  await act(async () => { box.querySelector('.act-tip .act-tip-head')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  await flush();
  assert.ok(box.querySelector('.act-tip'), 'a click inside the card does not close it');
  await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  await flush();
  assert.equal(box.querySelector('.act-tip'), null, 'a click outside closes it');
});

test('Enter opens the pinned card', async () => {
  await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1' }), box); });
  await flush();
  const chip = box.querySelector<HTMLButtonElement>('.act-chip.skill')!;
  chip.focus();
  await act(async () => { chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await flush();
  assert.ok(box.querySelector('.act-tip'), 'Enter opens the card');
});

test('Ampliar hides the page chrome, focuses Salir, and Escape comes back to the button', async () => {
  const seen: boolean[] = [];
  await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1', name: 'prueba', onAmplified: (v: boolean) => seen.push(v) }), box); });
  await flush();
  const amp = box.querySelector<HTMLButtonElement>('.act-amplify')!;
  assert.equal(amp.getAttribute('aria-expanded'), 'false');
  await act(async () => { amp.click(); });
  await flush();
  const panel = box.querySelector('.act-panel')!;
  assert.ok(panel.classList.contains('act-amplified'));
  assert.equal(amp.getAttribute('aria-expanded'), 'true');
  assert.match(text(box.querySelector('.act-ampbar')!), /prueba/);
  assert.equal(document.activeElement, box.querySelector('.act-exit'), 'Salir takes the focus');
  assert.ok(box.querySelectorAll('.act-lane').length > 0, 'the lanes are all still there');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await flush();
  assert.ok(!panel.classList.contains('act-amplified'));
  assert.equal(amp.getAttribute('aria-expanded'), 'false');
  assert.equal(document.activeElement, amp, 'the focus comes back to Ampliar');
  assert.deepEqual(seen, [true, false]);
});

test('Escape closes the card first and only then leaves Ampliar', async () => {
  await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1' }), box); });
  await flush();
  await act(async () => { (box.querySelector('.act-amplify') as HTMLButtonElement).click(); });
  await flush();
  await act(async () => { (box.querySelector<HTMLButtonElement>('.act-chip.skill'))!.click(); });
  await flush();
  assert.ok(box.querySelector('.act-tip'));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await flush();
  assert.equal(box.querySelector('.act-tip'), null, 'the card closes first');
  assert.ok(box.querySelector('.act-panel')!.classList.contains('act-amplified'), 'and the view stays expanded');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await flush();
  assert.ok(!box.querySelector('.act-panel')!.classList.contains('act-amplified'), 'the second Escape leaves');
});

test('one scroller, a sticky axis and labels, a track for every lane, one line per row', async () => {
  await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1' }), box); });
  await flush();
  const timeline = box.querySelector('.act-timeline')!;
  assert.ok(timeline.querySelector('.act-heads'), 'the labels live in the scroller');
  assert.ok(timeline.querySelector('.act-scroll'), 'and so do the tracks');
  assert.equal(timeline.querySelectorAll('.act-scroll').length, 1, 'there is one scroll container');
  assert.ok(timeline.querySelector('.act-axis')!.closest('.act-scroll'), 'the axis is inside it, and sticks');
  assert.equal(box.querySelectorAll('.act-headrow').length, box.querySelectorAll('.act-lane').length, 'a label per lane');
  for (const lane of box.querySelectorAll('.act-lane')) assert.ok(lane.querySelector('.act-track'), 'every lane paints a track');
  assert.ok(box.querySelector('.act-cards.compact'), 'the signals start on one row');
  const css = await readFile(new URL('../web/styles/activity.css', import.meta.url), 'utf8');
  assert.match(css, /\.act-timeline \{[^}]*overflow: auto/);
  assert.match(css, /\.act-heads \{[^}]*position: sticky/);
  assert.match(css, /\.act-axis \{[^}]*position: sticky/);
  assert.match(css, /\.act-scroll \{[^}]*overflow: visible/);
  assert.doesNotMatch(css, /\.act-inner \{[^}]*height: 100%/);
  assert.match(css, /\.act-bar \{[^}]*flex-wrap: nowrap/);
  assert.match(css, /\.act-fchips \{[^}]*flex-wrap: nowrap/);
  assert.match(css, /\.act-cards\.compact \{[^}]*repeat\(5/);
});

test('while the session works, what it does comes in by itself; a person who moved keeps the view', async () => {
  // The server's side: r1 first, then two deltas as the session works, then nothing new.
  const base = { ...view(), refresh: { mode: 'auto' as const, afterMs: 5 } };
  const { events: _all, ...rest } = base;
  const later = (rev: string, prev: string, id: string, name: string, at: number) => ({
    ...rest, revision: rev, range: { from: T0, to: at }, delta: true, base: prev, remove: [],
    upsert: [{ id, kind: 'skill', actorId: 'session', at, name, fullName: name, toolUseId: id, turn: 1 }],
  });
  const answers: Record<string, unknown> = {
    r1: later('r2', 'r1', 'live1', 'simplify', T0 + 700_000),
    r2: later('r3', 'r2', 'live2', 'brainstorming', T0 + 800_000),
  };
  const key = 'GET /api/sessions/s1/activity';
  const before = server.routes[key];
  server.routes[key] = (c: { query: URLSearchParams }) => {
    const since = c.query.get('since');
    if (since === null) return base;
    return answers[since] ?? { unchanged: true, revision: since };
  };
  const { pulse, pulseAll } = await import('../web/src/session-pulse.ts');
  try { await withFakeClock(async (advance) => {
    // Past the gap the view asks for (afterMs), on the test's clock.
    const wait = () => advance(10);
    await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1' }), box); });
    await flush();
    assert.ok(box.querySelector('.act-live'), 'it says it is following the session');
    assert.ok(text(box.querySelector('.act-live .sr-only')), 'and says what that means to a screen reader');
    assert.equal(box.querySelector('.act-now'), null, 'following: no «go to now»');
    // A chat event of this session: the tab asks for what changed since r1, without reloading.
    await act(async () => { pulse('s1'); });
    await wait();
    assert.ok(server.calls.some((c) => c.path === '/api/sessions/s1/activity' && c.query.get('since') === 'r1'));
    assert.match(text(box), /simplify/, 'the new skill is in the lanes');
    assert.equal(box.querySelectorAll('.act-chip.skill').length, 3);

    // The person zooms in: from now on the view is theirs.
    await act(async () => { (box.querySelector('.act-zoom button:last-child') as HTMLButtonElement).click(); });
    await flush();
    await act(async () => { pulse('s1'); });
    await wait();
    assert.doesNotMatch(text(box.querySelector('.act-lanes')!), /brainstorming/, 'the view did not move to the new event');
    const now = box.querySelector<HTMLButtonElement>('.act-now');
    assert.ok(now, '«go to now» is offered');
    await act(async () => { now.click(); });
    await flush();
    assert.match(text(box.querySelector('.act-lanes')!), /brainstorming/, 'back to now, the new event is there');
    assert.equal(box.querySelector('.act-now'), null);
    assert.equal(document.activeElement, box.querySelector('.act-timeline'), 'the focus goes to the timeline, not lost with the button');

    // A pulse of another session asks nothing.
    const asked = server.calls.length;
    await act(async () => { pulse('other'); });
    await wait();
    assert.equal(server.calls.length, asked);
    // After a reconnection or a restart every view that follows a session asks again.
    await act(async () => { pulseAll(); });
    await wait();
    assert.ok(server.calls.length > asked, 'a reconnection asks for what was missed');
    // The news is said politely, never on every event.
    assert.ok(box.querySelector('.act-panel [aria-live="polite"]'), 'a polite live region');
  }); } finally {
    server.routes[key] = before;
  }
});

test('after it stops, one or two last asks catch what Stop hooks write; the news is said even if nothing else comes', async () => {
  // The tab's real timings, on the test's clock: last asks at 2 s and 10 s, news at most every 15 s.
  const { liveTiming } = await import('../web/src/activity-live.ts');
  assert.deepEqual({ tailMs: liveTiming.tailMs, announceMs: liveTiming.announceMs }, { tailMs: [2000, 10_000], announceMs: 15_000 });
  const base = { ...view(), refresh: { mode: 'auto' as const, afterMs: 5 } };
  const { events: _all, ...rest } = base;
  const skillAt = (id: string, at: number) => ({ id, kind: 'skill', actorId: 'session', at, name: id, fullName: id, toolUseId: id, turn: 1 });
  const answers: Record<string, unknown> = {
    // The turn ends: the view says it stopped.
    r1: { ...rest, revision: 'r2', refresh: { mode: 'manual', afterMs: 0 }, delta: true, base: 'r1', remove: [], upsert: [skillAt('last-step', T0 + 500_000)] },
    // Written by the Stop hooks after it stopped: nothing pulses for them.
    r2: { ...rest, revision: 'r3', refresh: { mode: 'manual', afterMs: 0 }, delta: true, base: 'r2', remove: [], upsert: [skillAt('stop-one', T0 + 510_000), skillAt('stop-two', T0 + 520_000)] },
  };
  const key = 'GET /api/sessions/s1/activity';
  const before = server.routes[key];
  server.routes[key] = (c: { query: URLSearchParams }) => {
    const since = c.query.get('since');
    if (since === null) return base;
    return answers[since] ?? { unchanged: true, revision: since };
  };
  const asked = (since: string) => server.calls.filter((c) => c.path === '/api/sessions/s1/activity' && c.query.get('since') === since).length;
  const { pulse } = await import('../web/src/session-pulse.ts');
  try { await withFakeClock(async (advance) => {
    await act(async () => { preact.render(preact.h(ActivityPanel, { id: 's1' }), box); });
    await flush();
    await act(async () => { pulse('s1'); });
    await advance(5);
    assert.match(text(box.querySelector('.act-lanes')!), /last-step/);
    const region = box.querySelector('.act-panel [aria-live="polite"]')!;
    assert.match(text(region), /1/, 'the first news is said at once');
    assert.equal(box.querySelector('.act-live'), null, 'stopped: no longer live');
    assert.equal(asked('r2'), 0, 'no last ask before its time');

    await advance(2000);
    assert.equal(asked('r2'), 1, 'a last ask 2 s after it stopped');
    assert.match(text(box.querySelector('.act-lanes')!), /stop-one/);
    assert.match(text(box.querySelector('.act-lanes')!), /stop-two/);
    assert.doesNotMatch(text(region), /2/, 'news waits its turn: never twice in 15 s');

    await advance(8000);
    assert.equal(asked('r3'), 1, 'and one more at 10 s');
    assert.doesNotMatch(text(region), /2/);

    await advance(5000);
    assert.match(text(region), /2/, 'what waited is said when its time comes, though nothing else came');
    const calls = server.calls.length;
    await advance(60_000);
    assert.equal(server.calls.length, calls, 'stopped: no more asks after the last two');
  }); } finally {
    server.routes[key] = before;
  }
});

test('with reduced motion nothing moves in Actividad', async () => {
  const css = await readFile(new URL('../web/styles/activity.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.act-panel \*/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*animation: none/);
});
