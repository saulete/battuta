import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { childEnv, personEnv } from '../src/system/claude-cli.ts';
import { withoutSecrets } from '../src/system/exec.ts';
import { agentEnv } from '../src/system/agent-process.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakeTenancy } from './fake-tenancy.ts';

/**
 * Which variables reach what Battuta starts (spec 4): Battuta's keys reach nothing; the system
 * tools also lose the assistants' and providers' keys; sessions get what childEnv always gave; a
 * routine script and the terminal are the person's own code and shell and get the person's
 * environment (personEnv), ANTHROPIC_API_KEY included, without Battuta's keys.
 */
const BATTUTA = { BATTUTA_SECRETS_KEY: 'master-not-a-real-key-0001', BATTUTA_SECRETS_KEY_OLD: 'master-not-a-real-key-0002', BATTUTA_SECRET_PROVIDER_DEMO: 'demo-not-a-real-key-0003' };
const PERSON = { OPENAI_API_KEY: 'sk-person-not-a-real-key-0004', MY_SETTING: 'kept' };

test('Battuta’s own keys reach nothing it starts: sessions, scripts, the terminal, OpenCode or a tool', () => {
  const env = { PATH: '/bin', ...BATTUTA, ...PERSON };
  for (const [what, e] of [['childEnv', childEnv(env, '0.0.0')], ['personEnv', personEnv(env)], ['agentEnv', agentEnv(env)], ['withoutSecrets', withoutSecrets(env)]] as const) {
    for (const k of Object.keys(BATTUTA)) assert.equal((e as Record<string, unknown>)[k], undefined, `${what}: ${k}`);
  }
});

test('a system tool also loses the assistants’ and providers’ keys of the environment, and keeps the rest', () => {
  const e = withoutSecrets({ PATH: '/bin', ...BATTUTA, ...PERSON, ANTHROPIC_API_KEY: 'not-a-real-key', GH_TOKEN: 'gh-not-a-real-token' });
  assert.equal(e.OPENAI_API_KEY, undefined);
  assert.equal(e.ANTHROPIC_API_KEY, undefined);
  assert.equal(e.GH_TOKEN, 'gh-not-a-real-token', 'gh needs it');
  assert.equal(e.MY_SETTING, 'kept');
});

test('a session gets what childEnv always gave: no parent Claude Code’s variables, the person’s others', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const env = { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...BATTUTA, ...PERSON, ANTHROPIC_API_KEY: 'not-a-real-key', CLAUDECODE: '1' };
  const app = await createApp({ env, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    assert.equal((await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ cwd: dir, text: 'hola', permissionMode: 'default' }) })).status, 201);
    await until(async () => engine.sessions.length === 1);
    const e = engine.sessions[0]!.opts.env;
    for (const k of Object.keys(BATTUTA)) assert.equal(e[k], undefined, k);
    assert.equal(e.ANTHROPIC_API_KEY, undefined);
    assert.equal(e.CLAUDECODE, undefined);
    assert.equal(e.OPENAI_API_KEY, PERSON.OPENAI_API_KEY);
    assert.equal(e.MY_SETTING, 'kept');
  } finally {
    await app.close();
    await cleanup();
  }
});

/** Runs a routine script that writes its environment, with one person or several; what it saw. */
async function scriptEnv(o: { several?: boolean } = {}): Promise<Record<string, string>> {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const env = { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...BATTUTA, ...PERSON, ANTHROPIC_API_KEY: 'anthropic-person-not-a-real-key', ANTHROPIC_BASE_URL: 'https://example.invalid', GH_TOKEN: 'gh-not-a-real-token', CLAUDECODE: '1' };
  const app = await createApp({ env, port: 0, webRoot: dir, engine: new FakeEngine(), ...(o.several ? { tenancy: fakeTenancy(join(dir, 'people-root')) } : {}) });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const dump = join(work, 'env.json');
    const script = await app.routines.add({ name: 'Env', kind: 'script', command: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env))`], schedule: '0 * * * *', projectPath: work, notify: 'problems', missed: 'skip' });
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    assert.equal((await fetch(`${base}/api/routines/${script.id}/run`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: '{}' })).status < 300, true);
    await until(async () => (await readFile(dump, 'utf8').catch(() => '')).endsWith('}'), 'the script wrote its environment');
    return JSON.parse(await readFile(dump, 'utf8')) as Record<string, string>;
  } finally {
    await app.close();
    await cleanup();
  }
}

test('one person (desktop or server): a routine script gets their environment, ANTHROPIC_API_KEY included, never Battuta’s keys', async () => {
  const seen = await scriptEnv();
  for (const k of Object.keys(BATTUTA)) assert.equal(seen[k], undefined, k);
  assert.equal(seen.OPENAI_API_KEY, PERSON.OPENAI_API_KEY);
  assert.equal(seen.ANTHROPIC_API_KEY, 'anthropic-person-not-a-real-key');
  assert.equal(seen.ANTHROPIC_BASE_URL, 'https://example.invalid');
  assert.equal(seen.MY_SETTING, 'kept');
  // Their own gh token stays: it is the person's, like the rest of their environment.
  assert.equal(seen.GH_TOKEN, 'gh-not-a-real-token');
  // The mark of a Claude Code that started Battuta is not the person's.
  assert.equal(seen.CLAUDECODE, undefined);
});

test('several people: the environment is the administrator’s, so a routine script does not get its keys', async () => {
  const seen = await scriptEnv({ several: true });
  // Nor what a session never gets: headers and settings that may carry credentials.
  for (const k of [...Object.keys(BATTUTA), 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDECODE']) assert.equal(seen[k], undefined, k);
  // Nor the administrator's gh token: gh reads the person's own config, in their data folder.
  assert.equal(seen.GH_TOKEN, undefined);
  assert.ok(seen.GH_CONFIG_DIR?.endsWith(join('p1', 'gh')), 'gh uses the person’s own config');
  // The rest of the environment still reaches it.
  assert.equal(seen.MY_SETTING, 'kept');
});

test('personEnv: with one person the person’s keys stay; shared (several people) they go, like for a tool', () => {
  const env = { PATH: '/bin', ...BATTUTA, ...PERSON, ANTHROPIC_API_KEY: 'not-a-real-key', TMUX: '/tmp/tmux' };
  const one = personEnv(env);
  const shared = personEnv(env, { shared: true });
  assert.deepEqual([one.OPENAI_API_KEY, one.ANTHROPIC_API_KEY], [PERSON.OPENAI_API_KEY, 'not-a-real-key']);
  assert.deepEqual([shared.OPENAI_API_KEY, shared.ANTHROPIC_API_KEY], [undefined, undefined]);
  for (const e of [one, shared]) {
    for (const k of [...Object.keys(BATTUTA), 'TMUX']) assert.equal(e[k], undefined, k);
    assert.equal(e.MY_SETTING, 'kept');
  }
});
