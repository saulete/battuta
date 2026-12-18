import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager, SessionError } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { Engine, LaunchOptions } from '../src/engine/engine.ts';
import { tempDir } from './helpers.ts';

/**
 * An OpenCode session in the session manager: only where OpenCode's engine is on; started with
 * its own variables, the person it runs for and OpenCode's name for the model; never with what only
 * Claude Code does; and never started as Claude Code's when OpenCode is no longer on.
 */
const gitInit = (dir: string) => execFileSync('git', ['init', '-q', dir], { stdio: 'pipe' });
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function acpLike() {
  const inner = new FakeEngine();
  const launched: LaunchOptions[] = [];
  const engine: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: (opts, cb) => { launched.push(opts); return inner.launch(opts, { ...cb, onEvent: (e) => cb.onEvent(e.type === 'init' ? { ...e, sessionId: 'oc-1' } : e) }); },
    rename: async () => {},
  };
  return { engine, launched, inner };
}

async function setup(withOpencode: boolean, launchFails?: string) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const oc = acpLike();
  let n = 0;
  const asked: { assistant: string; session: { id: string; cwd: string; model?: string | undefined } }[] = [];
  const make = (on: boolean) => new SessionManager({
    engine: claude, engines: { 'claude-code': claude, ...(on ? { opencode: oc.engine } : {}) }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'),
    assistantServes: (assistant, provider) => assistant === 'opencode' && provider === 'openai',
    assistantLaunch: async (assistant, session) => {
      asked.push({ assistant, session });
      if (launchFails) throw Object.assign(new Error(launchFails), { localized: true });
      return { env: { XDG_CONFIG_HOME: '/oc/config', OPENCODE_CONFIG_CONTENT: '{}' }, model: 'openai/gpt-6' };
    },
  });
  const mgr = make(withOpencode);
  await mgr.load();
  return { dir, claude, oc, mgr, make, asked, rules, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('without OpenCode on, an OpenCode session is refused; Claude Code\'s as always', async () => {
  const s = await setup(false);
  try {
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' }), /assistant-unavailable/);
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    assert.equal(s.claude.sessions.length, 1);
  } finally { await s.cleanup(); }
});

test('with it: OpenCode\'s engine, its own variables, the person it runs for, OpenCode\'s name for the model', async () => {
  const s = await setup(true);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'openai/gpt-6' });
    await settle();
    assert.equal(s.claude.sessions.length, 0, 'never Claude Code\'s engine');
    assert.equal(s.oc.launched.length, 1);
    const o = s.oc.launched[0]!;
    assert.deepEqual(o.agentEnv, { XDG_CONFIG_HOME: '/oc/config', OPENCODE_CONFIG_CONTENT: '{}' });
    assert.equal(o.owner, s.dir, 'the person\'s data folder');
    assert.equal(o.model, 'openai/gpt-6');
    assert.equal(typeof o.notice, 'function');
    assert.deepEqual(s.asked, [{ assistant: 'opencode', session: { id, cwd: s.dir, model: 'openai/gpt-6' } }]);
    assert.equal(s.mgr.view(id)!.summary.assistant, 'opencode');
    // A notice it gives before starting goes to the chat.
    o.notice!('Esperando hueco');
    assert.ok(s.mgr.view(id)!.items.some((i) => i.kind === 'notice' && (i as { text: string }).text === 'Esperando hueco'));
  } finally { await s.cleanup(); }
});

test('never with what only Claude Code does: ultracode; a new worktree only where Battuta can make it', async () => {
  const s = await setup(true);
  try {
    gitInit(s.dir);
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', ultracode: true }), /not-for-assistant/);
    // No way to make one here: refused, never started in the project's folder instead.
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', worktree: 'x' }), /not-for-assistant/);
  } finally { await s.cleanup(); }
});

