import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { toolItem } from './claude-tool.ts';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { viewFromAcp } from '../src/engine/acp/translate.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * Without the development tools (the Office profile: `vcs` off) the chat folds what is technical:
 * an answer's foot (assistant, model, cost, time) behind «Detalles», with «Copiar» at hand; every run
 * of tool calls, even one call or one change to a file, behind its line in words; nothing opens its
 * code by itself. With them on, everything as before. The same for Claude Code and OpenCode.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const ALL = MODULES.filter((m) => !m.hidden).map((m) => m.id);
const profile = (office: boolean, lang: 'es' | 'en' = 'es') => { appState.value = stateOf({ lang, modules: { on: office ? ALL.filter((id) => id !== 'vcs' && id !== 'terminal' && id !== 'worktrees') : ALL } } as never); };

async function draw(items: ChatItem[]) {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [], model: 'Opus' }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
const click = async (el: Element | null) => { assert.ok(el, 'the control is there'); await act(async () => { (el as HTMLElement).click(); }); await act(async () => { await settle(); }); };
afterEach(async () => { await act(async () => { render(null, box); }); });

const answer = (id: string, text: string): ChatItem => ({ kind: 'assistant', id, text, streaming: false, usage: { tokens: 959 } });
const turn = (id: string): ChatItem => ({ kind: 'turn', id, ok: true, subtype: 'success', costUsd: 0.05, durationMs: 3000 });
const claudeBash = (id: string) => toolItem(id, 'Bash', { command: `npm test -- ${id}`, description: 'Run the tests' });
const claudeEdit = (id: string) => toolItem(id, 'Edit', { file_path: '/w/demo/a.txt', old_string: 'uno', new_string: 'dos' });
const claudeGrep = (id: string) => toolItem(id, 'Grep', { pattern: 'hola' }, { text: 'a.txt\nb.txt', isError: false });
const openBash = (id: string): ChatItem => { const input = { command: `npm test -- ${id}`, description: 'Run the tests' }; return { kind: 'tool', id, name: 'bash', input, toolCall: viewFromAcp({ kind: 'execute', title: 'Run the tests', rawInput: input }), running: false, result: { text: 'ok', isError: false } }; };
const openEdit = (id: string): ChatItem => ({ kind: 'tool', id, name: 'edit', input: {}, toolCall: viewFromAcp({ kind: 'edit', title: 'a.txt', locations: [{ path: '/w/demo/a.txt' }], content: [{ type: 'diff', path: '/w/demo/a.txt', oldText: 'uno', newText: 'dos' }] }), running: false, result: { text: 'ok', isError: false } });

const ASSISTANTS = [
  { name: 'Claude Code', bash: claudeBash, edit: claudeEdit },
  { name: 'OpenCode', bash: openBash, edit: openEdit },
];

