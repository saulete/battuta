import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, LEVELS_VIEW } from './web-dom.ts';
import type { SessionProposalView } from '../src/shared/api.ts';

/**
 * Te toca says the model a proposed session suggests for the assistant «Lanzar» starts it with: the
 * proposer's, Claude Code for a session without one. With no default model in Ajustes, the catalog's
 * default is Claude Code's already (nothing to suggest), but not OpenCode's, which does not use it.
 * Compared with that assistant's own default, as «Lanzar» takes it: Ajustes' model only when it serves it.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { defaults, providerList } = await import('../web/src/models.ts');
const { sessionProposals } = await import('../web/src/session-proposals.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionProposalDetail } = await import('../web/src/inbox/ProposalTurnDetail.tsx');
const box = document.createElement('div');
document.body.append(box);

const CATALOG = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · The recommended model', efforts: ['low', 'high'], auto: true },
  { value: 'opus', displayName: 'Opus 5.5', description: '', efforts: ['low', 'high'], auto: true },
  { value: 'haiku', displayName: 'Haiku 5.5', description: '', efforts: [], auto: false },
];

async function detail(assistant: 'claude-code' | 'opencode' | undefined, o: { model?: string | null; suggests?: string } = {}): Promise<string> {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code', 'opencode'] });
  catalog.value = { models: CATALOG, account: null };
  defaults.value = { ...defaults.value, model: o.model ?? null, effort: null, levels: LEVELS_VIEW };
  providerList.value = [];
  sessions.value = [summaryOf({ id: 'coord', state: 'idle', ...(assistant ? { assistant } : {}) })];
  const p: SessionProposalView = { id: 'p1', sessionId: 'coord', projectPath: '/w', createdAt: 1, draft: { prompt: 'Haz las pruebas', name: 'pruebas', model: o.suggests ?? 'claude/default' } };
  sessionProposals.value = [p];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionProposalDetail, { proposal: p }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  return text(box);
}
const suggestion = (): string => t.value('sessionProposal.turnSuggests', { model: '@' }).split('@')[0]!;

test('a session of Claude Code, or one saved without an assistant: the catalog\'s default is no suggestion', async () => {
  for (const a of ['claude-code', undefined] as const) {
    const shown = await detail(a);
    assert.equal(shown.includes(suggestion()), false, `${String(a)}: it is its default already`);
  }
});

test('a session of OpenCode: the catalog\'s default is said as its suggestion, since it launches with its own', async () => {
  const shown = await detail('opencode');
  assert.ok(shown.includes(suggestion()), shown);
  await act(async () => { render(null, box); });
});

test('the default of Ajustes counts only for the assistant it serves: Claude\'s Opus is a suggestion for OpenCode, not for Claude Code', async () => {
  assert.equal((await detail('claude-code', { model: 'claude/opus', suggests: 'claude/opus' })).includes(suggestion()), false, 'Claude Code: its default already');
  const shown = await detail('opencode', { model: 'claude/opus', suggests: 'claude/opus' });
  assert.ok(shown.includes(suggestion()), shown);
  await act(async () => { render(null, box); });
});
