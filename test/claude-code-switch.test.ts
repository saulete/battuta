import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { AssistantSettings, claudeCodeView, turnOffProblem } from '../src/core/assistant-settings.ts';
import { tempDir } from './helpers.ts';
import { SessionManager, turnOffImpact } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';

/**
 * Claude Code's switch: each person's, on unless turned off; at least one assistant on, and
 * never off for one that cannot answer yet. What turning it off cuts is counted before it is asked.
 */
test('never chosen: on, and a file from before keeps everything it had', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'assistant-settings.json');
    await writeFile(file, JSON.stringify({ version: 1, opencode: { freeModels: true, on: true } }));
    const a = new AssistantSettings(file);
    await a.load();
    assert.equal(a.claudeCodeChosen, true, 'not in the file: on');
    await a.setClaudeCodeOn(false);
    const b = new AssistantSettings(file);
    await b.load();
    assert.equal(b.claudeCodeChosen, false);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).opencode, { freeModels: true, on: true }, 'OpenCode\'s untouched');
  } finally { await cleanup(); }
});

test('off by choice, but on while no other assistant is on (a server took OpenCode away): nobody is left without one', () => {
  assert.deepEqual(claudeCodeView({ chosen: true, opencodeOn: true }), { on: true, chosen: true, forced: false });
  assert.deepEqual(claudeCodeView({ chosen: false, opencodeOn: true }), { on: false, chosen: false, forced: false });
  assert.deepEqual(claudeCodeView({ chosen: false, opencodeOn: false }), { on: true, chosen: false, forced: true });
});

test('Claude Code off only with OpenCode on and ready; OpenCode off only with Claude Code on', () => {
  const ok = { claudeOn: true, opencodeOn: true, opencodeReady: true };
  assert.equal(turnOffProblem('claude-code', ok), null);
  assert.equal(turnOffProblem('claude-code', { ...ok, opencodeOn: false, opencodeReady: false }), 'last-assistant');
  assert.equal(turnOffProblem('claude-code', { ...ok, opencodeReady: false }), 'other-not-ready', 'no program, no free models nor provider: never in silence');
  assert.equal(turnOffProblem('opencode', ok), null);
  assert.equal(turnOffProblem('opencode', { ...ok, claudeOn: false }), 'last-assistant');
});

test('what turning an assistant off cuts, counted: working, waiting for the person, background tasks, /loop, routines', () => {
  const s = (o: Record<string, unknown>) => ({ assistant: 'claude-code', state: 'idle', status: 'open', asks: [], tasks: [], crons: [], routineId: null, ...o }) as never;
  const impact = turnOffImpact([
    s({ state: 'running' }),
    s({ state: 'running', routineId: 'r1', tasks: [{ id: 't1', description: 'build', startedAt: 1 }] }),
    s({ state: 'requires_action', asks: [{ id: 'a1' }] }),
    s({ state: 'idle', crons: [{ id: 'c1', schedule: '*/5', recurring: true, prompt: 'mira' }, { id: 'c2', schedule: 'once', recurring: false, prompt: 'x' }] }),
    s({ state: 'dormant' }),
    s({ state: 'running', status: 'closed' }),
    s({ state: 'running', assistant: 'opencode' }),
  ], 'claude-code');
  assert.deepEqual(impact, { working: 2, waiting: 1, tasks: 1, crons: 2, routines: 1 });
});


const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
/** Battuta's sessions with Claude Code's switch in the test's hands. */
async function managed() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const state = { on: true };
  let n = 0;
  const mgr = new SessionManager({
    engine: claude, engines: { 'claude-code': claude }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000003${String(++n).padStart(2, '0')}`, t: makeT('es'),
    assistantOn: (a) => a !== 'claude-code' || state.on,
  });
  await mgr.load();
  return { dir, mgr, claude, state, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('Claude Code off: no process of it starts, by any way in (Remote Control included); the person\'s own message is refused', async () => {
  const s = await managed();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    s.state.on = false;
    await s.mgr.assistantOff('claude-code');
    await settle();
    assert.equal(s.mgr.view(id)!.summary.state, 'dormant');
    const before = s.claude.sessions.length;
    await assert.rejects(s.mgr.remoteControl(id, true), /assistant-unavailable/);
    await assert.rejects(s.mgr.send(id, 'otra', 'now'), /assistant-unavailable/);
    await assert.rejects(s.mgr.send(id, 'y otra', 'now'), /assistant-unavailable/);
    assert.equal(s.claude.sessions.length, before, 'nothing launched');
    const notices = s.mgr.view(id)!.items.filter((i) => i.kind === 'notice' && /Claude Code/.test(i.text ?? ''));
    assert.equal(notices.length, 1, 'said once');
  } finally { await s.cleanup(); }
});

test('Claude Code off: an answer of a session that answers to it, and «Al acabar», wait in its queue and go once it is on again', async () => {
  const s = await managed();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina' });
    await settle();
    s.state.on = false;
    await s.mgr.assistantOff('claude-code');
    await settle();
    const before = s.claude.sessions.length;
    await s.mgr.send(id, 'la respuesta de la hija', 'now', 'hija');
    await s.mgr.send(id, 'después', 'after');
    assert.equal(s.claude.sessions.length, before, 'nothing launched while off');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 2, 'kept, not lost');
    s.state.on = true;
    s.mgr.assistantBackOn('claude-code');
    await settle(200);
    assert.ok(s.claude.sessions.length > before, 'it starts again');
    const got = s.claude.sessions.at(-1)!.received.join(' | ');
    assert.ok(got.includes('la respuesta de la hija'), got);
  } finally { await s.cleanup(); }
});
