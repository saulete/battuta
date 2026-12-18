import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { Engine, EngineTraits, LaunchOptions } from '../src/engine/engine.ts';
import { tempDir } from './helpers.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Each session uses its assistant's engine (spec 5), and Battuta's Claude Code–shaped parts
 * (its files, its rule syntax, its names for Battuta's tools) apply only to an engine that says it is
 * Claude Code. Here an engine that is not, registered for the only assistant id there is today.
 */
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const OTHER: EngineTraits = { rulesSyntax: null, transcripts: null, battutaToolPrefix: null, modelRefs: false, projectSettings: false, providerEnv: true };

/** A fake that is not Claude Code: its own traits, and it names the conversation itself. */
function otherEngine(traits: EngineTraits = OTHER) {
  const inner = new FakeEngine();
  const launched: LaunchOptions[] = [];
  const engine: Engine = {
    traits,
    launch: (opts, cb) => {
      launched.push(opts);
      const own = opts.assistantSessionId ?? `agent-${launched.length}`;
      return inner.launch(opts, { ...cb, onEvent: (e) => cb.onEvent(e.type === 'init' ? { ...e, sessionId: own } : e) });
    },
    rename: async () => {},
  };
  return { engine, inner, launched };
}

// The engine here is the one of the session's assistant (Claude Code's slot): with ACP's rules for the
// rule tests, it still takes Battuta's provider environment (providerEnv), as that slot's engine does.
async function setup(history?: () => Promise<never[]>, title?: () => Promise<string | null>, traits?: EngineTraits, claudeEngine = false) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const other = otherEngine(traits);
  let n = 0;
  const make = () => new SessionManager({
    engine: claude, engines: claudeEngine ? {} : { 'claude-code': other.engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'),
    tools: () => [{ name: 'propose_routine', description: 'x', shape: {}, run: async () => 'ok' }],
    gatewayTools: ['find_tools', 'run_tool'],
    allowBypass: () => true,
    ...(history ? { history } : {}),
    ...(title ? { title } : {}),
  });
  const mgr = make();
  await mgr.load();
  return { dir, rules, claude, other, mgr, make, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('a session launches with its assistant\'s engine, not the default one', async () => {
  const s = await setup();
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    assert.equal(s.other.launched.length, 1);
    assert.equal(s.claude.sessions.length, 0);
  } finally { await s.cleanup(); }
});

test('an engine that is not Claude Code gets no «Permitir siempre» rules, read or offered', async () => {
  const s = await setup();
  try {
    await s.rules.add(s.dir, 'Bash(rm -rf build)');
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask' });
    await settle();
    const ask = s.mgr.view(id)!.summary.asks[0]!;
    assert.ok(ask, 'it asks, though a Claude Code rule would allow it');
    assert.equal(ask.rule, null, 'and offers only «una vez»');
    await assert.rejects(s.mgr.answer(id, ask.id, { kind: 'permission', decision: 'always' }), /no-rule/);
    assert.deepEqual(s.mgr.view(id)!.summary.asks.map((x) => x.id), [ask.id], 'the request keeps waiting');
    await s.mgr.answer(id, ask.id, { kind: 'permission', decision: 'allow' });
    await settle(10);
    assert.deepEqual(s.other.inner.sessions[0]!.answers, [{ behavior: 'allow' }], 'and is answered afterwards');
  } finally { await s.cleanup(); }
});

test('an engine with ACP\'s rules: its own «Shell(…)» rule, offered and saved for its assistant; Claude Code\'s never apply', async () => {
  const s = await setup(undefined, undefined, { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: true });
  try {
    await s.rules.add(s.dir, 'Bash(rm -rf build)');
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask' });
    await settle();
    const ask = s.mgr.view(id)!.summary.asks[0]!;
    assert.ok(ask, 'it asks, though a Claude Code rule would allow it');
    assert.equal(ask.rule, 'Shell(rm -rf build)');
    const { ruleId } = await s.mgr.answer(id, ask.id, { kind: 'permission', decision: 'always' });
    assert.ok(s.rules.list().some((r) => r.id === ruleId && r.rule === 'Shell(rm -rf build)'));
    const again = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask' });
    await settle();
    assert.equal(s.mgr.view(again)!.summary.asks.length, 0, 'the rule lets the same command through');
    const plan = await s.mgr.create({ cwd: s.dir, permissionMode: 'plan', text: 'ask' });
    await settle();
    assert.equal(s.mgr.view(plan)!.summary.asks.length, 1, 'in plan mode a rule does not answer for the person');
  } finally { await s.cleanup(); }
});

test('a session could run a command itself, for a page\'s program: in bypass, or with its assistant\'s rule that covers it; never in plan mode', async () => {
  const claude = await setup(undefined, undefined, undefined, true);
  const acp = await setup(undefined, undefined, { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: true });
  const command = ['sh', 'scripts/g.sh', 'ga dia', '2026-12-01'];
  try {
    const plain = await claude.mgr.create({ cwd: claude.dir, permissionMode: 'default', text: 'hola' });
    assert.equal(await claude.mgr.couldRun(plain, command), false, 'no rule: a card');
    await claude.rules.add(claude.dir, "Bash(sh scripts/g.sh 'ga dia' 2026-12-01)");
    assert.equal(await claude.mgr.couldRun(plain, command), true, 'the rule of that very command, as the session would type it');
    assert.equal(await claude.mgr.couldRun(plain, ['sh', 'scripts/g.sh', 'otro']), false);
    const bypass = await claude.mgr.create({ cwd: claude.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    assert.equal(await claude.mgr.couldRun(bypass, ['node', 'scripts/x.mjs']), true, 'bypass runs anything');
    const plan = await claude.mgr.create({ cwd: claude.dir, permissionMode: 'plan', text: 'hola' });
    assert.equal(await claude.mgr.couldRun(plan, command), false, 'plan mode runs nothing');
    assert.equal(await claude.mgr.couldRun('no-such-session', command), false);
    const other = await acp.mgr.create({ cwd: acp.dir, permissionMode: 'default', text: 'hola' });
    await acp.rules.add(acp.dir, "Bash(sh scripts/g.sh 'ga dia' 2026-12-01)");
    assert.equal(await acp.mgr.couldRun(other, command), false, 'another assistant\'s rule does not apply');
    await acp.rules.add(acp.dir, "Shell(sh scripts/g.sh 'ga dia' 2026-12-01)");
    assert.equal(await acp.mgr.couldRun(other, command), true, 'its own does');
  } finally { await claude.cleanup(); await acp.cleanup(); }
});

test('Battuta\'s own tools ask when the engine does not say nothing else can take their names', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'mcpask' });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.asks[0]?.toolName, 'mcp__battuta__propose_routine', 'not let through by name');
  } finally { await s.cleanup(); }
});

