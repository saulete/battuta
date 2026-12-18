import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The chat's box, the `Composer` in its session mode (spec 7.1): the same session box as always
 * (draft, attachments, «Cuándo», model and effort, permissions), in one bar and without
 * «Automatizar» or «Receta» —those live in Automatizar and in the session's work bar.
 * Before a session exists, the same box in its launch mode writes the first message.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/sessions/s1/messages': undefined, 'POST /api/drafts/s1': undefined });
const { appState, t } = await import('../web/src/store.ts');
const { defaults } = await import('../web/src/models.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const draw = async (session: ReturnType<typeof summaryOf>, readOnly: string | null = null) => {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Composer, { mode: 'session', session, splitNarrow: false, readOnly }), box); });
  await act(async () => { await settle(); });
};
const type = async (value: string) => {
  const ta = box.querySelector<HTMLTextAreaElement>('textarea.bt-composer-textarea');
  assert.ok(ta, 'the box has its text area');
  await act(async () => { ta.value = value; ta.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { await settle(); });
};
const send = async () => {
  await type('una pregunta');
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-send-btn')!.click(); });
  await act(async () => { await settle(); });
};
const pressEnter = async () => {
  await act(async () => {
    box.querySelector<HTMLTextAreaElement>('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await act(async () => { await settle(); });
};
const openWhen = async () => {
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-when-btn')!.click(); });
  await act(async () => { await settle(); });
};
const whenOptions = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-later-menu [role="menuitemradio"]')];
const chooseAfter = async () => {
  if (!box.querySelector('.bt-later-menu')) await openWhen();
  const after = whenOptions().find((o) => text(o) === tr('session.after'));
  assert.ok(after, 'the menu offers «Al acabar» while a turn runs');
  await act(async () => { after.click(); });
  await act(async () => { await settle(); });
};
const redraw = async (session: ReturnType<typeof summaryOf>) => {
  await act(async () => { render(h(Composer, { mode: 'session', session, splitNarrow: false }), box); });
  await act(async () => { await settle(); });
};

test('with a session, «Enviar» goes through api.sendMessage as before; with no text it waits', async () => {
  server.calls.length = 0;
  await draw(summaryOf({ id: 's1' }));
  const go = button(box, tr('session.send'));
  assert.equal(go.disabled, true, 'nothing written: nothing to send');
  await send();
  const calls = server.to('POST /api/sessions/s1/messages');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.body, { text: 'una pregunta', mode: 'now' });
});

test('a turn running offers «Ahora / Al acabar» in the «Cuándo» menu and sends with the mode chosen', async () => {
  server.calls.length = 0;
  await draw(summaryOf({ id: 's1', state: 'running' }));
  assert.equal(box.querySelector('[role=radiogroup]'), null, 'no separate «Ahora / Al acabar» group');
  await openWhen();
  assert.deepEqual(whenOptions().map((o) => text(o)), [tr('session.now'), tr('session.after')], 'both modes, in the menu');
  assert.equal(whenOptions()[0]!.getAttribute('aria-checked'), 'true', '«Ahora» is the one chosen');
  assert.equal(box.querySelector('.bt-when-btn')!.getAttribute('aria-label'), tr('later.when', { mode: tr('session.now') }), 'the control says the mode');
  const after = whenOptions().find((o) => text(o) === tr('session.after'))!;
  await act(async () => { after.click(); });
  await act(async () => { await settle(); });
  assert.equal(box.querySelector('.bt-later-menu'), null, 'choosing a mode closes the menu');
  assert.equal(document.activeElement, box.querySelector('.bt-when-btn'), 'and the focus goes back to the control');
  assert.equal(box.querySelector('.bt-when-btn')!.getAttribute('aria-label'), tr('later.when', { mode: tr('session.after') }), 'the control says the mode chosen');
  assert.match(text(box.querySelector('.bt-when-btn')!), new RegExp(tr('session.after')), 'and it says it without opening the menu');
  await send();
  assert.deepEqual(server.to('POST /api/sessions/s1/messages').map((c) => c.body), [
    { text: 'una pregunta', mode: 'after' },
  ]);
  assert.equal(text(box.querySelector('.bt-send-btn')), tr('composer.enqueue'), 'the action says «Encolar»');
});

test('Enter sends with the mode «Cuándo» shows: now, and at the end of the turn', async () => {
  server.calls.length = 0;
  await draw(summaryOf({ id: 's1', state: 'running' }));
  const enter = async () => {
    await act(async () => {
      box.querySelector<HTMLTextAreaElement>('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await act(async () => { await settle(); });
  };
  await type('primero');
  await enter();
  await chooseAfter();
  await type('segundo');
  await enter();
  assert.deepEqual(server.to('POST /api/sessions/s1/messages').map((c) => c.body), [
    { text: 'primero', mode: 'now' },
    { text: 'segundo', mode: 'after' },
  ]);
});

test('a pending permission in the middle of the turn keeps «Al acabar»', async () => {
  server.calls.length = 0;
  await draw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 1000 }));
  await chooseAfter();
  await redraw(summaryOf({ id: 's1', state: 'requires_action', lastTurnAt: 1000 }));
  assert.equal(box.querySelector('.bt-when-btn')!.getAttribute('aria-label'), tr('later.button'), 'the pause hides the modes, as before');
  await redraw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 1000 }));
  assert.equal(box.querySelector('.bt-when-btn')!.getAttribute('aria-label'), tr('later.when', { mode: tr('session.after') }), 'the same turn goes on in «Al acabar»');
  assert.equal(text(box.querySelector('.bt-send-btn')), tr('composer.enqueue'), 'Encolar, not Enviar');
  await type('después del permiso');
  await pressEnter();
  assert.deepEqual(server.to('POST /api/sessions/s1/messages').map((c) => c.body), [
    { text: 'después del permiso', mode: 'after' },
  ]);
});

