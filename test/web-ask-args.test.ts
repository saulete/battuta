import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AskView } from '../src/shared/api.ts';
import type { AskAnswer } from '../web/src/api.ts';

/**
 * The permission card offers «Permitir siempre … con otros argumentos» only for a simple
 * command, and answers with its own decision. A compound one keeps the exact option only.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/sessions/s1/asks/p1': { ruleId: 'r1' } });
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { AskCard } = await import('../web/src/components/AskCard.tsx');
const box = document.createElement('div');
document.body.append(box);

const ask = (command: string, rule: string): AskView => ({
  id: 'p1', ask: 'permission', toolName: 'Bash', input: { command },
  toolCall: { kind: 'execute', title: 'Bash', detail: { command } }, rule, acceptEdits: false, createdAt: 1,
});

test('a simple command offers the rule with other arguments, and the answer says so', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: ask('npm test -- login', 'Bash(npm test -- login)') }), box); });
  const args = [...box.querySelectorAll<HTMLButtonElement>('.rule-btn')].find((b) => text(b).includes('con otros argumentos'));
  assert.ok(args, 'the option is on the card');
  assert.doesNotMatch(text(args), /npm test/, 'the scope is on its own line');
  assert.deepEqual([...box.querySelectorAll('.rule-scope')].map(text), ['Bash(npm test -- login)', 'npm test'], 'each rule under its button');
  assert.ok([...box.querySelectorAll('.rule-btn')].some((b) => text(b).includes('esta orden')), 'and the exact one');
  await act(async () => { args.click(); });
  await act(async () => { await settle(); });
  const call = server.to('POST /api/sessions/s1/asks/p1').at(-1);
  assert.equal((call!.body as AskAnswer & { decision: string }).decision, 'always-any');
});

test('a compound command gets no rule with other arguments', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(AskCard, { sessionId: 's1', cwd: '/w', ask: ask('npm test; rm -rf x', 'Bash(npm test; rm -rf x)') }), box); });
  assert.equal([...box.querySelectorAll('.rule-btn')].some((b) => text(b).includes('con otros argumentos')), false);
  assert.ok([...box.querySelectorAll('.rule-btn')].some((b) => text(b).includes('esta orden')), 'the exact one stays');
});