/** A manager whose new worktrees are made in `<dir>/wt-<name>` and undone by hand, recorded. */
async function withWorktrees(o: { fails?: string; closeAfterMaking?: boolean } = {}) {
  const s = await setup(true);
  gitInit(s.dir);
  const made: { cwd: string; name: string }[] = [];
  const undone: string[] = [];
  let closed = false;
  let n = 100;
  const mgr = new SessionManager({
    engine: s.claude, engines: { 'claude-code': s.claude, opencode: s.oc.engine }, home: s.dir, rules: s.rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es'),
    closedToNew: () => closed,
    assistantLaunch: async () => ({ env: {}, model: 'openai/gpt-6' }),
    newWorktree: async (cwd, name) => {
      made.push({ cwd, name });
      if (o.fails) throw new SessionError(o.fails);
      const path = join(s.dir, `wt-${name}`);
      await mkdir(path);
      if (o.closeAfterMaking) closed = true;
      return { cwd: path, undo: async () => { undone.push(path); } };
    },
  });
  await mgr.load();
  return { ...s, mgr, made, undone, cleanup: async () => { await mgr.flush(); await s.cleanup(); } };
}

test('a new worktree for OpenCode: Battuta makes it first and the session starts already inside, from its first launch', async () => {
  const s = await withWorktrees();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', worktree: 'tarea-ab12' });
    await settle();
    assert.deepEqual(s.made, [{ cwd: s.dir, name: 'tarea-ab12' }]);
    const summary = s.mgr.view(id)!.summary;
    assert.equal(summary.cwd, join(s.dir, 'wt-tarea-ab12'));
    assert.equal(summary.projectPath, s.dir, 'still its project\'s');
    assert.equal(summary.worktree, 'tarea-ab12');
    assert.equal(s.oc.launched.length, 1);
    assert.equal(s.oc.launched[0]!.cwd, join(s.dir, 'wt-tarea-ab12'));
    assert.equal(s.oc.launched[0]!.worktree, undefined, 'never asked to make one itself');
    assert.deepEqual(s.undone, []);
  } finally { await s.cleanup(); }
});

test('Claude Code too: Battuta makes it, and Claude Code starts inside, never with its own --worktree', async () => {
  const s = await withWorktrees();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', worktree: 'suya' });
    await settle();
    assert.deepEqual(s.made, [{ cwd: s.dir, name: 'suya' }]);
    const summary = s.mgr.view(id)!.summary;
    assert.equal(summary.cwd, join(s.dir, 'wt-suya'));
    assert.equal(summary.worktree, 'suya');
    assert.equal(s.claude.sessions[0]!.opts.cwd, join(s.dir, 'wt-suya'));
    assert.equal(s.claude.sessions[0]!.opts.worktree, undefined);
  } finally { await s.cleanup(); }
});

// Before, Claude Code made its own worktree at start (`--worktree`) when the manager had no way to
// make one; Battuta's own way is always there in the app (no real path reached that), so every
// assistant is refused alike now, never started in the project's folder instead.
test('without a way to make one here: every assistant is refused, Claude Code too, and nothing starts', async () => {
  const s = await setup(true);
  try {
    gitInit(s.dir);
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', worktree: 'antigua' }), /not-for-assistant/);
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', worktree: 'antigua' }), /not-for-assistant/);
    assert.equal(s.mgr.list().length, 0);
    assert.equal(s.claude.sessions.length, 0);
  } finally { await s.cleanup(); }
});

test('a worktree that cannot be made: its reason, and no session', async () => {
  const s = await withWorktrees({ fails: 'repo-untrusted' });
  try {
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', worktree: 'x' }), /repo-untrusted/);
    assert.equal(s.mgr.list().length, 0);
    assert.equal(s.oc.launched.length, 0);
  } finally { await s.cleanup(); }
});

test('a session refused after its worktree was made (Battuta closing meanwhile): the worktree is undone', async () => {
  const s = await withWorktrees({ closeAfterMaking: true });
  try {
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', worktree: 'tarde' }), /stopping/);
    assert.deepEqual(s.undone, [join(s.dir, 'wt-tarde')]);
    assert.equal(s.mgr.list().length, 0);
  } finally { await s.cleanup(); }
});

