import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { SessionManager, SessionError } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';
import { Usage } from '../src/core/usage.ts';
import { until } from './until.ts';

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

async function setup(extra: Partial<ConstructorParameters<typeof SessionManager>[0]> = {}) {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const published: { type: string; data: any }[] = [];
  let n = 0;
  const rules = new PermissionRules(dir);
  await rules.load();
  const notified: string[] = [];
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: (n) => notified.push(n.body), env: { PATH: '/bin', CLAUDECODE: '1' }, claudePath: undefined, appVersion: '0.0.1',
    publish: (type, data) => published.push({ type, data }), newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'), ...extra,
  });
  await mgr.load();
  return { dir, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); }, engine, mgr, published, rules, notified };
}

test('create launches with a filtered env, sends the first message and names the session after it', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'haiku', text: 'Revisa el README y dime qué falta en la sección de instalación, por favor' });
    await settle(10);
    const fake = s.engine.sessions[0]!;
    assert.equal(fake.opts.sessionId, id);
    assert.equal(fake.opts.resume, false);
    assert.equal(fake.opts.env.CLAUDECODE, undefined);
    assert.equal(fake.opts.env.CLAUDE_AGENT_SDK_CLIENT_APP, 'battuta/0.0.1');
    // Its own git commits take the author only from git's config, never a guessed one.
    assert.deepEqual([fake.opts.env.GIT_CONFIG_COUNT, fake.opts.env.GIT_CONFIG_KEY_0, fake.opts.env.GIT_CONFIG_VALUE_0], ['1', 'user.useConfigOnly', 'true']);
    assert.deepEqual(fake.received, ['Revisa el README y dime qué falta en la sección de instalación, por favor']);
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.name.length <= 60, true);
    assert.match(v.summary.name, /^Revisa el README/);
    assert.equal(v.summary.state, 'idle');
    assert.equal(v.summary.lastTurnCostUsd, 0.002);
    assert.deepEqual(v.items.map((i) => i.kind), ['user', 'assistant', 'turn']);
    assert.equal((v.items[0] as { pending: boolean }).pending, false);
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8'));
    assert.equal(saved.sessions[0].id, id);
    assert.equal(saved.sessions[0].nameSource, 'first-message');
    assert.ok(s.published.some((p) => p.type === 'chat' && p.data.sessionId === id));
    assert.ok(s.published.some((p) => p.type === 'session' && p.data.id === id));
  } finally { await s.cleanup(); }
});

test('a relative or missing folder is refused', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.mgr.create({ cwd: 'relative/path', permissionMode: 'default', text: 'hola' }), /folder/);
    await assert.rejects(s.mgr.create({ cwd: join(s.dir, 'nope'), permissionMode: 'default', text: 'hola' }), /folder/);
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: '   ' }), /empty/);
  } finally { await s.cleanup(); }
});

test('a new worktree is refused in a folder that is not a git repository, before anything starts', async () => {
  // With Battuta's way to make one, as the app always has: the folder is looked at before it is asked.
  const s = await setup({ newWorktree: async () => { throw new Error('not asked: the folder is no repository'); } });
  try {
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', worktree: 'new-thing' }), /not-a-repo/);
    assert.equal(s.engine.sessions.length, 0, 'no process was started');
    // In main it works as always.
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    assert.equal(s.engine.sessions.length, 1);
  } finally { await s.cleanup(); }
});

test('"now" goes in mid-turn; "after" waits for the result and several are joined', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.state, 'running');
    await s.mgr.send(id, 'ahora va', 'now');
    await s.mgr.send(id, 'luego uno', 'after');
    await s.mgr.send(id, 'luego dos', 'after');
    const fake = s.engine.sessions[0]!;
    assert.deepEqual(fake.received, ['hold first', 'ahora va']);
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((q) => q.text), ['luego uno', 'luego dos']);
    fake.release();
    await settle(20);
    assert.deepEqual(fake.received, ['hold first', 'ahora va', 'luego uno\n\nluego dos']);
    assert.deepEqual(s.mgr.view(id)!.summary.queue, []);
  } finally { await s.cleanup(); }
});

test('"after" on an idle session is sent straight away', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno' });
    await settle(10);
    await s.mgr.send(id, 'dos', 'after');
    await settle(10);
    assert.deepEqual(s.engine.sessions[0]!.received, ['uno', 'dos']);
  } finally { await s.cleanup(); }
});

test('stopping the turn holds the queue: send now or discard', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold this' });
    await settle();
    await s.mgr.send(id, 'para después', 'after');
    await s.mgr.send(id, 'otro', 'after');
    await s.mgr.interrupt(id);
    await settle(20);
    const fake = s.engine.sessions[0]!;
    assert.ok(fake.calls.includes('interrupt'));
    assert.deepEqual(fake.received, ['hold this'], 'nothing goes out after stopping');
    const q = s.mgr.view(id)!.summary.queue;
    assert.deepEqual(q.map((x) => [x.text, x.held]), [['para después', true], ['otro', true]]);
    await s.mgr.discardQueued(id, q[1]!.id);
    await s.mgr.sendQueued(id, q[0]!.id);
    await settle(20);
    assert.deepEqual(fake.received, ['hold this', 'para después']);
    assert.deepEqual(s.mgr.view(id)!.summary.queue, []);
  } finally { await s.cleanup(); }
});

test('model and permission mode change in the session and are saved', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.setModel(id, 'opus');
    await s.mgr.setMode(id, 'acceptEdits');
    await settle();
    const fake = s.engine.sessions[0]!;
    assert.deepEqual(fake.calls, ['model:opus', 'mode:acceptEdits']);
    const v = s.mgr.view(id)!.summary;
    assert.equal(v.model, 'opus');
    assert.equal(v.permissionMode, 'acceptEdits');
  } finally { await s.cleanup(); }
});

test('a Claude variant the provider answers 404 to is saved and run as its family alias', async () => {
  const catalogModels = [
    { value: 'fable', displayName: 'Fable 5.2', description: '', efforts: [] },
    { value: 'claude-fable-5-2', displayName: 'Fable 5.2', description: '', efforts: [] },
  ];
  const s = await setup({ catalogModels: () => catalogModels });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/claude-fable-5-2', text: 'hola' });
    await settle(10);
    assert.equal(s.engine.sessions[0]!.opts.model, 'fable');
    assert.equal(s.mgr.view(id)!.summary.modelRef, 'claude/fable');
    // A change in the session takes the same way, and the process gets the alias too.
    await s.mgr.setModel(id, 'claude/claude-fable-5-2');
    assert.equal(s.mgr.view(id)!.summary.modelRef, 'claude/fable');
    assert.ok(s.engine.sessions[0]!.calls.includes('model:fable'));
  } finally { await s.cleanup(); }
});

test('a dead variant saved before is read as the alias when the session starts again', async () => {
  let catalogModels: { value: string; displayName: string; description: string; efforts: string[] }[] = [];
  const s = await setup({ catalogModels: () => catalogModels });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/claude-fable-5-2', text: 'hola' });
    await settle(10);
    // No catalog yet (a cold start): the reference stays as it was.
    assert.equal(s.engine.sessions[0]!.opts.model, 'claude-fable-5-2');
    catalogModels = [
      { value: 'fable', displayName: 'Fable 5.2', description: '', efforts: [] },
      { value: 'claude-fable-5-2', displayName: 'Fable 5.2', description: '', efforts: [] },
    ];
    // A save leaves the file with the alias, not the dead variant.
    await s.mgr.close(id);
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8'));
    assert.equal(saved.sessions[0].model, 'claude/fable');
    await s.mgr.send(id, 'otra', 'after');
    await settle(20);
    assert.equal(s.engine.sessions[1]!.opts.model, 'fable');
  } finally { await s.cleanup(); }
});

test('close ends the process; writing to a closed session resumes it with the same id', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.close(id);
    assert.ok(s.engine.sessions[0]!.calls.includes('close'));
    assert.equal(s.mgr.view(id)!.summary.state, 'closed');
    assert.equal(s.mgr.view(id)!.summary.status, 'closed');
    await s.mgr.send(id, 'otra', 'now');
    await settle(10);
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
    assert.equal(s.engine.sessions[1]!.opts.resume, true);
    assert.equal(s.engine.sessions[1]!.opts.sessionId, id);
    assert.deepEqual(s.engine.sessions[1]!.received, ['otra']);
  } finally { await s.cleanup(); }
});

test('after a Battuta restart an open session resumes with the same id when written to', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.shutdown();
    const engine2 = new FakeEngine();
    const mgr2 = new SessionManager({ engine: engine2, home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0.0.1', publish: () => {}, newId: () => 'x', t: makeT('es') });
    await mgr2.load();
    assert.equal(mgr2.view(id)!.summary.state, 'dormant');
    await mgr2.send(id, 'sigo', 'now');
    await settle(10);
    assert.equal(engine2.sessions[0]!.opts.resume, true);
    assert.equal(engine2.sessions[0]!.opts.sessionId, id);
    assert.deepEqual(engine2.sessions[0]!.received, ['sigo']);
    await mgr2.flush();
  } finally { await s.cleanup(); }
});

test('a session whose folder is gone resumes in the project folder and says so in the chat', async () => {
  let project = '';
  const s = await setup({ projectOf: async () => project });
  try {
    project = s.dir;
    const wt = join(s.dir, 'wt');
    await mkdir(wt);
    const id = await s.mgr.create({ cwd: wt, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.close(id);
    // The session removed its own worktree (after merging it): its folder no longer exists.
    await rm(wt, { recursive: true });
    await s.mgr.send(id, 'sigo', 'now');
    await settle(10);
    const again = s.engine.sessions[1]!;
    assert.equal(again.opts.resume, true);
    assert.equal(again.opts.cwd, project);
    assert.deepEqual(again.received, ['sigo']);
    const notice = s.mgr.view(id)!.items.find((i) => i.kind === 'notice' && i.notice === 'info') as { text: string } | undefined;
    assert.ok(notice && notice.text.includes(wt) && notice.text.includes(project));
    await s.mgr.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8'));
    assert.equal(saved.sessions[0].cwd, project);
  } finally { await s.cleanup(); }
});

test('a session whose folder and project are both gone fails with a clear error, not a launch', async () => {
  const s = await setup();
  try {
    const gone = join(s.dir, 'gone');
    await mkdir(gone);
    const id = await s.mgr.create({ cwd: gone, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.close(id);
    await rm(gone, { recursive: true });
    await assert.rejects(s.mgr.send(id, 'sigo', 'now'));
    await settle(10);
    assert.equal(s.engine.sessions.length, 1, 'no second process');
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.status, 'closed');
    assert.ok(v.items.some((i) => i.kind === 'notice' && i.notice === 'error' && (i as { text?: string }).text?.includes(gone)));
  } finally { await s.cleanup(); }
});

test('a failed launch leaves an error in the chat and the session closed', async () => {
  const s = await setup();
  try {
    s.engine.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.state, 'closed');
    assert.equal(v.summary.startup?.code, 'generic');
    assert.ok(v.items.some((i) => i.kind === 'notice' && i.notice === 'startup' && (i as { code?: string }).code === 'generic'));
  } finally { await s.cleanup(); }
});

const startupDetail = (s: { mgr: SessionManager }, id: string) =>
  s.mgr.view(id)!.items.filter((i) => i.kind === 'notice' && i.notice === 'startup').map((i) => (i as { detail?: string }).detail);

test('a launch that fails with an unknown error shows its message and its stderr under «Detalle»', async () => {
  const s = await setup();
  try {
    s.engine.launch = async () => { throw Object.assign(new Error('Claude Code process exited with code 1'), { detail: 'unknown option --frobnicate\nkey sk-abc123456' }); };
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.startup?.code, 'generic');
    assert.deepEqual(startupDetail(s, id), ['Claude Code process exited with code 1\n\nunknown option --frobnicate\nkey sk-…']);
  } finally { await s.cleanup(); }
});

test('a launch that fails without any stderr still says its message under «Detalle»', async () => {
  const s = await setup();
  try {
    s.engine.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    assert.deepEqual(startupDetail(s, id), ['launch failed']);
  } finally { await s.cleanup(); }
});

test('an engine error without stderr keeps its message under «Detalle»', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    s.engine.sessions[0]!.emit({ type: 'error', message: 'Something unexpected happened' });
    await settle();
    assert.deepEqual(startupDetail(s, id), ['Something unexpected happened']);
  } finally { await s.cleanup(); }
});

test('a turn that fails and then the process dying keep its message and its stderr in one notice', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    const fake = s.engine.sessions[0]!;
    fake.emit({ type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1, turnCostUsd: null, usage: null });
    fake.emit({ type: 'error', message: 'Claude Code process exited with code 1', detail: 'fatal: bad flag\nOPENAI_API_KEY=abc123' });
    await settle();
    assert.deepEqual(startupDetail(s, id), ['Claude Code process exited with code 1\n\nfatal: bad flag\nOPENAI_API_KEY=…']);
  } finally { await s.cleanup(); }
});

test('a relaunch after a failed launch checks Claude Code once, not again when a check already ran since', async () => {
  let checks = 0;
  let rechecks = 0;
  const s = await setup({ engineChecks: () => checks, recheckEngine: async () => { rechecks++; checks++; } });
  try {
    s.engine.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    assert.equal(rechecks, 0, 'a first launch has nothing to look at again');
    await s.mgr.reopen(id);
    await s.mgr.send(id, 'otra vez', 'now').catch(() => {});
    await settle();
    assert.equal(rechecks, 1, 'the failed launch is followed by a check');
    // Estado (or «Reintentar») checked meanwhile: the next relaunch does not repeat it.
    checks++;
    await s.mgr.reopen(id);
    await s.mgr.send(id, 'y otra', 'now').catch(() => {});
    await settle();
    assert.equal(rechecks, 1);
  } finally { await s.cleanup(); }
});

test('a registry reading is shared: checkOrphans uses the one it is given', async () => {
  let calls = 0;
  const s = await setup({ registry: async () => { calls += 1; return []; } });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    calls = 0;
    await s.mgr.checkOrphans([]);
    assert.equal(calls, 0, 'the reading handed over is the one used');
    await s.mgr.checkOrphans();
    assert.equal(calls, 1, 'alone, it reads its own');
  } finally { await s.cleanup(); }
});

test('a check of Claude Code that fails does not stop the relaunch', async () => {
  const s = await setup({ engineChecks: () => 0, recheckEngine: async () => { throw new Error('no answer'); } });
  try {
    s.engine.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    s.engine.launchFails = false;
    await s.mgr.reopen(id);
    await s.mgr.send(id, 'otra vez', 'now');
    await settle();
    assert.equal(s.engine.sessions.length, 1, 'it launched anyway');
  } finally { await s.cleanup(); }
});

test('reopen says so when its worktree could not come back', async (t) => {
  let starts = 0;
  const s = await setup({ onStart: async () => { starts++; if (starts > 1) throw new Error('the worktree is gone'); } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    await s.mgr.close(id);
    const logged = t.mock.method(console, 'error', () => {});
    await s.mgr.reopen(id);
    assert.ok(logged.mock.calls.some((c) => c.arguments.map(String).join(' ').includes('the worktree is gone')), 'the failure is logged, not swallowed');
    assert.equal(s.mgr.view(id)!.summary.status, 'open', 'the session comes back anyway');
  } finally { await s.cleanup(); }
});

test('a stop keeps a bounded first message, not the whole text', async () => {
  const s = await setup();
  try {
    const long = `hold ${'x'.repeat(5000)}`;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: long });
    await settle();
    await s.mgr.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; inFlight?: { text?: string } }[] };
    const text = saved.sessions.find((x) => x.id === id)?.inFlight?.text;
    assert.ok(text !== undefined, 'the in-flight message is kept for a resend');
    assert.ok(text.length <= 2000, `kept ${text.length} characters`);
  } finally { await s.cleanup(); }
});

test('a first launch that fails gives its first message back to the box, never lost', async () => {
  const drafts: [string, string][] = [];
  const s = await setup({ onDraft: (id, text) => { drafts.push([id, text]); } });
  try {
    s.engine.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'Revisa el README' });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.state, 'closed');
    assert.deepEqual(drafts, [[id, 'Revisa el README']]);
  } finally { await s.cleanup(); }
});

// — What waits for the user —

const asks = (s: { mgr: SessionManager }, id: string) => s.mgr.view(id)!.summary.asks;

test('a permission waits, shows as a card and in the summary, and is allowed once', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask now' });
    await settle(10);
    const [a] = asks(s, id);
    assert.equal(a!.ask, 'permission');
    assert.deepEqual(a!.input, { command: 'rm -rf build' });
    assert.equal(a!.rule, 'Bash(rm -rf build)');
    assert.equal(s.mgr.view(id)!.summary.state, 'requires_action');
    assert.equal(s.notified.length, 1);
    await s.mgr.answer(id, a!.id, { kind: 'permission', decision: 'allow' });
    await settle(10);
    assert.deepEqual(s.engine.sessions[0]!.answers, [{ behavior: 'allow' }]);
    assert.deepEqual(asks(s, id), []);
    const card = s.mgr.view(id)!.items.find((i) => i.kind === 'ask');
    assert.equal(card && card.kind === 'ask' && card.status, 'allowed');
  } finally { await s.cleanup(); }
});

