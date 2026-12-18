import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, symlink } from 'node:fs/promises';
import { SessionManager } from '../src/core/sessions.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { FakeEngine, type FakeStep } from '../src/engine/fake.ts';
import type { EngineTraits } from '../src/engine/engine.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A session asks for no permission when the tool is Battuta's own and only reads or tries without
 * effects, and, in a session opened for a flow, when the call only reads or writes that flow's draft
 * (`.battuta-project/flujos/`). Everything else keeps asking: a command, a write outside the draft,
 * a tool that proposes.
 */

async function manager(dir: string, engine: FakeEngine, options: { engines?: Partial<Record<'opencode', FakeEngine>> } = {}) {
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  const m = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'), assistantOn: () => true,
    assistantLaunch: async () => ({ env: {} }), ...(options.engines ? { engines: options.engines } : {}),
  });
  await m.load();
  return m;
}

const OPENCODE_TRAITS: EngineTraits = { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: 'battuta_', modelRefs: true, projectSettings: false, providerEnv: false };
const opencodeEngineWith = (turns: Record<string, FakeStep[]>) => Object.assign(new FakeEngine({ turns }), { traits: OPENCODE_TRAITS });

test('Battuta\'s tools that only read or try ask for no permission, with each assistant\'s own name', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine({
    turns: {
      claude: [
        { permission: { toolName: 'mcp__battuta__flow_guide', input: {} } },
        { permission: { toolName: 'mcp__battuta__try_flow', input: { flow: 'facturas' } } },
        { permission: { toolName: 'mcp__battuta__find_model', input: {} } },
        { permission: { toolName: 'mcp__battuta__read_skill', input: { name: 'resumen' } } },
        { permission: { toolName: 'mcp__battuta__read_document', input: { path: 'a.docx' } } },
        { permission: { toolName: 'mcp__battuta__list_tasks', input: {} } },
        { permission: { toolName: 'mcp__battuta__get_task', input: { taskId: 't1' } } },
        { permission: { toolName: 'mcp__battuta__ping', input: {} } },
      ],
    },
  });
  const opencodeEngine = opencodeEngineWith({
    opencode: [
      { permission: { toolName: 'battuta_flow_guide', input: {} } },
      { permission: { toolName: 'battuta_try_flow', input: { flow: 'facturas' } } },
      { permission: { toolName: 'battuta_find_tools', input: {} } },
      { permission: { toolName: 'battuta_get_task', input: { taskId: 't1' } } },
      { permission: { toolName: 'battuta_ping', input: {} } },
    ],
  });
  const m = await manager(dir, engine, { engines: { opencode: opencodeEngine } });
  try {
    const claude = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Claude' });
    await m.send(claude, 'claude', 'now');
    await until(() => engine.sessions.find((s) => s.opts.sessionId === claude)?.answers.length === 8, 'every Claude call answered');
    assert.deepEqual(m.view(claude)!.summary.asks, [], 'no card for what only reads or tries');
    assert.ok(engine.sessions.find((s) => s.opts.sessionId === claude)!.answers.every((a) => (a as { behavior?: string }).behavior === 'allow'));

    const opencode = await m.createWaiting({ cwd: dir, permissionMode: 'default', assistant: 'opencode', name: 'OpenCode' });
    await m.send(opencode, 'opencode', 'now');
    await until(() => opencodeEngine.sessions.find((s) => s.opts.sessionId === opencode)?.answers.length === 5, 'every OpenCode call answered');
    assert.deepEqual(m.view(opencode)!.summary.asks, [], 'the same with OpenCode\'s names');
    assert.ok(opencodeEngine.sessions.find((s) => s.opts.sessionId === opencode)!.answers.every((a) => (a as { behavior?: string }).behavior === 'allow'));
  } finally {
    await m.shutdown(0);
    await cleanup();
  }
});

