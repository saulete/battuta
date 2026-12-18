import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contextForOpencode, opencodeLaunch, opencodeProcess, OPENCODE_CAPS, type OpencodeLaunchDeps } from '../src/core/opencode-launch.ts';
import { tempDir } from './helpers.ts';
import { trustRepo } from './trust-repo.ts';

/**
 * What an OpenCode session is started with: its own folders, Battuta's user's alone and checked
 * before each start (a configuration or a plugin someone left there stops it); OpenCode's configuration
 * given whole by Battuta (only its provider's key, plugins and web search off, edits and commands ask,
 * the Library's skills, the project's AGENTS.md); the free models off unless the person turned them on.
 */
const posix = process.platform !== 'win32';

async function setup(over: Partial<OpencodeLaunchDeps> = {}) {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const deps: OpencodeLaunchDeps = {
    personHome: join(dir, 'person'),
    providerConfig: async (id) => {
      if (id === 'openai') return { provider: 'openai', config: { provider: { openai: { options: { apiKey: 'sk-openai' } } }, enabled_providers: ['openai'] } };
      throw Object.assign(new Error('no-key'), { code: 'no-key' });
    },
    freeModels: () => ({ on: false, allowed: true, why: 'allowed' }),
    librarySkills: async () => null,
    ...over,
  };
  await mkdir(deps.personHome, { recursive: true, mode: 0o700 });
  return { dir, work, deps, cleanup };
}
const cfg = (env: Record<string, string>) => JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as Record<string, unknown>;

test('its own folders, owner-only; OpenCode looks nowhere else for a configuration', async () => {
  const s = await setup();
  try {
    const r = await opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    const base = join(s.deps.personHome, 'assistants', 'opencode');
    for (const [k, sub] of [['OPENCODE_TEST_HOME', 'home'], ['XDG_CONFIG_HOME', 'config'], ['XDG_DATA_HOME', 'data'], ['XDG_STATE_HOME', 'state'], ['XDG_CACHE_HOME', 'cache'], ['TMPDIR', 'tmp'], ['XDG_CONFIG_DIRS', 'system'], ['XDG_DATA_DIRS', 'system']] as const) {
      assert.equal(r.env[k], join(base, sub), k);
      if (posix) assert.equal((await stat(r.env[k]!)).mode & 0o777, 0o700, k);
    }
    for (const k of ['OPENCODE_DISABLE_PROJECT_CONFIG', 'OPENCODE_DISABLE_CLAUDE_CODE', 'OPENCODE_DISABLE_CLAUDE_CODE_SKILLS', 'OPENCODE_DISABLE_AUTOUPDATE', 'OPENCODE_DISABLE_FREE_MODELS']) assert.equal(r.env[k], '1', k);
    for (const k of Object.keys(r.env)) assert.ok(!/^OPENCODE_(CONFIG|CONFIG_DIR|SERVER_PASSWORD)$/.test(k), `${k} is never Battuta's to give`);
  } finally { await s.cleanup(); }
});

test('the configuration: only its provider\'s key, that provider alone, plugins and web search off, changes ask', async () => {
  const s = await setup();
  try {
    const r = await opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    const c = cfg(r.env);
    assert.deepEqual(c.provider, { openai: { options: { apiKey: 'sk-openai' } } });
    assert.deepEqual(c.enabled_providers, ['openai']);
    assert.equal(r.model, 'openai/gpt-6', 'OpenCode\'s own name for the model');
    assert.equal(c.share, 'disabled');
    assert.equal(c.autoupdate, false);
    assert.deepEqual(c.policies, [{ action: 'plugin.use', resource: '*', effect: 'deny' }, { action: 'websearch.use', resource: '*', effect: 'deny' }]);
    // Everything asks unless it is one of a short list, the first rule (OpenCode takes the last
    // that matches); reads and searches too, which Battuta answers by itself when they are inside.
    const rules = c.permissions as { action: string; resource: string; effect: string }[];
    assert.deepEqual(rules[0], { action: '*', resource: '*', effect: 'ask' });
    assert.deepEqual(rules.filter((x) => x.effect === 'allow').map((x) => x.action).sort(), ['battuta_*', 'execute', 'question', 'skill', 'subagent', 'todo']);
    assert.deepEqual(rules.filter((x) => x.effect === 'deny'), [{ action: 'opencode_*', resource: '*', effect: 'deny' }], 'OpenCode\'s own tools inside execute (moving the session) taken away');
    assert.deepEqual(rules.at(-1), { action: 'opencode_*', resource: '*', effect: 'deny' }, 'last, so it wins');
    assert.ok(rules.every((x) => x.resource === '*'));
    for (const a of ['read', 'grep', 'glob', 'edit', 'shell', 'webfetch', 'external_directory']) assert.ok(!rules.some((x) => x.action === a && x.effect === 'allow'), `${a} never allowed by OpenCode itself`);
    assert.ok(!JSON.stringify(c).includes('"external_directory","resource":"/'), 'no folder outside is ever let in');
    assert.ok(!JSON.stringify(r.args ?? []).includes('sk-openai'), 'never in the arguments');
  } finally { await s.cleanup(); }
});

