import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { defaultSettings } from '../src/core/prefs.ts';
import { levelOfType, levelsView, saveLevelLabel, saveLevelVariant, saveLevelTypes } from '../src/core/levels/store.ts';
import { CAPABILITIES, type AssistantId, type CapabilityTable } from '../src/shared/assistants.ts';
import type { LevelsView } from '../src/shared/levels.ts';

test('the views: Normal from byAssistant, Superior reserves Avanzado, and the type table has its defaults', () => {
  const s = defaultSettings();
  s.defaults.byAssistant = { 'claude-code': { model: 'claude/opus', effort: 'high', ultracode: true } };
  const first = levelsView(s);
  const byId = (v: LevelsView, id: string) => v.levels.find((l) => l.id === id)!;
  assert.equal(byId(first, 'normal').variants['claude-code']?.model, 'claude/opus');
  assert.equal(byId(first, 'normal').variants['claude-code']?.ultracode, true);
  assert.deepEqual(byId(first, 'superior').variants['claude-code']?.reservations, [{ level: 'advanced' }]);
  assert.equal(byId(first, 'fast').variants['claude-code']?.effort, 'low');
  assert.equal(first.types['mail-classify'], 'fast');
  assert.equal(levelOfType(s, 'routine'), 'normal');
});

test('saving Normal goes to byAssistant, with its reserves apart; the others stay in levels', () => {
  const s = defaultSettings();
  saveLevelVariant(s, 'normal', 'claude-code', { model: 'claude/haiku', effort: 'low', ultracode: false, reservations: [{ model: 'openrouter/glm' }] });
  assert.equal(s.defaults.byAssistant?.['claude-code']?.model, 'claude/haiku');
  assert.equal(s.defaults.byAssistant?.['claude-code']?.effort, 'low');
  assert.deepEqual(s.levels?.normal?.['claude-code']?.reservations, [{ model: 'openrouter/glm' }]);
  saveLevelVariant(s, 'advanced', 'opencode', { model: 'opencode/big', effort: 'high', ultracode: false, reservations: [], permissionMode: 'acceptEdits' });
  assert.equal(s.levels?.advanced?.opencode?.model, 'opencode/big');
  assert.equal(s.levels?.advanced?.opencode?.permissionMode, 'acceptEdits');
  assert.equal(s.levels?.advanced?.opencode?.ultracode, false, 'ultracode is Claude Code\'s alone');
  saveLevelTypes(s, { routine: 'advanced', 'mail-reply': 'normal' });
  assert.equal(levelOfType(s, 'routine'), 'advanced');
  assert.equal(s.levels?.types?.['mail-reply'], undefined, 'the default is not written');
  saveLevelVariant(s, 'advanced', 'opencode', null);
  assert.equal(s.levels?.advanced?.opencode, undefined);
});

test('ultracode is saved by the capability table, not the assistant name', () => {
  const third = 'third' as AssistantId;
  const table = (ultracode: boolean): CapabilityTable => ({ ...CAPABILITIES, [third]: { ...CAPABILITIES['claude-code'], ultracode } });
  const variant = { model: 'x/y', effort: 'high' as const, ultracode: true, reservations: [] };
  const s = defaultSettings();
  saveLevelVariant(s, 'advanced', third, variant, (x) => x, table(true));
  assert.equal(s.levels?.advanced?.[third]?.ultracode, true);
  saveLevelVariant(s, 'advanced', third, variant, (x) => x, table(false));
  assert.equal(s.levels?.advanced?.[third]?.ultracode, false);
  saveLevelVariant(s, 'normal', 'claude-code', { model: null, effort: null, ultracode: true, reservations: [] });
  assert.equal(s.defaults.byAssistant?.['claude-code']?.ultracode, true, 'Claude Code, as today');
});

test('/api/levels: the page reads and saves the four levels, and /api/defaults brings the same view', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const get = async (path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as LevelsView & { levels?: LevelsView };
    const post = async (body: unknown) => fetch(`${base}/api/levels`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const levels = await get('/api/levels');
    assert.equal(levels.levels.length, 4);
    assert.equal(levels.types.session, 'normal');
    const defaults = await get('/api/defaults');
    assert.equal(defaults.levels?.levels.length, 4, 'the page reads them with the defaults');

    const saved = await post({ level: 'advanced', assistant: 'claude-code', variant: { model: 'claude/opus', effort: 'high', ultracode: false, reservations: [{ model: 'openrouter/glm' }] } });
    assert.equal(saved.status, 200);
    const after = (await saved.json()) as LevelsView;
    assert.equal(after.levels.find((l) => l.id === 'advanced')?.variants['claude-code']?.model, 'claude/opus');
    assert.equal((await post({ level: 'advanced', label: { name: 'Máximo' } })).status, 200);
    const named = (await (await fetch(`${base}/api/levels`, { headers: h })).json()) as LevelsView;
    assert.equal(named.levels.find((l) => l.id === 'advanced')?.name, 'Máximo');
    assert.equal((await post({ types: { routine: 'advanced' } })).status, 200);
    const types = (await (await fetch(`${base}/api/levels`, { headers: h })).json()) as LevelsView;
    assert.equal(types.types.routine, 'advanced');
    assert.equal((await post({ level: 'advanced', assistant: 'claude-code', variant: null })).status, 200);
  } finally { await app.close(); await cleanup(); }
});


test('the name and the phrase are the person\'s, and renaming does not touch the type or a routine\'s level', () => {
  const s = defaultSettings();
  saveLevelLabel(s, 'advanced', { name: 'Máximo', phrase: 'Para lo que cuesta.' });
  saveLevelTypes(s, { routine: 'advanced' });
  const v = levelsView(s);
  const advanced = v.levels.find((l) => l.id === 'advanced')!;
  assert.equal(advanced.name, 'Máximo');
  assert.equal(advanced.phrase, 'Para lo que cuesta.');
  assert.equal(advanced.cost, 3);
  assert.equal(levelOfType(s, 'routine'), 'advanced', 'the identifier is still advanced');
  assert.equal(v.levels.find((l) => l.id === 'superior')?.cost, 4);
  saveLevelLabel(s, 'advanced', { name: null });
  assert.equal(levelsView(s).levels.find((l) => l.id === 'advanced')?.name, undefined);
  assert.equal(levelsView(s).levels.find((l) => l.id === 'advanced')?.phrase, 'Para lo que cuesta.');
});

test('the view suggests the configured models of each level, only for the assistant that serves them', () => {
  const s = defaultSettings();
  const v = levelsView(s, (x) => x, ['claude/opus-4-1', 'openrouter/qwen2.5-max', 'openai/gpt-sol'], (ref, a) => a === 'claude-code' ? ref.startsWith('claude/') || ref.startsWith('openai/') : ref.startsWith('openrouter/'));
  const advanced = v.levels.find((l) => l.id === 'advanced')!;
  assert.deepEqual(advanced.suggestions?.['claude-code'], ['claude/opus-4-1', 'openai/gpt-sol']);
  assert.deepEqual(advanced.suggestions?.opencode, ['openrouter/qwen2.5-max']);
  assert.equal(v.levels.find((l) => l.id === 'superior')?.suggestions, undefined, 'nothing configured for it');
  assert.ok(v.levels.find((l) => l.id === 'superior')?.families?.length);
});