test('"always" saves an exact rule for the project, and the next identical call passes on its own', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask one' });
    await settle(10);
    const res = await s.mgr.answer(id, asks(s, id)[0]!.id, { kind: 'permission', decision: 'always' });
    assert.equal(res.ruleId !== undefined, true);
    await settle(10);
    await s.mgr.send(id, 'ask two', 'now');
    await settle(10);
    assert.deepEqual(asks(s, id), [], 'no new card');
    assert.deepEqual(s.engine.sessions[0]!.answers, [{ behavior: 'allow' }, { behavior: 'allow' }]);
    assert.equal(s.rules.list()[0]!.rule, 'Bash(rm -rf build)');
  } finally { await s.cleanup(); }
});

test('"always with other arguments" saves its own rule for the project, and a variant passes on its own', async () => {
  const engine = new FakeEngine({ turns: { 'npm test': [{ permission: { toolName: 'Bash', input: { command: 'npm test -- login' } } }] } });
  const s = await setup({ engine });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'npm test' });
    await settle(10);
    const res = await s.mgr.answer(id, asks(s, id)[0]!.id, { kind: 'permission', decision: 'always-any' });
    assert.equal(res.ruleId !== undefined, true);
    await settle(10);
    await s.mgr.send(id, 'npm test', 'now');
    await settle(10);
    assert.deepEqual(asks(s, id), [], 'its variant does not ask again');
    assert.deepEqual(engine.sessions[0]!.answers, [{ behavior: 'allow' }, { behavior: 'allow' }]);
    assert.deepEqual(s.rules.list().map((r) => [r.rule, r.match]), [['Bash(npm test -- login)', 'args']], 'the approved command whole, with its own kind');
    assert.equal(s.rules.allows(s.dir, 'Bash', { command: 'npm test -- build' }), true, 'another loose argument');
    assert.equal(s.rules.allows(s.dir, 'Bash', { command: 'npm test --other' }), false, 'a new option asks');
    assert.equal(s.rules.allows(s.dir, 'Bash', { command: 'npm test; rm -rf x' }), false);
  } finally { await s.cleanup(); }
});

test('an answer the card does not offer is refused and the request keeps waiting', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask q' });
    await settle(10);
    const command = asks(s, id)[0]!;
    assert.equal(command.rule, 'Bash(rm -rf build)');
    assert.equal(command.acceptEdits, false);
    await assert.rejects(s.mgr.answer(id, command.id, { kind: 'permission', decision: 'accept-edits' }), /no-rule/);
    assert.deepEqual(asks(s, id).map((x) => x.id), [command.id], 'still waiting');
    await s.mgr.answer(id, command.id, { kind: 'permission', decision: 'deny' });
    await settle(10);
    assert.equal((s.engine.sessions[0]!.answers[0] as { behavior: string }).behavior, 'deny');
  } finally { await s.cleanup(); }
});

test('"Permitir siempre" on a card without a rule is refused and the request keeps waiting', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'edit q' });
    await settle(10);
    const edit = asks(s, id)[0]!;
    assert.equal(edit.rule, null);
    assert.equal(edit.acceptEdits, true);
    await assert.rejects(s.mgr.answer(id, edit.id, { kind: 'permission', decision: 'always' }), /no-rule/);
    assert.deepEqual(asks(s, id).map((x) => x.id), [edit.id], 'still waiting');
    await s.mgr.answer(id, edit.id, { kind: 'permission', decision: 'accept-edits' });
    await settle(10);
    assert.ok(s.engine.sessions[0]!.calls.includes('mode:acceptEdits'));
  } finally { await s.cleanup(); }
});

test('a connector\'s request keeps waiting when it is answered with an option it does not offer', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    const wait = s.mgr.connectorAsk(id, { connector: 'eco', tool: 'echo', input: { text: 'x' }, fingerprints: { connector: 'c1', tool: 't1' } });
    await settle(10);
    const ask = asks(s, id)[0]!;
    assert.equal(ask.connector?.name, 'eco');
    await assert.rejects(s.mgr.answer(id, ask.id, { kind: 'permission', decision: 'accept-edits' }), /no-rule/);
    assert.deepEqual(asks(s, id).map((x) => x.id), [ask.id], 'still waiting');
    await s.mgr.answer(id, ask.id, { kind: 'permission', decision: 'allow' });
    assert.equal(await wait, 'allow');
    assert.deepEqual(asks(s, id), []);
  } finally { await s.cleanup(); }
});

test('deny carries the reason; "accept edits" switches the mode', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask a' });
    await settle(10);
    await s.mgr.answer(id, asks(s, id)[0]!.id, { kind: 'permission', decision: 'deny', message: 'no borres nada' });
    await settle(10);
    const first = s.engine.sessions[0]!.answers[0] as { behavior: string; message: string };
    assert.equal(first.behavior, 'deny');
    assert.match(first.message, /no borres nada/);
    await s.mgr.send(id, 'edit b', 'now');
    await settle(10);
    assert.equal(asks(s, id)[0]!.acceptEdits, true);
    assert.equal(asks(s, id)[0]!.rule, null, 'no "always" for file tools');
    await s.mgr.answer(id, asks(s, id)[0]!.id, { kind: 'permission', decision: 'accept-edits' });
    await settle(10);
    assert.ok(s.engine.sessions[0]!.calls.includes('mode:acceptEdits'));
  } finally { await s.cleanup(); }
});

test('a MultiEdit permission offers "accept edits" like Edit', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'multiedit b' });
    await settle(10);
    assert.equal(asks(s, id)[0]!.toolName, 'MultiEdit');
    assert.equal(asks(s, id)[0]!.acceptEdits, true);
    assert.equal(asks(s, id)[0]!.rule, null, 'no "always" for file tools');
    await s.mgr.answer(id, asks(s, id)[0]!.id, { kind: 'permission', decision: 'accept-edits' });
    await settle(10);
    assert.ok(s.engine.sessions[0]!.calls.includes('mode:acceptEdits'));
  } finally { await s.cleanup(); }
});

test('questions are answered with labels joined, "Otra" included', async () => {
  const s = await setup({ allowBypass: () => true });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'quiz me' });
    await settle(10);
    const [q] = asks(s, id);
    assert.equal(q!.ask, 'question');
    assert.equal(s.mgr.view(id)!.summary.state, 'requires_action', 'a waiting question is "te toca" even if the CLI says running');
    await s.mgr.answer(id, q!.id, { kind: 'question', answers: { 'Which fruit?': ['Apple'] }, other: { 'Which fruit?': 'y una pera' } });
    await settle(10);
    // Joined for Claude Code; the same answer as chosen too, for an engine that gives it back by field.
    assert.deepEqual(s.engine.sessions[0]!.answers, [{ answers: { 'Which fruit?': 'Apple, y una pera' }, picked: { 'Which fruit?': ['Apple'] }, other: { 'Which fruit?': 'y una pera' } }]);
  } finally { await s.cleanup(); }
});

test('plan: build, build and accept edits, or revise with a message', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'plan', text: 'plan one' });
    await settle(10);
    assert.equal(asks(s, id)[0]!.ask, 'plan');
    await s.mgr.answer(id, asks(s, id)[0]!.id, { kind: 'plan', decision: 'build-accept' });
    await settle(10);
    await s.mgr.send(id, 'plan two', 'now');
    await settle(10);
    await s.mgr.answer(id, asks(s, id)[0]!.id, { kind: 'plan', decision: 'revise', message: 'añade pruebas' });
    await settle(10);
    const [a, b] = s.engine.sessions[0]!.answers as { behavior: string; message?: string }[];
    assert.equal(a!.behavior, 'allow');
    assert.ok(s.engine.sessions[0]!.calls.includes('mode:acceptEdits'));
    assert.equal(b!.behavior, 'deny');
    assert.match(b!.message ?? '', /añade pruebas/);
  } finally { await s.cleanup(); }
});

test('writing with something pending closes it with the message; a /command does not', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask x' });
    await settle(10);
    await assert.rejects(s.mgr.send(id, '/compact', 'now'), /pending-first/);
    await s.mgr.send(id, 'mejor usa git clean', 'now');
    await settle(10);
    const ans = s.engine.sessions[0]!.answers[0] as { behavior: string; message: string };
    assert.equal(ans.behavior, 'deny');
    assert.match(ans.message, /mejor usa git clean/);
    assert.deepEqual(s.engine.sessions[0]!.received, ['ask x'], 'the message is not sent twice');
    const user = s.mgr.view(id)!.items.filter((i) => i.kind === 'user').map((i) => i.kind === 'user' && [i.text, i.pending]);
    assert.deepEqual(user, [['ask x', false], ['mejor usa git clean', false]]);
  } finally { await s.cleanup(); }
});

test('stopping the turn cancels what was waiting', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask y' });
    await settle(10);
    const pid = asks(s, id)[0]!.id;
    await s.mgr.interrupt(id);
    await settle(20);
    assert.deepEqual(asks(s, id), []);
    const card = s.mgr.view(id)!.items.find((i) => i.kind === 'ask');
    assert.equal(card && card.kind === 'ask' && card.status, 'cancelled');
    await assert.rejects(s.mgr.answer(id, pid, { kind: 'permission', decision: 'allow' }), /not-found/);
  } finally { await s.cleanup(); }
});

// — Held messages, records and start-up failures —

test('an "after" message written after Stop is held too, never stuck', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold me' });
    await settle();
    // Written while the stopped turn is still winding down (state still running).
    const stopping = s.mgr.interrupt(id);
    await s.mgr.send(id, 'escrito tras parar', 'after');
    await stopping;
    await settle(20);
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((q) => [q.text, q.held]), [['escrito tras parar', true]]);
    assert.deepEqual(s.engine.sessions[0]!.received, ['hold me']);
  } finally { await s.cleanup(); }
});

test('a record that does not validate is skipped, the others survive', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno' });
    await settle(10);
    await s.mgr.flush();
    const { readFile: rf, writeFile: wf } = await import('node:fs/promises');
    const file = join(s.dir, 'sessions.json');
    const data = JSON.parse(await rf(file, 'utf8'));
    data.sessions.push({ ...data.sessions[0], id: '11111111-1111-4111-8111-111111111111', permissionMode: 'dontAsk' });
    await wf(file, JSON.stringify(data));
    const mgr2 = new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => 'x', t: makeT('es') });
    await mgr2.load();
    assert.deepEqual(mgr2.list().map((x) => x.id), [id]);
  } finally { await s.cleanup(); }
});

test('a failed launch carries the start-up code to the summary and the chat', async () => {
  const s = await setup({
    providerEnv: async () => { throw Object.assign(new Error('no key'), { code: 'no-key' }); },
    providerName: (id: string) => id === 'openrouter' ? 'OpenRouter' : id,
  });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'openrouter/x', text: 'hola' }).catch(() => '');
    assert.ok(id);
    await settle();
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.status, 'closed');
    assert.deepEqual(v.summary.startup, { code: 'provider-key', vars: { name: 'OpenRouter' } });
    const notice = v.items.find((i) => i.kind === 'notice' && i.notice === 'startup');
    assert.deepEqual(notice, { kind: 'notice', id: 'notice-1', notice: 'startup', code: 'provider-key', vars: { name: 'OpenRouter' }, detail: 'Falta la clave de «openrouter», o no vale. Ponla en Ajustes › Asistentes y proveedores.' });
  } finally { await s.cleanup(); }
});

test('a failed turn is classified; a good turn clears it', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/haiku', text: 'hola' });
    await settle();
    const fake = s.engine.sessions[0]!;
    fake.emit({ type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1, turnCostUsd: null, usage: null, apiStatus: 429 });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.startup?.code, 'limit');
    const notice = s.mgr.view(id)!.items.find((i) => i.kind === 'notice' && i.notice === 'startup');
    assert.equal((notice as { code?: string }).code, 'limit');
    fake.emit({ type: 'result', ok: true, subtype: 'success', text: 'ok', durationMs: 1, turnCostUsd: null, usage: null });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.startup, null);
  } finally { await s.cleanup(); }
});

test('claudeAuth key: only ANTHROPIC_API_KEY reaches the session; no key is a claude-key failure', async () => {
  const s = await setup({ claudeAuth: () => 'key', claudeKey: async () => 'sk-ant-test' });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/haiku', text: 'hola' });
    await settle();
    const env = s.engine.sessions[0]!.opts.env;
    assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-test');
    assert.equal(env.ANTHROPIC_BASE_URL, undefined);
    assert.equal(env.ANTHROPIC_MODEL, undefined);
    assert.equal(env.CLAUDE_CODE_SUBAGENT_MODEL, undefined);
  } finally { await s.cleanup(); }
});

test('claudeAuth account never injects the saved key', async () => {
  const s = await setup({ claudeAuth: () => 'account', claudeKey: async () => 'sk-ant-test' });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/haiku', text: 'hola' });
    await settle();
    assert.equal(s.engine.sessions[0]!.opts.env.ANTHROPIC_API_KEY, undefined);
  } finally { await s.cleanup(); }
});

test('claudeAuth key without a key closes with claude-key', async () => {
  const s = await setup({ claudeAuth: () => 'key', claudeKey: async () => null });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/haiku', text: 'hola' }).catch(() => '');
    assert.ok(id);
    await settle();
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.status, 'closed');
    assert.equal(v.summary.startup?.code, 'claude-key');
  } finally { await s.cleanup(); }
});

test('a user stop is not a failed start-up', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle();
    await s.mgr.interrupt(id);
    await settle();
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.startup, null);
    assert.equal(v.items.some((i) => i.kind === 'notice' && i.notice === 'startup'), false);
  } finally { await s.cleanup(); }
});

test('a provider block in the global view is not used for a Claude session', async () => {
  const s = await setup({ globalStartup: () => ({ code: 'provider-key', block: true, vars: { name: 'OpenRouter' } } as unknown as import('../src/shared/api.ts').StartupView) });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/haiku', text: 'hola' });
    await settle();
    s.engine.sessions[0]!.emit({ type: 'result', ok: false, subtype: 'error_during_execution', error: 'boom', text: null, durationMs: 1, turnCostUsd: null, usage: null });
    await settle();
    assert.deepEqual(s.mgr.view(id)!.summary.startup, { code: 'turn-failed', vars: { name: 'Claude', model: 'haiku' } });
  } finally { await s.cleanup(); }
});

test('a Claude session that fails to start with an old Claude Code still in use says «update it»; not when the copy is used', async () => {
  for (const usingCopy of [false, true]) {
    const warning = { code: 'engine-old', vars: { version: '2.1.323', min: '2.1.329' }, ...(usingCopy ? { usingCopy: true } : {}) };
    const s = await setup({ globalStartup: () => ({ code: 'ready-account', block: false, warnings: [warning] } as unknown as import('../src/shared/api.ts').StartupView) });
    try {
      s.engine.startError = 'This Claude Code is too old for this session';
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/haiku', text: 'hola' });
      await settle();
      const startup = s.mgr.view(id)!.summary.startup;
      if (usingCopy) assert.notEqual(startup?.code, 'engine-old', 'the copy meets the minimum: not the reason');
      else assert.deepEqual(startup, { code: 'engine-old', vars: { version: '2.1.323', min: '2.1.329' } });
    } finally { await s.cleanup(); }
  }
});

test('a Claude engine failure names Claude in its localized line', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/haiku', text: 'hola' });
    await settle();
    s.engine.sessions[0]!.emit({ type: 'result', ok: false, subtype: 'error_during_execution', error: 'ENOTFOUND api.anthropic.com', text: null, durationMs: 1, turnCostUsd: null, usage: null });
    await settle();
    assert.deepEqual(s.mgr.view(id)!.summary.startup, { code: 'provider-unreachable', vars: { name: 'Claude' } });
  } finally { await s.cleanup(); }
});

test('a process that ends before starting is a failed launch: closed, not dormant', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno' });
    const fake = () => s.engine.sessions[0]!;
    await new Promise((r) => setImmediate(r));
    // Simulate the SDK: an error and the end of the stream before any init.
    const sess = s.mgr.view(id)!;
    assert.ok(sess);
    fake().emit({ type: 'error', message: 'spawn claude ENOENT' });
    (s.mgr as unknown as { live: Map<string, { started: boolean }> }).live.get(id)!.started = false;
    fake().emit({ type: 'closed', reason: 'error' });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.status, 'closed');
  } finally { await s.cleanup(); }
});

// — Answers and «Al acabar» with something pending —

test('"Al acabar" with something pending waits in the queue and does not answer it', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask z' });
    await settle(10);
    await s.mgr.send(id, 'luego la documentación', 'after');
    assert.equal(asks(s, id).length, 1, 'still waiting');
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((q) => q.text), ['luego la documentación']);
    assert.deepEqual(s.engine.sessions[0]!.answers, []);
  } finally { await s.cleanup(); }
});