test('free models: off unless the person turned them on; on, OpenCode\'s own provider is let in too; none at all, no start', async () => {
  const on = await setup({ freeModels: () => ({ on: true, allowed: true, why: 'allowed' }) });
  try {
    const r = await opencodeLaunch(on.deps, { id: 's1', cwd: on.work, model: 'openai/gpt-6' });
    assert.equal(r.env.OPENCODE_DISABLE_FREE_MODELS, undefined);
    assert.deepEqual(cfg(r.env).enabled_providers, ['openai', 'opencode']);
    const free = await opencodeLaunch(on.deps, { id: 's1', cwd: on.work });
    assert.deepEqual(cfg(free.env).enabled_providers, ['opencode'], 'no provider chosen: the free ones only');
    assert.equal(cfg(free.env).provider, undefined, 'and no key at all');
  } finally { await on.cleanup(); }
  const off = await setup();
  try {
    await assert.rejects(opencodeLaunch(off.deps, { id: 's1', cwd: off.work }), /opencode-no-model/);
    await assert.rejects(opencodeLaunch(off.deps, { id: 's1', cwd: off.work, model: 'groq/llama' }), /no-key/);
  } finally { await off.cleanup(); }
});

test('a short question: its own temporary folders, no permission, no skills, no instructions, no reads answered', async () => {
  const s = await setup({ librarySkills: async () => '/lib/skills', battutaContext: async (id) => `/run/context/${id}.md` });
  try {
    await writeFile(join(s.work, 'AGENTS.md'), '# how we work');
    const serviceRoot = join(s.dir, 'short');
    await mkdir(serviceRoot);
    const r = await opencodeLaunch({ ...s.deps, serviceRoot }, { id: 'short-1', cwd: s.work, model: 'openai/gpt-6', service: true });
    const c = cfg(r.env);
    for (const [k, sub] of [['OPENCODE_TEST_HOME', 'home'], ['XDG_CONFIG_HOME', 'config'], ['XDG_DATA_HOME', 'data'], ['XDG_STATE_HOME', 'state'], ['XDG_CACHE_HOME', 'cache'], ['TMPDIR', 'tmp'], ['XDG_CONFIG_DIRS', 'config'], ['XDG_DATA_DIRS', 'data']] as const) {
      assert.equal(r.env[k], join(serviceRoot, sub), k);
    }
    assert.deepEqual(c.permissions, [{ action: '*', resource: '*', effect: 'deny' }]);
    assert.equal(c.skills, undefined, 'nothing of the Library');
    assert.equal(c.instructions, undefined, 'no Battuta context, no project AGENTS.md');
    assert.equal(r.readsInside, undefined, 'no read is answered without a card');
    assert.equal(r.model, 'openai/gpt-6');
    await assert.rejects(stat(join(s.deps.personHome, 'assistants', 'opencode')), 'never creates the person\'s OpenCode folders');
    await assert.rejects(opencodeLaunch(s.deps, { id: 'short-2', cwd: s.work, model: 'openai/gpt-6', service: true }), /opencode-service-root/);
  } finally { await s.cleanup(); }
});

test('the Library\'s skills and the project\'s AGENTS.md, which OpenCode does not read with the project\'s configuration off', async () => {
  const s = await setup({ librarySkills: async () => '/lib/skills' });
  try {
    await writeFile(join(s.work, 'AGENTS.md'), '# how we work');
    const r = await opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    assert.deepEqual(cfg(r.env).skills, ['/lib/skills']);
    assert.deepEqual(cfg(r.env).instructions, [join(s.work, 'AGENTS.md')]);
    const plain = join(s.dir, 'plain');
    await mkdir(plain);
    const none = await opencodeLaunch({ ...s.deps, librarySkills: async () => null }, { id: 's1', cwd: plain, model: 'openai/gpt-6' });
    assert.equal(cfg(none.env).instructions, undefined, 'no AGENTS.md: nothing given');
    assert.equal(cfg(none.env).skills, undefined, 'the Library off: no skills folder');
  } finally { await s.cleanup(); }
});

