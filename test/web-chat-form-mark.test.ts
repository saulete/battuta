import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentChildren } from 'preact';
import { stateOf, summaryOf, text } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * The chat with a builder's message: the bubble shows exactly what the person wrote (the form block
 * goes behind Battuta's mark), and a panel can draw its own card for a routine proposal instead of
 * the usual one.
 */
mock.timers.enable({ apis: ['setInterval'] });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { blockOpen, blockEnd } = await import('../src/shared/builder-text.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
// A draft's trial: its messages carry the form's blocks too.
const builder = summaryOf({ id: 's1', automation: { kind: 'routine', role: 'trial', sessionId: 's0', trialId: 't1' } });
sessions.value = [builder];

const user: ChatItem = { kind: 'user', id: 'u1', text: `${blockOpen('battuta-user', 'abc12345')}\nmonta una rutina que suba el informe\n${blockEnd('abc12345')}\n\n${blockOpen('battuta-form', 'abc12345')}\n{}\n${blockEnd('abc12345')}\n\nAsí está ahora el formulario (sin guardar):`, origin: 'human', pending: false };
const proposal: Extract<ChatItem, { kind: 'proposal' }> = { kind: 'proposal', id: 'p1', routine: { name: 'informe', kind: 'ai', schedule: '0 9 * * *' }, status: 'waiting' };
const draw = async (renderProposal?: (item: Extract<ChatItem, { kind: 'proposal' }>) => ComponentChildren) => {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items: [user, proposal], cwd: '/w/demo', sessionId: 's1', asks: [], ...(renderProposal ? { renderProposal } : {}) }), box); });
};

test('the bubble shows what the person wrote, never the instructions behind the mark', async () => {
  await draw();
  const bubble = box.querySelector('.msg.user .bubble');
  assert.ok(bubble, 'the message is drawn');
  assert.equal(text(bubble), 'monta una rutina que suba el informe');
  assert.equal(text(box).includes('Así está ahora el formulario'), false, 'what goes behind the blocks stays out of the chat');
});

test('the answer, the person’s bubble and a message between sessions take the chat reading size', async () => {
  await act(async () => { render(null, box); });
  const items: ChatItem[] = [
    { kind: 'assistant', id: 'a1', text: 'Una respuesta larga.', streaming: false },
    { kind: 'user', id: 'u1', text: 'Una pregunta.', origin: 'human', pending: false },
    { kind: 'user', id: 'p1', text: 'Un mensaje de otra sesión.', origin: 'peer', fromName: 'otra', pending: false },
  ];
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  assert.equal(box.querySelector('.msg.assistant .text')?.classList.contains('ds-prose'), true, 'the answer');
  assert.equal(box.querySelector('.msg.user .bubble')?.classList.contains('ds-prose'), true, 'the person’s bubble');
  assert.equal(box.querySelector('.peer-body .md')?.classList.contains('ds-prose'), true, 'the message between sessions');
});

test('a message without the mark is drawn whole, as always', async () => {
  await act(async () => { render(null, box); });
  const plain: ChatItem = { kind: 'user', id: 'u2', text: 'una pregunta normal', origin: 'human', pending: false };
  await act(async () => { render(h(ChatView, { items: [plain], cwd: '/w/demo', sessionId: 's1', asks: [] }), box); });
  assert.equal(text(box.querySelector('.msg.user .bubble')), 'una pregunta normal');
});

test('a session with the «Automatizar» tab\'s draft shows only what the person wrote', async () => {
  const { automationViews } = await import('../web/src/automation.ts');
  sessions.value = [summaryOf({ id: 's1' })];
  automationViews.value = { s1: { sessionId: 's1', draft: { form: null, proposal: null, savedAt: null, trials: [] }, creations: [] } };
  try {
    await draw();
    assert.equal(text(box.querySelector('.msg.user .bubble')), 'monta una rutina que suba el informe');
  } finally { sessions.value = [builder]; automationViews.value = {}; }
});

test('a panel draws its own card for a routine proposal, and the usual one when it gives none', async () => {
  await draw((item) => h('div', { class: 'builder-change' }, `cambio ${item.id}`));
  assert.ok(box.querySelector('.builder-change'), 'the panel\'s card is drawn');
  assert.equal(box.querySelector('.proposal'), null, 'not the usual proposal card');

  await draw();
  const usual = box.querySelector('[role=group][data-proposal-id="p1"]');
  assert.ok(usual, 'the usual proposal card is back when no renderer is given');
  assert.ok(text(usual).includes('informe'));
});

test('in a session with the tab, the chat\'s card says where its proposal went', async () => {
  const { automationViews } = await import('../web/src/automation.ts');
  sessions.value = [summaryOf({ id: 's1' })];
  try {
    automationViews.value = { s1: { sessionId: 's1', draft: { form: null, proposal: { id: 'p1', at: 1, draft: proposal.routine }, savedAt: null, trials: [] }, creations: [] } };
    await draw();
    assert.ok(text(box.querySelector('[data-proposal-id="p1"]')).includes(tr('routines.proposal.inTab')), 'the open draft\'s proposal is in the tab');
    automationViews.value = { s1: { sessionId: 's1', draft: null, creations: [{ kind: 'routine', id: 'r9', name: 'informe' }] } };
    await draw();
    assert.ok(text(box.querySelector('[data-proposal-id="p1"]')).includes(tr('routines.proposal.created')), 'created from the tab');
  } finally { sessions.value = [builder]; automationViews.value = {}; }
});

test('other proposals (a skill, a session) keep their own cards', async () => {
  await act(async () => { render(null, box); });
  const skill: ChatItem = { kind: 'skill-proposal', id: 'k1', skill: { name: 'cierre', description: 'Cierra el mes', instructions: 'Hazlo', replaces: false }, status: 'waiting' };
  let asked = 0;
  await act(async () => { render(h(ChatView, { items: [skill], cwd: '/w/demo', sessionId: 's1', asks: [], renderProposal: () => { asked++; return h('div', { class: 'builder-change' }); } }), box); });
  assert.equal(asked, 0, 'the renderer is only for routine proposals');
});

test('a normal session shows a block pasted into it whole', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  try {
    await draw();
    const shown = text(box.querySelector('.msg.user .bubble'));
    assert.match(shown, /<<<battuta-user abc12345>>>/, 'nothing is cut outside a builder');
    assert.match(shown, /Así está ahora el formulario/);
  } finally { sessions.value = [builder]; }
});