test('Office: an answer\'s foot is folded behind «Detalles», «Copiar» stays at hand', async () => {
  profile(true);
  await draw([answer('a1', 'Hecho.'), turn('t1')]);
  const foot = box.querySelector('.msg.assistant .msg-foot')!;
  assert.ok(foot, 'the foot is there');
  assert.ok(!text(foot).includes('Opus'), 'no model while folded');
  assert.equal(foot.querySelector('.foot-turn'), null, 'no turn cost while folded');
  const copy = [...foot.querySelectorAll('button')].find((b) => text(b) === tr('session.copy'));
  assert.ok(copy, '«Copiar» at hand');
  const toggle = foot.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  assert.equal(text(toggle), tr('session.footDetails'));
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  await click(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(text(foot).includes('Opus'), 'unfolded: the model');
  assert.ok(foot.querySelector('.foot-turn'), 'unfolded: the turn\'s cost and time');
  const shown = document.getElementById(toggle.getAttribute('aria-controls')!);
  assert.ok(shown && foot.contains(shown), 'the control names what it unfolds');
});

test('Development: the foot as before, with no «Detalles»', async () => {
  profile(false);
  await draw([answer('a1', 'Hecho.'), turn('t1')]);
  const foot = box.querySelector('.msg.assistant .msg-foot')!;
  assert.ok(text(foot).includes('Opus'));
  assert.ok(foot.querySelector('.foot-turn'));
  assert.equal(foot.querySelector('button[aria-expanded]'), null);
});

for (const a of ASSISTANTS) {
  test(`Office (${a.name}): one command is a line in words, its command only when unfolded`, async () => {
    profile(true);
    await draw([answer('a1', 'Voy.'), a.bash('b1'), answer('a2', 'Hecho.')]);
    const head = box.querySelector<HTMLButtonElement>('.tool-group .group-head')!;
    assert.ok(head, 'a folded line');
    assert.equal(text(head.querySelector('.grow')), 'Una orden');
    assert.equal(head.getAttribute('aria-expanded'), 'false');
    assert.ok(!text(box).includes('npm test'), 'no command in sight');
    assert.ok(!text(head).includes(tr('session.tools', { n: 1 })), 'no «1 herramientas»');
    await click(head);
    assert.ok(text(box.querySelector('.tool-group-body')).includes('npm test -- b1'), 'unfolded: the command');
  });

  test(`Office (${a.name}): a short change folds into its line and never opens its code by itself`, async () => {
    profile(true);
    await draw([a.edit('e1'), answer('a1', 'Hecho.')]);
    const head = box.querySelector<HTMLButtonElement>('.tool-group .group-head')!;
    assert.equal(text(head.querySelector('.grow')), 'Cambió un fichero (+1 −1)');
    assert.equal(box.querySelector('.diff-lines'), null);
    await click(head);
    assert.ok(box.querySelector('.edit-card'), 'unfolded: its card');
    assert.equal(box.querySelector('.diff-lines'), null, 'the card is still closed');
    await click(box.querySelector('.edit-card .edit-head button[aria-expanded]'));
    assert.ok(box.querySelector('.diff-lines'), 'the code only when asked for');
  });

  test(`Development (${a.name}): a command keeps its row and a short change opens, as before`, async () => {
    profile(false);
    await draw([a.bash('b1'), answer('a1', 'Voy.'), a.edit('e1'), answer('a2', 'Hecho.')]);
    assert.equal(box.querySelector('.tool-group'), null, 'no folded line for a single call');
    assert.ok(text(box.querySelector('.tool-row-wrap')).includes('npm test -- b1'));
    assert.ok(box.querySelector('.edit-card .diff-lines'), 'a short change shows its lines');
  });
}

test('Office: a run with a change and a search reads as one line in words', async () => {
  profile(true);
  await draw([claudeGrep('g1'), claudeEdit('e1'), answer('a1', 'Hecho.')]);
  assert.equal(box.querySelectorAll('.tool-group').length, 1, 'the change does not split the run');
  assert.equal(text(box.querySelector('.tool-group .group-head .grow')), 'Buscó una vez y cambió un fichero (+1 −1)');
  assert.ok(text(box.querySelector('.tool-group .group-head')).includes(tr('session.tools', { n: 2 })));
});

for (const a of ASSISTANTS) {
  test(`Office (${a.name}): a change still running reads «Está cambiando un fichero», its code folded`, async () => {
    profile(true);
    await draw([{ ...a.edit('e1'), running: true, result: undefined } as ChatItem]);
    const head = box.querySelector('.tool-group .group-head')!;
    assert.equal(text(head.querySelector('.grow')), 'Está cambiando un fichero');
    assert.ok(text(head).includes(tr('task.running')), 'said running');
    assert.equal(box.querySelector('.diff-lines'), null);
  });
}

test('Office: a search and a change still running read as one sentence', async () => {
  profile(true);
  await draw([claudeGrep('g1'), { ...claudeEdit('e1'), running: true, result: undefined } as ChatItem]);
  assert.equal(text(box.querySelector('.tool-group .group-head .grow')), 'Buscó una vez y está cambiando un fichero');
});

test('Development: a search and a new file still being written read as before', async () => {
  profile(false);
  const write = { ...toolItem('w1', 'Write', { file_path: '/w/demo/nuevo.txt', content: 'hola' }), running: true, result: undefined } as ChatItem;
  await draw([claudeGrep('g1'), write]);
  const head = box.querySelector('.tool-group .group-head')!;
  assert.ok(head, 'the run folds as before');
  assert.equal(text(head.querySelector('.grow')), 'Buscó una vez');
  assert.ok(text(head).includes(tr('task.running')), 'said running');
});

test('Office: one call that is not a read, search, change or command says «Una herramienta»', async () => {
  profile(true);
  await draw([toolItem('m1', 'mcp__drive__list_files', { folder: 'x' }), answer('a1', 'Hecho.')]);
  assert.equal(text(box.querySelector('.tool-group .group-head .grow')), tr('session.tools1'));
});

test('turning the development tools on or off redraws an open chat', async () => {
  profile(true);
  await draw([claudeBash('b1'), answer('a1', 'Hecho.'), turn('t1')]);
  assert.ok(box.querySelector('.tool-group'));
  await act(async () => { profile(false); });
  await act(async () => { await settle(); });
  assert.equal(box.querySelector('.tool-group'), null);
  assert.ok(box.querySelector('.tool-row-wrap'));
  assert.ok(text(box.querySelector('.msg-foot')).includes('Opus'));
});

test('Office (English): a change still running opens with «Changing a file», with its subject', async () => {
  for (const a of ASSISTANTS) {
    profile(true, 'en');
    await draw([{ ...a.edit('e1'), running: true, result: undefined } as ChatItem]);
    const head = text(box.querySelector('.tool-group .group-head .grow')!);
    assert.equal(head, 'Changing a file', a.name);
    assert.ok(!head.startsWith('Is '), 'no subjectless «Is changing a file»');
  }
});

test('Office (English): a change that does not open the sentence keeps «is changing a file»', async () => {
  profile(true, 'en');
  await draw([claudeGrep('g1'), { ...claudeEdit('e1'), running: true, result: undefined } as ChatItem]);
  assert.equal(text(box.querySelector('.tool-group .group-head .grow')), 'Searched once and is changing a file');
});