test('two answers at once: the first wins, the second finds nothing', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask w' });
    await settle(10);
    const pid = asks(s, id)[0]!.id;
    const [a, b] = await Promise.allSettled([
      s.mgr.answer(id, pid, { kind: 'permission', decision: 'always' }),
      s.mgr.answer(id, pid, { kind: 'permission', decision: 'deny' }),
    ]);
    assert.equal(a.status, 'fulfilled');
    assert.equal(b.status, 'rejected');
    await settle(10);
    assert.deepEqual(s.engine.sessions[0]!.answers, [{ behavior: 'allow' }]);
  } finally { await s.cleanup(); }
});

test('closing a session with something pending releases it first', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask v' });
    await settle(10);
    await s.mgr.close(id);
    const [ans] = s.engine.sessions[0]!.answers as { behavior: string }[];
    assert.equal(ans!.behavior, 'deny');
    assert.deepEqual(asks(s, id), []);
  } finally { await s.cleanup(); }
});

// — Lifecycle —

async function setup3(extra: Partial<ConstructorParameters<typeof SessionManager>[0]> = {}) {
  const base = await setup();
  let now = 1_000_000;
  const mgr = new SessionManager({
    engine: base.engine, home: base.dir, rules: base.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: (() => { let n = 100; return () => `00000000-0000-4000-8000-000000000${++n}`; })(), t: makeT('es'), now: () => now, ...extra,
  });
  await mgr.load();
  return { ...base, mgr, tick: (ms: number) => { now += ms; }, cleanup: async () => { await mgr.flush(); await base.cleanup(); } };
}

test('a finished turn is "unseen" until the chat is opened; «Listo» and its Deshacer', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    assert.equal(s.mgr.view(id)!.summary.unseen, true);
    s.tick(10);
    const before = await s.mgr.markSeen(id);
    assert.equal(s.mgr.view(id)!.summary.unseen, false);
    await s.mgr.restoreSeen(id, before.before, before.unanswered);
    assert.equal(s.mgr.view(id)!.summary.unseen, true, 'Deshacer brings the card back');
  } finally { await s.cleanup(); }
});

test('archive hides and closes; Deshacer puts back what it was; delete only when closed', async () => {
  const moved: string[] = [];
  const s = await setup3({ trash: { move: async (id) => { moved.push(id); } } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await assert.rejects(s.mgr.remove(id), /still-open/);
    await s.mgr.archive(id);
    assert.equal(s.mgr.view(id)!.summary.status, 'archived');
    assert.ok(s.engine.sessions[0]!.calls.includes('close'));
    await s.mgr.unarchive(id);
    assert.equal(s.mgr.view(id)!.summary.status, 'open', 'it was open before archiving');
    await s.mgr.close(id);
    await s.mgr.remove(id);
    assert.deepEqual(moved, [id]);
    assert.equal(s.mgr.view(id), null);
  } finally { await s.cleanup(); }
});

test('rename is the user’s name, kept over Claude Code’s, and written to the transcript', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.rename(id, '  Precios   de otoño ');
    assert.equal(s.mgr.view(id)!.summary.name, 'Precios de otoño');
    assert.deepEqual(s.engine.renamed, [[id, 'Precios de otoño']]);
    await assert.rejects(s.mgr.rename(id, '   '), /empty-name/);
  } finally { await s.cleanup(); }
});

test('hibernation closes idle processes cleanly and never a busy one; writing resumes', async () => {
  const s = await setup3({ hibernate: { idleMs: 30 * 60_000, maxLive: 8 } });
  try {
    const idle = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno' });
    const busy = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold dos' });
    await settle(10);
    s.tick(31 * 60_000);
    await s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(idle)!.summary.state, 'dormant');
    assert.equal(s.mgr.view(busy)!.summary.state, 'running');
    assert.ok(s.engine.sessions[0]!.calls.includes('close'));
    assert.ok(!s.engine.sessions[1]!.calls.includes('close'));
    await s.mgr.send(idle, 'sigo', 'now');
    await settle(10);
    assert.equal(s.engine.sessions[2]!.opts.resume, true);
    s.engine.sessions[1]!.release();
    await settle(10);
  } finally { await s.cleanup(); }
});

test('hibernation keeps at most N processes, closing the least recently used idle ones', async () => {
  const s = await setup3({ hibernate: { idleMs: 60 * 60_000, maxLive: 1 } });
  try {
    const a = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'a' });
    await settle(10);
    s.tick(1000);
    const b = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'b' });
    await settle(10);
    await s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(a)!.summary.state, 'dormant');
    assert.equal(s.mgr.view(b)!.summary.state, 'idle');
  } finally { await s.cleanup(); }
});

test('an orderly shutdown interrupts a working turn and keeps its message for «Reenviar»', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold el mensaje largo' });
    await settle(10);
    await s.mgr.shutdown(2000);
    assert.ok(s.engine.sessions[0]!.calls.includes('interrupt'));
    const again = new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000999', t: makeT('es') });
    await again.load();
    assert.equal(again.view(id)!.summary.interrupted, 'hold el mensaje largo');
    await again.resendInterrupted(id, false);
    assert.equal(again.view(id)!.summary.interrupted, null);
    await again.flush();
  } finally { await s.cleanup(); }
});

test('«Turno cortado» goes away when a new message enters the session, and stays gone after a restart', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold el mensaje largo' });
    await settle(10);
    await s.mgr.shutdown(2000);
    const make = (n: string) => new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => `00000000-0000-4000-8000-000000000${n}`, t: makeT('es') });
    const again = make('998');
    await again.load();
    assert.equal(again.view(id)!.summary.interrupted, 'hold el mensaje largo');
    await again.send(id, 'puedes continuar', 'now');
    await settle(10);
    assert.equal(again.view(id)!.summary.interrupted, null, 'a new message leaves the cut turn behind');
    await again.shutdown(2000);
    const third = make('997');
    await third.load();
    assert.equal(third.view(id)!.summary.interrupted, null, 'saved: the card does not come back');
    await third.flush();
  } finally { await s.cleanup(); }
});

test('an orphan (our conversation, someone else’s live process) blocks resuming until it ends or is stopped', async () => {
  let reg = [{ pid: 4242, sessionId: '', alive: true }];
  const killed: number[] = [];
  const s = await setup3({ registry: async () => reg, terminate: async (pid) => { killed.push(pid); reg = []; } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.shutdown();
    reg = [{ pid: 4242, sessionId: id, alive: true }];
    const engine2 = new FakeEngine();
    const m2 = new SessionManager({ engine: engine2, home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000998', t: makeT('es'), registry: async () => reg, terminate: async (pid) => { killed.push(pid); reg = []; } });
    await m2.load();
    assert.equal(m2.view(id)!.summary.state, 'orphan');
    assert.equal(m2.view(id)!.summary.orphanPid, 4242);
    await assert.rejects(m2.send(id, 'hola otra vez', 'now'), /orphan/);
    assert.equal(engine2.sessions.length, 0, 'never two processes on one conversation');
    await m2.stopOrphan(id);
    assert.deepEqual(killed, [4242]);
    assert.equal(m2.view(id)!.summary.state, 'dormant');
    await m2.send(id, 'ya', 'now');
    await settle(10);
    assert.equal(engine2.sessions[0]!.opts.resume, true);
    await m2.flush();
  } finally { await s.cleanup(); }
});

// — Shutdown, resuming and deleting with another process around —

test('an orderly shutdown holds the «Al acabar» queue instead of sending it', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold esto' });
    await settle(10);
    await s.mgr.send(id, 'queued after', 'after');
    await s.mgr.shutdown(1000);
    assert.deepEqual(s.engine.sessions[0]!.received, ['hold esto'], 'nothing new written');
    const again = new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => 'x', t: makeT('es') });
    await again.load();
    assert.deepEqual(again.view(id)!.summary.queue.map((q) => [q.text, q.held]), [['queued after', true]]);
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'tarde' }), /stopping/);
  } finally { await s.cleanup(); }
});

test('resuming reads the registry right then: a live process elsewhere blocks it, even between polls', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean }[] = [];
  const s = await setup3({ registry: async () => reg });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.close(id);
    reg = [{ pid: 777, sessionId: id, alive: true }];
    await assert.rejects(s.mgr.send(id, 'otra', 'now'), /orphan/);
    assert.equal(s.engine.sessions.length, 1, 'no second process');
    assert.equal(s.mgr.view(id)!.summary.state, 'orphan');
  } finally { await s.cleanup(); }
});

test('delete refuses while a process still has the conversation', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean }[] = [];
  const s = await setup3({ registry: async () => reg, trash: { move: async () => {} } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.close(id);
    reg = [{ pid: 778, sessionId: id, alive: true }];
    await assert.rejects(s.mgr.remove(id), /still-running/);
    reg = [];
    await s.mgr.remove(id);
  } finally { await s.cleanup(); }
});

test('delete refuses with «unknown» when the process registry cannot be read, and nothing moves', async () => {
  let fails = false;
  const moved: string[] = [];
  const s = await setup3({ registry: async () => { if (fails) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return []; }, trash: { move: async (id) => { moved.push(id); } } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.close(id);
    fails = true;
    await assert.rejects(s.mgr.remove(id), (e: unknown) => e instanceof SessionError && e.code === 'unknown');
    assert.deepEqual(moved, []);
    assert.equal(s.mgr.view(id)?.summary.status, 'closed', 'still there');
    fails = false;
    await s.mgr.remove(id);
    assert.deepEqual(moved, [id]);
  } finally { await s.cleanup(); }
});

test('no registry folder is «unknown» too, and a second «Borrar» while the first runs is refused', async () => {
  let present = false;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const moved: string[] = [];
  const s = await setup3({ registry: async () => [], registryPresent: async () => present, trash: { move: async (id) => { moved.push(id); await gate; } } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.close(id);
    await assert.rejects(s.mgr.remove(id), (e: unknown) => e instanceof SessionError && e.code === 'unknown');
    assert.deepEqual(moved, []);
    present = true;
    const first = s.mgr.remove(id);
    await settle(10);
    await assert.rejects(s.mgr.remove(id), (e: unknown) => e instanceof SessionError && e.code === 'still-running');
    release();
    await first;
    assert.deepEqual(moved, [id], 'one move, never two');
  } finally { await s.cleanup(); }
});

test('without a registry folder a draft\'s trial, closed and idle, is removed; any other session is still «unknown»', async () => {
  const moved: string[] = [];
  // An install where Claude Code never made its registry folder (only OpenCode, a fresh container).
  const s = await setup3({ registry: async () => [], registryPresent: async () => false, trash: { move: async (id) => { moved.push(id); } }, engines: { opencode: new FakeEngine() } as never });
  try {
    const mark = (sid: string) => ({ kind: 'routine' as const, role: 'trial' as const, sessionId: sid, trialId: `t-${sid.slice(-3)}` });
    const normal = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    const trial = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'prueba', automation: mark(normal) });
    const openCode = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'prueba', assistant: 'opencode', automation: mark(normal) });
    await settle(10);
    // Open: never removed, trial or not.
    await assert.rejects(s.mgr.removeTrial(trial), (e: unknown) => e instanceof SessionError && e.code === 'still-open');
    for (const id of [normal, trial, openCode]) await s.mgr.close(id);
    // A normal session keeps needing the registry, also through the trial's path.
    await assert.rejects(s.mgr.remove(normal), (e: unknown) => e instanceof SessionError && e.code === 'unknown');
    await assert.rejects(s.mgr.removeTrial(normal), (e: unknown) => e instanceof SessionError && e.code === 'not-a-trial');
    // A trial through plain «Borrar» is refused as before: only the trial's own path skips the registry.
    await assert.rejects(s.mgr.remove(trial), (e: unknown) => e instanceof SessionError && e.code === 'unknown');
    await s.mgr.removeTrial(trial);
    await s.mgr.removeTrial(openCode);
    assert.deepEqual(moved.sort(), [trial, openCode].sort(), 'both trials, Claude Code\'s and OpenCode\'s, went; the normal one stays');
    assert.equal(s.mgr.view(normal)?.summary.status, 'closed');
  } finally { await s.cleanup(); }
});

test('a trial with a process of Battuta\'s still running is not removed, registry folder or not', async () => {
  const s = await setup3({ registry: async () => [], registryPresent: async () => false, trash: { move: async () => {} } });
  try {
    const parent = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    const trial = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold', automation: { kind: 'routine', role: 'trial', sessionId: parent, trialId: 't-1' } });
    await settle(10);
    // Still working: «Cerrar» waits for it; while it closes, removing is refused.
    const closing = s.mgr.close(trial);
    await assert.rejects(s.mgr.removeTrial(trial), (e: unknown) => e instanceof SessionError && (e.code === 'still-running' || e.code === 'still-open'));
    s.engine.sessions.find((x) => x.opts.sessionId === trial)?.release();
    await closing;
  } finally { await s.cleanup(); }
});

test('events from a process Battuta let go are ignored', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    const old = s.engine.sessions[0]!;
    await s.mgr.close(id);
    await s.mgr.send(id, 'nueva', 'now');
    await settle(10);
    old.emit({ type: 'closed', reason: 'ended' });
    old.emit({ type: 'state', state: 'idle' });
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
    assert.notEqual(s.mgr.view(id)!.summary.state, 'dormant', 'the old process ending does not change the new one');
  } finally { await s.cleanup(); }
});

test('resuming before the chat was opened keeps the history before the new messages', async () => {
  const s = await setup3({ history: async () => [{ type: 'user', messageId: 'h1', text: 'de antes', origin: 'human', replay: false }] });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.shutdown(100);
    const m2 = new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000777', t: makeT('es'), history: async () => [{ type: 'user', messageId: 'h1', text: 'de antes', origin: 'human', replay: false }] });
    await m2.load();
    await m2.send(id, 'después', 'now');
    await settle(10);
    const texts = (await m2.viewWithHistory(id))!.items.filter((i) => i.kind === 'user').map((i) => i.kind === 'user' && i.text);
    assert.deepEqual(texts, ['de antes', 'después']);
    await m2.flush();
  } finally { await s.cleanup(); }
});

// — Our process and another one on the same conversation —

test('«abierta también fuera» while ours runs; once ours is gone it becomes an orphan, never stuck', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean }[] = [];
  const s = await setup3({ registry: async () => reg });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    // The fake turn needs a few more ticks when the whole suite runs at once.
    await settle(40);
    reg = [{ pid: 1, sessionId: id, alive: true }, { pid: 2, sessionId: id, alive: true }];
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, true);
    await assert.rejects(s.mgr.send(id, 'x', 'now'), /also-outside/);
    reg = [{ pid: 2, sessionId: id, alive: true }];
    await s.mgr.close(id);
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, false);
    assert.equal(s.mgr.view(id)!.summary.state, 'orphan');
    reg = [];
    await s.mgr.checkOrphans();
    await s.mgr.send(id, 'ya', 'now');
  } finally { await s.cleanup(); }
});

// — «Abierta también fuera de Battuta»: a fake transcript, as lines with their time —
type Ev = import('../src/shared/events.ts').EngineEvent;
function fakeTranscript() {
  const lines: { at: number; e: Ev }[] = [];
  const since = async (_id: string, from: { offset: number } | { sinceMs: number }) => {
    const events = 'offset' in from ? lines.slice(from.offset).map((x) => x.e) : lines.filter((x) => x.at >= from.sinceMs).map((x) => x.e);
    return { offset: lines.length, events };
  };
  return { lines, since, push: (at: number, ...es: Ev[]) => { for (const e of es) lines.push({ at, e }); } };
}
const userEv = (id: string, text: string): Ev => ({ type: 'user', messageId: id, text, origin: 'human', replay: false });
const answerEv = (id: string, text: string): Ev => ({ type: 'assistant', messageId: id, parentToolUseId: null, blocks: [{ kind: 'text', text }], model: 'claude-haiku-5-5' });
const textsOf = (items: import('../src/shared/chat.ts').ChatItem[]) => items.flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' ? [i.text] : []));

test('«abierta también fuera»: what is written outside shows once, also what came before Battuta looked; it stops after', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] = [];
  const tr = fakeTranscript();
  const chat: unknown[] = [];
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since, publish: (type, data) => { if (type === 'chat') chat.push(data); } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(40);
    const mine = s.mgr.view(id)!.items.find((i) => i.kind === 'assistant')!;
    // Our own lines, from before the IDE appeared.
    tr.push(900_000, userEv('u1', 'hola'), answerEv(mine.id.split('#')[0]!, 'Done: hola'));
    s.tick(10_000);
    const ideAt = 1_000_000 + 10_000;
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1_000_000 }, { pid: 2, sessionId: id, alive: true, startedAt: ideAt }];
    // The IDE wrote before Battuta's first look at the registry: it is not lost.
    tr.push(ideAt + 500, userEv('u2', 'desde el IDE'));
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, true);
    tr.push(ideAt + 900, answerEv('a2', 'Respuesta del IDE'));
    chat.length = 0;
    await s.mgr.checkOrphans();
    await s.mgr.checkOrphans();
    assert.deepEqual(textsOf(s.mgr.view(id)!.items), ['hola', 'Done: hola', 'desde el IDE', 'Respuesta del IDE']);
    assert.equal(chat.length, 1, 'the page gets it as a chat event');
    // It moves up the list and keeps its last words, as if it had worked here.
    assert.equal(s.mgr.view(id)!.summary.lastText, 'Respuesta del IDE');
  } finally { await s.cleanup(); }
});

