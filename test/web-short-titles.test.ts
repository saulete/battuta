import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeTool, toolItem } from './claude-tool.ts';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { viewFromAcp } from '../src/engine/acp/translate.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { AskView } from '../src/shared/api.ts';

/**
 * Long commands get a short title, the same for Claude Code and OpenCode: the chat's tool row,
 * a finished background task, the background chips and the «Trabajando» line show the description,
 * else the first line with «…». The whole command is shown unfolded and is in the accessible name.
 * A permission card is not touched: it shows the whole command.
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { doingText } = await import('../web/src/doing.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const { ShortText } = await import('../web/src/components/ShortText.tsx');
const { AskCard, AskInput } = await import('../web/src/components/AskCard.tsx');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);
const script = 'set -e\ncd src\nfor f in *.ts; do\n  echo $f\ndone';
async function draw(items: ChatItem[], asks: AskView[] = [], lang: 'es' | 'en' = 'es') {
  appState.value = stateOf({ lang });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks, model: 'Opus' }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const what = () => box.querySelector('.tool-row .what')!;
/** What a reader hears for the row's title: the hidden text when there is one, else what is shown. */
const heard = (el: Element) => text(el.querySelector('.sr-only') ?? el);
const shown = (el: Element) => text(el.querySelector('[aria-hidden="true"]') ?? el);
const openRow = async () => { await act(async () => { (box.querySelector('.tool-row .ds-icon-btn') as HTMLElement).click(); }); await act(() => settle(10)); };
/** An OpenCode call, as its translator gives it (ACP's raw input carries bash's `description`). */
const opencodeItem = (id: string, input: Record<string, unknown>): ChatItem => ({ kind: 'tool', id, name: 'bash', input, toolCall: viewFromAcp({ kind: 'execute', title: String(input.description ?? 'bash'), rawInput: input }), running: false, result: { text: 'ok', isError: false } });

for (const assistant of ['Claude Code', 'OpenCode'] as const) {
  const item = (input: Record<string, unknown>) => (assistant === 'Claude Code' ? toolItem('b1', 'Bash', input) : opencodeItem('b1', input));

  test(`${assistant}: a long command with a description is titled by it; the whole command unfolds and is heard`, async () => {
    await draw([item({ command: script, description: 'Lista los ficheros de src' })]);
    assert.equal(shown(what()), 'Lista los ficheros de src');
    assert.equal(heard(what()), `Lista los ficheros de src: ${script.replace(/\s+/g, ' ')}`);
    assert.equal(box.querySelector('.tool-cmd'), null, 'folded: no script in the chat');
    await openRow();
    assert.equal(box.querySelector('.tool-cmd')?.textContent, script, 'unfolded: the whole command');
    assert.equal(box.querySelector('.tool-cmd')?.getAttribute('aria-label'), tr()('session.wholeCommand'));
  });

  test(`${assistant}: without a description, the first line with «…»; a one-line command stays as it is`, async () => {
    await draw([item({ command: script })]);
    assert.equal(shown(what()), 'set -e…');
    assert.equal(heard(what()), script.replace(/\s+/g, ' '), 'the whole command is heard');
    await draw([item({ command: 'npm test' })]);
    assert.equal(text(what()), 'npm test');
    assert.equal(what().querySelector('.sr-only'), null, 'nothing hidden when nothing is cut');
    await openRow();
    assert.equal(box.querySelector('.tool-cmd'), null, 'unfolded: no copy of a command already whole');
  });
}

test('a finished background task: its description in a short title, the whole of it heard', async () => {
  await draw([{ kind: 'task', id: 't1', description: script, status: 'completed' }]);
  const note = box.querySelector('.row-note-text')!;
  assert.equal(shown(note), 'set -e…');
  assert.equal(heard(note), script.replace(/\s+/g, ' '));
  assert.ok(note.getAttribute('title')?.startsWith('set -e'), 'and on hover');
  await draw([{ kind: 'task', id: 't2', description: 'Compila el proyecto', status: 'failed' }]);
  assert.equal(text(box.querySelector('.row-note-text')), 'Compila el proyecto');
});

test('a permission card is not touched: it shows the whole command, in the chat and in Te toca, for both assistants', async () => {
  appState.value = stateOf({ lang: 'es' });
  const cc = claudeTool('Bash', { command: script, description: 'Lista los ficheros de src' });
  const oc = { kind: 'execute' as const, title: 'Lista', rawInput: { command: script, description: 'Lista los ficheros de src' } };
  for (const ask of [
    { id: 'a1', ask: 'permission' as const, toolName: 'Bash', input: cc.input, toolCall: cc.toolCall, rule: null, acceptEdits: false, createdAt: 1 },
    { id: 'a2', ask: 'permission' as const, toolName: 'bash', input: oc.rawInput, toolCall: viewFromAcp(oc), rule: null, acceptEdits: false, createdAt: 1 },
  ]) {
    await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask }), box); });
    assert.equal(box.querySelector('pre.code')?.textContent, script, 'the chat\'s card');
    await act(async () => { render(h(AskInput, { ask, cwd: '/w', light: true }), box); });
    assert.equal(box.querySelector('code.code-chip')?.textContent, script, 'Te toca\'s card');
  }
});

test('the background chips and Te toca use the same piece', async () => {
  await act(async () => { render(h(ShortText, { class: 'ellipsis', text: script }), box); });
  assert.equal(shown(box.firstElementChild!), 'set -e…');
  assert.equal(heard(box.firstElementChild!), script.replace(/\s+/g, ' '));
  appState.value = stateOf({ lang: 'es' });
  const doing = (input: Record<string, unknown>) => { const c = claudeTool('Bash', input); return doingText({ cwd: '/w', state: 'running', activity: { name: c.name, toolCall: c.toolCall } }); };
  assert.equal(doing({ command: script }), tr()('doing.bash', { command: 'set -e…' }));
  assert.equal(doing({ command: script, description: 'Lista\ny cuenta' }), 'Lista…');
  // OpenCode's, through its translator: the same sentence.
  const oc = viewFromAcp({ kind: 'execute', title: 'x', rawInput: { command: script, description: 'Lista los ficheros' } });
  assert.equal(doingText({ cwd: '/w', state: 'running', activity: { name: 'bash', toolCall: oc } }), 'Lista los ficheros');
});
