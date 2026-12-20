import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, stateOf } from './web-dom.ts';
import * as preact from 'preact';
import { act } from 'preact/test-utils';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * «Buscar en el chat» and the conversation's map: the search reads the whole conversation (older
 * pages, folded reasoning and calls), counts, steps, unfolds what it lands on and closes with Esc
 * without stopping the turn; the map marks the person's turns, the answers, the cards and the errors.
 */
const { appState } = await import('../web/src/store.ts');
const { ChatView, openChatFind } = await import('../web/src/components/chat/index.ts');
const { findIn, startAt, MATCH_CAP } = await import('../web/src/components/chat/find-text.ts');
const { marksOf, preview } = await import('../web/src/components/chat/map-marks.ts');
const { rows } = await import('../web/src/components/chat/rows.ts');
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); await new Promise((r) => setTimeout(r, 20)); }); }
afterEach(async () => { await act(async () => { preact.render(null, box); }); });

const how = { cwd: '/w/demo', hides: false };
const answer = (id: string, text: string): ChatItem => ({ kind: 'assistant', id, text, streaming: false });
const user = (id: string, text: string): ChatItem => ({ kind: 'user', id, text, origin: 'human', pending: false });
const bash = (id: string, command: string, out: string): ChatItem => ({ kind: 'tool', id, name: 'Bash', input: { command }, running: false, result: { text: out, isError: false } });

async function mount(items: ChatItem[], find = true, sessionId = 's1') {
  await act(async () => { preact.render(preact.h(ChatView, { items, cwd: '/w/demo', sessionId, asks: [], find }), box); });
  await flush();
}
const ctrlF = () => { const e = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }); window.dispatchEvent(e); return e; };
const input = () => box.querySelector<HTMLInputElement>('.chat-find input')!;
async function type(text: string) {
  await act(async () => { input().value = text; input().dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
}
const count = () => box.querySelector('.chat-find-count')?.textContent ?? '';
async function key(el: Element, k: string, extra: KeyboardEventInit = {}) {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra });
  await act(async () => { el.dispatchEvent(e); });
  await flush();
  return e;
}

test('the text searched ignores accents and capitals, and says what must unfold for each occurrence', () => {
  const items: ChatItem[] = [
    user('u1', 'Revisa la Canción'),
    { kind: 'thinking', id: 'th1', text: 'pienso en la cancion' },
    bash('t1', 'ls', 'cancion.txt'),
    bash('t2', 'cat cancion.txt', 'la la la'),
    answer('a1', 'CANCIÓN lista, canción hecha'),
  ];
  const r = rows(items);
  const { matches, capped } = findIn(r, 'canción', how);
  assert.equal(capped, false);
  assert.deepEqual(matches.map((m) => [m.seg, m.fold, m.nth]), [
    ['u1', null, 0], ['th1', 'thinking', 0], ['t1', 'tool', 0], ['t2', 'tool', 0], ['a1', null, 0], ['a1', null, 1],
  ], 'every piece, in order: the reasoning and the calls folded into their run included');
  assert.equal(findIn(r, '   ', how).matches.length, 0, 'an empty search finds nothing');
  assert.equal(startAt(matches, r.length - 1), matches.length - 2, 'from the last row: its first occurrence');
  assert.equal(startAt(matches, r.length + 3), matches.length - 1, 'past every occurrence: the last one');
});

test('a search that finds too much stops counting at the cap', () => {
  const r = rows([answer('a1', 'e'.repeat(MATCH_CAP + 10))]);
  const { matches, capped } = findIn(r, 'e', how);
  assert.equal(matches.length, MATCH_CAP);
  assert.ok(capped);
});

test('the map marks the person, the answers, the cards and the errors, and nothing else', () => {
  const items: ChatItem[] = [
    user('u1', 'Hola,\n\n  quiero un informe'),
    { kind: 'thinking', id: 'th1', text: 'hmm' },
    answer('a1', 'Hecho'),
    bash('t1', 'ls', 'x'),
    { kind: 'user', id: 'p1', text: 'La sesión terminó', origin: 'peer', fromName: 'Otra', pending: false },
    { kind: 'turn', id: 'turn-1', ok: false, subtype: 'error', costUsd: null, durationMs: 1 },
    { kind: 'turn', id: 'turn-2', ok: false, subtype: 'denied', costUsd: null, durationMs: 1 },
    { kind: 'notice', id: 'n1', notice: 'error', text: 'Se cayó' },
  ];
  const marks = marksOf(rows(items), how);
  assert.deepEqual(marks.map((m) => [m.kind, m.text]), [
    ['person', 'Hola, quiero un informe'], ['assistant', 'Hecho'], ['card', 'La sesión terminó'], ['error', ''], ['error', 'Se cayó'],
  ]);
  assert.equal(marks[3]!.say, 'session.turnFailed', 'a failed turn says so in its own words');
  assert.equal(preview('x'.repeat(200)).length, 90, 'a preview is the start of the message');
});