test('«abierta también fuera»: what our own process writes meanwhile (the turn in progress) is not shown twice', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }, { pid: 2, sessionId: id, alive: true, startedAt: 1_000_000 }];
    // Mid-turn, our process writes its prompt after the IDE registered.
    tr.push(1_000_100, userEv('u1', 'hold first'));
    await s.mgr.checkOrphans();
    s.engine.sessions[0]!.release();
    await settle(40);
    const answer = s.mgr.view(id)!.items.find((i) => i.kind === 'assistant')!;
    tr.push(1_000_200, answerEv(answer.id.split('#')[0]!, (answer as { text: string }).text));
    await s.mgr.checkOrphans();
    const texts = textsOf(s.mgr.view(id)!.items);
    assert.equal(texts.filter((t) => t === 'hold first').length, 1);
    assert.equal(texts.filter((t) => t === (answer as { text: string }).text).length, 1);
  } finally { await s.cleanup(); }
});

test('the other process leaves: a last read, and our process goes so the next message resumes from the whole transcript', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(40);
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }, { pid: 2, sessionId: id, alive: true, startedAt: 1_000_000 }];
    await s.mgr.checkOrphans();
    // The IDE answers and its window closes before Battuta looks again.
    tr.push(1_000_500, userEv('u2', 'última'), answerEv('a2', 'Última respuesta'));
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }];
    // One reading without it is not enough (a registry file being rewritten): two in a row.
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, true);
    await s.mgr.checkOrphans();
    await settle(10);
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.alsoOutside, false);
    assert.deepEqual(textsOf(v.items).slice(-2), ['última', 'Última respuesta']);
    assert.equal(v.summary.state, 'dormant', 'our process, which does not know that exchange, went');
    assert.equal(s.engine.sessions[0]!.handle.alive, false);
    // Ours has exited, so the registry no longer lists it.
    reg = [];
    await s.mgr.checkOrphans();
    await s.mgr.send(id, 'sigue', 'now');
    await settle(40);
    assert.equal(s.engine.sessions.length, 2);
    assert.equal(s.engine.sessions[1]!.opts.resume, true);
    assert.equal(textsOf(s.mgr.view(id)!.items).filter((t) => t === 'última').length, 1, 'the history is not added again');
  } finally { await s.cleanup(); }
});

test('the other process leaves without writing: our process stays, with whatever it had going', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(40);
    reg = [{ pid: 1, sessionId: id, alive: true }, { pid: 2, sessionId: id, alive: true }];
    await s.mgr.checkOrphans();
    reg = [{ pid: 1, sessionId: id, alive: true }];
    await s.mgr.checkOrphans();
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, false);
    assert.equal(s.mgr.view(id)!.summary.state, 'idle');
    assert.equal(s.engine.sessions[0]!.handle.alive, true);
  } finally { await s.cleanup(); }
});

test('our own lines never count as «moved outside»: an IDE that only reopened the folder leaves our process alone', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    const fake = s.engine.sessions[0]!;
    // The IDE resumes the conversation on opening the folder: it registers, writes nothing.
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }, { pid: 2, sessionId: id, alive: true, startedAt: 1_000_000 }];
    await s.mgr.checkOrphans();
    // Our process compacts mid-turn: the stream brings it, and so does the transcript.
    fake.emit({ type: 'compact' });
    tr.push(1_000_100, { type: 'compact' });
    await s.mgr.checkOrphans();
    fake.release();
    await settle(40);
    // A line of ours read from the transcript before the stream brings it: shown once, either way.
    tr.push(1_000_200, answerEv('own-late', 'Línea propia'));
    await s.mgr.checkOrphans();
    fake.emit({ type: 'assistant', messageId: 'own-late', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Línea propia' }] });
    await settle(5);
    const items = s.mgr.view(id)!.items;
    assert.equal(items.filter((i) => i.kind === 'notice' && i.notice === 'compact').length, 1);
    assert.equal(textsOf(items).filter((t) => t === 'Línea propia').length, 1);
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }];
    await s.mgr.checkOrphans();
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, false);
    assert.equal(fake.handle.alive, true, 'nothing was written there: our process stays');
    assert.ok(!s.mgr.view(id)!.items.some((i) => i.kind === 'notice' && i.notice === 'info'));
  } finally { await s.cleanup(); }
});

test('«Al acabar» messages queued before the IDE came are sent to the resumed process, not stranded', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    await s.mgr.send(id, 'después', 'after');
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }, { pid: 2, sessionId: id, alive: true, startedAt: 1_000_000 }];
    await s.mgr.checkOrphans();
    tr.push(1_000_500, userEv('u2', 'desde el IDE'), answerEv('a2', 'Respuesta del IDE'));
    await s.mgr.checkOrphans();
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }];
    await s.mgr.checkOrphans();
    await s.mgr.checkOrphans();
    // Mid-turn: our process goes when the turn ends, not now.
    assert.equal(s.engine.sessions[0]!.handle.alive, true);
    reg = [];
    s.engine.sessions[0]!.release();
    // The process goes and the queued message relaunches, resumed, in the background: wait for it.
    await until(() => s.engine.sessions.length === 2 && s.engine.sessions[0]!.handle.alive === false);
    assert.equal(s.engine.sessions[0]!.handle.alive, false);
    assert.equal(s.engine.sessions.length, 2);
    assert.equal(s.engine.sessions[1]!.opts.resume, true);
    assert.deepEqual(s.engine.sessions[1]!.received, ['después']);
    assert.equal(s.mgr.view(id)!.summary.queue.length, 0);
  } finally { await s.cleanup(); }
});

test('a pending «let go» does not survive its process: the next one is not closed after its first turn', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }, { pid: 2, sessionId: id, alive: true, startedAt: 1_000_000 }];
    await s.mgr.checkOrphans();
    tr.push(1_000_500, userEv('u2', 'desde el IDE'));
    await s.mgr.checkOrphans();
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }];
    await s.mgr.checkOrphans();
    await s.mgr.checkOrphans();
    // Mid-turn, so it was left pending; then the session is closed.
    await s.mgr.close(id);
    reg = [];
    await s.mgr.send(id, 'otra', 'now');
    await settle(60);
    assert.equal(s.engine.sessions.length, 2);
    assert.equal(s.engine.sessions[1]!.handle.alive, true, 'the new process stays after its turn');
  } finally { await s.cleanup(); }
});

test('a registry reading that fails, or one without the other process, does not end «abierta también fuera»', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] | null = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => { if (!reg) throw new Error('EIO'); return reg; }, transcriptSince: tr.since });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(40);
    const both = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }, { pid: 2, sessionId: id, alive: true, startedAt: 1_000_000 }];
    const ours = [both[0]!];
    reg = both;
    await s.mgr.checkOrphans();
    tr.push(1_000_500, userEv('u2', 'desde el IDE'));
    await s.mgr.checkOrphans();
    reg = null;
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, true, 'a failed reading says nothing');
    reg = ours;
    await s.mgr.checkOrphans();
    reg = both;
    await s.mgr.checkOrphans();
    reg = ours;
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, true, 'one missing reading at a time is not «gone»');
    assert.equal(s.engine.sessions[0]!.handle.alive, true);
    await s.mgr.checkOrphans();
    assert.equal(s.mgr.view(id)!.summary.alsoOutside, false);
  } finally { await s.cleanup(); }
});

test('a message sent while our process is being let go reaches the resumed one; the chat says what went with it', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean; startedAt?: number }[] = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(40);
    const fake = s.engine.sessions[0]!;
    fake.emit({ type: 'crons', crons: [{ id: 'c1', schedule: '*/5 * * * *', recurring: true, prompt: 'Revisa el CI' }] });
    assert.ok(await s.mgr.remoteControl(id, true));
    reg = [{ pid: 1, sessionId: id, alive: true, startedAt: 1 }, { pid: 2, sessionId: id, alive: true, startedAt: 1_000_000 }];
    await s.mgr.checkOrphans();
    tr.push(1_000_500, userEv('u2', 'desde el IDE'), answerEv('a2', 'Respuesta del IDE'));
    await s.mgr.checkOrphans();
    // While our process closes, the user writes.
    let sending: Promise<void> | null = null;
    const close = fake.handle.close.bind(fake.handle);
    fake.handle.close = async (graceMs?: number) => {
      sending = s.mgr.send(id, 'sigue', 'now').then(() => {});
      await new Promise((r) => setTimeout(r, 30));
      return close(graceMs);
    };
    reg = [];
    await s.mgr.checkOrphans();
    await s.mgr.checkOrphans();
    assert.ok(sending, 'the message landed during the close');
    await sending;
    await settle(40);
    assert.equal(s.engine.sessions.length, 2);
    assert.equal(s.engine.sessions[1]!.opts.resume, true);
    assert.deepEqual(s.engine.sessions[1]!.received, ['sigue']);
    const v = s.mgr.view(id)!;
    assert.equal(textsOf(v.items).filter((t) => t === 'sigue').length, 1);
    const notice = v.items.find((i) => i.kind === 'notice' && i.notice === 'info') as { text?: string } | undefined;
    assert.match(notice?.text ?? '', /IDE/);
    assert.match(notice?.text ?? '', /Revisa el CI/);
    assert.match(notice?.text ?? '', /Remote Control/);
    assert.equal(v.summary.remoteUrl, null);
    assert.deepEqual(v.summary.crons, []);
  } finally { await s.cleanup(); }
});

test('a session also open outside never hibernates for being idle', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean }[] = [];
  const tr = fakeTranscript();
  const s = await setup3({ registry: async () => reg, transcriptSince: tr.since, hibernate: { idleMs: 1000, maxLive: 8 } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(40);
    reg = [{ pid: 1, sessionId: id, alive: true }, { pid: 2, sessionId: id, alive: true }];
    await s.mgr.checkOrphans();
    s.tick(60_000);
    await s.mgr.hibernateIdle();
    assert.equal(s.engine.sessions[0]!.handle.alive, true);
  } finally { await s.cleanup(); }
});

test('giving back to the IDE: nothing can relaunch it meanwhile', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    const giving = s.mgr.release(id);
    await assert.rejects(s.mgr.send(id, 'otra', 'now'), /released|not-found/);
    await giving;
    assert.equal(s.engine.sessions.length, 1);
    assert.equal(s.mgr.owns(id), false);
  } finally { await s.cleanup(); }
});

test('«Llevar a la terminal»: refused while it works or has background tasks, never cutting anything', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold on' });
    await settle(10);
    await assert.rejects(s.mgr.release(id), /busy/);
    assert.equal(s.mgr.owns(id), true, 'still Battuta’s');
    assert.equal(s.engine.sessions[0]!.calls.includes('interrupt'), false, 'the turn was not cut');
    s.engine.sessions[0]!.release();
    await settle(10);
    s.engine.sessions[0]!.emit({ type: 'task', phase: 'started', taskId: 't1', description: 'npm test' });
    await settle(5);
    await assert.rejects(s.mgr.release(id), /busy/, 'a background task dies with the process: wait for it');
    s.engine.sessions[0]!.emit({ type: 'task', phase: 'done', taskId: 't1', description: 'npm test' });
    await settle(5);
    await s.mgr.release(id);
    assert.equal(s.mgr.owns(id), false);
  } finally { await s.cleanup(); }
});

test('a session taken out is remembered (its name and folder) across a restart, and «Seguir en Battuta» forgets it', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.rename(id, 'revisar-enlaces');
    await s.mgr.release(id);
    assert.deepEqual(s.mgr.handedOutOf(id), { name: 'revisar-enlaces', cwd: s.dir, provider: null, custody: [{ from: 1_000_000, to: 1_000_000 }] });
    await s.mgr.flush();
    const again = new SessionManager({
      engine: s.engine, home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
      publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000999', t: makeT('es'), now: () => 1_000_000 + 29 * 864e5,
    });
    await again.load();
    assert.deepEqual(again.handedOutOf(id), { name: 'revisar-enlaces', cwd: s.dir, provider: null, custody: [{ from: 1_000_000, to: 1_000_000 }] });
    assert.equal(again.owns(id), false);
    await again.adopt({ id, cwd: s.dir, name: 'revisar-enlaces', entrypoint: 'sdk-ts' });
    assert.equal(again.handedOutOf(id), undefined);
    assert.equal(again.view(id)!.summary.origin, 'battuta', 'back as it was: a session of Battuta’s');
    assert.equal(again.view(id)!.summary.handOff, 'terminal', 'born in Battuta: its way out is the terminal again');
    await again.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8'));
    assert.deepEqual(saved.handedOut, {}, 'adopted again: no longer remembered as taken out');
  } finally { await s.cleanup(); }
});

test('the way out of each session: the IDE only for one adopted from the IDE, the terminal for the rest', async () => {
  const s = await setup3();
  try {
    const mine = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await s.mgr.adopt({ id: '1d1d1d1d-0000-4000-8000-000000000001', cwd: s.dir, name: 'del IDE', entrypoint: 'claude-vscode' });
    await s.mgr.adopt({ id: '1d1d1d1d-0000-4000-8000-000000000002', cwd: s.dir, name: 'de la terminal', entrypoint: 'cli' });
    await s.mgr.adopt({ id: '1d1d1d1d-0000-4000-8000-000000000003', cwd: s.dir, name: 'de antes' });
    await settle(10);
    const way = (id: string) => s.mgr.view(id)!.summary.handOff;
    assert.equal(way(mine), 'terminal');
    assert.equal(way('1d1d1d1d-0000-4000-8000-000000000001'), 'ide');
    assert.equal(way('1d1d1d1d-0000-4000-8000-000000000002'), 'terminal');
    assert.equal(way('1d1d1d1d-0000-4000-8000-000000000003'), 'ide', 'adopted by an older version (no entrypoint kept): as it was, «Devolver al IDE»');
  } finally { await s.cleanup(); }
});

test('taking out is refused while something waits for the user, while it starts, and while another process finishes it', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean }[] = [];
  const s = await setup3({ registry: async () => reg });
  try {
    const asking = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask please' });
    await settle(10);
    assert.equal(s.mgr.view(asking)!.summary.asks.length, 1);
    await assert.rejects(s.mgr.release(asking), /busy/, 'a permission waits: answering it is the user’s');
    assert.equal(s.mgr.view(asking)!.summary.asks.length, 1, 'still waiting, nothing denied');
    const starting = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    assert.equal(s.mgr.view(starting)!.summary.state, 'starting');
    await assert.rejects(s.mgr.release(starting), /busy/);
    await settle(10);
    // Battuta stops, and a process of ours is left running it: «Acabando fuera de Battuta».
    await s.mgr.shutdown();
    reg = [{ pid: 4242, sessionId: starting, alive: true }];
    const m2 = new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000998', t: makeT('es'), registry: async () => reg });
    await m2.load();
    assert.equal(m2.view(starting)!.summary.state, 'orphan');
    await assert.rejects(m2.release(starting), /busy/);
    await m2.flush();
  } finally { await s.cleanup(); }
});

test('only an open session that is not a routine’s run can be taken out', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    const run = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', routineId: 'r1' });
    await settle(10);
    await s.mgr.close(id);
    await assert.rejects(s.mgr.release(id), /closed/);
    await assert.rejects(s.mgr.release(run), /closed/);
    assert.equal(s.mgr.owns(id) && s.mgr.owns(run), true);
  } finally { await s.cleanup(); }
});

test('a message sent just as it is taken out never reaches the closing process', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    const sending = s.mgr.send(id, 'otra', 'now');
    const giving = s.mgr.release(id);
    await assert.rejects(sending, /released/);
    await giving;
    assert.deepEqual(s.engine.sessions[0]!.received, ['hola']);
  } finally { await s.cleanup(); }
});

test('back with «Seguir en Battuta» it is as it was: model, effort, permissions, origin, mother, and its box and queue as a draft', async () => {
  const drafts: Record<string, string> = {};
  const s = await setup3({ draftOf: (id) => drafts[id] ?? '', onDraft: (id, text) => { drafts[id] = text; } });
  try {
    const mother = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'acceptEdits', model: 'claude/haiku', effort: 'high', ultracode: true, text: 'hold on', parentId: mother });
    await settle(10);
    await s.mgr.send(id, 'luego esto', 'after');
    await s.mgr.interrupt(id);
    await settle(10);
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((q) => q.text), ['luego esto']);
    drafts[id] = 'a medio escribir';
    await s.mgr.release(id);
    delete drafts[id]; // Battuta clears the box of a session that leaves (wiring, session-removed).
    await s.mgr.adopt({ id, cwd: s.dir, name: 'x', entrypoint: 'sdk-ts' });
    const v = s.mgr.view(id)!.summary;
    assert.deepEqual([v.modelRef, v.effort, v.ultracode, v.permissionMode, v.origin, v.parentId], ['claude/haiku', 'high', true, 'acceptEdits', 'child', mother]);
    assert.equal(drafts[id], 'a medio escribir\n\nluego esto', 'what was written and queued is back in the box');
    assert.deepEqual(v.queue, []);
  } finally { await s.cleanup(); }
});