test('a turn that ends and the next one that starts in the same paint still take «Al acabar» back to «Ahora»', async () => {
  server.calls.length = 0;
  await draw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 1000 }));
  await chooseAfter();
  // The page applies the end and the queued message leaving at once: the state is running in both
  // paints, but lastTurnAt moved.
  await redraw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 2000 }));
  assert.equal(box.querySelector('.bt-when-btn')!.getAttribute('aria-label'), tr('later.when', { mode: tr('session.now') }), 'the next turn starts in «Ahora»');
  assert.equal(text(box.querySelector('.bt-send-btn')), tr('session.send'), 'Enviar, not Encolar');
  await type('el turno siguiente');
  await pressEnter();
  assert.deepEqual(server.to('POST /api/sessions/s1/messages').at(-1)?.body, { text: 'el turno siguiente', mode: 'now' });
});

test('the turn ends: «Al acabar» goes back to «Ahora», and the next turn sends now', async () => {
  // Closed menu: the next turn is not quietly queued.
  await draw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 1000 }));
  await chooseAfter();
  assert.equal(text(box.querySelector('.bt-send-btn')), tr('composer.enqueue'));
  await redraw(summaryOf({ id: 's1', state: 'idle', lastTurnAt: 2000 }));
  assert.equal(text(box.querySelector('.bt-send-btn')), tr('session.send'), 'Enviar, not Encolar');
  assert.equal(box.querySelector<HTMLTextAreaElement>('textarea')!.getAttribute('placeholder'), tr('session.phOpen', { name: 's1' }), 'the box says what it said when idle');
  // A turn starts again without choosing anything: it is «Ahora», and Enter sends now.
  await redraw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 2000 }));
  assert.equal(box.querySelector('.bt-when-btn')!.getAttribute('aria-label'), tr('later.when', { mode: tr('session.now') }), 'the new turn starts in «Ahora»');
  assert.equal(text(box.querySelector('.bt-send-btn')), tr('session.send'), 'Enviar, not Encolar');
  await type('un turno nuevo');
  await pressEnter();
  assert.deepEqual(server.to('POST /api/sessions/s1/messages').at(-1)?.body, { text: 'un turno nuevo', mode: 'now' });

  // Open menu: the radio with the focus goes; useMenuKeys takes the focus to the first option that
  // stays, and the next turn is «Ahora» too.
  await draw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 1000 }));
  await chooseAfter();
  await openWhen();
  const checked = whenOptions().find((o) => o.getAttribute('aria-checked') === 'true')!;
  await act(async () => { checked.focus(); });
  await redraw(summaryOf({ id: 's1', state: 'idle', lastTurnAt: 2000 }));
  assert.ok(box.querySelector('.bt-later-menu'), 'the menu is still the one open, now with «Programar» only');
  assert.equal(whenOptions().length, 0, 'the modes are gone with the turn');
  const left = [...box.querySelectorAll<HTMLButtonElement>('.bt-later-menu [role="menuitem"]')].find((b) => text(b) === tr('later.in15'));
  assert.equal(document.activeElement, left, 'the focus goes to the first option left, not to the button');
  assert.equal(text(box.querySelector('.bt-send-btn')), tr('session.send'), 'the next message goes now');
  await redraw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 2000 }));
  assert.equal(whenOptions().length, 2, 'the modes are back with the new turn');
  assert.equal(whenOptions()[0]!.getAttribute('aria-checked'), 'true', '«Ahora» is chosen');
  assert.equal(box.querySelector('.bt-when-btn')!.getAttribute('aria-label'), tr('later.when', { mode: tr('session.now') }), 'and the control says so');
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-when-btn')!.click(); });
  await act(async () => { await settle(); });
  await type('otro turno');
  await pressEnter();
  assert.deepEqual(server.to('POST /api/sessions/s1/messages').at(-1)?.body, { text: 'otro turno', mode: 'now' });

  // Another session starts in «Ahora», whatever the one before had chosen.
  await draw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 1000 }));
  await chooseAfter();
  await redraw(summaryOf({ id: 's2', state: 'running', lastTurnAt: 1000 }));
  await openWhen();
  assert.equal(whenOptions()[0]!.getAttribute('aria-checked'), 'true', 'the other session starts in «Ahora»');
});

