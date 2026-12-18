import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * Favoritos is one list shared by both assistants: each menu shows only the favorites its
 * assistant can use, as its groups do. Claude Code's never shows a model of a provider that only
 * serves OpenCode, nor OpenCode's free ones; OpenCode's never shows Claude's.
 */
const provider = (id: string, name: string, assistants: string[]) => ({ id, preset: id, name, baseUrl: `https://${id}.example`, fastModel: null, models: [], needsKey: true, keyHint: 'ab12', flatRate: false, keyUrl: null, assistants });
const PAID = provider('ocp', 'OpenCode de pago', ['opencode']);
fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/defaults': { model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: ['opencode/big-pickle', 'openai/gpt-6', 'claude/opus', 'gateway/fast-1', 'ocp/paid-model'] },
  'GET /api/providers': { providers: [provider('openai', 'OpenAI', ['opencode']), PAID, provider('gateway', 'Gateway', ['claude-code'])], presets: [] },
  'GET /api/providers/ocp/models': [{ id: 'paid-model', name: 'paid-model', efforts: [], effortsKnown: false }],
  'GET /api/providers/openai/models': [{ id: 'gpt-6', name: 'gpt-6', efforts: [], effortsKnown: false }],
  'GET /api/providers/gateway/models': [{ id: 'fast-1', name: 'fast-1', efforts: [], effortsKnown: false }],
});
const { appState } = await import('../web/src/store.ts');
const { loadModelSettings } = await import('../web/src/models.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ModelMenu } = await import('../web/src/components/ModelPicker.tsx');
const box = document.createElement('div');
document.body.append(box);

async function favorites(props: Record<string, unknown>, freeModels = true): Promise<string[]> {
  appState.value = stateOf({ lang: 'es', opencode: { on: true, allowed: true, why: 'allowed' as const, freeModels } });
  await loadModelSettings();
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ModelMenu, { value: null, onPick: () => {}, assistant: 'claude-code', ...props }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  // The rows right after the «Favoritos» heading, up to the next thing that is not a model row.
  const rows: string[] = [];
  let el = [...box.querySelectorAll('.model-list > .menu-group')].find((g) => g.textContent === 'Favoritos')?.nextElementSibling;
  for (; el?.classList.contains('model-row'); el = el.nextElementSibling) rows.push(text(el.querySelector('.model-item')!));
  return rows;
}

test('Claude Code\'s menu: its own favorites and those of providers that serve it, never OpenCode\'s', async () => {
  const rows = await favorites({ assistant: 'claude-code' });
  assert.ok(rows.some((r) => r.includes('Opus')), rows.join(' | '));
  assert.ok(rows.some((r) => r.includes('fast-1')), rows.join(' | '));
  assert.ok(!rows.some((r) => r.includes('gpt-6')), `a provider that only serves OpenCode: ${rows.join(' | ')}`);
  assert.ok(!rows.some((r) => r.includes('big-pickle')), `an OpenCode free model: ${rows.join(' | ')}`);
});

test('OpenCode\'s menu: favorites of providers that serve it and its free ones while on, never Claude\'s', async () => {
  const rows = await favorites({ assistant: 'opencode' });
  assert.ok(rows.some((r) => r.includes('gpt-6')), rows.join(' | '));
  assert.ok(rows.some((r) => r.includes('big-pickle')), rows.join(' | '));
  assert.ok(!rows.some((r) => r.includes('Opus') || r.includes('fast-1')), rows.join(' | '));
  const off = await favorites({ assistant: 'opencode' }, false);
  assert.ok(!off.some((r) => r.includes('big-pickle')), `free models off: ${off.join(' | ')}`);
});

test('free models off: a paid provider that only serves OpenCode keeps its favorite in both menus', async () => {
  for (const props of [{ assistant: 'opencode' }, { assistant: 'claude-code', also: 'opencode' }]) {
    const rows = await favorites(props, false);
    assert.ok(rows.some((r) => r.includes('paid-model')), `${JSON.stringify(props)}: ${rows.join(' | ')}`);
  }
});

test('Ajustes with both assistants: the favorites of either', async () => {
  const rows = await favorites({ assistant: 'claude-code', also: 'opencode' });
  for (const name of ['Opus', 'fast-1', 'gpt-6', 'big-pickle']) assert.ok(rows.some((r) => r.includes(name)), `${name}: ${rows.join(' | ')}`);
});