test('deleting or letting go: no draft is taken while it leaves, and what reaches the trash or handedOut is the last one taken', async () => {
  const drafts: Record<string, string> = {};
  let open!: () => void;
  const slow = new Promise<void>((r) => { open = r; });
  const trashed: (string | undefined)[] = [];
  const s = await setup3({ draftOf: (id) => drafts[id] ?? '', trash: { move: async (_id, _record, draft) => { trashed.push(draft); await slow; } } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.close(id);
    assert.equal(s.mgr.takesDrafts(id), true);
    drafts[id] = 'lo último aceptado';
    const removing = s.mgr.remove(id);
    await settle(5);
    assert.equal(s.mgr.takesDrafts(id), false, 'a save from another tab now gets 404');
    assert.equal(s.mgr.owns(id), true, 'still Battuta’s for everything else meanwhile');
    open();
    await removing;
    assert.deepEqual(trashed, ['lo último aceptado']);
    assert.equal(s.mgr.takesDrafts(id), false);

    const other = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    drafts[other] = 'antes de soltarla';
    const releasing = s.mgr.release(other);
    assert.equal(s.mgr.takesDrafts(other), false, 'marked before any wait');
    await releasing;
    assert.equal(s.mgr.handedOutEntry(other)?.draft, 'antes de soltarla');
  } finally { open(); await s.cleanup(); }
});

test('at load: a session that is Battuta’s again is not remembered as taken out, nor one taken out over 30 days ago', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.flush();
    const file = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8'));
    const old = '1d1d1d1d-0000-4000-8000-00000000000a';
    const recent = '1d1d1d1d-0000-4000-8000-00000000000b';
    const at = 1_000_000;
    file.handedOut = {
      [id]: { name: 'mía', cwd: s.dir, at },
      [old]: { name: 'vieja', cwd: s.dir, at: at - 31 * 864e5 },
      [recent]: { name: 'otra', cwd: s.dir, at: at - 864e5, settings: { model: 'ollama-cloud/gpt-oss:120b' } },
      broken: { name: 3 },
    };
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(s.dir, 'sessions.json'), JSON.stringify(file));
    const again = new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => 'x', t: makeT('es'), now: () => at });
    await again.load();
    assert.equal(again.owns(id), true, 'a bad entry does not lose the file');
    assert.equal(again.handedOutOf(id), undefined);
    assert.equal(again.handedOutOf(old), undefined);
    assert.equal(again.handedOutOf(recent)?.provider, 'ollama-cloud', 'another provider’s: the terminal goes on with Claude');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('back with «Seguir en Battuta», «Saltarse los permisos» only if Ajustes still allows it; else Manual, and the chat says so', async () => {
  let allowed = true;
  const s = await setup3({ allowBypass: () => allowed });
  try {
    const off = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    const on = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    await settle(10);
    await s.mgr.release(off);
    await s.mgr.release(on);
    allowed = false;
    await s.mgr.adopt({ id: off, cwd: s.dir, name: 'x', entrypoint: 'sdk-ts' });
    const v = s.mgr.view(off)!;
    assert.equal(v.summary.permissionMode, 'default');
    assert.ok(v.items.some((i) => i.kind === 'notice' && /Saltarse los permisos/.test((i as { text: string }).text)), 'the chat says why');
    allowed = true;
    await s.mgr.adopt({ id: on, cwd: s.dir, name: 'x', entrypoint: 'sdk-ts' });
    assert.equal(s.mgr.view(on)!.summary.permissionMode, 'bypassPermissions', 'still allowed: as it was');
    assert.equal(s.mgr.view(on)!.items.some((i) => i.kind === 'notice'), false);
  } finally { await s.cleanup(); }
});

test('a session made in «Saltarse los permisos» relaunches in Manual once Ajustes turns it off, saved and said in the chat', async () => {
  let allowed = true;
  const s = await setup3({ allowBypass: () => allowed });
  try {
    const off = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    const on = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    await settle(10);
    await s.mgr.close(off);
    await s.mgr.close(on);
    // Still allowed: a message to the closed one relaunches it as it was.
    await s.mgr.send(on, 'otra vez', 'now');
    await settle(10);
    assert.equal(s.engine.sessions.at(-1)!.opts.permissionMode, 'bypassPermissions');
    assert.equal(s.mgr.view(on)!.summary.permissionMode, 'bypassPermissions');
    assert.equal(s.mgr.view(on)!.items.some((i) => i.kind === 'notice'), false);
    // Turned off (here without Battuta seeing it happen, as a settings.json changed while it was stopped).
    allowed = false;
    await s.mgr.send(off, 'otra vez', 'now');
    await settle(10);
    const proc = s.engine.sessions.at(-1)!;
    assert.equal(proc.opts.sessionId, off);
    assert.equal(proc.opts.resume, true);
    assert.equal(proc.opts.permissionMode, 'default', 'the process starts in Manual');
    assert.deepEqual(proc.received, ['otra vez'], 'the message still goes');
    const v = s.mgr.view(off)!;
    assert.equal(v.summary.permissionMode, 'default');
    assert.equal(v.items.filter((i) => i.kind === 'notice' && /Saltarse los permisos/.test((i as { text: string }).text)).length, 1, 'the chat says why, once');
    await s.mgr.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; permissionMode: string }[] };
    assert.equal(saved.sessions.find((x) => x.id === off)!.permissionMode, 'default', 'saved');
    // The next launch has nothing to say.
    await s.mgr.close(off);
    await s.mgr.send(off, 'y otra', 'now');
    await settle(10);
    assert.equal(s.engine.sessions.at(-1)!.opts.permissionMode, 'default');
    assert.equal(s.mgr.view(off)!.items.filter((i) => i.kind === 'notice').length, 1);
  } finally { await s.cleanup(); }
});

test('turning «Saltarse los permisos» off moves every session in it to Manual now, a live process mid-turn too; dates stay', async () => {
  const s = await setup3({ allowBypass: () => false });
  try {
    const live = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold' });
    const closed = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    const other = await s.mgr.create({ cwd: s.dir, permissionMode: 'acceptEdits', text: 'hola' });
    await settle(10);
    // Both in «Saltarse los permisos» from when it was allowed.
    await s.mgr.setMode(live, 'bypassPermissions');
    await s.mgr.setMode(closed, 'bypassPermissions');
    await s.mgr.close(closed);
    assert.equal(s.mgr.view(live)!.summary.state, 'running');
    const before = s.mgr.view(live)!.summary.updatedAt;
    s.tick(5000);
    await s.mgr.dropBypass();
    const proc = s.engine.sessions.find((x) => x.opts.sessionId === live)!;
    assert.equal(proc.calls.at(-1), 'mode:default', 'the live process asks from now on');
    assert.equal(s.mgr.view(live)!.summary.state, 'running', 'its turn goes on');
    for (const id of [live, closed]) {
      const v = s.mgr.view(id)!;
      assert.equal(v.summary.permissionMode, 'default');
      assert.ok(v.items.some((i) => i.kind === 'notice' && /se ha apagado/.test((i as { text: string }).text)), 'the chat says so');
    }
    assert.equal(s.mgr.view(live)!.summary.updatedAt, before, 'it does not move in the lists');
    assert.equal(s.mgr.view(other)!.summary.permissionMode, 'acceptEdits', 'other modes stay');
    assert.equal(s.mgr.view(other)!.items.some((i) => i.kind === 'notice'), false);
    await s.mgr.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; permissionMode: string }[] };
    assert.deepEqual([live, closed].map((id) => saved.sessions.find((x) => x.id === id)!.permissionMode), ['default', 'default']);
    // The closed one comes back in Manual, with nothing more to say.
    await s.mgr.send(closed, 'otra vez', 'now');
    await settle(10);
    assert.equal(s.engine.sessions.at(-1)!.opts.permissionMode, 'default');
    assert.equal(s.mgr.view(closed)!.items.filter((i) => i.kind === 'notice').length, 1);
  } finally { await s.cleanup(); }
});

test('a mode changed while the process was starting is set in it as soon as it is up', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  class SlowEngine extends FakeEngine {
    override async launch(...a: Parameters<FakeEngine['launch']>) { await gate; return super.launch(...a); }
  }
  const engine = new SlowEngine();
  const s = await setup3({ engine, allowBypass: () => true });
  try {
    const made = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    await settle(10);
    assert.equal(engine.sessions.length, 0, 'still starting');
    await s.mgr.dropBypass();
    open();
    await settle(20);
    const proc = engine.sessions[0]!;
    assert.equal(proc.opts.permissionMode, 'bypassPermissions', 'its options were made before');
    assert.ok(proc.calls.includes('mode:default'), 'but it runs in Manual');
    assert.equal(s.mgr.view(made)!.summary.permissionMode, 'default');
  } finally { open(); await s.cleanup(); }
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const modeCalls = (calls: string[]) => calls.filter((c) => c.startsWith('mode:'));
const offNotices = (s: { mgr: SessionManager }, id: string, re = /se ha apagado/) => s.mgr.view(id)!.items.filter((i) => i.kind === 'notice' && re.test((i as { text?: string }).text ?? '')).length;

for (const quiet of [true, false]) {
  test(`a Mayús+Tab to «Saltarse los permisos» still on its way when Ajustes turns it off ends in Manual, in the process too${quiet ? ' (the process silent)' : ''}`, async () => {
    let allowed = true;
    const s = await setup3({ allowBypass: () => allowed });
    try {
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
      await settle(10);
      s.engine.modeChange = { delayMs: 30, fails: () => false, quiet };
      const going = s.mgr.setMode(id, 'bypassPermissions');
      await settle(2);
      allowed = false;
      // The record still says Manual: turning it off finds nothing to do here.
      await s.mgr.dropBypass();
      await going;
      await wait(80);
      assert.deepEqual(modeCalls(s.engine.sessions[0]!.calls), ['mode:bypassPermissions', 'mode:default'], 'the process ends in Manual');
      assert.equal(s.mgr.view(id)!.summary.permissionMode, 'default');
      assert.equal(offNotices(s, id), 1, 'said once');
    } finally { await s.cleanup(); }
  });
}

test('the mode set right after start is checked again: Ajustes turning it off during that wait leaves the process in Manual', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  class SlowEngine extends FakeEngine {
    override async launch(...a: Parameters<FakeEngine['launch']>) { await gate; return super.launch(...a); }
  }
  const engine = new SlowEngine();
  engine.modeChange = { delayMs: 30, fails: () => false, quiet: true };
  let allowed = true;
  const s = await setup3({ engine, allowBypass: () => allowed });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(5);
    // Mayús+Tab while it starts: only the record, the process gets it once up.
    await s.mgr.setMode(id, 'bypassPermissions');
    open();
    await settle(10);
    assert.equal(engine.sessions.length, 1);
    assert.deepEqual(modeCalls(engine.sessions[0]!.calls), [], 'the change is on its way');
    allowed = false;
    await s.mgr.dropBypass();
    await wait(120);
    assert.deepEqual(modeCalls(engine.sessions[0]!.calls), ['mode:bypassPermissions', 'mode:default']);
    assert.equal(s.mgr.view(id)!.summary.permissionMode, 'default');
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
    assert.deepEqual(engine.sessions[0]!.received, ['hola'], 'and its first message goes');
    assert.equal(offNotices(s, id), 1);
  } finally { open(); await s.cleanup(); }
});

test('a process that reports «Saltarse los permisos» with Ajustes off (its mode back after a plan) goes to Manual', async () => {
  let allowed = true;
  const s = await setup3({ allowBypass: () => allowed });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    await settle(10);
    await s.mgr.setMode(id, 'plan');
    allowed = false;
    await s.mgr.dropBypass();
    assert.equal(offNotices(s, id), 0, 'in Plan: nothing to do yet');
    // «Construir»: the CLI goes back to the mode it had before the plan.
    s.engine.sessions[0]!.emit({ type: 'mode', permissionMode: 'bypassPermissions' });
    await settle(10);
    assert.equal(s.mgr.view(id)!.summary.permissionMode, 'default');
    assert.equal(modeCalls(s.engine.sessions[0]!.calls).at(-1), 'mode:default', 'in the process too');
    assert.equal(offNotices(s, id), 1);
  } finally { await s.cleanup(); }
});

test('a Mayús+Tab made while starting that the process refuses keeps the session and its process; failing to leave «Saltarse los permisos» closes it and says why', async () => {
  let open!: () => void;
  let gate = new Promise<void>((r) => { open = r; });
  class SlowEngine extends FakeEngine {
    override async launch(...a: Parameters<FakeEngine['launch']>) { await gate; return super.launch(...a); }
  }
  const engine = new SlowEngine();
  engine.modeChange = { delayMs: 0, fails: (m) => m === 'plan' || m === 'default', quiet: false };
  let allowed = true;
  const s = await setup3({ engine, allowBypass: () => allowed });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'acceptEdits', text: 'hola' });
    await settle(5);
    await s.mgr.setMode(id, 'plan');
    open();
    await settle(20);
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.status, 'open', 'an ordinary mode that did not take never closes the session');
    assert.equal(v.summary.permissionMode, 'acceptEdits', 'the box shows the mode the process has');
    assert.deepEqual(engine.sessions[0]!.received, ['hola']);
    assert.equal(engine.sessions[0]!.handle.alive, true);

    // Leaving «Saltarse los permisos» that does not take: that process does not stay.
    gate = new Promise<void>((r) => { open = r; });
    const other = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    await settle(5);
    allowed = false;
    open();
    await settle(20);
    const w = s.mgr.view(other)!;
    assert.equal(w.summary.status, 'closed');
    assert.equal(offNotices(s, other, /^La sesión se cierra: no se pudo pasar a «Pregunta antes»/), 1, 'the chat says why');
    assert.equal(engine.sessions[1]!.handle.alive, false);
  } finally { open(); await s.cleanup(); }
});

test('turning it off when a process does not take Manual in time lets that process go; its turn is «Turno cortado»', async () => {
  let allowed = true;
  const s = await setup3({ allowBypass: () => allowed, modeTimeoutMs: 20 });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hold' });
    await settle(10);
    assert.equal(s.mgr.view(id)!.summary.state, 'running');
    await s.mgr.send(id, 'luego', 'after');
    s.engine.modeChange = { delayMs: 300, fails: () => false, quiet: false };
    allowed = false;
    await s.mgr.dropBypass();
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.permissionMode, 'default');
    assert.equal(v.summary.state, 'dormant', 'let go');
    assert.notEqual(v.summary.interrupted, null, '«Turno cortado», not cut silently');
    assert.equal(v.summary.cutBy, 'bypass-off', 'said as turning the setting off, not as a restart');
    assert.deepEqual(v.summary.queue.map((q) => [q.text, q.held]), [['luego', true]], '«Al acabar» waits for «Seguir», as after Detener');
    assert.equal(s.engine.sessions[0]!.handle.alive, false);
    s.engine.modeChange = { delayMs: 0, fails: () => false, quiet: false };
    await s.mgr.resendInterrupted(id, true);
    await settle(10);
    const next = s.engine.sessions.at(-1)!;
    assert.equal(next.opts.permissionMode, 'default', 'the next process starts in Manual');
    assert.match(next.received[0]!, /^Se desactivó «Saltarse los permisos»/, '«Seguir» tells it why');
    assert.equal(s.mgr.view(id)!.summary.cutBy, undefined);
  } finally { await s.cleanup(); }
});

test('a process that answers «Saltarse los permisos» to every change to Manual is asked a few times, then let go', async () => {
  let allowed = true;
  const s = await setup3({ allowBypass: () => allowed });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hold' });
    await settle(10);
    s.engine.modeChange = { delayMs: 0, fails: () => false, quiet: false, answer: 'bypassPermissions' };
    allowed = false;
    await s.mgr.dropBypass();
    await wait(30);
    const proc = s.engine.sessions[0]!;
    const asked = modeCalls(proc.calls).length;
    assert.ok(asked >= 2 && asked <= 5, `bounded: asked ${asked} times`);
    assert.equal(proc.handle.alive, false, 'let go');
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.permissionMode, 'default');
    assert.equal(v.summary.cutBy, 'bypass-off');
    assert.equal(offNotices(s, id), 1, 'said once');
  } finally { await s.cleanup(); }
});