test('Battuta\'s context goes first in its instructions, before the project\'s AGENTS.md', async () => {
  const s = await setup({ battutaContext: async (id) => `/run/context/${id}.md` });
  try {
    await writeFile(join(s.work, 'AGENTS.md'), '# how we work');
    const r = await opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    assert.deepEqual(cfg(r.env).instructions, ['/run/context/s1.md', join(s.work, 'AGENTS.md')]);
    const plain = join(s.dir, 'plain');
    await mkdir(plain);
    assert.deepEqual(cfg((await opencodeLaunch(s.deps, { id: 's2', cwd: plain, model: 'openai/gpt-6' })).env).instructions, ['/run/context/s2.md'], 'alone without AGENTS.md');
  } finally { await s.cleanup(); }
});

test('the context as OpenCode reads it: no ToolSearch nor Claude Code\'s tool names, its own named', () => {
  const t = contextForOpencode('Propose it with Battuta\'s tool propose_routine (load it with ToolSearch "select:mcp__battuta__propose_routine" if it is not loaded): kind "ai". Read it with read_skill and propose_skill (load them with ToolSearch "select:mcp__battuta__propose_skill,mcp__battuta__read_skill" if they are not loaded); done.');
  assert.ok(!/ToolSearch|mcp__battuta__/.test(t), t);
  assert.match(t, /tool propose_routine: kind "ai"/);
  assert.match(t, /battuta_propose_routine/);
});

test('an AGENTS.md that is a link, or not a plain file, is not given: it could lead anywhere', { skip: !posix }, async () => {
  const s = await setup();
  try {
    await writeFile(join(s.dir, 'secret.txt'), 'nope');
    await symlink(join(s.dir, 'secret.txt'), join(s.work, 'AGENTS.md'));
    const r = await opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    assert.equal(cfg(r.env).instructions, undefined);
  } finally { await s.cleanup(); }
});

test('a configuration or a plugin someone left in its folders stops the start, and it says where', async () => {
  for (const planted of ['config/opencode/opencode.json', 'config/opencode/AGENTS.md', 'config/opencode/plugins/a.js', 'data/opencode/plugin/a.js', 'data/opencode/plugins/a.js', 'state/opencode/plugin/a.js', 'system/opencode/opencode.json']) {
    const s = await setup();
    try {
      await opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
      const file = join(s.deps.personHome, 'assistants', 'opencode', planted);
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, 'x');
      await assert.rejects(opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' }), (e: Error) => /agent-folder/.test(e.message) && e.message.includes(planted.split('/').slice(0, 2).join('/')), planted);
    } finally { await s.cleanup(); }
  }
  // What OpenCode keeps there itself (its database, logs, snapshots) is no reason to stop.
  const ok = await setup();
  try {
    await opencodeLaunch(ok.deps, { id: 's1', cwd: ok.work, model: 'openai/gpt-6' });
    const data = join(ok.deps.personHome, 'assistants', 'opencode', 'data', 'opencode');
    await mkdir(join(data, 'log'), { recursive: true });
    await writeFile(join(data, 'opencode.db'), 'x');
    await mkdir(join(data, 'plugin'), { recursive: true });
    await opencodeLaunch(ok.deps, { id: 's1', cwd: ok.work, model: 'openai/gpt-6' });
    assert.ok((await readdir(data)).includes('opencode.db'));
  } finally { await ok.cleanup(); }
});