test('a session opened for a flow reads and writes its draft without a card; a command, a place outside it and a proposal still ask', async () => {
  const { dir, cleanup } = await tempDir();
  const draft = join(dir, '.battuta-project', 'flujos', 'facturas');
  await mkdir(draft, { recursive: true });
  const engine = new FakeEngine({
    turns: {
      flujo: [
        { permission: { toolName: 'Write', input: { file_path: join(draft, 'flujo.json'), content: '{}' } } },
        { permission: { toolName: 'Read', input: { file_path: join(draft, 'flujo.json') } } },
        { permission: { toolName: 'Write', input: { file_path: join(dir, 'README.md'), content: 'fuera' } } },
        { permission: { toolName: 'mcp__battuta__propose_routine', input: {} } },
        { permission: { toolName: 'Bash', input: { command: 'ls' } } },
      ],
      normal: [
        { permission: { toolName: 'Write', input: { file_path: join(draft, 'flujo.json'), content: '{}' } } },
      ],
    },
  });
  const m = await manager(dir, engine);
  try {
    const flow = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Nuevo flujo', flowDraft: { name: 'facturas' } });
    await m.send(flow, 'flujo', 'now');
    await until(() => (m.view(flow)?.summary.asks.length ?? 0) > 0, 'the write outside the draft asks');
    const first = m.view(flow)!.summary.asks[0]!;
    assert.equal(first.toolName, 'Write');
    assert.deepEqual(first.toolCall?.locations, [{ path: join(dir, 'README.md') }], 'inside the draft passed; outside asks');
    await m.answer(flow, first.id, { kind: 'permission', decision: 'deny' });
    await until(() => (m.view(flow)?.summary.asks.length ?? 0) === 1, 'the proposal asks next');
    const second = m.view(flow)!.summary.asks[0]!;
    assert.equal(second.toolName, 'mcp__battuta__propose_routine', 'a tool that proposes keeps asking');
    await m.answer(flow, second.id, { kind: 'permission', decision: 'deny' });
    await until(() => (m.view(flow)?.summary.asks.length ?? 0) === 1, 'the command asks too');
    assert.equal(m.view(flow)!.summary.asks[0]!.toolName, 'Bash', 'a command keeps asking');

    const normal = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Normal' });
    await m.send(normal, 'normal', 'now');
    await until(() => (m.view(normal)?.summary.asks.length ?? 0) > 0, 'a session not opened for a flow asks');
    assert.equal(m.view(normal)!.summary.asks[0]!.toolName, 'Write', 'the same draft is not free outside a flow session');
  } finally {
    await m.shutdown(0);
    await cleanup();
  }
});

test('OpenCode: its write, edit and read inside the flow draft pass without a card; its shell still asks', async () => {
  const { dir, cleanup } = await tempDir();
  const draft = join(dir, '.battuta-project', 'flujos', 'facturas');
  await mkdir(draft, { recursive: true });
  const file = join(draft, 'flujo.json');
  const edit = { kind: 'edit' as const, title: 'write', locations: [{ path: file }], content: [{ type: 'diff' as const, path: file, oldText: null, newText: '{}' }] };
  const oc = opencodeEngineWith({
    'opencode-flujo': [
      { permission: { toolName: 'write', input: { filePath: file, content: '{}' }, toolCall: edit } },
      { permission: { toolName: 'edit', input: { filePath: file, oldString: '', newString: '{}' }, toolCall: edit } },
      { permission: { toolName: 'read', input: { filePath: file }, toolCall: { kind: 'read', title: 'read', locations: [{ path: file }] } } },
      { permission: { toolName: 'bash', input: { command: 'cat > .battuta-project/flujos/facturas/flujo.json' }, toolCall: { kind: 'execute', title: 'bash', detail: { command: 'cat > .battuta-project/flujos/facturas/flujo.json' } } } },
    ],
  });
  const m = await manager(dir, new FakeEngine(), { engines: { opencode: oc } });
  try {
    const id = await m.createWaiting({ cwd: dir, permissionMode: 'default', assistant: 'opencode', name: 'Flujo', flowDraft: { name: 'facturas' } });
    await m.send(id, 'opencode-flujo', 'now');
    await until(() => (m.view(id)?.summary.asks.length ?? 0) > 0, 'the shell asks');
    assert.deepEqual(m.view(id)!.summary.asks.map((a) => a.toolCall?.kind), ['execute'], 'write, edit and read passed; the shell asks');
    assert.equal(oc.sessions.find((s) => s.opts.sessionId === id)!.answers.length, 3, 'the three file tools were answered with no card');
  } finally {
    await m.shutdown(0);
    await cleanup();
  }
});

test('a link inside the draft that leads nowhere asks: writing through it would create the file outside', async () => {
  const { dir, cleanup } = await tempDir();
  const draft = join(dir, '.battuta-project', 'flujos', 'facturas');
  await mkdir(draft, { recursive: true });
  const outside = join(dir, 'fuera');
  await mkdir(outside, { recursive: true });
  const leaf = join(draft, 'a');
  const folder = join(draft, 'sub');
  await symlink(join(outside, 'nuevo.plist'), leaf);
  await symlink(outside, folder);
  const engine = new FakeEngine({
    turns: {
      flujo: [
        { permission: { toolName: 'Write', input: { file_path: leaf, content: 'x' } } },
        { permission: { toolName: 'Write', input: { file_path: join(folder, 'otro.plist'), content: 'x' } } },
      ],
    },
  });
  const m = await manager(dir, engine);
  try {
    const id = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Nuevo flujo', flowDraft: { name: 'facturas' } });
    await m.send(id, 'flujo', 'now');
    await until(() => (m.view(id)?.summary.asks.length ?? 0) > 0, 'the dangling link asks');
    const first = m.view(id)!.summary.asks[0]!;
    assert.equal(first.toolName, 'Write');
    assert.deepEqual(first.toolCall?.locations, [{ path: leaf }], 'a link that leads nowhere is not inside the draft');
    await m.answer(id, first.id, { kind: 'permission', decision: 'deny' });
    await until(() => (m.view(id)?.summary.asks.length ?? 0) === 1, 'a link that leads nowhere on the way asks too');
    assert.deepEqual(m.view(id)!.summary.asks[0]!.toolCall?.locations, [{ path: join(folder, 'otro.plist') }]);
  } finally {
    await m.shutdown(0);
    await cleanup();
  }
});
