import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Routines } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';

/**
 * A routine runs with the assistant chosen for it (Claude Code unless another is). Its model must
 * be one that assistant can use, checked when it is created and when it is changed; a run never falls
 * back to Claude Code. A Battuta from before drops the field and runs it with Claude Code (spec).
 */
const at = (s: string) => new Date(s).getTime();
// As wiring says it: OpenAI serves OpenCode only; Claude's own models (no provider) serve Claude Code only.
const runFits = (assistant: string, model: string | undefined): string | null => {
  const provider = model?.includes('/') ? model.split('/')[0] : model ? 'claude' : undefined;
  if (assistant === 'opencode') return provider === 'openai' ? null : 'assistant-model';
  return provider === 'openai' ? 'assistant-model' : null;
};

async function setup(off: boolean | 'claude-code' = false) {
  const t = await tempDir();
  let now = at('2026-11-02T08:59:00');
  const ai: { name: string; assistant?: string; model?: string }[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, publish: () => {},
    runAi: async (x) => { ai.push({ name: x.name, ...(x.assistant ? { assistant: x.assistant } : {}), ...(x.model ? { model: x.model } : {}) }); return `s-${ai.length}`; },
    runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }),
    send: async () => {},
    runFits,
    assistantOff: (a) => (off === 'claude-code' ? a === 'claude-code' : off && a === 'opencode'),
  });
  await r.load();
  return { ...t, r, ai, set: (s: string) => { now = at(s); }, cleanup: async () => { await r.flush(); await t.cleanup(); } };
}
const draft = { name: 'Resumen', kind: 'ai', schedule: '0 9 * * *', prompt: 'resume' };

test('created from a card with OpenCode and a model it serves: kept, and its runs start OpenCode with it', async () => {
  const s = await setup();
  try {
    const p = await s.r.propose('s1', '/w', draft);
    assert.ok(typeof p !== 'string');
    const x = await s.r.accept(p.id, { assistant: 'opencode', model: 'openai/gpt-6' });
    assert.equal(x.assistant, 'opencode');
    s.set('2026-11-02T09:00:20');
    await s.r.tick();
    assert.deepEqual(s.ai, [{ name: 'Resumen', assistant: 'opencode', model: 'openai/gpt-6' }]);
    // Kept on disk as chosen.
    const saved = JSON.parse(await readFile(join(s.dir, 'routines.json'), 'utf8')) as { routines: { assistant?: string }[] };
    assert.equal(saved.routines[0]!.assistant, 'opencode');
  } finally { await s.cleanup(); }
});

test('an assistant and a model that do not go together are refused when created, and the card stays', async () => {
  const s = await setup();
  try {
    const p = await s.r.propose('s1', '/w', draft);
    assert.ok(typeof p !== 'string');
    await assert.rejects(s.r.accept(p.id, { assistant: 'opencode', model: 'sonnet' }), /assistant-model/, 'OpenCode with a model of Claude\'s');
    await assert.rejects(s.r.accept(p.id, { assistant: 'opencode' }), /assistant-model/, 'OpenCode with no model');
    await assert.rejects(s.r.accept(p.id, { model: 'openai/gpt-6' }), /assistant-model/, 'Claude Code with a model only OpenCode uses');
    assert.equal(s.r.view().proposals.length, 1, 'the card stays');
    assert.equal(s.r.view().routines.length, 0);
  } finally { await s.cleanup(); }
});

test('and when changed: the assistant or the model alone, checked against the other', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'r', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', prompt: 'p', assistant: 'opencode', model: 'openai/gpt-6' });
    await assert.rejects(s.r.update(x.id, { model: 'sonnet' }), /assistant-model/);
    await assert.rejects(s.r.update(x.id, { assistant: 'claude-code' }), /assistant-model/, 'Claude Code would keep a model only OpenCode uses');
    await s.r.update(x.id, { assistant: 'claude-code', model: 'sonnet' });
    const now = s.r.view().routines[0]!;
    assert.equal(now.assistant, undefined, 'Claude Code: nothing written, as routines from before');
    assert.equal(now.model, 'sonnet');
    // A change that does not touch either is not refused by an old pair.
    await s.r.update(x.id, { name: 'otro' });
  } finally { await s.cleanup(); }
});

test('a run whose assistant is off does not start, and never with Claude Code instead', async () => {
  const s = await setup(true);
  try {
    await s.r.add({ name: 'r', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', prompt: 'p', assistant: 'opencode', model: 'openai/gpt-6' });
    s.set('2026-11-02T09:00:20');
    await s.r.tick();
    assert.deepEqual(s.ai, [], 'no session at all');
    const run = s.r.view().routines[0]!.runs[0]!;
    assert.equal(run.error, 'assistant-off');
    assert.equal(run.sessionId, undefined);
  } finally { await s.cleanup(); }
});

test('a routine of Claude Code with Claude Code off does not start, and never with OpenCode instead', async () => {
  const s = await setup('claude-code');
  try {
    await s.r.add({ name: 'r', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', prompt: 'p' });
    s.set('2026-11-02T09:00:20');
    await s.r.tick();
    assert.deepEqual(s.ai, [], 'no session at all');
    assert.equal(s.r.view().routines[0]!.runs[0]!.error, 'assistant-off');
  } finally { await s.cleanup(); }
});

test('«Pedir un cambio»: the new version keeps the routine\'s assistant unless the card changes it', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'r', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', prompt: 'p', assistant: 'opencode', model: 'openai/gpt-6' });
    const p = await s.r.propose('s1', '/w', { ...draft, replaces: x.id, assistant: 'opencode', model: 'openai/gpt-6' });
    assert.ok(typeof p !== 'string');
    assert.equal(s.r.settingsOf(p).assistant, 'opencode');
    await s.r.accept(p.id, {});
    assert.equal(s.r.view().routines[0]!.assistant, 'opencode', 'kept');
  } finally { await s.cleanup(); }
});

test('the card can take a proposal of OpenCode back to Claude Code', async () => {
  const s = await setup();
  try {
    const p = await s.r.propose('s1', '/w', { ...draft, assistant: 'opencode', model: 'openai/gpt-6' });
    assert.ok(typeof p !== 'string');
    const x = await s.r.accept(p.id, { assistant: 'claude-code', model: 'sonnet' });
    assert.equal(x.assistant, undefined, 'Claude Code: nothing written');
    assert.equal(x.model, 'sonnet');
  } finally { await s.cleanup(); }
});

test('«Pedir un cambio» that does not say its assistant: the routine keeps its own, never Claude Code without saying', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'r', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', prompt: 'p', assistant: 'opencode', model: 'openai/gpt-6' });
    const p = await s.r.propose('s1', '/w', { ...draft, replaces: x.id, model: 'openai/gpt-6' });
    assert.ok(typeof p !== 'string');
    await s.r.accept(p.id, {});
    assert.equal(s.r.view().routines[0]!.assistant, 'opencode', 'kept');
  } finally { await s.cleanup(); }
});