test('at start too: a process that answers «Saltarse los permisos» to Manual every time is asked a few times, then the session closes saying why', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  class SlowEngine extends FakeEngine {
    override async launch(...a: Parameters<FakeEngine['launch']>) { await gate; return super.launch(...a); }
  }
  const engine = new SlowEngine();
  engine.modeChange = { delayMs: 0, fails: () => false, quiet: false, answer: 'bypassPermissions' };
  let allowed = true;
  const s = await setup3({ engine, allowBypass: () => allowed });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    await settle(5);
    allowed = false;
    await s.mgr.dropBypass();
    open();
    await wait(30);
    const proc = engine.sessions[0]!;
    const asked = modeCalls(proc.calls).length;
    assert.ok(asked >= 2 && asked <= 5, `bounded: asked ${asked} times`);
    assert.equal(proc.handle.alive, false);
    assert.equal(s.mgr.view(id)!.summary.status, 'closed');
    assert.equal(offNotices(s, id, /^La sesión se cierra: no se pudo pasar a «Pregunta antes»/), 1);
  } finally { open(); await s.cleanup(); }
});

test('the chat line fits the case: a new session starts in Manual; one whose process runs outside keeps that mode until it ends', async () => {
  let reg: { pid: number; sessionId: string; alive: boolean }[] = [];
  const s = await setup3({ allowBypass: () => false, registry: async () => reg });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    await settle(10);
    assert.equal(s.engine.sessions[0]!.opts.permissionMode, 'default');
    assert.equal(offNotices(s, id, /^Arranca en «Pregunta antes»/), 1);
    assert.equal(offNotices(s, id, /^Vuelve/), 0, 'not «Vuelve»: it was never here before');
  } finally { await s.cleanup(); }
  // An orphan: our conversation, a live process outside Battuta.
  const t = await setup3({ allowBypass: () => true, registry: async () => reg });
  try {
    const id = await t.mgr.create({ cwd: t.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    await settle(10);
    await t.mgr.shutdown();
    reg = [{ pid: 4242, sessionId: id, alive: true }];
    const m2 = new SessionManager({ engine: new FakeEngine(), home: t.dir, rules: t.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000997', t: makeT('es'), registry: async () => reg, allowBypass: () => false });
    await m2.load();
    assert.equal(m2.view(id)!.summary.state, 'orphan');
    await m2.dropBypass();
    assert.equal(m2.view(id)!.summary.permissionMode, 'default');
    assert.equal(offNotices({ mgr: m2 }, id, /fuera de Battuta sigue con su modo hasta que acabe/), 1);
    await m2.flush();
  } finally { await t.cleanup(); }
});

test('a message just written counts as working until its turn shows: taking out in that gap is refused', async () => {
  // The process takes a moment to start the turn: meanwhile the state still says idle.
  const engine = new FakeEngine({ turns: { despacio: [{ delayMs: 30 }, { text: 'hecho' }] } });
  const s = await setup3({ engine });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    await s.mgr.send(id, 'despacio', 'now');
    assert.equal(s.mgr.view(id)!.summary.state, 'idle', 'the gap: nothing from the process yet');
    await assert.rejects(s.mgr.release(id), /busy/);
    await new Promise((r) => setTimeout(r, 60));
    await settle(10);
    assert.equal(s.mgr.view(id)!.summary.state, 'idle');
    await s.mgr.release(id);
    assert.deepEqual(engine.sessions[0]!.received, ['hola', 'despacio']);
    assert.equal(engine.sessions[0]!.calls.includes('interrupt'), false);
  } finally { await s.cleanup(); }
});

test('Uso: a conversation’s turns count as outside only out of every period it was Battuta’s, also after a second hand-out', async () => {
  const s = await setup3();
  try {
    const t0 = 1_000_000;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    s.tick(1000);
    await s.mgr.release(id); // Battuta's: t0 .. t0+1000
    s.tick(1000); // in the terminal: t0+1000 .. t0+2000
    await s.mgr.adopt({ id, cwd: s.dir, name: 'x', entrypoint: 'sdk-ts' });
    assert.equal(s.mgr.outsideTurn(id, t0 + 1500), false, 'Battuta’s now: never outside');
    s.tick(1000);
    await s.mgr.release(id); // Battuta's again: t0+2000 .. t0+3000
    assert.deepEqual(s.mgr.handedOutOf(id)!.custody, [{ from: t0, to: t0 + 1000 }, { from: t0 + 2000, to: t0 + 3000 }]);
    assert.equal(s.mgr.outsideTurn(id, t0 + 500), false, 'first period: Battuta’s own count');
    assert.equal(s.mgr.outsideTurn(id, t0 + 1500), true, 'between the two: written in the terminal');
    assert.equal(s.mgr.outsideTurn(id, t0 + 2500), false, 'second period');
    assert.equal(s.mgr.outsideTurn(id, t0 + 3500), true, 'after: in the terminal');
    assert.equal(s.mgr.outsideTurn('1d1d1d1d-0000-4000-8000-0000000000ff', t0), true, 'never Battuta’s');
  } finally { await s.cleanup(); }
});

test('a plan limit holds what another session sends to the queue («Retenido por límite»); when it ends it goes by itself', async () => {
  let until: number | null = Date.now() + 3_600_000;
  const s = await setup3({ limitedUntil: () => until });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    await s.mgr.send(id, 'después', 'after', 'Coordinadora');
    s.engine.sessions[0]!.release();
    await settle(40);
    const q = s.mgr.view(id)!.summary.queue;
    assert.deepEqual(q.map((x) => [x.text, x.held, x.heldBy]), [['después', true, 'limit']]);
    assert.ok(!s.engine.sessions[0]!.received.includes('después'));
    until = null;
    s.mgr.releaseLimitHolds();
    await settle(40);
    assert.ok(s.engine.sessions[0]!.received.includes('después'), 'sent when the limit ended');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 0);
  } finally { await s.cleanup(); }
});

test('under a plan limit the person’s «Al acabar» goes; another session’s and Battuta’s wait', async () => {
  const s = await setup3({ limitedUntil: () => Date.now() + 3_600_000 });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    await s.mgr.send(id, 'mía', 'after');
    await s.mgr.send(id, 'de la otra', 'after', 'Coordinadora');
    await s.mgr.send(id, 'de Battuta', 'after', undefined, { battuta: true });
    s.engine.sessions[0]!.release();
    await settle(40);
    const fake = s.engine.sessions[0]!;
    assert.ok(fake.received.includes('mía'), 'the person’s message is tried');
    assert.ok(!fake.received.some((t) => t.includes('de la otra') || t.includes('de Battuta')));
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((x) => [x.text, x.held, x.heldBy]), [['de la otra', true, 'limit'], ['de Battuta', true, 'limit']]);
  } finally { await s.cleanup(); }
});

test('the person’s message that meets a real limit re-arms it with the fresh date; the rest still waits and the chat says so', async () => {
  let until: number | null = Date.now() + 3_600_000;
  const limits: unknown[] = [];
  const s = await setup3({ limitedUntil: () => until, onLimit: (e) => { limits.push(e); if (e.status === 'rejected' && e.resetsAt) until = e.resetsAt * 1000; } });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    await s.mgr.send(id, 'hold mía', 'after');
    await s.mgr.send(id, 'de la otra', 'after', 'Coordinadora');
    const fake = s.engine.sessions[0]!;
    fake.release();
    await settle(40);
    assert.ok(fake.received.includes('hold mía'));
    const fresh = Math.floor(Date.now() / 1000) + 7200;
    fake.emit({ type: 'rate-limit', status: 'rejected', resetsAt: fresh, limitType: 'five_hour', overageInUse: false });
    fake.emit({ type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1, turnCostUsd: null, usage: null, apiStatus: 429 });
    await settle(40);
    assert.equal(limits.length, 1, 'the notice reached the limits');
    assert.equal(until, fresh * 1000, 'held again, until the fresh date');
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((x) => [x.text, x.held, x.heldBy]), [['de la otra', true, 'limit']], 'the other session’s message still waits');
    const items = s.mgr.view(id)!.items;
    assert.ok(items.some((i) => i.kind === 'notice' && 'text' in i && i.text === makeT('es')('engine.limitQueueWaits')), 'the chat says the rest of the queue waits');
  } finally { await s.cleanup(); }
});

test('a rejection and the turn’s result in the same tick: what another session sent is held, not sent', async () => {
  const t = await tempDir();
  const usage = new Usage(t.dir);
  await usage.load();
  const s = await setup3({ limitedUntil: () => usage.limitedUntil(), onLimit: (e) => void usage.limit(e) });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    await s.mgr.send(id, 'de la otra', 'after', 'Coordinadora');
    const fake = s.engine.sessions[0]!;
    fake.emit({ type: 'rate-limit', status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 7200, limitType: 'five_hour', overageInUse: false });
    fake.emit({ type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1, turnCostUsd: null, usage: null, apiStatus: 429 });
    await settle(40);
    assert.ok(!fake.received.includes('de la otra'), 'not sent into the limit');
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((x) => [x.text, x.heldBy]), [['de la otra', 'limit']]);
  } finally { await s.cleanup(); await t.cleanup(); }
});

test('a person’s message held by a limit in an older version goes with releasePersonLimitHolds; another session’s stays', async () => {
  const s = await setup3({ limitedUntil: () => Date.now() + 3_600_000 });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    s.engine.sessions[0]!.release();
    await settle(40);
    // What a queue saved before the change looks like: the person's message held by the limit.
    const live = (s.mgr as unknown as { live: Map<string, { queue: { id: string; text: string; held: boolean; heldBy?: string; createdAt: number; from?: string }[] }> }).live.get(id)!;
    live.queue.push({ id: 'q1', text: 'de la otra', held: true, heldBy: 'limit', createdAt: 1, from: 'Coordinadora' });
    live.queue.push({ id: 'q2', text: 'mía de antes', held: true, heldBy: 'limit', createdAt: 2 });
    s.mgr.releasePersonLimitHolds();
    await settle(40);
    assert.ok(s.engine.sessions.at(-1)!.received.includes('mía de antes'), 'the person’s goes');
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((x) => [x.text, x.heldBy]), [['de la otra', 'limit']]);
  } finally { await s.cleanup(); }
});

test('before a person’s message goes on charged extra usage under a limit, the chat says so', async () => {
  let overage = true;
  const s = await setup3({ limitedUntil: () => Date.now() + 3_600_000, overageEnabled: () => overage });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(40);
    const line = makeT('es')('engine.overageSpend');
    const count = () => s.mgr.view(id)!.items.filter((i) => i.kind === 'notice' && 'text' in i && i.text === line).length;
    assert.equal(count(), 1, 'the first message too');
    await s.mgr.send(id, 'otra', 'now', 'Coordinadora');
    await settle(40);
    assert.equal(count(), 1, 'only the person’s messages');
    overage = false;
    await s.mgr.send(id, 'sin extra', 'now');
    await settle(40);
    assert.equal(count(), 1, 'extra usage off: nothing to say');
  } finally { await s.cleanup(); }
});

test('the person’s «Al acabar» written while the state still reads running (result before idle) has its turn start', async () => {
  const turns: { startedAt?: number }[] = [];
  const s = await setup3({ onTurn: (t) => turns.push(t) });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    await s.mgr.send(id, 'después', 'after');
    s.tick(5000);
    const fake = s.engine.sessions[0]!;
    // The real engine: the result first, «idle» later; the queue goes in between.
    fake.emit({ type: 'result', ok: true, subtype: 'success', text: 'ok', durationMs: 1, turnCostUsd: null, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 } });
    await settle(20);
    assert.ok(fake.received.includes('después'));
    fake.release();
    await settle(40);
    assert.equal(turns[1]?.startedAt, 1_005_000, 'the queued message’s turn starts when it was written');
  } finally { await s.cleanup(); }
});

test('onTurn tells when the turn was written and whether its last limit notice said extra usage', async () => {
  const turns: { startedAt?: number; overageInUse?: boolean }[] = [];
  const s = await setup3({ onTurn: (t) => turns.push(t) });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    const written = 1_000_000;
    s.tick(5000);
    const fake = s.engine.sessions[0]!;
    fake.emit({ type: 'rate-limit', status: 'allowed', limitType: 'five_hour', overageInUse: false });
    fake.release();
    await settle(40);
    assert.equal(turns.length, 1);
    assert.equal(turns[0]!.startedAt, written, 'when it was written, not when it ended');
    assert.equal(turns[0]!.overageInUse, false);
    await s.mgr.send(id, 'otra', 'now');
    await settle(40);
    assert.equal(turns[1]!.startedAt, written + 5000, 'each turn its own start');
    assert.equal(turns[1]!.overageInUse, undefined, 'no notice in that turn');
  } finally { await s.cleanup(); }
});

test('Claude’s plan does not hold another provider’s queue: its «Al acabar» goes while the limit lasts', async () => {
  const s = await setup3({
    limitedUntil: () => Date.now() + 3_600_000,
    providerEnv: async (provider, model) => (provider === 'ollama-cloud' ? { ANTHROPIC_BASE_URL: 'https://ollama.com', ANTHROPIC_AUTH_TOKEN: 'k-1', ANTHROPIC_DEFAULT_HAIKU_MODEL: model } : (() => { throw Object.assign(new Error('not-found'), { code: 'not-found' }); })()),
  });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'ollama-cloud/gpt-oss:120b', text: 'hold first' });
    await settle(20);
    await s.mgr.send(id, 'después', 'after');
    s.engine.sessions[0]!.release();
    await settle(40);
    assert.deepEqual(s.mgr.view(id)!.summary.queue, [], 'nothing held by a limit that is not its own');
    assert.ok(s.engine.sessions[0]!.received.includes('después'), 'sent while the limit holds');
  } finally { await s.cleanup(); }
});

test('a session moved to another provider leaves Claude’s limit behind: what it held goes with the new one', async () => {
  const s = await setup3({ limitedUntil: () => Date.now() + 3_600_000, providerEnv });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold first' });
    await settle(20);
    await s.mgr.send(id, 'después', 'after', 'Coordinadora');
    s.engine.sessions[0]!.release();
    await settle(40);
    assert.equal(s.mgr.view(id)!.summary.queue[0]!.heldBy, 'limit');
    await s.mgr.setModel(id, 'ollama-cloud/gpt-oss:120b');
    await settle(80);
    assert.deepEqual(s.mgr.view(id)!.summary.queue, [], 'not held by a plan it no longer spends');
    assert.ok(s.engine.sessions.at(-1)!.received.includes('después'), 'sent with the new provider');
    assert.ok(!s.engine.sessions[0]!.received.includes('después'), 'not with the old Claude process');
  } finally { await s.cleanup(); }
});

test('only a failed turn notifies («Ha fallado»): one that ended well goes to «Para ver», without a notice; Claude Code’s title replaces the first message’s, never the user’s', async () => {
  const notes: string[] = [];
  let title: string | null = 'Descuento de otoño en el carrito';
  const s = await setup3({ notify: (n) => notes.push(n.body), title: async () => title });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'aplica el descuento por favor' });
    await settle(40);
    assert.deepEqual(notes, [], 'it ended well: nothing waits for the user');
    assert.equal(s.mgr.view(id)!.summary.name, 'Descuento de otoño en el carrito');
    await s.mgr.rename(id, 'Mío');
    title = 'Otro título';
    await s.mgr.send(id, 'fail now', 'now');
    await settle(40);
    assert.deepEqual(notes, ['Ha fallado']);
    assert.equal(s.mgr.view(id)!.summary.name, 'Mío', 'the user’s name stays');
  } finally { await s.cleanup(); }
});

test('a finished answer its coordinator can take does not notify: nothing waits for the user', async () => {
  const notes: string[] = [];
  const s = await setup3({ notify: (n) => notes.push(n.body) });
  try {
    const boss = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina' });
    await settle(40);
    notes.length = 0;
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hazlo', parentId: boss });
    await settle(80);
    assert.deepEqual(notes, []);
  } finally { await s.cleanup(); }
});

test('an archived session comes back by itself when its transcript moves after archiving', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(30);
    await s.mgr.close(id);
    await s.mgr.archive(id);
    const at = s.mgr.view(id)!.summary;
    assert.equal(at.status, 'archived');
    assert.deepEqual(await s.mgr.wakeArchived(async () => 1_000_000 + 1000), [], 'touched at archiving: stays');
    s.tick(60_000);
    assert.deepEqual(await s.mgr.wakeArchived(async () => 1_000_000 + 30_000), [id]);
    assert.equal(s.mgr.view(id)!.summary.status, 'closed');
  } finally { await s.cleanup(); }
});

test('the archived sessions are looked at together, not one after another', async () => {
  const s = await setup3();
  try {
    for (let i = 0; i < 3; i++) {
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: `hola ${i}` });
      await settle(20);
      await s.mgr.close(id);
      await s.mgr.archive(id);
    }
    let active = 0;
    let most = 0;
    const looked = await s.mgr.wakeArchived(async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 40));
      active -= 1;
      return null;
    });
    assert.deepEqual(looked, []);
    assert.ok(most > 1, `looked at ${most} at once`);
  } finally { await s.cleanup(); }
});