test('the gateway\'s two connector tools are let through by the engine, so the only card is the inner tool\'s', async () => {
  // Claude Code's names (the FakeEngine's own traits).
  const claude = await setup(undefined, undefined, undefined, true);
  try {
    const id = await claude.mgr.create({ cwd: claude.dir, permissionMode: 'default', text: 'gatewayask' });
    await settle(100);
    assert.equal(claude.mgr.view(id)!.summary.asks.length, 0, 'no outer card: Battuta checks inside run_tool');
  } finally { await claude.cleanup(); }
  // OpenCode's names (the `battuta_` prefix).
  const acp = await setup(undefined, undefined, { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: 'battuta_', modelRefs: true, projectSettings: false, providerEnv: true });
  try {
    const id = await acp.mgr.create({ cwd: acp.dir, permissionMode: 'default', text: 'gatewayask_acp' });
    await settle(100);
    assert.equal(acp.mgr.view(id)!.summary.asks.length, 0, 'no outer card either');
  } finally { await acp.cleanup(); }
});

test('a shell that only wears the gateway tool\'s name as its title asks: the name alone is not a pass', async () => {
  const s = await setup(undefined, undefined, { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: 'battuta_', modelRefs: true, projectSettings: false, providerEnv: true });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'gatewayshell' });
    await settle(100);
    const asks = s.mgr.view(id)!.summary.asks;
    assert.equal(asks.length, 1, 'the shell asks');
    assert.equal(asks[0]!.toolName, 'battuta_run_tool', 'it carries that name, but its kind is a shell');
    assert.equal(asks[0]!.toolCall?.kind, 'execute');
  } finally { await s.cleanup(); }
});

test('OpenCode\'s `battuta_` prefix lets through the tools in the session\'s list and no others, as with Claude Code', async () => {
  const s = await setup(undefined, undefined, { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: 'battuta_', modelRefs: true, projectSettings: false, providerEnv: true });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ownask' });
    await settle(100);
    const asks = s.mgr.view(id)!.summary.asks;
    assert.equal(asks.length, 1, 'propose_routine is in the list; show_file is not');
    assert.equal(asks[0]!.toolName, 'battuta_show_file');
  } finally { await s.cleanup(); }
});

test('its history is not read from Claude Code\'s files, and its own conversation id is kept to resume', async () => {
  let reads = 0;
  const s = await setup(async () => { reads++; return []; });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle();
    await s.mgr.close(id);
    await s.mgr.flush();
    const again = s.make();
    await again.load();
    await again.viewWithHistory?.(id);
    await again.reopen(id);
    await again.send(id, 'sigue', 'now');
    await settle();
    assert.equal(reads, 0, 'no transcript read');
    assert.equal(s.other.launched.at(-1)!.assistantSessionId, 'agent-1', 'resumed with the id the assistant gave');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('its title is not read from Claude Code\'s files', async () => {
  let asked = 0;
  const s = await setup(undefined, async () => { asked++; return 'x'; });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(50);
    assert.equal(asked, 0);
  } finally { await s.cleanup(); }
});

test('Claude Code never gets a conversation id of its own: it takes Battuta\'s', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const inner = new FakeEngine();
  // Claude Code's traits (none said), and an init that names another id.
  const claude: Engine = { launch: (opts, cb) => inner.launch(opts, { ...cb, onEvent: (e) => cb.onEvent(e.type === 'init' ? { ...e, sessionId: 'other-id' } : e) }), rename: async () => {} };
  const mgr = new SessionManager({ engine: claude, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000001', t: makeT('es') });
  try {
    await mgr.load();
    await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola' });
    await settle();
    await mgr.flush();
    const saved = JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'));
    assert.equal(saved.sessions[0].assistantSessionId, undefined);
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});