test('the turn ends with the menu open and the focus on an option that stays: it is not moved', async () => {
  await draw(summaryOf({ id: 's1', state: 'running', lastTurnAt: 1000 }));
  await chooseAfter();
  await openWhen();
  const survivor = [...box.querySelectorAll<HTMLButtonElement>('.bt-later-menu [role="menuitem"]')].find((b) => text(b) === tr('later.in15'))!;
  await act(async () => { survivor.focus(); });
  await redraw(summaryOf({ id: 's1', state: 'idle', lastTurnAt: 2000 }));
  assert.equal(document.activeElement, survivor, 'the focus was not lost: it stays where it was');
});

test('«Más tarde» is the clock in the bar; «Automatizar» and «Receta» are not in the box', async () => {
  await draw(summaryOf({ id: 's1' }));
  assert.ok(box.querySelector(`button[aria-label="${tr('later.button')}"]`), '«Más tarde», as an icon with its name for readers');
  const bodyText = text(box);
  assert.doesNotMatch(bodyText, new RegExp(tr('session.automateMenu'), 'i'), 'no «Automatizar» in the box');
  assert.doesNotMatch(bodyText, /Receta/i, 'no «Receta» in the box');
  assert.ok(box.querySelector('textarea.bt-composer-textarea'), 'the rest of the box is still there');
});

