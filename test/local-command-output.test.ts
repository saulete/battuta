import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { normalize, createNormalizer } from '../src/engine/normalize.ts';
import { transcriptToEvents } from '../src/engine/transcript.ts';
import { reduceChat, type ChatItem } from '../src/shared/chat.ts';
import type { EngineEvent } from '../src/shared/events.ts';

/**
 * A local command's output (`/context`, `/cost`…) is a system notice with the command's name and
 * its text in a fixed-width block, never the raw `<local-command-stdout>` tags; and a summary says
 * who asked for it, when the stream knows, with the context it had.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const box = document.createElement('div');
document.body.append(box);

async function draw(items: ChatItem[]) {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}

const output = (): EngineEvent => normalize({
  type: 'user', uuid: 'u1', isReplay: true,
  message: { role: 'user', content: '<local-command-stdout>Context: 12K</local-command-stdout>' },
  local_command_run: { command: 'context', args: '' },
}, { lastModelUsage: null, providerCost: null })[0]!;

test('live: another local command keeps its output without its tags, named after the command', () => {
  assert.deepEqual(output(), { type: 'user', messageId: 'u1', text: 'Context: 12K', origin: 'system', replay: true, localCommand: 'context' });
});

test('read again: the command line names the output that follows it', () => {
  const lines = [
    { type: 'user', uuid: 'c1', message: { role: 'user', content: '<command-name>/context</command-name>\n<command-message>context</command-message>' }, timestamp: '2026-12-08T05:00:00.000Z' },
    { type: 'user', uuid: 'c2', parentUuid: 'c1', message: { role: 'user', content: '<local-command-stdout>Context: 12K</local-command-stdout>' }, timestamp: '2026-12-08T05:00:01.000Z' },
  ].map((l) => JSON.stringify(l));
  const events = transcriptToEvents(lines);
  const out = events.find((e): e is Extract<EngineEvent, { type: 'user' }> => e.type === 'user' && e.origin === 'system');
  assert.deepEqual(out, { type: 'user', messageId: 'c2', text: 'Context: 12K', origin: 'system', replay: false, at: Date.parse('2026-12-08T05:00:01.000Z'), localCommand: 'context' });
});

test('a person who quotes the tags keeps the message as written, live and read again', () => {
  const said = [
    'Al resumir sale <local-command-stdout>Compacted </local-command-stdout> en crudo, ¿lo miras?',
    'Mira esto: <local-command-stdout>hola</local-command-stdout> y <local-command-caveat>nota</local-command-caveat> fin',
  ];
  for (const content of said) {
    const live = normalize({ type: 'user', uuid: 'h1', origin: { kind: 'human' }, message: { role: 'user', content } }, { lastModelUsage: null, providerCost: null });
    assert.deepEqual(live, [{ type: 'user', messageId: 'h1', text: content, origin: 'human', replay: false }]);
    const line = JSON.stringify({ type: 'user', uuid: 'h2', message: { role: 'user', content }, timestamp: '2026-12-08T05:00:00.000Z' });
    const read = transcriptToEvents([line]);
    assert.equal(read.some((e) => e.type === 'compact'), false, `no compact notice for «${content}»`);
    const user = read.find((e): e is Extract<EngineEvent, { type: 'user' }> => e.type === 'user');
    assert.equal(user?.text, content);
    assert.notEqual(user?.origin, 'system');
    assert.equal(user?.localCommand, undefined);
  }
});

test('the chat shows it as a system notice with the command name and its text in a fixed-width block', async () => {
  appState.value = stateOf({ lang: 'es' });
  const item = reduceChat([], output())[0] as ChatItem;
  await draw([item]);
  assert.equal(text(box.querySelector('.tool-row.notice')!), t.value('session.localCommandOutput', { command: 'context' }));
  assert.equal(text(box.querySelector('pre.code')!), 'Context: 12K');
  assert.ok(!text(box).includes('<local-command-stdout>'), 'no tags in the chat');
});

test('English says «Output of /context»', async () => {
  appState.value = stateOf({ lang: 'en' });
  await draw([reduceChat([], output())[0] as ChatItem]);
  assert.equal(text(box.querySelector('.tool-row.notice')!), 'Output of /context');
});

test('a summary says Battuta asked for it and the context it had', async () => {
  const item = reduceChat([], { type: 'compact', preTokens: 119_640, by: 'battuta' })[0] as ChatItem;
  for (const lang of ['es', 'en'] as const) {
    appState.value = stateOf({ lang });
    await draw([item]);
    assert.equal(text(box.querySelector('.tool-row.notice')!), t.value('session.compactBattutaTokens', { tokens: Number(119_640).toLocaleString(lang) }));
  }
});

test('a summary by itself says so; one with no known author keeps the plain notice', async () => {
  const auto = reduceChat([], { type: 'compact', preTokens: 119_640, auto: true })[0] as ChatItem;
  appState.value = stateOf({ lang: 'es' });
  await draw([auto]);
  assert.equal(text(box.querySelector('.tool-row.notice')!), t.value('session.compactAutoTokens', { tokens: '119.640' }));
  const plain = reduceChat([], { type: 'compact', preTokens: 119_640 })[0] as ChatItem;
  await draw([plain]);
  assert.equal(text(box.querySelector('.tool-row.notice')!), t.value('session.compactTokens', { tokens: '119.640' }));
});
