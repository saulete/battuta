import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, stateOf, summaryOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { AskView } from '../src/shared/api.ts';

/**
 * What the chat shows of Battuta's own messages about routines: «Proponme qué automatizar» and
 * «Pedir un cambio» are a short row even when the server wrapped them in data blocks, a trial's
 * result is a row that says it went to the assistant (never its raw block), and a trial's chat
 * opened under its card does not draw its waiting permission again as «Ya no espera».
 */
mock.timers.enable({ apis: ['setInterval'] });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ChatView, routineRequest } = await import('../web/src/components/chat/index.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { automationViews } = await import('../web/src/automation.ts');
const { composeBuilderMessage } = await import('../src/core/builder-prompts.ts');
const { makeT } = await import('../src/shared/i18n/t.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const composed = (lang: 'es' | 'en', said: string) => composeBuilderMessage({
  tr: makeT(lang), text: said, nonce: 'a1b2c3d4e5f6',
  form: { projectPath: '/w/demo', name: 'Resumen', kind: 'text', prompt: 'Resume', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main' } as never,
});
const userItem = (id: string, said: string): ChatItem => ({ kind: 'user', id, text: said, origin: 'human', pending: false });
const draw = async (items: ChatItem[], sessionId = 's1', asks: AskView[] = [], more: Record<string, unknown> = {}) => {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ChatView, { items, cwd: '/w/demo', sessionId, asks, ...more }), box); });
};

afterEach(async () => {
  await act(async () => { render(null, box); });
  sessions.value = [];
  automationViews.value = {};
});

test('«Proponme qué automatizar» sent with a draft open (inside data blocks) is the short row', async () => {
  for (const lang of ['es', 'en'] as const) {
    assert.equal(routineRequest(composed(lang, makeT(lang)('routine.proposePrompt')))?.kind, 'propose', lang);
  }
  sessions.value = [summaryOf({ id: 's1' })];
  automationViews.value = { s1: { sessionId: 's1', draft: { form: null, proposal: null, savedAt: null, trials: [] }, creations: [] } };
  await draw([userItem('u1', composed('es', tr('routine.proposePrompt')))]);
  assert.equal(text(box.querySelector('.origin-row')), tr('session.routinePropose'));
  assert.equal(box.querySelector('.msg.user'), null, 'no bubble with Battuta\'s instructions');
  assert.equal(text(box).includes('propose_routine'), false);
});

test('«Pedir un cambio» that opened a new session (its first message in data blocks) is the short row', async () => {
  for (const lang of ['es', 'en'] as const) {
    const said = makeT(lang)('routine.changePrompt', { name: 'Resumen semanal' });
    assert.deepEqual(routineRequest(composed(lang, said)), { what: 'Resumen semanal', kind: 'change' }, lang);
  }
  sessions.value = [summaryOf({ id: 's1' })];
  automationViews.value = { s1: { sessionId: 's1', draft: { form: null, proposal: null, savedAt: null, trials: [] }, creations: [] } };
  await draw([userItem('u1', composed('es', tr('routine.changePrompt', { name: 'Resumen semanal' })))]);
  assert.equal(text(box.querySelector('.origin-row')), tr('session.routineChange', { what: 'Resumen semanal' }));
  assert.equal(text(box).includes('propose_routine'), false);
});

test('what the person wrote in a block is still their bubble, not a row', () => {
  assert.equal(routineRequest(composed('es', 'hazla los lunes')), null);
});

const trialText = (status: string) => [
  makeT('es')('builder.prompt.trialIntro'),
  '<<<battuta-trial>>>',
  `estado: ${status}`,
  'dijo: no encontré el fichero',
  '<<<end battuta-trial>>>',
].join('\n');

test('a trial\'s result is a row saying it went to the assistant, never its raw block', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  automationViews.value = { s1: { sessionId: 's1', draft: { form: null, proposal: null, savedAt: null, trials: [] }, creations: [] } };
  // As it arrives (Battuta's) and as a reload reads it back from the transcript.
  for (const item of [{ kind: 'user', id: 'b1', text: trialText('failed'), origin: 'system', battuta: true, pending: false }, userItem('b2', trialText('failed'))] as ChatItem[]) {
    await draw([item]);
    assert.equal(text(box).includes('<<<'), false, 'no raw mark');
    assert.equal(text(box).includes('estado:'), false);
    assert.equal(text(box.querySelector('.origin-row')), tr('session.trialResult', { status: tr('builder.trial.failed') }));
  }
});

test('outside a session with routines, a pasted trial block is shown whole', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  await draw([userItem('b1', trialText('failed'))]);
  assert.match(text(box), /<<<battuta-trial>>>/);
});

const runText = (lang: 'es' | 'en' = 'es') => [
  makeT(lang)('routines.fix.prompt', {
    context: [
      makeT(lang)('routines.fix.dataHead'),
      '<<<battuta-run>>>',
      makeT(lang)('routines.fix.state', { state: makeT(lang)('routines.run.failed') }),
      '<<<end battuta-run>>>',
      makeT(lang)('routines.fix.expectedLine', { text: 'las pruebas lentas' }),
    ].join('\n'),
  }),
].join('');

