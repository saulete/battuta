import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Team } from '../src/core/team/index.ts';
import type { TeamLaunch } from '../src/core/team/index.ts';
import { createSessionTool } from '../src/core/team/tools.ts';
import { sendToSessionNote } from '../src/core/coordinator-tools.ts';
import { defaultSettings } from '../src/core/prefs.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';

const summary = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id, name: id, status: 'open', origin: 'battuta', state: 'idle', parentId: null, projectPath: '/work', createdAt: 100, permissionMode: 'default', assistant: 'claude-code', queue: [],
  ...extra,
}) as unknown as SessionSummary;

async function world() {
  const { dir, cleanup } = await tempDir();
  const settings = defaultSettings();
  const all = [summary('boss')];
  const launched: TeamLaunch[] = [];
  const team = new Team(join(dir, 'team.json'), {
    settings, save: async () => {}, sessions: () => all, session: (id) => all.find((x) => x.id === id) ?? null,
    launch: async (o) => { launched.push(o); return 'child-1'; }, note: () => {}, text: () => 'the worktree is gone', send: async () => {}, cap: { spend: () => true, refund: () => {} }, answer: async () => ({}), attributeRule: async () => {}, interrupt: async () => {}, close: async () => {}, archive: async () => {},
  });
  await team.load();
  const tool = createSessionTool({ team, sessionId: 'boss', me: () => all[0]!, serves: () => true });
  return { dir, settings, team, tool, launched, cleanup };
}

test('create_session names the settings section as the page does', async () => {
  const w = await world();
  try {
    assert.match(w.tool.description!, /Ajustes › Avanzado › Sesiones coordinadoras/);
    assert.doesNotMatch(w.tool.description!, /Ajustes › Coordinación/);
  } finally { await w.cleanup(); }
});

test('create_session is refused while the team is off', async () => {
  const w = await world();
  try {
    const r = await w.tool.run({ prompt: 'hazlo' }) as { text: string; isError?: boolean };
    assert.equal(r.isError, true);
    assert.match(r.text, /team is off/);
    assert.equal(w.launched.length, 0);
  } finally { await w.cleanup(); }
});

test('create_session makes the daughter with its level and the coordinator\'s assistant', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('boss', true);
    const r = await w.tool.run({ prompt: 'hazlo', name: 'Hija', level: 'advanced' });
    assert.match(typeof r === 'string' ? r : r.text, /child-1/);
    assert.equal(w.launched[0]!.level, 'advanced');
    assert.equal(w.launched[0]!.assistant, 'claude-code');
    assert.equal(w.launched[0]!.parentId, 'boss');
  } finally { await w.cleanup(); }
});

test('create_session says why a bypass or a site cannot be used', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('boss', true);
    const bypass = await w.tool.run({ prompt: 'x', permissionMode: 'bypassPermissions' }) as { text: string; isError?: boolean };
    assert.equal(bypass.isError, true);
    assert.match(bypass.text, /Saltarse los permisos/);
    w.settings.defaults.allowBypass = true;
    const limit = await w.tool.run({ prompt: 'x', permissionMode: 'bypassPermissions' }) as { text: string };
    assert.match(limit.text, /cannot put a daughter in bypass/);
  } finally { await w.cleanup(); }
});

test('create_session asks for a model when a loose name matches more than one', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('boss', true);
    const tool = createSessionTool({
      team: w.team, sessionId: 'boss', me: () => summary('boss'), serves: () => true,
      resolveModel: () => ({ candidates: [{ ref: 'claude/opus', assistants: ['claude-code'], source: 'catalog', efforts: null }, { ref: 'openai/opus', assistants: ['opencode'], source: 'catalog', efforts: null }] }) as never,
    });
    const r = await tool.run({ prompt: 'x', model: 'opus' }) as { text: string; isError?: boolean };
    assert.equal(r.isError, true);
    assert.match(r.text, /claude\/opus, openai\/opus/);
    assert.equal(w.launched.length, 0);
  } finally { await w.cleanup(); }
});

test('the note changes with the team: answers its daughters or never answers', () => {
  assert.match(sendToSessionNote(true), /answer the permission requests/);
  assert.match(sendToSessionNote(false), /Never answer its permission requests/);
});

test('at the brake, create_session says how many active there are and which', async () => {
  const team = {
    enabled: () => true,
    limits: () => ({ childrenPerSession: 3, openChildren: 6, depth: 2, messages: 30 }),
    activeChildren: () => [summary('h1', { parentId: 'boss', origin: 'child', name: 'una' }), summary('h2', { parentId: 'boss', origin: 'child', name: 'dos' }), summary('h3', { parentId: 'boss', origin: 'child', name: 'tres' })],
    activeCount: () => 6,
    create: async () => { throw Object.assign(new Error('children'), { code: 'children' }); },
  } as unknown as Team;
  const tool = createSessionTool({ team, sessionId: 'boss', me: () => summary('boss') });
  const r = await tool.run({ prompt: 'otra' }) as { text: string; isError?: boolean };
  assert.equal(r.isError, true);
  assert.match(r.text, /3 active of 3/);
  assert.match(r.text, /«una»/);
  assert.match(r.text, /«tres»/);
  assert.match(r.text, /6 of 6 are active in total/);
  assert.match(r.text, /nothing is archived for you/);
});