test('only a Claude process updates the Claude catalog: another provider’s models and sign-in never replace it', async () => {  const catalogs: import('../src/shared/api.ts').Catalog[] = [];
  const s = await setup3({
    onCatalog: (c) => catalogs.push(c),
    providerEnv: async (provider, model) => {
      if (provider !== 'ollama-cloud') throw Object.assign(new Error('not-found'), { code: 'not-found' });
      // Claude Code then lists its opus/sonnet/haiku as this provider's model (ANTHROPIC_DEFAULT_*_MODEL).
      return { ANTHROPIC_BASE_URL: 'https://ollama.com', ANTHROPIC_AUTH_TOKEN: 'k-1', ANTHROPIC_DEFAULT_OPUS_MODEL: model };
    },
  });
  try {
    const other = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'ollama-cloud/gpt-oss:120b', text: 'hola' });
    await settle(10);
    assert.equal(catalogs.length, 0, 'a session of another provider does not touch the Claude catalog');
    assert.ok((await s.mgr.commands(other)).length > 0, 'its own commands still reach its composer');

    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/opus', text: 'hola' });
    await settle(10);
    assert.equal(catalogs.length, 1, 'a Claude session updates it');
    assert.equal(catalogs[0]!.account?.apiProvider, 'firstParty');
  } finally { await s.cleanup(); }
});