test('no worktree outside of a repository, before anything is made', async () => {
  const s = await withWorktrees();
  try {
    const plain = await tempDir();
    try {
      await assert.rejects(s.mgr.create({ cwd: plain.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', worktree: 'x' }), /not-a-repo/);
      assert.deepEqual(s.made, []);
    } finally { await plain.cleanup(); }
  } finally { await s.cleanup(); }
});

test('what keeps it from starting is said in the chat, and it does not start as Claude Code', async () => {
  const s = await setup(true, 'Elige un modelo de un proveedor con clave para OpenCode');
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await settle();
    assert.equal(s.oc.launched.length, 0);
    assert.equal(s.claude.sessions.length, 0);
    assert.ok(JSON.stringify(s.mgr.view(id)!.items).includes('Elige un modelo'), 'the reason, in the chat');
  } finally { await s.cleanup(); }
});

test('OpenCode turned off since: its session does not start, and never as Claude Code\'s', async () => {
  const s = await setup(true);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'openai/gpt-6' });
    await settle();
    await s.mgr.close(id);
    await s.mgr.flush();
    const off = s.make(false);
    await off.load();
    await off.send(id, 'sigue', 'now').catch(() => {});
    await settle();
    assert.equal(s.claude.sessions.length, 0, 'Claude Code never takes it');
    assert.ok(JSON.stringify(off.view(id)!.items).includes('está apagado'), 'and it says why');
    await off.flush();
  } finally { await s.cleanup(); }
});

test('a start still waiting (for a place, for the download) is given up when the session closes; nothing hangs', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  let waited: AbortSignal | undefined;
  const waiting: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    // As OpenCode's connect does: it waits until there is a place, or until the start is given up.
    launch: (opts) => new Promise((_, reject) => { waited = opts.signal; opts.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }); }),
    rename: async () => {},
  };
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { 'claude-code': new FakeEngine(), opencode: waiting }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000009', t: makeT('es'),
    assistantLaunch: async () => ({ env: {}, model: 'openai/gpt-6' }),
  });
  try {
    await mgr.load();
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'openai/gpt-6' });
    await settle();
    assert.ok(waited && !waited.aborted, 'it is waiting');
    const t0 = Date.now();
    await mgr.close(id);
    assert.ok(waited!.aborted, 'the wait was given up');
    assert.ok(Date.now() - t0 < 2000, 'closing did not wait for a place');
    assert.equal(mgr.view(id)!.summary.status, 'closed');
    assert.ok(!JSON.stringify(mgr.view(id)!.items).includes('cancelled'), 'no error in the chat: it was closed, it did not fail');
    // Battuta stopping while another waits: it stays open, to start again after the restart.
    await mgr.reopen(id);
    void mgr.send(id, 'otra vez', 'now').catch(() => {});
    await settle();
    await mgr.shutdown(100);
    assert.equal(mgr.view(id)!.summary.status, 'open', 'still open for the next start');
    assert.ok(!JSON.stringify(mgr.view(id)!.items).includes('cancelled'));
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});

test('an OpenCode session takes only models of providers that serve OpenCode', async () => {
  const s = await setup(true);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'openai/gpt-6' });
    await settle();
    await assert.rejects(s.mgr.setModel(id, 'claude/sonnet'), /not-for-assistant/);
    await assert.rejects(s.mgr.setModel(id, 'ollama/llama3'), /not-for-assistant/);
  } finally { await s.cleanup(); }
});

test('an OpenCode session on its free models: its turns are OpenCode\'s in Uso, never Claude\'s', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const turns: { provider: string }[] = [];
  const oc = acpLike();
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { 'claude-code': new FakeEngine(), opencode: oc.engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-00000000000a', t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }),
    onTurn: (t) => turns.push({ provider: t.provider }),
  });
  try {
    await mgr.load();
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await settle(80);
    assert.equal(mgr.view(id)!.summary.provider, 'opencode');
    assert.deepEqual(turns.map((t) => t.provider), ['opencode']);
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});

/**
 * A scripted ACP-like engine: each message plays the next turn, on the model it names, with the
 * cost, tokens and running total given; it remembers what each launch was given.
 */
