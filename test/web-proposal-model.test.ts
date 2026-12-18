import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, LEVELS_VIEW } from './web-dom.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { ProviderView, SessionProposalView } from '../src/shared/api.ts';

/**
 * The model of a proposed session, on its card and in Te toca, in Spanish and English: the
 * default unless the session suggests one of the same provider that exists; one of another provider
 * offered and marked but not chosen; one not available explained, never breaking the card. Te toca
 * always launches with the default and says what the session suggests.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { defaults, providerList, providerModels } = await import('../web/src/models.ts');
const { sessionProposals } = await import('../web/src/session-proposals.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionProposalCard } = await import('../web/src/components/SessionProposalCard.tsx');
const { launchProposal } = await import('../web/src/session-proposal-actions.ts');
const box = document.createElement('div');
document.body.append(box);

const CATALOG = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · The recommended model', efforts: ['low', 'high'], auto: true },
  { value: 'opus', displayName: 'Opus 5.5', description: '', efforts: ['low', 'high'], auto: true },
  { value: 'haiku', displayName: 'Haiku 5.5', description: '', efforts: [], auto: false },
];
const OLLAMA: ProviderView = { id: 'ollama', preset: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434', fastModel: null, models: [], needsKey: false, keyHint: null, flatRate: true, keyUrl: null } as ProviderView;
const proposal = (model?: string): SessionProposalView => ({ id: 'p1', sessionId: 'coord', projectPath: '/w', createdAt: 1, draft: { prompt: 'Haz las pruebas', name: 'pruebas', ...(model ? { model } : {}) } });
const item = (p: SessionProposalView): Extract<ChatItem, { kind: 'session-proposal' }> => ({ kind: 'session-proposal', id: p.id, draft: p.draft, status: 'waiting' });

async function card(model: string | undefined, lang: 'es' | 'en' = 'es') {
  appState.value = stateOf({ lang, ready: ['claude-code'] });
  catalog.value = { models: CATALOG, account: null };
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', levels: LEVELS_VIEW };
  providerList.value = [OLLAMA];
  providerModels.value = { ollama: { state: 'ok', models: [{ id: 'glm-5.1', name: 'glm-5.1', efforts: [], effortsKnown: false }] } };
  sessions.value = [summaryOf({ id: 'coord', state: 'idle' })];
  const p = proposal(model);
  sessionProposals.value = [p];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionProposalCard, { item: item(p), sessionId: 'coord' }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  return p;
}
const pill = () => text(box.querySelector('.sp-facts .model-pill')!);
const note = () => box.querySelector<HTMLElement>('[data-suggestion]');
async function launched(): Promise<Record<string, unknown>> {
  server.routes['POST /api/session-proposals/p1/accept'] = { sessionId: 'new' };
  const before = server.to('POST /api/session-proposals/p1/accept').length;
  await act(async () => { [...box.querySelectorAll('button')].find((b) => text(b) === t.value('sessionProposal.launch'))!.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const calls = server.to('POST /api/session-proposals/p1/accept');
  assert.equal(calls.length, before + 1);
  return calls.at(-1)!.body as Record<string, unknown>;
}

for (const lang of ['es', 'en'] as const) {
  test(`${lang}: without a suggestion, the default model, and «Lanzar» sends it`, async () => {
    await card(undefined, lang);
    assert.match(pill(), /Claude · Opus/);
    assert.equal(note(), null);
    assert.equal((await launched()).model, 'claude/opus');
  });

  test(`${lang}: a suggestion of the same provider comes chosen and both models are named`, async () => {
    await card('claude/haiku', lang);
    assert.match(pill(), /Claude · Haiku/);
    assert.equal(note()!.dataset.suggestion, 'same');
    assert.equal(text(note()!), t.value('sessionProposal.suggestedNote', { model: 'Claude · Haiku 5.5', default: 'Claude · Opus 5.5' }));
    const body = await launched();
    assert.equal(body.model, 'claude/haiku');
    assert.equal(body.effort, undefined, 'an effort the model does not take is left out');
  });

  test(`${lang}: a suggestion of another provider is offered, marked, but the default stays chosen`, async () => {
    await card('ollama/glm-5.1', lang);
    assert.match(pill(), /Claude · Opus/);
    assert.equal(note()!.dataset.suggestion, 'other');
    await act(async () => { box.querySelector<HTMLButtonElement>('.sp-facts .model-pill')!.click(); });
    const row = box.querySelector<HTMLButtonElement>('.suggested-model')!;
    assert.ok(text(row).includes(t.value('sessionProposal.suggested')));
    assert.equal((await launched()).model, 'claude/opus');
    // Chosen on purpose, it goes.
    if (!box.querySelector('.suggested-model')) await act(async () => { box.querySelector<HTMLButtonElement>('.sp-facts .model-pill')!.click(); });
    await act(async () => { box.querySelector<HTMLButtonElement>('.suggested-model')!.click(); });
    assert.equal((await launched()).model, 'ollama/glm-5.1');
  });

  test(`${lang}: a suggestion that does not exist, or of a provider not configured, falls back to the default and says so`, async () => {
    for (const bad of ['claude/no-such', 'openrouter/x', 'claude/<b>x</b>']) {
      await card(bad, lang);
      assert.match(pill(), /Claude · Opus/, bad);
      assert.equal(note()!.dataset.suggestion, 'unavailable', bad);
      assert.ok(!text(box).includes('<b>'), 'a badly written name is not shown');
      assert.equal((await launched()).model, 'claude/opus');
    }
  });
}

test('a Claude model written as its label is recognised; the default suggested again says nothing', async () => {
  await card('claude/haiku-5.5');
  assert.equal(note()!.dataset.suggestion, 'same');
  assert.match(pill(), /Claude · Haiku/);
  await card('claude/opus');
  assert.equal(note(), null);
});

test('while a provider\'s models are checked, «Lanzar» waits', async () => {
  await card('ollama/glm-5.1');
  providerModels.value = { ollama: { state: 'loading', models: [] } };
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.equal(note()!.dataset.suggestion, 'checking');
  assert.equal([...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === t.value('sessionProposal.launch'))!.disabled, true);
});

test('from Te toca, always the default, even with a suggestion', async () => {
  await card('claude/haiku');
  server.routes['POST /api/session-proposals/p1/accept'] = { sessionId: 'new' };
  await launchProposal(proposal('claude/haiku'), 'main');
  assert.equal((server.to('POST /api/session-proposals/p1/accept').at(-1)!.body as { model?: string }).model, 'claude/opus');
});

test('a session of OpenCode proposes: its card offers OpenCode\'s free models, none of Claude Code\'s, and launches with OpenCode', async () => {
  appState.value = stateOf({ lang: 'es', ready: ['opencode'], blocked: false, opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true } });
  server.routes['GET /api/assistants/opencode/models'] = { list: { at: Date.now(), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }] } };
  catalog.value = { models: CATALOG, account: null };
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', levels: LEVELS_VIEW };
  providerList.value = [];
  sessions.value = [summaryOf({ id: 'coord', state: 'idle', assistant: 'opencode', provider: 'opencode', model: 'opencode/big-pickle' })];
  const p = proposal();
  sessionProposals.value = [p];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionProposalCard, { item: item(p), sessionId: 'coord' }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.ok(pill().includes(t.value('modelMenu.opencodeDefault', { assistant: 'OpenCode' })), `OpenCode chooses: ${pill()}`);
  await act(async () => { (box.querySelector('.sp-facts .model-pill') as HTMLElement).click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const items = [...box.querySelectorAll<HTMLElement>('.model-item')].map((b) => text(b));
  assert.ok(items.some((i) => i.includes(t.value('modelMenu.opencodeFreeAny', { assistant: 'OpenCode' }))), items.join(' | '));
  assert.ok(items.some((i) => i.includes('Big Pickle')));
  assert.ok(!items.some((i) => /claude\/|Opus|Haiku/.test(i)), 'no Claude models');
  await act(async () => { (box.querySelector('.sp-facts .model-pill') as HTMLElement).click(); });
  const body = await launched();
  assert.equal(body.assistant, 'opencode');
  assert.equal(body.model, undefined, 'OpenCode picks one of its free models');
  assert.equal(body.effort, undefined, 'no effort of Claude Code\'s');
  assert.equal(body.worktree, undefined, 'main: nobody works there');
});

test('Te toca launches an OpenCode session\'s proposal with OpenCode, never Claude Code\'s default model; in a new worktree like any', async () => {
  sessions.value = [summaryOf({ id: 'coord', state: 'idle', assistant: 'opencode', provider: 'opencode' })];
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', ultracode: true };
  server.routes['POST /api/session-proposals/p1/accept'] = { sessionId: 'new' };
  const before = server.to('POST /api/session-proposals/p1/accept').length;
  await launchProposal(proposal(), 'new');
  const body = server.to('POST /api/session-proposals/p1/accept').slice(before).at(-1)!.body as Record<string, unknown>;
  assert.deepEqual({ assistant: body.assistant, model: body.model, effort: body.effort, ultracode: body.ultracode }, { assistant: 'opencode', model: undefined, effort: undefined, ultracode: undefined });
  assert.match(String(body.worktree), /^[a-z0-9][a-z0-9-]*$/, 'the new worktree asked for, for OpenCode too');
});

// A pill says what it changes before its value («Modelo: Claude · Opus»), not only in a
// tooltip a screen reader may not say.
test('the model pill\'s accessible name says what it is before its value', async () => {
  await card(undefined, 'es');
  const b = box.querySelector<HTMLButtonElement>('.sp-facts .model-pill')!;
  const ids = (b.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
  const name = ids.map((id) => text(document.getElementById(id))).join(' ');
  assert.match(name, /^Modelo Claude · Opus/, name);
  assert.match(text(b), /^Claude · Opus/, 'the visible text stays the value');
});

test('the permission mode chosen on the card goes with Lanzar', async () => {
  await card(undefined);
  const modePill = [...box.querySelectorAll<HTMLButtonElement>('.sp-facts .pill')].find((b) => text(b) === t.value('modes.default'))!;
  assert.ok(modePill, 'the mode control is in the card');
  await act(async () => { modePill.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const accept = [...box.querySelectorAll<HTMLButtonElement>('.mode-item')].find((b) => text(b).includes(t.value('modes.acceptEdits')))!;
  assert.ok(accept, 'the mode menu is open');
  await act(async () => { accept.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal((await launched()).permissionMode, 'acceptEdits');
});

test('the effort chosen on the card goes with Lanzar, clipped to the model', async () => {
  await card(undefined);
  await act(async () => { box.querySelector<HTMLButtonElement>('.sp-facts .model-pill')!.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const low = box.querySelector<HTMLButtonElement>(`button[aria-label="${t.value('effort.low')}"]`)!;
  assert.ok(low, 'the effort control is in the model menu');
  await act(async () => { low.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const body = await launched();
  assert.equal(body.effort, 'low');
});

test('the place chosen on the card: automatic, main and a new worktree', async () => {
  await card(undefined);
  const placePill = [...box.querySelectorAll<HTMLButtonElement>('.sp-facts .pill')].find((b) => text(b) === t.value('launch.placeAuto'))!;
  assert.ok(placePill, 'automatic is the default and is said');
  await act(async () => { placePill.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const fresh = [...box.querySelectorAll<HTMLButtonElement>('.sp-facts .menu-item')].find((b) => text(b) === t.value('worktree.optNew'))!;
  await act(async () => { fresh.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.ok([...box.querySelectorAll<HTMLButtonElement>('.sp-facts .pill')].some((b) => text(b) === t.value('launch.placeNew')));
  const made = await launched();
  assert.match(String(made.worktree), /^pruebas-[a-z0-9]{4}$/);
});

test('a loose name with several candidates: the card shows them and chooses none', async () => {
  await card(undefined);
  const base = proposal();
  const p = { ...base, draft: { ...base.draft, modelCandidates: [
    { ref: 'deepseek/deepseek-chat', source: 'favorite' as const },
    { ref: 'openrouter/deepseek/deepseek-r1', source: 'catalog' as const },
  ] } };
  sessionProposals.value = [p];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionProposalCard, { item: item(p), sessionId: 'coord' }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const candidates = [...box.querySelectorAll<HTMLButtonElement>('.sp-facts ~ .proposal-note .ds-btn--link, .proposal-note .ds-btn--link')].filter((b) => !b.closest('.sk-toggle'));
  assert.equal(candidates.length, 2);
  assert.ok(text(box).includes(t.value('sessionProposal.candidates')));
  await act(async () => { candidates[1]!.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal((await launched()).model, 'openrouter/deepseek/deepseek-r1');
});

test('both ready: the card shows the assistant and can switch it; Lanzar sends the chosen one', async () => {
  appState.value = stateOf({
    lang: 'es', ready: ['claude-code', 'opencode'], blocked: false,
    claudeCode: { on: true, chosen: true, forced: false },
    opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true },
  });
  catalog.value = { models: CATALOG, account: null };
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', levels: LEVELS_VIEW };
  providerList.value = [OLLAMA];
  sessions.value = [summaryOf({ id: 'coord', state: 'idle', assistant: 'claude-code' })];
  const p = proposal();
  sessionProposals.value = [p];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionProposalCard, { item: item(p), sessionId: 'coord' }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const selector = box.querySelector<HTMLButtonElement>('.assistant-pill .pill')!;
  assert.match(text(selector), /Claude Code/);
  await act(async () => { selector.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const opencode = [...box.querySelectorAll<HTMLButtonElement>('.assistant-pill .menu-item')].find((b) => text(b) === 'OpenCode')!;
  await act(async () => { opencode.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.match(text(box.querySelector<HTMLButtonElement>('.assistant-pill .pill')!), /OpenCode/);
  const body = await launched();
  assert.equal(body.assistant, 'opencode');
  assert.equal(body.model, undefined, 'no default model of Claude Code reaches OpenCode');
});

test('a proposed session whose assistant is not ready: Lanzar is off and says why', async () => {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], blocked: false });
  catalog.value = { models: CATALOG, account: null };
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', byAssistant: undefined };
  sessions.value = [summaryOf({ id: 'coord', state: 'idle', assistant: 'claude-code' })];
  const base = proposal();
  const p = { ...base, draft: { ...base.draft, assistant: 'opencode' as const } };
  sessionProposals.value = [p];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionProposalCard, { item: item(p), sessionId: 'coord' }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const launch = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === t.value('sessionProposal.launch'))!;
  assert.equal(launch.disabled, true);
  assert.equal(launch.getAttribute('data-tip'), t.value('sessionProposal.assistantNotReady'));
});

test('turning «Saltarse los permisos» off with the card open takes bypass out of the chosen mode', async () => {
  await card(undefined);
  await act(async () => { defaults.value = { ...defaults.value, allowBypass: true }; });
  const modePill = [...box.querySelectorAll<HTMLButtonElement>('.sp-facts .pill')].find((b) => text(b) === t.value('modes.default'))!;
  await act(async () => { modePill.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  const bypass = [...box.querySelectorAll<HTMLButtonElement>('.mode-item')].find((b) => text(b).includes(t.value('modes.bypassPermissions')))!;
  await act(async () => { bypass.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.ok([...box.querySelectorAll<HTMLButtonElement>('.sp-facts .pill')].some((b) => text(b) === t.value('modes.bypassPermissions')));
  await act(async () => { defaults.value = { ...defaults.value, allowBypass: false }; });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.ok([...box.querySelectorAll<HTMLButtonElement>('.sp-facts .pill')].some((b) => text(b) === t.value('modes.default')));
  assert.equal((await launched()).permissionMode, 'default');
});

test('plan appears only when the chosen assistant offers it', async () => {
  await card(undefined);
  const open = async () => {
    const pill = [...box.querySelectorAll<HTMLButtonElement>('.sp-facts .pill')].find((b) => text(b) === t.value('modes.default'))!;
    await act(async () => { pill.click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  };
  await open();
  assert.ok([...box.querySelectorAll('.mode-item')].some((b) => text(b).includes(t.value('modes.plan'))), 'Claude Code offers plan');
  // OpenCode, in this table, does not have plan: the card must not offer it.
  appState.value = stateOf({ lang: 'es', ready: ['claude-code', 'opencode'], blocked: false, assistants: { 'claude-code': { plan: true } as never, opencode: { plan: false } as never } });
  const base = proposal();
  const p = { ...base, draft: { ...base.draft, assistant: 'opencode' as const } };
  sessionProposals.value = [p];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionProposalCard, { item: item(p), sessionId: 'coord' }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  await open();
  assert.ok(![...box.querySelectorAll('.mode-item')].some((b) => text(b).includes(t.value('modes.plan'))), 'OpenCode without plan: no plan row');
});

test('a level chosen on the card goes alone: Battuta resolves its model and reserves', async () => {
  await card(undefined);
  await act(async () => { box.querySelector<HTMLButtonElement>('.sp-facts .level-pill')!.click(); });
  const advanced = [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => text(b).includes(t.value('levels.advanced')))!;
  await act(async () => { advanced.click(); });
  const body = await launched();
  assert.equal(body.level, 'advanced');
  assert.equal(body.model, undefined, 'the level decides the model, not the card');
});

test('one assistant: its fact draws the sparkles icon that says what it is', async () => {
  await card(undefined);
  const fact = [...box.querySelectorAll<HTMLElement>('.sp-facts > span')].find((span) => span.textContent?.trim() === 'Claude Code');
  assert.ok(fact, 'the assistant fact is there');
  assert.ok(fact.querySelector('svg'), 'the assistant fact has its icon');
});