test('«Programar» without text asks for it first, closes the menu and leaves the focus in the box', async () => {
  const { toast } = await import('../web/src/toast.ts');
  server.calls.length = 0;
  await draw(summaryOf({ id: 's1' }));
  await openWhen();
  const in15 = [...box.querySelectorAll<HTMLButtonElement>('.bt-later-menu [role="menuitem"]')].find((b) => text(b) === tr('later.in15'))!;
  await act(async () => { in15.click(); });
  await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/scheduled').length, 0, 'nothing is scheduled');
  assert.equal(toast.value?.text, tr('later.writeFirst'), 'it asks for the message');
  assert.equal(box.querySelector('.bt-later-menu'), null, 'the menu is closed');
  assert.equal(document.activeElement, box.querySelector('textarea.bt-composer-textarea'), 'the focus goes to the box');
});

test('«Programar un mensaje», from the session, opens the «Cuándo» control', async () => {
  const { laterFor } = await import('../web/src/components/composer/session-state.ts');
  await draw(summaryOf({ id: 's1', state: 'running' }));
  await act(async () => { laterFor.open?.(); });
  await act(async () => { await settle(); });
  assert.ok(box.querySelector('.bt-later-menu'), 'the menu is open');
  assert.equal(whenOptions().length, 2, 'a running turn still offers its modes');
});

test('Esc closes the «Cuándo» menu only, returns the focus to the control and nothing else hears it', async () => {
  await draw(summaryOf({ id: 's1', state: 'running' }));
  const control = box.querySelector<HTMLButtonElement>('.bt-when-btn')!;
  control.focus();
  await openWhen();
  assert.equal(text(document.activeElement), tr('session.now'), 'opened, the focus is on the first mode');
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  });
  assert.equal(text(document.activeElement), tr('session.after'), 'the arrows go through the modes');
  let reached = 0;
  const seen = (e: KeyboardEvent) => { if (e.key === 'Escape') reached++; };
  document.addEventListener('keydown', seen);
  try {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
  } finally {
    document.removeEventListener('keydown', seen);
  }
  assert.equal(box.querySelector('.bt-later-menu'), null, 'the menu is closed');
  assert.equal(reached, 0, 'the Esc stays in the menu: it cannot stop the turn too');
  assert.equal(document.activeElement, control, 'the focus is back on the control');
  assert.equal(control.getAttribute('aria-label'), tr('later.when', { mode: tr('session.now') }), 'the mode was not changed by Esc');
});

test('the mode menu is the usual one, with and without «Saltarse los permisos»', async () => {
  const s = summaryOf({ id: 's1' });
  defaults.value = { ...defaults.value, allowBypass: false };
  await draw(s);
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-perm-btn')!.click(); });
  await act(async () => { await settle(); });
  const radios = () => Array.from(box.querySelectorAll('.mode-menu-body [role=menuitemradio]')).map((r) => text(r));
  assert.ok(radios().some((r) => r.includes(tr('modes.default'))), 'the modes are offered');
  assert.equal(radios().some((r) => r.includes(tr('modes.bypassPermissions'))), false, 'bypass is not a choice');
  const off = box.querySelector<HTMLButtonElement>('.mode-menu-body .mode-item.off');
  assert.ok(off, 'it is still shown, greyed');
  assert.equal(off.getAttribute('aria-disabled'), 'true', 'and said as off');
  assert.ok(text(off).includes(tr('modes.bypassPermissions')));
  assert.ok(text(off).includes(tr('modeMenu.bypassOff')), 'and says where to turn it on');

  defaults.value = { ...defaults.value, allowBypass: true };
  await draw(s);
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-perm-btn')!.click(); });
  await act(async () => { await settle(); });
  assert.ok(radios().some((r) => r.includes(tr('modes.bypassPermissions'))), 'bypass is offered when the server allows it');
  assert.equal(box.querySelector('.mode-menu-body .mode-item.off'), null, 'and no greyed one');
});