test('⌘F / Ctrl+F opens the bar; the search reaches an older page, counts and steps', async () => {
  const items: ChatItem[] = Array.from({ length: 160 }, (_, i) => answer(`i${i}`, i === 0 ? 'la palabra única' : i === 159 ? 'otra Única al final' : `respuesta ${i}`));
  await mount(items);
  assert.equal(box.querySelector('.chat-find'), null, 'closed at first');
  const e = ctrlF();
  await flush();
  assert.ok(e.defaultPrevented, 'the browser’s own search does not open');
  assert.ok(box.querySelector('.chat-find[role="search"]'), 'the bar is open');
  assert.equal(document.activeElement, input(), 'the focus is in its field');
  assert.equal(box.querySelector('[data-item-id="i0"]'), null, 'the first answer is on an older page');

  await type('unica');
  assert.equal(count(), '2 de 2', 'from the bottom: the last occurrence first');
  await key(input(), 'Enter');
  assert.equal(count(), '1 de 2', 'Intro goes on, back to the first');
  assert.ok(box.querySelector('[data-item-id="i0"]'), 'the older page is shown to reach it');
  await key(input(), 'Enter', { shiftKey: true });
  assert.equal(count(), '2 de 2', 'Mayús+Intro goes back');
  await type('nada de esto');
  assert.equal(count(), 'Sin coincidencias');
  assert.ok(box.querySelector('button[aria-label="Coincidencia siguiente"]')?.hasAttribute('disabled'), 'nothing to step through');
});

test('landing on folded reasoning or a call inside a run unfolds it', async () => {
  await mount([
    user('u1', 'busca'),
    { kind: 'thinking', id: 'th1', text: 'el secreto está aquí' },
    answer('a1', 'Voy'),
    bash('t1', 'ls', 'nada'),
    bash('t2', 'grep -r x', 'la aguja en el pajar'),
    answer('a2', 'Listo'),
  ]);
  assert.equal(box.querySelector('.thinking-text'), null, 'the reasoning is folded');
  openChatFind('s1');
  await flush();
  await type('secreto');
  assert.equal(count(), '1 de 1');
  assert.match(box.querySelector('[data-thinking-id="th1"] .thinking-text')?.textContent ?? '', /secreto/, 'the reasoning unfolds');

  assert.equal(box.querySelector('[data-tool-id="t2"]'), null, 'the run of calls is folded');
  await type('aguja');
  assert.match(box.querySelector('[data-tool-id="t2"] .tool-out')?.textContent ?? '', /aguja/, 'its run opens and the call unfolds');
  assert.equal(box.querySelector('[data-tool-id="t1"] .tool-out'), null, 'the other call stays folded');
});

test('Esc closes the bar alone: the turn is not stopped, and the focus goes back', async () => {
  const composer = document.createElement('textarea');
  document.body.append(composer);
  try {
    await mount([answer('a1', 'hola')]);
    composer.focus();
    ctrlF();
    await flush();
    let reached = false;
    const page = (e: KeyboardEvent) => { if (e.key === 'Escape') reached = true; };
    window.addEventListener('keydown', page);
    try {
      const e = await key(input(), 'Escape');
      assert.ok(e.defaultPrevented);
      assert.equal(reached, false, 'the session’s Esc (stop the turn) is not reached');
    } finally { window.removeEventListener('keydown', page); }
    assert.equal(box.querySelector('.chat-find'), null, 'closed');
    assert.equal(document.activeElement, composer, 'the focus is back where it was');
  } finally { composer.remove(); }
});

test('the header’s button opens the bar of its own session only', async () => {
  await mount([answer('a1', 'hola')], true, 's1');
  openChatFind('otra');
  await flush();
  assert.equal(box.querySelector('.chat-find'), null, 'another session’s request');
  openChatFind('s1');
  await flush();
  assert.ok(box.querySelector('.chat-find'));
});

test('the map is one keyboard stop that goes from turn to turn', async () => {
  await mount([user('u1', 'primera pregunta'), answer('a1', 'primera respuesta'), user('u2', 'segunda'), answer('a2', 'última respuesta')]);
  const map = box.querySelector<HTMLElement>('.chat-map[role="slider"]')!;
  assert.ok(map, 'the map is there');
  assert.equal(map.getAttribute('aria-label'), 'Mapa de la conversación');
  assert.equal(map.getAttribute('aria-valuemax'), '4');
  assert.equal(box.querySelectorAll('.chat-map-mark').length, 4);
  assert.equal(box.querySelectorAll('.chat-map-mark.is-person').length, 2);
  map.focus();
  await key(map, 'Home');
  assert.equal(map.getAttribute('aria-valuenow'), '1');
  assert.equal(map.getAttribute('aria-valuetext'), 'Tú: primera pregunta');
  await key(map, 'ArrowDown');
  assert.equal(map.getAttribute('aria-valuetext'), 'Asistente: primera respuesta');
  await key(map, 'End');
  assert.equal(map.getAttribute('aria-valuenow'), '4');
});

test('a chat drawn elsewhere (a trial, Activity) has neither the bar nor the map', async () => {
  await mount([user('u1', 'a'), answer('a1', 'b'), user('u2', 'c')], false);
  ctrlF();
  await flush();
  assert.equal(box.querySelector('.chat-find'), null);
  assert.equal(box.querySelector('.chat-map'), null);
});
