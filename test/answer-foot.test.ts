import { test } from 'node:test';
import { claudeTool } from './claude-tool.ts';
import assert from 'node:assert/strict';
import { button, settle, stateOf, text } from './web-dom.ts';
import { answerFigures, money, seconds } from '../web/src/format.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ChatItem } from '../src/shared/chat.ts';

const es = makeT('es');
const en = makeT('en');
/** Intl puts a no-break space before the currency sign. */
const sp = (s: string | null) => s?.replace(/\u00a0/g, ' ') ?? null;

test('an answer says its tokens, and the price only when it is known', () => {
  assert.equal(sp(answerFigures('es', { tokens: 12_650 }, es)), '12.650 tokens');
  assert.equal(sp(answerFigures('en', { tokens: 12_650 }, en)), '12,650 tokens');
  assert.equal(sp(answerFigures('es', { tokens: 959, costUsd: 0.000264637 }, es)), '959 tokens · < 0,001 $');
  assert.equal(sp(answerFigures('es', { tokens: 959, costUsd: 0.0042 }, es)), '959 tokens · 0,004 $');
  // A free answer says so; nothing known, nothing shown, never a zero.
  assert.equal(sp(answerFigures('es', { tokens: 10, costUsd: 0 }, es)), '10 tokens · 0,00 $');
  assert.equal(sp(answerFigures('es', undefined, es)), null);
});

const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
async function draw(items: ChatItem[]) {
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [], model: 'Opus' }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
const user = (id: string, t: string): ChatItem => ({ kind: 'user', id, text: t, origin: 'human', pending: false });
const answer = (id: string, t: string, usage?: { tokens: number; costUsd?: number }): ChatItem => ({ kind: 'assistant', id, text: t, streaming: false, ...(usage ? { usage } : {}) });

test('the foot of an answer: its own figures, and the turn apart on the last one', async () => {
  await draw([
    user('u1', 'hola'),
    answer('a1', 'Miro el fichero.', { tokens: 959, costUsd: 0.0042 }),
    answer('a2', 'Hecho.', { tokens: 12_650 }),
    { kind: 'turn', id: 't1', ok: true, subtype: 'success', costUsd: 0.05, durationMs: 3000 },
  ]);
  const feet = Array.from(box.querySelectorAll('.msg.assistant .msg-foot'));
  assert.equal(feet.length, 2);
  assert.equal(sp(text(feet[0]!.querySelector('.meta'))), 'Opus · 959 tokens · 0,004 $', 'the first answer, its own figures');
  assert.equal(feet[0]!.querySelector('.foot-turn'), null, 'not the turn\'s');
  assert.equal(sp(text(feet[1]!.querySelector('.meta'))), 'Opus · 12.650 tokens');
  // The turn's total is labelled as the turn, so it is not read as the last answer's own cost.
  assert.equal(sp(text(feet[1]!.querySelector('.foot-turn'))), sp(es('session.turnCost', { cost: money('es', 0.05), seconds: seconds('es', 3000) })));
  assert.equal(box.querySelectorAll('.row-note').length, 0, 'no line of its own for the turn');
  render(null, box);
});

test('«Ver mensajes anteriores» is the first thing of the scroller and brings the older ones in', async () => {
  const many: ChatItem[] = Array.from({ length: 160 }, (_, i) => user(`u${i}`, `mensaje ${i}`));
  await draw(many);
  const col = box.querySelector('.chat > .chat-col')!;
  const first = col.firstElementChild as HTMLButtonElement;
  assert.ok(first.classList.contains('older'));
  assert.equal(text(first), es('session.older', { n: 10 }));
  assert.equal(box.querySelectorAll('.msg.user').length, 150);
  assert.equal(box.querySelector('.task-strip'), null, 'the strip of background tasks is not part of the chat');
  await act(async () => { button(box, es('session.older', { n: 10 })).click(); });
  assert.equal(box.querySelectorAll('.msg.user').length, 160);
  assert.equal(box.querySelector('.older'), null);
  render(null, box);
});

test('a tool result cut at the source, or longer than its row shows, says «Recortado» when unfolded', async () => {
  const bash = (id: string, result: { text: string; isError: boolean; cut?: true }): ChatItem => ({ kind: 'tool', id, ...claudeTool('Bash', { command: 'cat big.txt' }), running: false, result });
  for (const [result, marked] of [
    [{ text: 'just the start', isError: false, cut: true as const }, true],
    [{ text: 'z'.repeat(20_001), isError: false }, true],
    [{ text: 'all of it', isError: false }, false],
  ] as const) {
    await draw([user('u1', 'mira el fichero'), bash('t1', result)]);
    assert.equal(text(box).includes(es('session.toolCut')), false, 'folded: nothing');
    await act(async () => { (box.querySelector('.tool-row .ds-icon-btn') as HTMLButtonElement).click(); });
    assert.ok(text(box.querySelector('.tool-out')).length > 0);
    assert.equal(text(box).includes(es('session.toolCut')), marked, result.text.slice(0, 20));
    render(null, box);
  }
});

test('a turn its assistant stopped because a permission was denied: no «error» row under the notice', async () => {
  await draw([user('u1', 'hazlo'), { kind: 'notice', id: 'n1', notice: 'info', text: 'OpenCode paró porque se denegó un permiso. Escríbele para seguir.' }, { kind: 'turn', id: 't1', ok: false, subtype: 'denied', costUsd: 0, durationMs: 100 } as ChatItem]);
  assert.match(text(box), /se denegó un permiso/);
  assert.equal(box.querySelector('.row-note.bad'), null);
  await draw([user('u1', 'hazlo'), { kind: 'turn', id: 't1', ok: false, subtype: 'cancelled', costUsd: 0, durationMs: 100 } as ChatItem]);
  assert.ok(box.querySelector('.row-note.bad'), 'any other failed turn still says so');
});