test('a live session has its switch of reads and searches; OpenCode also says it has no «Decide sola»', async () => {
  server.routes['POST /api/sessions/*/reads'] = () => undefined;
  await draw(summaryOf({ id: 's1' }));
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-perm-btn')!.click(); });
  await act(async () => { await settle(); });
  const field = box.querySelector('.mode-menu-body .ds-field--inline');
  assert.ok(field, 'the switch is in the permissions menu');
  const toggle = field.querySelector<HTMLButtonElement>('[role=switch]');
  assert.ok(toggle, 'the switch is a piece');
  assert.match(text(field), /Leer y buscar sin preguntar/);
  assert.ok(field.querySelector('.ds-field-row [role=switch]'), 'switch and name on the same line');
  await act(async () => { toggle.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/sessions/s1/reads').at(-1)?.body, { on: true });
  assert.equal(box.querySelector('.mode-menu-note'), null, 'no OpenCode note for Claude Code');

  await draw(summaryOf({ id: 's1', assistant: 'opencode' }));
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-perm-btn')!.click(); });
  await act(async () => { await settle(); });
  assert.match(text(box.querySelector('.mode-menu-note') ?? box), /OpenCode no tiene «Decide sola»/);
});

test('a closed session still says so and keeps its box disabled, as before', async () => {
  await draw(summaryOf({ id: 's1', status: 'closed' }));
  const ta = box.querySelector<HTMLTextAreaElement>('textarea.bt-composer-textarea')!;
  assert.match(ta.getAttribute('placeholder') ?? '', /s1/);
});

test('readOnly draws the box off, with the reason, as before', async () => {
  await draw(summaryOf({ id: 's1', state: 'orphan' }), 'La sesión sigue fuera');
  const ta = box.querySelector<HTMLTextAreaElement>('textarea.bt-composer-textarea')!;
  assert.equal(ta.disabled, true);
  assert.equal(ta.getAttribute('placeholder'), 'La sesión sigue fuera');
});

test('a message in the queue that the server could not save: the box clears, the toast says so, and it is sent once', async () => {
  const { toast } = await import('../web/src/toast.ts');
  server.calls.length = 0;
  const route = server.routes['POST /api/sessions/s1/messages'];
  server.routes['POST /api/sessions/s1/messages'] = () => new Response(JSON.stringify({ notSaved: true }), { status: 202, headers: { 'content-type': 'application/json' } });
  try {
    await draw(summaryOf({ id: 's1', state: 'running' }));
    await chooseAfter();
    await send();
    await act(async () => { await settle(); });
    assert.equal(server.to('POST /api/sessions/s1/messages').length, 1, 'sent once, never again');
    assert.equal(box.querySelector<HTMLTextAreaElement>('textarea.bt-composer-textarea')!.value, '', 'not put back to be sent again');
    assert.equal(toast.value?.text, tr('session.queuedNotSaved'));
  } finally { server.routes['POST /api/sessions/s1/messages'] = route; }
});

test('taking a message out of the queue that the server could not save: the toast says the queue may come back', async () => {
  const { toast } = await import('../web/src/toast.ts');
  server.routes['POST /api/sessions/s1/queue/q1/discard'] = () => new Response(JSON.stringify({ notSaved: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const { SessionStatus, QueueList } = await import('../web/src/components/SessionQueue.tsx');
    const s = summaryOf({ id: 's1', state: 'running', queue: [{ id: 'q1', text: 'uno', held: false, createdAt: 1 }] });
    await act(async () => { render(null, box); });
    await act(async () => { render(h('div', null, h(QueueList, { s }), h(SessionStatus, { s, stoppedHeld: false })), box); });
    await act(async () => { box.querySelector<HTMLButtonElement>('.queue-toggle')!.click(); });
    const remove = box.querySelector<HTMLButtonElement>(`button[aria-label="${tr('session.removeQueued')}"]`);
    assert.ok(remove, 'the queue card has its remove button');
    await act(async () => { remove.click(); });
    await act(async () => { await settle(); });
    assert.equal(server.to('POST /api/sessions/s1/queue/q1/discard').length, 1);
    assert.equal(toast.value?.text, tr('session.queueChangeNotSaved'));
  } finally { delete server.routes['POST /api/sessions/s1/queue/q1/discard']; }
});
