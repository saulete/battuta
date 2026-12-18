import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { Engine } from '../src/engine/engine.ts';
import type { Effort } from '../src/shared/events.ts';
import { LEVELS_MAX, OpencodeLevels } from '../src/system/opencode-models.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The effort of an OpenCode session on the server: what its engine says it applied shows in the
 * summary (the chosen level stays saved for the next start); the levels of each model it chose are
 * handed on by Battuta's reference and kept for the page; ultracode stays Claude Code's.
 */
async function setup() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const inner = new FakeEngine();
  const oc: Engine = { traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false }, launch: (o, cb) => inner.launch(o, cb), rename: async () => {} };
  const levels: { assistant: string; ref: string; levels: Effort[] | null }[] = [];
  let n = 0;
  const mgr = new SessionManager({
    engine: claude, engines: { 'claude-code': claude, opencode: oc }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'),
    assistantServes: (assistant, provider) => assistant === 'opencode' && (provider === 'openai' || provider === 'groq'),
    assistantLaunch: async (_a, session) => ({ env: {}, ...(session.model ? { model: `oc-${session.model}` } : {}) }),
    onAssistantLevels: (assistant, ref, l) => levels.push({ assistant, ref, levels: l }),
  });
  await mgr.load();
  const open = async (effort?: Effort) => {
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'openai/gpt-6', ...(effort ? { effort } : {}) });
    await until(() => inner.sessions.length > 0 && mgr.view(id)!.summary.state !== 'starting', 'the session to start');
    return { id, session: inner.sessions.at(-1)! };
  };
  return { dir, mgr, inner, levels, open, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('what the engine applied shows in the summary; the chosen level stays saved', async () => {
  const s = await setup();
  try {
    const { id, session } = await open(s, 'medium');
    session.emit({ type: 'effort', model: 'oc-openai/gpt-6', levels: ['low', 'high', 'max'], applied: 'high' });
    const sum = s.mgr.view(id)!.summary;
    assert.equal(sum.effort, 'medium', 'the choice, for the next start');
    assert.equal(sum.appliedEffort, 'high', 'what is in force');
    // The levels go on by Battuta's reference, not the agent's name for the provider.
    assert.deepEqual(s.levels, [{ assistant: 'opencode', ref: 'openai/gpt-6', levels: ['low', 'high', 'max'] }]);
  } finally { await s.cleanup(); }
});

test('a model that takes no effort: nothing applied, and the dropped level is said in the log', async () => {
  const s = await setup();
  const said: string[] = [];
  const keep = console.error;
  console.error = (...a: unknown[]) => { said.push(a.map(String).join(' ')); };
  try {
    const { id, session } = await open(s, 'medium');
    session.emit({ type: 'effort', model: 'oc-openai/gpt-6', levels: [], applied: null, dropped: 'medium' });
    assert.equal(s.mgr.view(id)!.summary.appliedEffort, null);
    assert.equal(s.mgr.view(id)!.summary.effort, 'medium', 'kept for a model that takes it');
    assert.ok(said.some((l) => l.includes(id) && l.includes('medium') && l.includes('openai/gpt-6')), said.join('\n'));
  } finally { console.error = keep; await s.cleanup(); }
});

test('a change of effort or model forgets what was applied until the engine says it again', async () => {
  const s = await setup();
  try {
    const { id, session } = await open(s, 'medium');
    session.emit({ type: 'effort', model: 'oc-openai/gpt-6', levels: ['low', 'high', 'max'], applied: 'high' });
    await s.mgr.setEffort(id, 'low', false);
    assert.equal(s.mgr.view(id)!.summary.appliedEffort, undefined);
    session.emit({ type: 'effort', model: 'oc-openai/gpt-6', levels: ['low', 'high', 'max'], applied: 'low' });
    await s.mgr.setModel(id, 'openai/gpt-6-mini');
    assert.equal(s.mgr.view(id)!.summary.appliedEffort, undefined);
  } finally { await s.cleanup(); }
});

test('another provider keeps the chosen effort for OpenCode (its engine translates it); ultracode is refused', async () => {
  const s = await setup();
  try {
    const { id } = await open(s, 'high');
    await s.mgr.setModel(id, 'groq/llama-9');
    assert.equal(s.mgr.view(id)!.summary.effort, 'high');
    await assert.rejects(s.mgr.setEffort(id, 'high', true), /bad-model/);
  } finally { await s.cleanup(); }
});

async function open(s: Awaited<ReturnType<typeof setup>>, effort?: Effort) { return s.open(effort); }

test('a session with no model of its own (any free model): the agent\'s name for the model stays', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await until(() => s.inner.sessions.length > 0 && s.mgr.view(id)!.summary.state !== 'starting', 'the session to start');
    s.inner.sessions.at(-1)!.emit({ type: 'effort', model: 'opencode/big-pickle', levels: null, applied: null });
    assert.deepEqual(s.levels, [{ assistant: 'opencode', ref: 'opencode/big-pickle', levels: null }]);
  } finally { await s.cleanup(); }
});

