import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { createNormalizer } from '../src/engine/normalize.ts';
import { applyChat, reduceChat, type ChatItem } from '../src/shared/chat.ts';

/**
 * A message between sessions (what a session gets from its coordinator, and what the coordinator gets
 * from the sessions that answer to it), folded, with a colour of its own: «⇄ De «X» · 14:32», its first
 * lines, and «Ver todo ▸» to read it whole with its format. The colour is a token of the design system
 * («entre sesiones»), apart from the AI's accent. Scheduled messages and automatic notices stay as
 * they are. The same piece for every assistant.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

async function draw(items: ChatItem[]) {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
afterEach(async () => { await act(async () => { render(null, box); }); });

const AT = new Date(2026, 10, 28, 14, 32).getTime();
const LONG = ['## Hecho', '', 'He terminado la **pieza 1**:', '', '- la carpeta queda como parámetro', '- la rama también', '- las pruebas pasan', '', 'Queda revisar el detalle.'].join('\n');
const peer = (text: string, over: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id: 'p1', text, origin: 'peer', fromName: 'Pulido', pending: false, at: AT, ...over });
const card = () => box.querySelector('.peer-msg')!;
const toggle = () => card().querySelector<HTMLButtonElement>('button.peer-toggle');

test('folded: «⇄ De «Pulido» · 14:32», its first lines, and «Ver todo»', async () => {
  await draw([peer(LONG)]);
  assert.ok(card(), 'a message between sessions has its own card');
  const head = card().querySelector('.peer-head')!;
  assert.match(text(head), new RegExp(tr('session.peerFrom', { name: 'Pulido' })));
  assert.equal(tr('session.peerFrom', { name: 'Pulido' }), 'De «Pulido»');
  assert.match(text(head), /14:32/);
  assert.equal(head.querySelector('[aria-hidden="true"]')?.textContent, '⇄', 'its mark, not read out');
  assert.ok(card().querySelector('.peer-body.is-folded'), 'folded by default');
  assert.equal(text(toggle()), tr('session.peerMore'));
  assert.equal(toggle()!.getAttribute('aria-expanded'), 'false');
});

test('«Ver todo» unfolds the whole text with its format; it folds again', async () => {
  await draw([peer(LONG)]);
  await act(async () => { toggle()!.click(); });
  const body = card().querySelector('.peer-body')!;
  assert.equal(body.classList.contains('is-folded'), false);
  assert.ok(body.querySelector('strong, li'), 'Markdown drawn, as today');
  assert.equal(toggle()!.getAttribute('aria-expanded'), 'true');
  assert.equal(toggle()!.getAttribute('aria-controls'), body.id);
  assert.equal(text(toggle()), tr('session.peerLess'));
  await act(async () => { toggle()!.click(); });
  assert.ok(card().querySelector('.peer-body.is-folded'));
});

test('a short message: whole, with no «Ver todo»', async () => {
  await draw([peer('Listo, ya está.')]);
  assert.equal(toggle(), null);
  assert.equal(card().querySelector('.peer-body.is-folded'), null);
  assert.match(text(card()), /Listo, ya está/);
});

test('no time known (an older chat): the head without it', async () => {
  await draw([peer('Listo.', { at: undefined })]);
  const head = text(card().querySelector('.peer-head'));
  assert.match(head, new RegExp(tr('session.peerFrom', { name: 'Pulido' })));
  assert.doesNotMatch(head, /\d{1,2}:\d{2}|·/);
});

test('the person\'s own message, a scheduled one and an automatic notice stay as they are', async () => {
  await draw([
    { kind: 'user', id: 'u1', text: 'Hola', origin: 'human', pending: false },
    { kind: 'user', id: 'u2', text: 'Revisa el CI', origin: 'scheduled', fromName: 'Programado', pending: false },
    { kind: 'user', id: 'u3', text: 'Background command done', origin: 'system', pending: false },
  ]);
  assert.equal(box.querySelectorAll('.peer-msg').length, 0);
  assert.equal(box.querySelectorAll('.msg.user').length, 3);
});

test('its colour is the design system\'s «entre sesiones» token, apart from the accent, in every skin, light and dark', async () => {
  const css = await readFile('web/src/design/tokens.css', 'utf8');
  for (const skin of ['warm', 'corp', 'terra']) {
    const light = new RegExp(String.raw`\[data-skin="${skin}"\] \{[^}]*--brand-peer: #[0-9a-f]{6};`);
    assert.match(css, light, `${skin}: its own --brand-peer`);
  }
  assert.equal((css.match(/--brand-peer: #/g) ?? []).length, 9, 'every skin: light, dark by the system and dark by choice');
  assert.match(css, /--s-peer: var\(--brand-peer\);/);
  assert.match(css, /--s-peer-soft: color-mix\(in srgb, var\(--brand-peer\)/);
  const app = await readFile('web/styles/session.css', 'utf8');
  const rule = /\n\.peer-msg \{([^}]*)\}/.exec(app)?.[1] ?? '';
  assert.match(rule, /var\(--s-peer-soft\)/);
  assert.match(rule, /border-left: [^;]*var\(--s-peer\)/);
});

test('the time travels with the message: from the server when it arrives, from the transcript when read back', () => {
  let items = applyChat([], { type: 'local-user', id: 'l1', text: 'Hecho', from: 'Pulido', at: AT });
  assert.equal((items[0] as { at?: number }).at, AT);
  const n = createNormalizer();
  items = n({ type: 'user', uuid: 'u9', timestamp: '2026-11-28T13:32:00.000Z', message: { role: 'user', content: 'Respuesta' }, origin: { kind: 'peer', name: 'Pulido' } }).reduce(reduceChat, [] as ChatItem[]);
  const u = items.find((i) => i.kind === 'user') as { at?: number } | undefined;
  assert.equal(u?.at, Date.parse('2026-11-28T13:32:00.000Z'));
});

test('one that went into the running turn of the session says so on its card; the rest do not', async () => {
  await draw([peer('Para en un punto seguro', { joined: true })]);
  const chip = card().querySelector('.peer-head .peer-joined');
  assert.ok(chip, 'its mark, in the head');
  assert.equal(text(chip), tr('session.peerJoined'));
  assert.equal(tr('session.peerJoined'), 'Entró mientras trabajaba');
  await draw([peer('Al acabar')]);
  assert.equal(card().querySelector('.peer-joined'), null);
});