type Played = { model?: string; during?: string; ok?: boolean; cost: number | null; usage: import('../src/shared/events.ts').TurnUsage | null; total?: number; source?: 'provider' | 'none' };
function scripted(turns: Played[], first = 'opencode/big-pickle') {
  const launched: LaunchOptions[] = [];
  let i = 0;
  const engine: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: async (opts, cb) => {
      launched.push(opts);
      let alive = true;
      queueMicrotask(() => { cb.onEvent({ type: 'init', sessionId: 'oc-1', model: turns[i]?.model ?? first, cwd: opts.cwd, permissionMode: opts.permissionMode }); cb.onEvent({ type: 'state', state: 'idle' }); });
      return {
        send: (text) => {
          const p = turns[i++]!;
          const next = turns[i];
          queueMicrotask(() => {
            cb.onEvent({ type: 'user', messageId: null, text, origin: 'human', replay: false });
            cb.onEvent({ type: 'state', state: 'running' });
            // A model chosen while this turn runs: it is the next turn's.
            if (p.during) cb.onEvent({ type: 'model', model: p.during });
            cb.onEvent({ type: 'result', ok: p.ok ?? true, subtype: 'end_turn', text: 'ok', durationMs: 1, turnCostUsd: p.cost, usage: p.usage, costSource: p.source ?? (p.cost === null ? 'none' : 'provider'), ...(p.total !== undefined ? { sessionCostUsd: p.total } : {}) });
            // The next turn's model, chosen between turns.
            if (next?.model) cb.onEvent({ type: 'model', model: next.model });
            cb.onEvent({ type: 'state', state: 'idle' });
          });
        },
        interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, stopTask: async () => {},
        close: async () => { alive = false; cb.onEvent({ type: 'closed', code: 0 } as never); },
        get alive() { return alive; },
      };
    },
    rename: async () => {},
  };
  return { engine, launched };
}

const used = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 };
type Deps = ConstructorParameters<typeof SessionManager>[0];

async function scriptedSetup(turns: Played[], more: Partial<Deps> = {}) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const oc = scripted(turns);
  const seen: Parameters<NonNullable<Deps['onTurn']>>[0][] = [];
  const make = () => new SessionManager({
    engine: new FakeEngine(), engines: { 'claude-code': new FakeEngine(), opencode: oc.engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-00000000000b', t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }),
    assistantServes: () => true,
    onTurn: (t) => seen.push(t),
    ...more,
  });
  const mgr = make();
  await mgr.load();
  return { dir, mgr, make, oc, seen, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('a 0 is a price only on the turn\'s model of the assistant\'s own provider; elsewhere it is «no price known»', async () => {
  const s = await scriptedSetup([
    { cost: 0, usage: used },
    { model: 'openrouter/qwen/qwen3', cost: 0, usage: used },
    { cost: 0.02, usage: used },
    { cost: 0, usage: null },
    { cost: 0, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } },
  ]);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await settle();
    for (const text of ['dos', 'tres', 'cuatro', 'cinco']) { await s.mgr.send(id, text, 'now'); await settle(); }
    assert.deepEqual(s.seen.map((t) => [t.assistant, t.provider, t.model, t.costUsd, t.costSource]), [
      ['opencode', 'opencode', 'opencode/big-pickle', 0, 'provider'],
      ['opencode', 'openrouter', 'openrouter/qwen/qwen3', null, 'none'],
      ['opencode', 'openrouter', 'openrouter/qwen/qwen3', 0.02, 'provider'],
      ['opencode', 'openrouter', 'openrouter/qwen/qwen3', null, 'none'],
      ['opencode', 'openrouter', 'openrouter/qwen/qwen3', 0, 'provider'],
    ], 'free model: 0 $; another provider\'s 0 with tokens, or with tokens unknown: no price; nothing used: 0');
  } finally { await s.cleanup(); }
});

test('a model chosen during a turn is the next turn\'s: the running one keeps the model it started on', async () => {
  const s = await scriptedSetup([{ cost: 0, usage: used, during: 'openrouter/qwen/qwen3' }, { cost: 0, usage: used }]);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await settle();
    await s.mgr.send(id, 'dos', 'now');
    await settle();
    assert.deepEqual(s.seen.map((t) => [t.provider, t.model, t.costSource]), [['opencode', 'opencode/big-pickle', 'provider'], ['openrouter', 'openrouter/qwen/qwen3', 'none']]);
  } finally { await s.cleanup(); }
});