test('what «Arreglarla» hands to the assistant is a row, never its run marks', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  automationViews.value = { s1: { sessionId: 's1', draft: { form: null, proposal: null, savedAt: null, trials: [] }, creations: [] } };
  for (const lang of ['es', 'en'] as const) {
    appState.value = stateOf({ lang });
    await draw([userItem(`u-${lang}`, runText(lang))]);
    assert.equal(text(box).includes('<<<'), false, `${lang}: no raw mark`);
    assert.equal(text(box).includes('routines.fix'), false, `${lang}: not the instruction either`);
    assert.equal(text(box.querySelector('.origin-row')), makeT(lang)('session.runData'), lang);
  }
  appState.value = stateOf({ lang: 'es' });
});

test('outside a session with routines, a pasted run block is shown whole', async () => {
  sessions.value = [summaryOf({ id: 's1' })];
  await draw([userItem('b1', runText())]);
  assert.match(text(box), /<<<battuta-run>>>/);
});

test('the trial card says its result goes to the assistant and spends a turn', () => {
  for (const lang of ['es', 'en'] as const) {
    const told = makeT(lang)('builder.trial.told');
    assert.match(told, lang === 'es' ? /asistente/ : /assistant/);
    assert.match(told, lang === 'es' ? /coste/ : /cost/);
  }
});

const toolCall = { kind: 'execute' as const, title: 'rm -rf build', command: 'rm -rf build' };
const ask: AskView = { id: 'k1', ask: 'permission', toolName: 'Bash', input: { command: 'rm -rf build' }, toolCall, createdAt: 1, rule: 'Bash(rm -rf build)', acceptEdits: false } as never;
const askItem = { kind: 'ask', id: 'k1', ask: 'permission', toolName: 'Bash', input: { command: 'rm -rf build' }, toolCall, rule: 'Bash(rm -rf build)', acceptEdits: false, status: 'waiting' } as Extract<ChatItem, { kind: 'ask' }>;

test('a trial\'s chat under its card does not draw its waiting permission again as «Ya no espera»', async () => {
  sessions.value = [summaryOf({ id: 'tr1', automation: { kind: 'routine', role: 'trial', sessionId: 's1', trialId: 't1' }, asks: [ask] })];
  await draw([userItem('u1', 'haz la rutina'), askItem], 'tr1', [ask], { asksElsewhere: true });
  assert.equal(text(box).includes(tr('ask.done.cancelled')), false);
  assert.equal(box.querySelectorAll('.wait-card').length, 0, 'the card above it answers it');
  // Once it is no longer waiting, the chat says how it ended, as always: an answered permission
  // folds to its one line («Permitido»), not the card it had while it waited.
  await draw([userItem('u1', 'haz la rutina'), { ...askItem, status: 'allowed' }], 'tr1', [], { asksElsewhere: true });
  assert.ok(text(box.querySelector('.ask-fold')).includes(tr('ask.folded.allowed')));
});

test('a trial\'s permission has no foot about the box or opening the session', async () => {
  const { AskActions } = await import('../web/src/components/AskCard.tsx');
  sessions.value = [summaryOf({ id: 'tr1', automation: { kind: 'routine', role: 'trial', sessionId: 's1', trialId: 't1' }, asks: [ask] }), summaryOf({ id: 's1', asks: [ask] })];
  for (const place of ['chat', 'list'] as const) {
    await act(async () => { render(h(AskActions, { sessionId: 'tr1', cwd: '/w/demo', ask, place }), box); });
    assert.equal(text(box).includes(tr('ask.permissionFoot')) || text(box).includes(tr('ask.permissionFootList')), false, place);
    await act(async () => { render(h(AskActions, { sessionId: 's1', cwd: '/w/demo', ask, place }), box); });
    assert.ok(text(box).includes(tr(place === 'list' ? 'ask.permissionFootList' : 'ask.permissionFoot')), `a normal session keeps it (${place})`);
  }
});

test('Te toca names a trial by its routine, says it is its trial in the detail; any other session by its project', async () => {
  const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
  const { projects } = await import('../web/src/sessions.ts');
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  const trial = summaryOf({
    id: 'tr1',
    name: 'Prueba · Resumen',
    projectPath: '/w/demo',
    automation: { kind: 'routine', role: 'trial', sessionId: 's1', trialId: 't1' },
    asks: [{ id: 'k1', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, createdAt: 1 } as never],
  });
  sessions.value = [
    trial,
    summaryOf({
      id: 'n1',
      name: 'normal',
      projectPath: '/w/demo',
      asks: [{ id: 'k2', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, createdAt: 2 } as never],
    }),
  ];
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(h(InboxWorkspace, {}), box); });
  const rows = await until(async () => {
    await act(async () => { await settle(); });
    const found = [...box.querySelectorAll<HTMLButtonElement>('.bt-inbox-turn .ds-row')];
    return found.length >= 2 ? found : null;
  }, 'the Te toca rows');
  const trialRow = rows.find((r) => text(r).includes('Resumen'))!;
  assert.equal(text(trialRow.querySelector('.ds-row-title')), 'Resumen', 'the routine, not «Prueba · …»');
  assert.match(text(trialRow), /demo/);
  assert.match(text(rows.find((r) => text(r).includes('normal'))!), /demo/);
  await act(async () => { trialRow.click(); });
  const yourTrial = new RegExp(tr('builder.yourTrial', { name: 'Resumen' }));
  await until(async () => {
    await act(async () => { await settle(); });
    const detail = box.querySelector('.bt-turn-detail');
    return detail && yourTrial.test(text(detail)) ? detail : null;
  }, 'the trial detail');
  assert.match(text(box.querySelector('.bt-turn-detail')), yourTrial);
});