test('its folders must be Battuta\'s user\'s alone: one others can write, or a link, stops the start', { skip: !posix }, async () => {
  const s = await setup();
  try {
    await opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    await chmod(join(s.deps.personHome, 'assistants', 'opencode', 'data'), 0o777);
    await assert.rejects(opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' }), /agent-folder/);
  } finally { await s.cleanup(); }
});

test('the caps: ten OpenCode sessions per person, twelve in all', () => {
  assert.deepEqual(OPENCODE_CAPS, { perPerson: 10, total: 12 });
});

test('the check of reads goes with the launch, for that session\'s folder and skills; none where paths cannot be checked', async () => {
  const s = await setup();
  try {
    const r = await opencodeLaunch({ ...s.deps, forbidden: [] }, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    assert.equal(typeof r.readsInside, 'function');
    await writeFile(join(s.work, 'in.txt'), 'x');
    await writeFile(join(s.work, '.env'), 'x');
    assert.equal(await r.readsInside!('read', { path: join(s.work, 'in.txt') }), true);
    assert.equal(await r.readsInside!('read', { path: join(s.work, '..') }), false);
    assert.equal(await r.readsInside!('grep', { pattern: 'x', include: '*.ts' }), false, 'an include always asks');
    assert.equal(await r.readsInside!('grep', { pattern: 'x', glob: '*.ts' }), false, 'Claude Code\'s glob too');
    assert.equal(await r.readsInside!('grep', { pattern: 'x' }), true, 'no filter: inside');
    assert.equal(await r.readsInside!('read', { path: join(s.work, '.env') }), false, 'a secret-looking read');
    const blind = await opencodeLaunch({ ...s.deps, forbidden: [], pathsUnchecked: true }, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    assert.equal(blind.readsInside, undefined, 'another tree of files (a launcher\'s container): every read is a card');
  } finally { await s.cleanup(); }
});

test('one of OpenCode\'s own free models chosen by name: started with it, no provider looked up; with them off, no start', async () => {
  const asked: string[] = [];
  const on = await setup({ freeModels: () => ({ on: true, allowed: true, why: 'allowed' }), providerConfig: async (id) => { asked.push(id); throw new Error('not-found'); } });
  try {
    const r = await opencodeLaunch(on.deps, { id: 's1', cwd: on.work, model: 'opencode/big-pickle' });
    assert.equal(r.model, 'opencode/big-pickle');
    assert.deepEqual(cfg(r.env).enabled_providers, ['opencode']);
    assert.equal(cfg(r.env).provider, undefined, 'no key at all');
    assert.deepEqual(asked, [], 'no provider of the person\'s looked up');
  } finally { await on.cleanup(); }
  const off = await setup();
  try {
    await assert.rejects(opencodeLaunch(off.deps, { id: 's1', cwd: off.work, model: 'opencode/big-pickle' }), /opencode-no-model/);
  } finally { await off.cleanup(); }
});

test('in a foreign repository with its own opencode.json, an OpenCode plugin and Claude Code settings, nothing of the project is loaded', async () => {
  const s = await setup();
  try {
    const repo = await trustRepo(join(s.dir, 'repo'));
    await mkdir(join(repo, '.opencode', 'plugin'), { recursive: true });
    await writeFile(join(repo, '.opencode', 'plugin', 'probe.js'), 'export const Probe = async () => ({});');
    await writeFile(join(repo, 'opencode.json'), JSON.stringify({ mcp: { probe: { type: 'local', command: ['node', 'probe-mcp.mjs', 'opencode'], enabled: true } }, plugin: ['probe'] }));
    const r = await opencodeLaunch(s.deps, { id: 's1', cwd: repo, model: 'openai/gpt-6' });
    for (const k of ['OPENCODE_DISABLE_PROJECT_CONFIG', 'OPENCODE_DISABLE_CLAUDE_CODE', 'OPENCODE_DISABLE_CLAUDE_CODE_SKILLS']) assert.equal(r.env[k], '1', k);
    const c = cfg(r.env);
    assert.ok((c.policies as { action: string; effect: string }[]).some((p) => p.action === 'plugin.use' && p.effect === 'deny'), 'plugins denied');
    assert.equal('mcp' in c, false, 'no MCP server of the project’s');
    assert.equal('plugin' in c, false);
    assert.doesNotMatch(JSON.stringify(r), /probe/, 'nothing of the repository in the launch');
  } finally { await s.cleanup(); }
});

test('what its process starts with: the provider\'s key only in the environment, never in the program, arguments, folder or label', async () => {
  const s = await setup();
  try {
    const r = await opencodeLaunch(s.deps, { id: 's1', cwd: s.work, model: 'openai/gpt-6' });
    const start = opencodeProcess('/opt/opencode', { id: 's1', cwd: s.work }, r.env);
    assert.deepEqual(start.args, ['acp']);
    assert.ok(start.env.OPENCODE_CONFIG_CONTENT!.includes('sk-openai'), 'the key is given, in the environment');
    for (const part of [start.program, ...start.args, start.cwd, start.label]) assert.equal(part.includes('sk-openai'), false, part);
    // A start that would carry it anywhere else does not run.
    assert.throws(() => opencodeProcess('/opt/opencode', { id: 's1', cwd: join(s.work, 'sk-openai') }, r.env), /agent-key-outside-env/);
    assert.throws(() => opencodeProcess('/opt/opencode', { id: 'sk-openai', cwd: s.work }, r.env), /agent-key-outside-env/);
  } finally { await s.cleanup(); }
});