test('a run whose session could not start because its model is gone fails with that reason, and shows in Te toca', async () => {
  const s = await setup();
  try {
    const p = await s.r.propose('s1', '/w', draft);
    assert.ok(typeof p !== 'string');
    const made = await s.r.accept(p.id, { assistant: 'opencode', model: 'openai/gpt-6' });
    const run = await s.r.runNow(made.id);
    // As wiring tells it: the session closed before starting, and why.
    await s.r.onSession(run.sessionId!, { asks: 0, finished: false, ok: null, unseen: true, ended: true, failed: 'model-gone' });
    const after = s.r.view().routines.flatMap((r) => r.runs).find((x) => x.id === run.id)!;
    assert.equal(after.status, 'failed');
    assert.equal(after.error, 'model-gone', 'its reason, not «ended»');
    assert.ok(s.r.view().attention.some((x) => x.id === run.id), 'in Te toca');
  } finally { await s.cleanup(); }
});

test('a saved routine without an assistant loads as Claude Code\'s (no field); one with it null or empty is kept aside, never run as another', async () => {
  const s = await setup();
  try {
    const base = await s.r.add({ name: 'sin campo', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', prompt: 'p' });
    await s.r.flush();
    const file = join(s.dir, 'routines.json');
    const data = JSON.parse(await readFile(file, 'utf8')) as { routines: Record<string, unknown>[] };
    const saved = data.routines[0]!;
    assert.equal('assistant' in saved, false, 'Claude Code is written as no field');
    data.routines.push(
      { ...saved, id: '22222222-2222-4222-8222-222222222222', name: 'nulo', assistant: null },
      { ...saved, id: '33333333-3333-4333-8333-333333333333', name: 'vacío', assistant: '' },
      { ...saved, id: '44444444-4444-4444-8444-444444444444', name: 'opencode', assistant: 'opencode', model: 'openai/gpt-6' },
    );
    await writeFile(file, JSON.stringify(data));
    const again = new Routines({ home: s.dir, now: () => at('2026-11-02T08:59:00'), publish: () => {}, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }), send: async () => {} });
    await again.load();
    const loaded = again.view().routines;
    assert.deepEqual(loaded.map((r) => [r.name, r.assistant]), [['sin campo', undefined], ['opencode', 'opencode']]);
    assert.equal(loaded[0]!.id, base.id);
    await again.flush();
    const broken = (JSON.parse(await readFile(file, 'utf8')) as { broken: { kind: string; entry: { name: string } }[] }).broken;
    assert.deepEqual(broken.map((b) => [b.kind, b.entry.name]), [['routine', 'nulo'], ['routine', 'vacío']]);
  } finally { await s.cleanup(); }
});

test('Claude Code saved is no field and reads back as Claude Code; OpenCode saved is OpenCode', async () => {
  const s = await setup();
  try {
    const x = await s.r.add({ name: 'r', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', prompt: 'p', assistant: 'opencode', model: 'openai/gpt-6' });
    await s.r.update(x.id, { assistant: 'claude-code', model: 'sonnet' });
    assert.equal(s.r.view().routines[0]!.assistant, undefined, 'Claude Code: nothing written');
    await s.r.flush();
    const file = join(s.dir, 'routines.json');
    assert.equal('assistant' in (JSON.parse(await readFile(file, 'utf8')) as { routines: object[] }).routines[0]!, false);
    s.set('2026-11-02T09:00:20');
    await s.r.tick();
    assert.deepEqual(s.ai, [{ name: 'r', model: 'sonnet' }], 'run with no assistant named: Claude Code downstream');
    await s.r.update(x.id, { assistant: 'opencode', model: 'openai/gpt-6' });
    assert.equal(s.r.view().routines[0]!.assistant, 'opencode');
    // A proposal's card: Claude Code is no assistant in the settings, OpenCode is.
    const p = await s.r.propose('s1', '/w', { ...draft, name: 'otra' });
    assert.ok(typeof p !== 'string');
    assert.equal('assistant' in s.r.settingsOf(p, { assistant: 'claude-code' }), false);
    assert.equal(s.r.settingsOf(p, { assistant: 'opencode', model: 'openai/gpt-6' }).assistant, 'opencode');
  } finally { await s.cleanup(); }
});