test('a conversation the assistant could not resume starts a new total: the old one is not its base', async () => {
  const s = await scriptedSetup([{ cost: 0.1, usage: used, total: 0.1 }, { cost: null, usage: used }, { cost: null, usage: used }]);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await settle();
    await s.mgr.close(id);
    await s.mgr.flush();
    // The next process gives another id of its own: a new conversation.
    let other = true;
    const engine = s.oc.engine;
    const launch = engine.launch.bind(engine);
    engine.launch = (opts, cb) => launch(opts, { ...cb, onEvent: (e) => cb.onEvent(other && e.type === 'init' ? { ...e, sessionId: 'oc-2' } : e) });
    await s.mgr.send(id, 'dos', 'now');
    await settle();
    other = false;
    await s.mgr.close(id);
    await s.mgr.send(id, 'tres', 'now');
    await settle();
    assert.equal(s.oc.launched[1]!.costSoFar, 0.1, 'the first resume, with the total it had');
    assert.equal(s.oc.launched[2]!.costSoFar, undefined, 'after a new conversation: no base, not the old one');
  } finally { await s.cleanup(); }
});

test('a local provider\'s 0 is a price', async () => {
  const s = await scriptedSetup([{ model: 'lmstudio/llama', cost: 0, usage: used }], { localProvider: (p) => p === 'lmstudio' });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await settle();
    assert.deepEqual(s.seen.map((t) => [t.provider, t.costUsd, t.costSource]), [['lmstudio', 0, 'provider']]);
  } finally { await s.cleanup(); }
});

test('the assistant\'s name for a provider is told in Battuta\'s', async () => {
  const s = await scriptedSetup([{ model: 'moonshotai/kimi-k3', cost: 0.01, usage: used }], { providerId: (assistant, name) => (assistant === 'opencode' && name === 'moonshotai' ? 'kimi' : name) });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await settle();
    assert.deepEqual(s.seen.map((t) => t.provider), ['kimi']);
  } finally { await s.cleanup(); }
});

test('the running total is kept and given back on the next resume, across a restart', async () => {
  const s = await scriptedSetup([{ cost: 0.1, usage: used, total: 0.1 }, { cost: 0.05, usage: used, total: 0.15 }]);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await settle();
    assert.equal(s.oc.launched[0]!.costSoFar, undefined, 'a new conversation starts from nothing');
    await s.mgr.close(id);
    await s.mgr.flush();
    const again = s.make();
    await again.load();
    await again.send(id, 'dos', 'now');
    await settle();
    assert.equal(s.oc.launched[1]!.resume, true);
    assert.equal(s.oc.launched[1]!.costSoFar, 0.1);
    await again.flush();
  } finally { await s.cleanup(); }
});

test('the register says whose a session is, archived too, and nothing of one it no longer has', async () => {
  const s = await scriptedSetup([{ cost: 0, usage: used }]);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', assistant: 'opencode' });
    await settle();
    await s.mgr.archive(id);
    assert.equal(s.mgr.assistantOf(id), 'opencode');
    assert.equal(s.mgr.assistantOf('00000000-0000-4000-8000-0000000000ff'), undefined);
  } finally { await s.cleanup(); }
});

test('writing with a question of an ACP assistant open closes the card and the message reaches the agent as any other', async () => {
  const s = await setup(true);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'quiz', assistant: 'opencode', model: 'openai/gpt-6' });
    await settle(60);
    assert.ok(s.mgr.view(id)!.items.some((i) => i.kind === 'ask'), 'the card');
    await s.mgr.send(id, 'mejor la pera', 'now');
    await settle(80);
    const inner = s.oc.inner.sessions[0]!;
    assert.ok(inner.received.includes('mejor la pera'), JSON.stringify(inner.received));
    assert.deepEqual(s.mgr.view(id)!.items.filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text), ['quiz', 'mejor la pera']);
  } finally { await s.cleanup(); }
});