test('going back to the running provider: an effort the engine refuses never stops the change of model', async () => {
  const s = await setup();
  const keep = console.error;
  console.error = () => {};
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold', assistant: 'opencode', model: 'openai/gpt-6', effort: 'medium' });
    await until(() => s.mgr.view(id)?.summary.state === 'running', 'the turn to run');
    const session = s.inner.sessions.at(-1)!;
    session.handle.setEffort = async () => { throw new Error('refused'); };
    // Another provider mid-turn: the process goes when the turn ends; meanwhile, a change of effort.
    await s.mgr.setModel(id, 'groq/llama-9');
    await s.mgr.setEffort(id, 'high', false);
    // Back to the provider it runs: the model changes in it, even though the effort was refused.
    await s.mgr.setModel(id, 'openai/gpt-6-mini');
    assert.equal(s.mgr.view(id)!.summary.modelRef, 'openai/gpt-6-mini');
    assert.ok(session.calls.some((c) => c.startsWith('model:') && c.includes('gpt-6-mini')), session.calls.join(','));
    session.release();
  } finally { console.error = keep; await s.cleanup(); }
});

test('two first notes at once are both kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'levels.json');
    const l = new OpencodeLevels(file);
    await Promise.all([l.note('p/a', ['low']), l.note('p/b', ['high'])]);
    assert.deepEqual(Object.keys((await new OpencodeLevels(file).view()).models).sort(), ['p/a', 'p/b']);
  } finally { await cleanup(); }
});

test('the levels kept: by model, «seen» once any model gave levels, written to disk, capped', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    let now = 1_000;
    const file = join(dir, 'levels.json');
    const l = new OpencodeLevels(file, () => now, 4);
    assert.deepEqual(await l.view(), { seen: false, models: {} });
    assert.equal(await l.note('openai/gpt-6', null), true);
    assert.deepEqual(await l.view(), { seen: false, models: { 'openai/gpt-6': null } }, 'no levels yet: not known that it takes none');
    assert.equal(await l.note('openai/gpt-7', ['low', 'high']), true);
    assert.equal((await l.view()).seen, true);
    assert.equal(await l.note('openai/gpt-7', ['low', 'high']), false, 'the same again: nothing to tell');
    assert.equal(await l.note('../etc/passwd', ['low']), false, 'not a model reference');
    // On disk, read back by another instance.
    assert.deepEqual(await new OpencodeLevels(file).view(), { seen: true, models: { 'openai/gpt-6': null, 'openai/gpt-7': ['low', 'high'] } });
    for (let i = 0; i < 4; i++) { now++; await l.note(`p/m${i}`, ['high']); }
    const v = await l.view();
    assert.equal(Object.keys(v.models).length, 4);
    assert.ok(LEVELS_MAX >= 100, 'room for the models of a big provider');
    assert.ok(!('openai/gpt-6' in v.models), 'the oldest go first');
    assert.ok(JSON.parse(await readFile(file, 'utf8')).version === 1);
  } finally { await cleanup(); }
});

test('a levels file that cannot be read is set aside and starts empty', async () => {
  const { dir, cleanup } = await tempDir();
  const keep = console.error;
  console.error = () => {};
  try {
    const file = join(dir, 'levels.json');
    await writeFile(file, '{"version":1,"seen":"yes"}');
    assert.deepEqual(await new OpencodeLevels(file).view(), { seen: false, models: {} });
    assert.ok((await readdir(dir)).some((n) => n.startsWith('levels.json.broken-')));
  } finally { console.error = keep; await cleanup(); }
});
