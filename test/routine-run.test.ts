import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiRunOptions, aiRunOptionsIfReady, writesProposer } from '../src/core/routine-run.ts';
import type { Routine } from '../src/core/routines.ts';

/**
 * The options a routine's AI run gets (spec 6, B4): the one function a real run and «Probar» share.
 * Characterizes what `runAi` passed before the extraction: text or recipe, with and without model,
 * effort, permissions and assistant, and the default model of a template.
 */
const routine = (over: Partial<Routine> = {}): Routine => ({
  id: 'r1', name: 'informe', projectPath: '/w', kind: 'ai', schedule: '0 9 * * *',
  missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, rev: 0, ...over,
});
const launch = async () => ({ text: '/battuta:receta el mes', readable: [{ path: '/w/datos.csv', folder: false }], recipe: { name: 'receta', layer: 'user-local' } });
const noDefault = () => undefined;
const deps = (model: string | undefined = undefined, launched = launch) => ({ recipeLaunch: launched, defaultModel: () => model });

test('a run without a ready assistant or with a model that does not fit does not create options', async () => {
  await assert.rejects(aiRunOptionsIfReady(routine({ prompt: 'hazlo' }), '/w', deps(), [], () => null), /assistant-not-ready/);
  await assert.rejects(aiRunOptionsIfReady(routine({ prompt: 'hazlo', assistant: 'opencode' }), '/w', deps(), ['opencode'], () => 'assistant-model'), /assistant-not-ready/, 'a missing model is the assistant not being ready, not a model that changed');
  await assert.rejects(aiRunOptionsIfReady(routine({ prompt: 'hazlo', assistant: 'opencode', model: 'sonnet' }), '/w', deps(), ['claude-code', 'opencode'], (a, m) => (a === 'opencode' && m === 'sonnet' ? 'assistant-model' : null)), /assistant-model/);
  const ok = await aiRunOptionsIfReady(routine({ prompt: 'hazlo' }), '/w', deps(), ['claude-code'], () => null);
  assert.equal(ok.text, 'hazlo');
});

test('a text routine: the prompt, Claude Code and Manual by default, without a model', async () => {
  assert.deepEqual(await aiRunOptions(routine({ prompt: 'hazlo' }), '/w', deps()), {
    cwd: '/w', text: 'hazlo', assistant: 'claude-code', permissionMode: 'default', routineId: 'r1', name: 'informe',
  });
});

test('model, effort, permissions and assistant go as the routine has them', async () => {
  assert.deepEqual(await aiRunOptions(routine({ prompt: 'hazlo', assistant: 'opencode', model: 'opencode/big', effort: 'high', permissionMode: 'acceptEdits' }), '/w', deps()), {
    cwd: '/w', text: 'hazlo', assistant: 'opencode', permissionMode: 'acceptEdits', model: 'opencode/big', effort: 'high', routineId: 'r1', name: 'informe',
  });
});

test('a recipe sends its launch text, the files it can read and which recipe it is', async () => {
  assert.deepEqual(await aiRunOptions(routine({ recipe: { name: 'receta' } }), '/w', deps(undefined, launch)), {
    cwd: '/w', text: '/battuta:receta el mes', readable: [{ path: '/w/datos.csv', folder: false }], recipe: { name: 'receta', layer: 'user-local' },
    assistant: 'claude-code', permissionMode: 'default', routineId: 'r1', name: 'informe',
  });
});

test('a routine without a model takes its level (its type\'s, else Normal), and passes the level on', async () => {
  let asked = '';
  const withDefault = { recipeLaunch: launch, defaultModel: (a: string, level?: string) => { asked = `${a}:${level ?? 'normal'}`; return level === 'advanced' ? 'claude/opus' : 'claude/sonnet'; } };
  const t = await aiRunOptions(routine({ prompt: 'hazlo', template: 'kit-informe' }), '/w', withDefault);
  assert.equal(t.model, 'claude/sonnet');
  assert.equal(asked, 'claude-code:normal');
  const plain = await aiRunOptions(routine({ prompt: 'hazlo' }), '/w', withDefault);
  assert.equal(plain.model, 'claude/sonnet', 'no template, still Normal');
  const strong = await aiRunOptions(routine({ prompt: 'hazlo', level: 'advanced' }), '/w', withDefault);
  assert.equal(strong.model, 'claude/opus');
  assert.equal(strong.level, 'advanced');
});

test('a routine a session proposes takes the proposer\'s assistant only while it is on: a third one turned off is not written', () => {
  const on = new Set(['third']);
  const isOn = (a: string) => on.has(a);
  assert.equal(writesProposer({ kind: 'ai' }, 'third', isOn), true);
  on.delete('third');
  assert.equal(writesProposer({ kind: 'ai' }, 'third', isOn), false, 'turned off: never written into a new routine');
  on.add('third');
  assert.equal(writesProposer({ kind: 'ai', assistant: 'claude-code' }, 'third', isOn), false, 'the proposal names its own');
  assert.equal(writesProposer({ kind: 'ai', replaces: 'r1' }, 'third', isOn), false, 'a change keeps its routine\'s');
  assert.equal(writesProposer({ kind: 'script' }, 'third', isOn), false, 'a script has no assistant');
  assert.equal(writesProposer({ kind: 'ai' }, undefined, isOn), false, 'no proposer');
});