test('another provider (spec 6): its address, key and models only in that session’s environment; a Claude one gets none', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: { PATH: '/bin', ANTHROPIC_BASE_URL: 'https://leak.example.com', ANTHROPIC_API_KEY: 'sk-ant-leak' }, claudePath: undefined, appVersion: '0.0.1',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000010${++n}`, t: makeT('es'),
    providerEnv: async (provider, model) => {
      if (provider !== 'ollama-cloud') throw Object.assign(new Error('not-found'), { code: 'not-found' });
      return { ANTHROPIC_BASE_URL: 'https://ollama.com', ANTHROPIC_AUTH_TOKEN: 'k-1', ANTHROPIC_API_KEY: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: model };
    },
    flatRate: (p) => p === 'ollama-cloud',
  });
  await mgr.load();
  try {
    const claude = await mgr.create({ cwd: dir, permissionMode: 'default', model: 'claude/opus', text: 'hola', ultracode: true, effort: 'high' });
    await settle(10);
    const c = engine.sessions[0]!;
    assert.equal(c.opts.model, 'opus');
    assert.equal(c.opts.ultracode, true);
    assert.equal(c.opts.env.ANTHROPIC_BASE_URL, undefined, 'the parent’s variables never reach a session');
    assert.equal(c.opts.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(mgr.view(claude)!.summary.costSource, 'claude');

    const id = await mgr.create({ cwd: dir, permissionMode: 'default', model: 'ollama-cloud/gpt-oss:120b', text: 'hola', ultracode: true });
    await settle(10);
    const o = engine.sessions[1]!;
    assert.equal(o.opts.model, 'gpt-oss:120b');
    assert.equal(o.opts.env.ANTHROPIC_BASE_URL, 'https://ollama.com');
    assert.equal(o.opts.env.ANTHROPIC_AUTH_TOKEN, 'k-1');
    assert.equal(o.opts.ultracode, undefined, 'ultracode is only for Claude models');
    const v = mgr.view(id)!.summary;
    assert.deepEqual([v.provider, v.modelRef, v.costSource, v.lastTurnCostUsd, v.lastTurnTokens], ['ollama-cloud', 'ollama-cloud/gpt-oss:120b', 'plan', null, 15]);
    // An answer of a flat-rate provider is «cuota fija» too: its tokens, never a price.
    o.emit({ type: 'assistant', messageId: 'mo', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Hola' }] });
    o.emit({ type: 'message-usage', messageId: 'mo', tokens: 40, costUsd: 0.01 });
    assert.deepEqual((mgr.view(id)!.items.find((i) => i.id === 'mo#0') as { usage?: unknown }).usage, { tokens: 40 });
    c.emit({ type: 'assistant', messageId: 'mc', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Hola' }] });
    c.emit({ type: 'message-usage', messageId: 'mc', tokens: 40, costUsd: 0.01 });
    assert.deepEqual((mgr.view(claude)!.items.find((i) => i.id === 'mc#0') as { usage?: unknown }).usage, { tokens: 40, costUsd: 0.01 });
    await assert.rejects(mgr.setEffort(id, 'low', true), (e: unknown) => (e as { code: string }).code === 'bad-model');

    // Effort and ultracode change in the running process.
    await mgr.setEffort(claude, 'max', true);
    assert.deepEqual(c.calls.slice(-1), ['effort:max:ultracode']);
    assert.equal(mgr.view(claude)!.summary.effort, 'max');

    // Same provider: setModel in place. Another provider: the process goes and the next message starts it there.
    await mgr.setModel(claude, 'claude/haiku');
    assert.deepEqual(c.calls.slice(-1), ['model:haiku']);
    await mgr.setModel(claude, 'ollama-cloud/glm-5.3-flash');
    await settle(10);
    assert.equal(c.handle.alive, false);
    assert.equal(mgr.view(claude)!.summary.ultracode, false);
    await mgr.send(claude, 'sigue', 'now');
    await settle(10);
    const again = engine.sessions[2]!;
    assert.deepEqual([again.opts.resume, again.opts.model, again.opts.env.ANTHROPIC_BASE_URL], [true, 'glm-5.3-flash', 'https://ollama.com']);
    assert.deepEqual(again.received, ['sigue']);

    // A provider that is gone: the launch fails and says so in the chat.
    const gone = await mgr.create({ cwd: dir, permissionMode: 'default', model: 'borrado/x', text: 'hola' });
    await settle(10);
    const items = mgr.view(gone)!.items;
    assert.ok(items.some((i) => i.kind === 'notice' && i.notice === 'startup' && (i as { code?: string }).code === 'model-unavailable' && /ya no está/.test((i as { detail?: string }).detail ?? '')));
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});

test('the context Battuta gives its sessions at start reaches the engine', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const rules = new PermissionRules(dir);
  await rules.load();
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: { PATH: '/bin' }, claudePath: undefined, appVersion: '0.0.1',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000099', t: makeT('es'), startContext: 'You are inside Battuta.',
  });
  await mgr.load();
  try {
    await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola' });
    await settle();
    assert.equal(engine.sessions[0]!.opts.startContext, 'You are inside Battuta.');
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});

test('an orderly shutdown also marks a session whose turn ended but still had background or scheduled work', async () => {
  const engine = new FakeEngine({ turns: {
    'vigila la CI': [{ event: { type: 'task', phase: 'started', taskId: 'bg1', description: 'Watch CI' } }, { text: 'La vigilo en segundo plano.' }],
    'repite cada hora': [{ event: { type: 'crons', crons: [{ id: 'c1', schedule: '0 * * * *', recurring: true, prompt: 'mira la CI' }] } }, { text: 'Programado.' }],
  } });
  const s = await setup3({ engine });
  try {
    const bg = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'vigila la CI' });
    const cron = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'repite cada hora' });
    await settle(20);
    assert.equal(s.mgr.view(bg)!.summary.state, 'idle');
    assert.equal(s.mgr.view(bg)!.summary.tasks.length, 1);
    assert.equal(s.mgr.view(cron)!.summary.crons.length, 1);
    await s.mgr.shutdown(500);
    const again = new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000996', t: makeT('es') });
    await again.load();
    assert.notEqual(again.view(bg)!.summary.interrupted, null, 'the background task was cut: «Turno cortado»');
    assert.notEqual(again.view(cron)!.summary.interrupted, null, 'its scheduled task was cut: «Turno cortado»');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a stop without warning (no shutdown) still leaves «Turno cortado»; finished or closed work does not', async () => {
  const engine = new FakeEngine({ turns: {
    'vigila la CI': [{ event: { type: 'task', phase: 'started', taskId: 'bg1', description: 'Watch CI' } }, { text: 'La vigilo.' }],
  } });
  const s = await setup3({ engine });
  try {
    const working = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold el mensaje largo' });
    const bg = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'vigila la CI' });
    const done = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    const closed = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'vigila la CI' });
    await settle(20);
    await s.mgr.close(closed);
    await s.mgr.flush();
    // No shutdown: the process was killed. A new Battuta reads what was left on disk.
    const again = new SessionManager({ engine: new FakeEngine(), home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000995', t: makeT('es') });
    await again.load();
    assert.equal(again.view(working)!.summary.interrupted, 'hold el mensaje largo');
    assert.equal(again.view(bg)!.summary.interrupted, '', 'cut, with no turn of its own');
    assert.deepEqual(again.view(bg)!.summary.cutTasks, ['Watch CI']);
    assert.equal(again.view(done)!.summary.interrupted, null, 'a finished turn was not cut');
    assert.equal(again.view(closed)!.summary.interrupted, null, 'a closed session was not cut');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('«Seguir» tells the session what the restart cut and clears the card', async () => {
  const engine = new FakeEngine({ turns: {
    'vigila la CI': [{ event: { type: 'task', phase: 'started', taskId: 'bg1', description: 'Watch CI' } }, { event: { type: 'crons', crons: [{ id: 'c1', schedule: '0 * * * *', recurring: true, prompt: 'mira la CI' }] } }, { text: 'La vigilo.' }],
  } });
  const s = await setup3({ engine });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'vigila la CI' });
    await settle(20);
    await s.mgr.shutdown(500);
    const engine2 = new FakeEngine();
    const again = new SessionManager({ engine: engine2, home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000994', t: makeT('es') });
    await again.load();
    assert.deepEqual(again.view(id)!.summary.cutCrons, [{ prompt: 'mira la CI', schedule: '0 * * * *' }]);
    await again.resendInterrupted(id, true);
    await settle(20);
    const sent = engine2.sessions[0]!.received[0]!;
    assert.match(sent, /Battuta se reinició/);
    assert.match(sent, /tarea en segundo plano «Watch CI»/);
    assert.match(sent, /tarea programada «mira la CI» \(0 \* \* \* \*\)/);
    assert.equal(again.view(id)!.summary.interrupted, null);
    assert.deepEqual(again.view(id)!.summary.cutTasks, []);
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a message «al acabar» sent between the turn\'s result and «idle» is delivered when it goes idle', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(10);
    const fake = s.engine.sessions[0]!;
    // The real order with session state events: running … result … idle.
    fake.emit({ type: 'state', state: 'running' });
    fake.emit({ type: 'result', ok: true, subtype: 'success', text: 'x', durationMs: 1, turnCostUsd: 0, usage: null });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.state, 'running');
    await s.mgr.send(id, 'después', 'after');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 1, 'still working: it waits');
    fake.emit({ type: 'state', state: 'idle' });
    await settle();
    assert.ok(fake.received.includes('después'), 'sent once idle');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 0);
  } finally { await s.cleanup(); }
});

test('a scripted answer can carry its own figures, so the demo shows the reply foot', async () => {
  const engine = new FakeEngine({ turns: { 'resume': [{ text: 'Resumido.', usage: { tokens: 18_400, costUsd: 0.012 } }, { text: 'Sin cifras.' }] } });
  const s = await setup3({ engine });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'resume' });
    await settle(20);
    const answers = s.mgr.view(id)!.items.filter((i) => i.kind === 'assistant') as { text: string; usage?: unknown }[];
    assert.deepEqual(answers.map((a) => [a.text, a.usage]), [['Resumido.', { tokens: 18_400, costUsd: 0.012 }], ['Sin cifras.', undefined]]);
    // The turn is then what the answers cost, as a provider reports it.
    assert.equal(s.mgr.view(id)!.summary.lastTurnCostUsd, 0.012);
  } finally { await s.mgr.flush(); await s.cleanup(); }
});

// — Races: one notion of «in flight», «Seguir» once, closing in order —

/**
 * The process takes what is written but starts no turn until `start()`: the gap in which the state
 * still reads idle with a message in flight.
 */
function holdTurns(f: import('../src/engine/fake.ts').FakeSession): () => void {
  const send = f.handle.send.bind(f.handle);
  const waiting: string[] = [];
  let open = false;
  f.handle.send = (text) => { if (open) send(text); else waiting.push(text); };
  return () => { open = true; for (const t of waiting.splice(0)) send(t); };
}
const OLLAMA = { ANTHROPIC_BASE_URL: 'https://ollama.com', ANTHROPIC_AUTH_TOKEN: 'k-1' };
const providerEnv = async () => ({ ...OLLAMA });
const answered = (s: { mgr: SessionManager }, id: string, text: string) => textsOf(s.mgr.view(id)!.items).includes(`Done: ${text}`);

test('a message just written keeps its process from hibernating, by idle time or by the live limit', async () => {
  for (const hibernate of [{ idleMs: 30 * 60_000, maxLive: 8 }, { idleMs: 30 * 60_000, maxLive: 0 }]) {
    const s = await setup3({ hibernate });
    try {
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
      await until(() => answered(s, id, 'hola'), 'the first answer');
      const f = s.engine.sessions[0]!;
      const start = holdTurns(f);
      const activity = () => (s.mgr as unknown as { live: Map<string, { lastActivity: number }> }).live.get(id)!.lastActivity;
      const before = activity();
      s.tick(31 * 60_000);
      await s.mgr.send(id, 'despacio', 'now');
      assert.equal(s.mgr.view(id)!.summary.state, 'idle', 'the gap: the process has not said the turn started');
      // Writing is activity by itself, with no event from the process yet (white box: every event
      // that ends the gap refreshes it too, so hibernation alone cannot tell).
      assert.equal(activity() - before, 31 * 60_000);
      await s.mgr.hibernateIdle();
      assert.equal(f.handle.alive, true, 'not closed with the message in flight');
      start();
      await until(() => answered(s, id, 'despacio'), 'the answer');
      assert.equal(s.engine.sessions.length, 1);
      // Quiet again: the limit of 0 lets it go; 30 idle minutes have not passed since its turn.
      await s.mgr.hibernateIdle();
      assert.equal(f.handle.alive, hibernate.maxLive > 0);
    } finally { await s.cleanup(); }
  }
});

test('another provider with a message in flight: the process stays until that turn ends, then the next message goes to the new one', async () => {
  const s = await setup3({ providerEnv });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/opus', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the first answer');
    const old = s.engine.sessions[0]!;
    const start = holdTurns(old);
    await s.mgr.send(id, 'despacio', 'now');
    await s.mgr.setModel(id, 'ollama-cloud/glm-5.3');
    assert.equal(old.handle.alive, true, 'still alive: its message is in flight');
    start();
    await until(() => answered(s, id, 'despacio'), 'the answer');
    await until(() => !old.handle.alive, 'the old process to go after the result');
    await s.mgr.send(id, 'sigue', 'now');
    await until(() => answered(s, id, 'sigue'), 'the answer of the new process');
    const next = s.engine.sessions[1]!;
    assert.deepEqual([next.opts.resume, next.opts.model, next.opts.env.ANTHROPIC_BASE_URL], [true, 'glm-5.3', OLLAMA.ANTHROPIC_BASE_URL]);
    assert.deepEqual(old.received, ['hola', 'despacio']);
    assert.deepEqual(next.received, ['sigue']);
  } finally { await s.cleanup(); }
});

test('a second message before the turn starts never lets go of the process with the first in flight; it goes to the new provider', async () => {
  const s = await setup3({ providerEnv });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/opus', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the first answer');
    const old = s.engine.sessions[0]!;
    const start = holdTurns(old);
    await s.mgr.send(id, 'despacio', 'now');
    await s.mgr.setModel(id, 'ollama-cloud/glm-5.3');
    await s.mgr.send(id, 'otro', 'now');
    assert.equal(old.handle.alive, true, 'the second message did not let it go');
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((q) => [q.text, q.held]), [['otro', false]], 'it waits for the new process');
    start();
    await until(() => answered(s, id, 'despacio') && answered(s, id, 'otro'), 'both answers');
    assert.deepEqual(old.received, ['hola', 'despacio']);
    assert.deepEqual(s.engine.sessions[1]!.received, ['otro']);
    assert.equal(s.engine.sessions[1]!.opts.env.ANTHROPIC_BASE_URL, OLLAMA.ANTHROPIC_BASE_URL);
    assert.deepEqual(s.mgr.view(id)!.summary.queue, []);
  } finally { await s.cleanup(); }
});

test('another provider while the process is still launching: its first turn runs, then the next message starts on the new one', async () => {
  const engine = new FakeEngine();
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const launch = engine.launch.bind(engine);
  engine.launch = async (o, cb) => { await gate; return launch(o, cb); };
  const s = await setup3({ engine, providerEnv });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/opus', text: 'hola' });
    await settle(10);
    await s.mgr.setModel(id, 'ollama-cloud/glm-5.3');
    open();
    await until(() => answered(s, id, 'hola'), 'the first answer');
    const first = engine.sessions[0]!;
    assert.equal(first.opts.env.ANTHROPIC_BASE_URL, undefined, 'it had started on Claude');
    await until(() => !first.handle.alive, 'the first process to go after its turn');
    await s.mgr.send(id, 'sigue', 'now');
    await until(() => answered(s, id, 'sigue'), 'the second answer');
    assert.equal(engine.sessions.length, 2);
    assert.equal(engine.sessions[1]!.opts.env.ANTHROPIC_BASE_URL, OLLAMA.ANTHROPIC_BASE_URL);
    assert.deepEqual(engine.sessions[1]!.received, ['sigue']);
  } finally { await s.cleanup(); }
});

test('another provider chosen early in a launch is taken by that launch: no needless relaunch', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const s = await setup3({ providerEnv, onStart: () => gate });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/opus', text: 'hola' });
    await settle(10);
    await s.mgr.setModel(id, 'ollama-cloud/glm-5.3');
    open();
    await until(() => answered(s, id, 'hola'), 'the first answer');
    await s.mgr.send(id, 'sigue', 'now');
    await until(() => answered(s, id, 'sigue'), 'the second answer');
    assert.equal(s.engine.sessions.length, 1);
    assert.equal(s.engine.sessions[0]!.opts.env.ANTHROPIC_BASE_URL, OLLAMA.ANTHROPIC_BASE_URL);
  } finally { await s.cleanup(); }
});

/** An engine whose «trabajo largo» turn runs until it is stopped. */
const holding = () => new FakeEngine({ turns: { 'trabajo largo': [{ hold: true }] } });
/** A Battuta that restarted after a cut turn: the same folder, a new engine. */
async function afterCut(s: Awaited<ReturnType<typeof setup3>>, engine: FakeEngine): Promise<{ id: string; again: SessionManager }> {
  const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'trabajo largo' });
  await settle(10);
  await s.mgr.shutdown(500);
  let n = 900;
  const again = new SessionManager({ engine, home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es') });
  await again.load();
  assert.equal(again.view(id)!.summary.interrupted, 'trabajo largo');
  return { id, again };
}

test('«Seguir» twice at once (a double click, two tabs) sends one message', async () => {
  const s = await setup3({ engine: holding() });
  const engine = new FakeEngine();
  const { id, again } = await afterCut(s, engine);
  try {
    await Promise.all([again.resendInterrupted(id, true), again.resendInterrupted(id, true)]);
    await until(() => (engine.sessions[0]?.received.length ?? 0) >= 1 && again.view(id)!.summary.state === 'idle', 'the turn');
    await settle(10);
    assert.equal(engine.sessions.length, 1);
    assert.equal(engine.sessions[0]!.received.length, 1);
    assert.match(engine.sessions[0]!.received[0]!, /Battuta se reinició/);
    assert.equal(again.view(id)!.summary.interrupted, null);
  } finally { await again.flush(); await s.cleanup(); }
});

test('«Seguir» whose process cannot start puts the card back; the next «Seguir» sends it', async () => {
  const s = await setup3({ engine: holding() });
  const engine = new FakeEngine();
  engine.launchFails = true;
  const { id, again } = await afterCut(s, engine);
  try {
    await assert.rejects(again.resendInterrupted(id, true), /launch failed/);
    assert.equal(again.view(id)!.summary.interrupted, 'trabajo largo', 'the card is back with its text');
    await again.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; interruptedByRestart?: boolean }[] };
    assert.equal(saved.sessions.find((x) => x.id === id)!.interruptedByRestart, true, 'and saved');
    engine.launchFails = false;
    await again.resendInterrupted(id, true);
    await until(() => engine.sessions[0]?.received.length === 1, 'the message');
    assert.match(engine.sessions[0]!.received[0]!, /trabajo largo/);
    assert.equal(again.view(id)!.summary.interrupted, null);
  } finally { await again.flush(); await s.cleanup(); }
});


/**
 * Closing in order: a log of the worktree rule (`mark` when a close runs it, `unmark`
 * when the session starts or opens again in the folder) and the statuses the page was told.
 */
async function setupClosing() {
  const log: string[] = [];
  const statuses: string[] = [];
  const s = await setup3({
    onClosed: async () => { log.push('mark…'); await new Promise((r) => setTimeout(r, 30)); log.push('mark'); },
    onStart: async () => { log.push('unmark'); },
    publish: (type, data) => { if (type === 'session') { const st = (data as { status: string }).status; if (statuses.at(-1) !== st) statuses.push(st); } },
  });
  /** The process takes a while to exit, as a real one ending its turn does (up to 10 s). */
  const slowClose = (f: import('../src/engine/fake.ts').FakeSession, ms = 40) => {
    const close = f.handle.close.bind(f.handle);
    f.handle.close = async (graceMs?: number) => { await new Promise((r) => setTimeout(r, ms)); return close(graceMs); };
  };
  return { ...s, log, statuses, slowClose };
}

test('a message during a slow close waits for it, the worktree rule included, and then resumes the session', async () => {
  const s = await setupClosing();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the first answer');
    s.slowClose(s.engine.sessions[0]!);
    s.log.length = 0;
    const closing = s.mgr.close(id);
    await settle(2);
    const sending = s.mgr.send(id, 'sigue', 'now');
    await Promise.all([closing, sending]);
    await until(() => answered(s, id, 'sigue'), 'the answer after resuming');
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
    assert.deepEqual(s.statuses.slice(-2), ['closed', 'open'], 'closed first, then open again');
    assert.equal(s.engine.sessions.length, 2);
    assert.deepEqual(s.engine.sessions[1]!.received, ['sigue']);
    // The close marked its worktree whole before the session came back and took it out.
    assert.equal(s.log.indexOf('mark') < s.log.indexOf('unmark'), true, s.log.join(' '));
    assert.equal(s.log.at(-1), 'unmark', 'not left in the trash');
  } finally { await s.cleanup(); }
});

test('a message during a slow archive waits for it, then resumes the session: open, no longer archived', async () => {
  const s = await setupClosing();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the first answer');
    s.slowClose(s.engine.sessions[0]!);
    s.log.length = 0;
    const archiving = s.mgr.archive(id);
    await settle(2);
    const sending = s.mgr.send(id, 'sigue', 'now');
    await Promise.all([archiving, sending]);
    await until(() => answered(s, id, 'sigue'), 'the answer after resuming');
    const v = s.mgr.view(id)!.summary;
    assert.equal(v.status, 'open');
    assert.deepEqual(s.statuses.slice(-3), ['closed', 'archived', 'open'], 'archived whole, then resumed by the message');
    assert.deepEqual(s.engine.sessions[1]!.received, ['sigue']);
    assert.equal(s.log.at(-1), 'unmark');
    await s.mgr.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string; status: string; archivedAt?: number }[] };
    assert.deepEqual([saved.sessions.find((x) => x.id === id)!.status, saved.sessions.find((x) => x.id === id)!.archivedAt], ['open', undefined]);
  } finally { await s.cleanup(); }
});

test('a message sent just as a fast-exiting process closes is not lost: it resumes the session', async () => {
  const s = await setupClosing();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the first answer');
    const sending = s.mgr.send(id, 'sigue', 'now');
    const closing = s.mgr.close(id);
    await Promise.all([sending, closing]);
    await until(() => answered(s, id, 'sigue'), 'the answer');
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
    assert.deepEqual(s.engine.sessions[0]!.received, ['hola'], 'never written into the process that was going');
    assert.deepEqual(s.engine.sessions[1]!.received, ['sigue']);
  } finally { await s.cleanup(); }
});

test('Retomar, Remote Control and a model change during a close wait for it too', async () => {
  const s = await setupClosing();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the first answer');
    s.slowClose(s.engine.sessions[0]!);
    const closing = s.mgr.close(id);
    await settle(2);
    let reopened = false;
    const reopening = s.mgr.reopen(id).then(() => { reopened = true; });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(reopened, false, 'Retomar waits');
    await Promise.all([closing, reopening]);
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
    assert.equal(s.log.at(-1), 'unmark', 'Retomar takes its worktree out of the trash');
    // Remote Control (it would start a process) and a model change, during a second close: after it.
    s.log.length = 0;
    const second = s.mgr.close(id);
    await settle(2);
    const remote = s.mgr.remoteControl(id, true).then(() => s.log.push('remote'), (e: unknown) => s.log.push(`remote:${(e as { code?: string }).code}`));
    const model = s.mgr.setModel(id, 'claude/haiku').then(() => s.log.push('model'));
    await Promise.all([second, remote, model]);
    assert.deepEqual(s.log, ['mark…', 'mark', 'remote:closed', 'model']);
    assert.equal(s.mgr.view(id)!.summary.status, 'closed');
    assert.equal(s.mgr.view(id)!.summary.modelRef, 'claude/haiku');
    assert.equal(s.engine.sessions.length, 1, 'no process started for a closed session');
  } finally { await s.cleanup(); }
});

// — Providers, closing and archiving while something is under way —

test('another provider with a background task alive: the switch waits for the task; «Ahora» goes to the old one, said; stopping the task applies it', async () => {
  const engine = new FakeEngine({ turns: { 'vigila la CI': [{ event: { type: 'task', phase: 'started', taskId: 'bg1', description: 'Watch CI' } }, { text: 'La vigilo.' }] } });
  const s = await setup3({ engine, providerEnv });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/opus', text: 'vigila la CI' });
    await until(() => s.mgr.view(id)!.summary.state === 'idle' && s.mgr.view(id)!.summary.tasks.length === 1, 'the task');
    const old = engine.sessions[0]!;
    await s.mgr.setModel(id, 'ollama-cloud/glm-5.3');
    assert.equal(old.handle.alive, true, 'the task would die with it');
    assert.equal(s.mgr.view(id)!.summary.switchFrom, 'claude', 'the page says the switch waits');
    // «Ahora» goes at once, with the old provider (6.7); «Al acabar» waits for the new one.
    await s.mgr.send(id, 'ahora', 'now');
    await until(() => answered(s, id, 'ahora'), 'the old process answers');
    await s.mgr.send(id, 'luego', 'after');
    await settle(10);
    assert.deepEqual(old.received, ['vigila la CI', 'ahora']);
    assert.deepEqual(s.mgr.view(id)!.summary.queue.map((q) => q.text), ['luego']);
    // «Parar ahora»: the task stops (as its ×), its end lets the process go, and what waited goes to the new one.
    await s.mgr.stopTask(id, 'bg1');
    assert.ok(old.calls.includes('stopTask:bg1'));
    old.emit({ type: 'task', phase: 'done', taskId: 'bg1', description: 'Watch CI' } as never);
    await until(() => !old.handle.alive, 'the old process to go');
    await until(() => answered(s, id, 'luego'), 'the queued message on the new process');
    assert.equal(engine.sessions[1]!.opts.env.ANTHROPIC_BASE_URL, OLLAMA.ANTHROPIC_BASE_URL);
    assert.deepEqual(engine.sessions[1]!.received, ['luego']);
    assert.equal(s.mgr.view(id)!.summary.switchFrom, null);
  } finally { await s.cleanup(); }
});

test('an «Al acabar» queued as a close starts is never written into the closing process: it goes back to the box', async () => {
  const drafts: [string, string][] = [];
  const s = await setup3({ onDraft: (sid, text) => drafts.push([sid, text]) });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold esto' });
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'the turn');
    const f = s.engine.sessions[0]!;
    await s.mgr.send(id, 'para después', 'after');
    // The turn ends (its flush is queued) and Cerrar comes in the same moment.
    f.emit({ type: 'result', ok: true, subtype: 'success', text: 'x', durationMs: 1, turnCostUsd: 0, usage: null });
    await s.mgr.close(id);
    assert.deepEqual(f.received, ['hold esto']);
    assert.deepEqual(drafts, [[id, 'para después']]);
    f.release();
  } finally { await s.cleanup(); }
});

test('closing or archiving a session still starting keeps its first message as a draft', async () => {
  for (const how of ['close', 'archive'] as const) {
    const drafts: [string, string][] = [];
    const engine = new FakeEngine();
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const launch = engine.launch.bind(engine);
    engine.launch = async (o, cb) => { await gate; return launch(o, cb); };
    const s = await setup3({ engine, onDraft: (sid, text) => drafts.push([sid, text]) });
    try {
      const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'mi primer mensaje' });
      await settle(5);
      const done = s.mgr[how](id);
      open();
      await done;
      await settle(10);
      assert.deepEqual(drafts, [[id, 'mi primer mensaje']], how);
      assert.deepEqual(engine.sessions[0]!.received, [], how);
      assert.equal(s.mgr.view(id)!.summary.status, how === 'close' ? 'closed' : 'archived');
    } finally { await s.cleanup(); }
  }
});

test('Cerrar after Archivar (another tab) leaves it archived', async () => {
  const s = await setup3();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the answer');
    const archiving = s.mgr.archive(id);
    const closing = s.mgr.close(id);
    await Promise.all([archiving, closing]);
    assert.equal(s.mgr.view(id)!.summary.status, 'archived');
  } finally { await s.cleanup(); }
});

test('a worktree rule that hangs is waited for a limited time: the close ends and a message then resumes it', async () => {
  const s = await setup3({ onClosed: () => new Promise<void>(() => {}), closeRuleMs: 50 });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the answer');
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };
    try { await s.mgr.close(id); } finally { console.error = log; }
    assert.match(String(errors[0]), /took over 50 ms/);
    await s.mgr.send(id, 'sigue', 'now');
    await until(() => answered(s, id, 'sigue'), 'the answer after resuming');
  } finally { await s.cleanup(); }
});

test('Deshacer of Archivar during the archive waits for it, then unarchives', async () => {
  const s = await setupClosing();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the first answer');
    s.slowClose(s.engine.sessions[0]!);
    const archiving = s.mgr.archive(id);
    await settle(2);
    const undoing = s.mgr.unarchive(id);
    await Promise.all([archiving, undoing]);
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
  } finally { await s.cleanup(); }
});

test('another model of the same provider chosen while the process starts reaches that process', async () => {
  const engine = new FakeEngine();
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const launch = engine.launch.bind(engine);
  engine.launch = async (o, cb) => { await gate; return launch(o, cb); };
  const s = await setup3({ engine });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/opus', text: 'hola' });
    await settle(5);
    await s.mgr.setModel(id, 'claude/haiku');
    open();
    await until(() => answered(s, id, 'hola'), 'the answer');
    const f = engine.sessions[0]!;
    assert.equal(f.opts.model, 'opus', 'it had started on the model before');
    assert.ok(f.calls.includes('model:haiku'), f.calls.join(' '));
  } finally { await s.cleanup(); }
});

test('a launch that fails runs the worktree rule in order: a message right after waits for it', async () => {
  const s = await setupClosing();
  try {
    s.engine.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(5);
    assert.equal(s.mgr.view(id)!.summary.status, 'closed');
    s.engine.launchFails = false;
    await s.mgr.send(id, 'otra vez', 'now');
    await until(() => answered(s, id, 'otra vez'), 'the answer');
    // The rule of the failed launch ends before the message resumes it and takes the worktree out.
    assert.deepEqual(s.log.slice(s.log.indexOf('mark…'), s.log.indexOf('mark…') + 3), ['mark…', 'mark', 'unmark'], s.log.join(' '));
  } finally { await s.cleanup(); }
});

test('back to the running process’s provider before its task ends: nothing waits any longer, the model changes in it', async () => {
  const engine = new FakeEngine({ turns: { 'vigila la CI': [{ event: { type: 'task', phase: 'started', taskId: 'bg1', description: 'Watch CI' } }, { text: 'La vigilo.' }] } });
  const s = await setup3({ engine, providerEnv });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', model: 'claude/opus', text: 'vigila la CI' });
    await until(() => s.mgr.view(id)!.summary.state === 'idle' && s.mgr.view(id)!.summary.tasks.length === 1, 'the task');
    const f = engine.sessions[0]!;
    await s.mgr.setModel(id, 'ollama-cloud/glm-5.3');
    assert.equal(s.mgr.view(id)!.summary.switchFrom, 'claude');
    await s.mgr.setModel(id, 'claude/haiku');
    assert.equal(s.mgr.view(id)!.summary.switchFrom, null, 'the notice goes');
    assert.ok(f.calls.includes('model:haiku'));
    f.emit({ type: 'task', phase: 'done', taskId: 'bg1', description: 'Watch CI' } as never);
    await settle(20);
    assert.equal(f.handle.alive, true, 'not relaunched for nothing');
    await s.mgr.send(id, 'sigue', 'now');
    await until(() => answered(s, id, 'sigue'), 'the answer');
    assert.equal(engine.sessions.length, 1);
  } finally { await s.cleanup(); }
});

test('a worktree rule that ends after its time limit, once the session came back, has its late mark undone', async () => {
  const log: string[] = [];
  const s = await setup3({
    closeRuleMs: 30,
    onClosed: async () => { await new Promise((r) => setTimeout(r, 120)); log.push('mark'); },
    onStart: async () => { log.push('unmark'); },
  });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => answered(s, id, 'hola'), 'the answer');
    log.length = 0;
    const errors = console.error;
    console.error = () => {};
    try { await s.mgr.close(id); } finally { console.error = errors; }
    await s.mgr.send(id, 'sigue', 'now');
    await until(() => answered(s, id, 'sigue'), 'the answer after resuming');
    await until(() => log.includes('mark') && log.at(-1) === 'unmark', 'the late mark undone');
    assert.equal(log.at(-1), 'unmark', log.join(' '));
  } finally { await s.cleanup(); }
});
