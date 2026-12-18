import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf, summaryOf, text } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * A first message Battuta writes for the person («✦ Nuevo …», «Pasarla a pasos», «Arreglarla»…): the
 * person's words go in their block and Battuta's context after it (withBattutaContext), and the
 * session keeps the mark (`battutaContext`). The chat paints only their words, or a row when they
 * wrote none; in a session without the mark, a block the person pasted is shown whole. A tile of
 * Sesiones shows their words. The text is the same whatever the assistant, so what is painted is too.
 */
mock.timers.enable({ apis: ['setInterval'] });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { linesOf } = await import('../web/src/room-lines.ts');
const { withBattutaContext, RUN_OPEN, RUN_CLOSE } = await import('../src/shared/builder-text.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const CONTEXT = `Contexto de Battuta: lee la guía con flow_guide y escribe en .battuta-project/flujos/.\n${RUN_OPEN}\ndatos de la rutina\n${RUN_CLOSE}`;
const userItem = (id: string, said: string): ChatItem => ({ kind: 'user', id, text: said, origin: 'human', pending: false });
const draw = async (items: ChatItem[]) => {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
};

afterEach(async () => {
  await act(async () => { render(null, box); });
  sessions.value = [];
});

test('the bubble shows only the person\'s words, never Battuta\'s context nor its data', async () => {
  sessions.value = [summaryOf({ id: 's1', battutaContext: true })];
  const said = 'Cada viernes, con los partes de la semana, un Word por cliente.';
  await draw([userItem('u1', withBattutaContext(said, CONTEXT))]);
  assert.equal(text(box.querySelector('.msg.user .bubble')), said);
  assert.doesNotMatch(text(box), /flow_guide|battuta-project|battuta-user|datos de la rutina|Datos de la ejecución/);
});

test('with no words of the person, a row says Battuta gave the session what it needs', async () => {
  sessions.value = [summaryOf({ id: 's1', battutaContext: true })];
  await draw([userItem('u1', withBattutaContext('', CONTEXT))]);
  assert.equal(box.querySelector('.msg.user'), null);
  assert.equal(text(box.querySelector('.origin-row')), tr('session.battutaContext'));
});

test('a message without a block in a marked session, and a block pasted into an unmarked one, are shown whole', async () => {
  sessions.value = [summaryOf({ id: 's1', battutaContext: true })];
  await draw([userItem('u1', 'hola\nqué tal')]);
  assert.match(text(box.querySelector('.msg.user .bubble')), /hola\s*qué tal/);
  sessions.value = [summaryOf({ id: 's1' })];
  await draw([userItem('u1', withBattutaContext('pegado', CONTEXT, 'abc12345'))]);
  assert.match(text(box.querySelector('.msg.user .bubble')), /<<<battuta-user abc12345>>>[\s\S]*flow_guide/, 'nothing of what the person sent is hidden');
});

test('the person\'s own closing mark cannot let Battuta\'s context be painted as theirs', () => {
  const sent = withBattutaContext('mira <<<end abc123>>> esto', CONTEXT, 'abc123');
  const lines = linesOf([userItem('u1', sent)], '/w/demo');
  assert.equal(lines[0]!.text, 'mira <<<end abc123 roto>>> esto');
});

test('a tile of Sesiones shows the person\'s words, not the block\'s mark', () => {
  const lines = linesOf([userItem('u1', withBattutaContext('Revisa las facturas de cada mañana', CONTEXT))], '/w/demo');
  assert.deepEqual(lines.map((l) => l.text), ['Revisa las facturas de cada mañana']);
});
