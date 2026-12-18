import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import type { AutomationView } from '../src/shared/api.ts';

/**
 * An install where Claude Code never made its session registry folder (only OpenCode, a fresh
 * container): a draft's trial, once let go, is removed all the same, and so are the ones already left
 * at a start. Any other session keeps needing that folder to be removed, as before.
 */

async function start(dir: string, seed: Record<string, unknown> = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  // Claude Code's folder without its `sessions` registry.
  await mkdir(join(dir, 'claude'), { recursive: true });
  for (const [name, value] of Object.entries(seed)) await writeFile(join(home, name), JSON.stringify(value));
  const engine = new FakeEngine();
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  for (const id of ['library', 'recipes', 'routines']) await post('/api/modules', { id, on: true });
  return { a, engine, home, post, get };
}
const recordsIn = async (home: string) => (JSON.parse(await readFile(join(home, 'sessions.json'), 'utf8')) as { sessions: { id: string }[] }).sessions.map((s) => s.id);

test('without the registry folder, saving a tried piece removes its trial session; nothing «was not let go»', async () => {
  const t = await tempDir();
  const errors = mock.method(console, 'error', () => {});
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const made = await c.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' });
      const { id: owner } = (await made.json()) as { id: string };
      await until(() => c.engine.sessions.some((s) => s.opts.sessionId === owner));
      await c.post(`/api/sessions/${owner}/automation/draft`, { kind: 'skill' });
      const form = { piece: 'skill', name: 'resumen', description: 'Resume un texto', instructions: 'La del borrador.' };
      const tried = await c.post(`/api/sessions/${owner}/automation/try`, { form, task: 'resume esto', choice: {} });
      assert.equal(tried.status, 200, await tried.clone().text());
      const { sessionId: trial } = (await tried.json()) as { sessionId: string };
      // Ended as its draft says it: its session is idle only for a moment, then closed by the trial's
      // ending, which a look every few milliseconds can miss on a fast machine.
      await until(async () => (await c.get<AutomationView>(`/api/sessions/${owner}/automation`)).draft?.trials.some((x) => x.sessionId === trial && x.status === 'ok'), 'the trial ran');
      assert.equal((await c.post(`/api/sessions/${owner}/automation/save`, { form })).status, 200);
      await until(async () => !(await recordsIn(c.home)).includes(trial), 'the trial session is removed', 5000).catch((e: unknown) => {
        throw new Error(`${String(e)}\n${errors.mock.calls.map((x) => x.arguments.map(String).join(' ')).join('\n')}`);
      });
      assert.ok((await recordsIn(c.home)).includes(owner), 'the person\'s own session stays');
      const said = errors.mock.calls.map((x) => x.arguments.map(String).join(' '));
      assert.ok(!said.some((x) => x.includes('was not let go')), said.join('\n'));
    } finally { await c.a.close(); }
  } finally { errors.mock.restore(); await t.cleanup(); }
});

test('without the registry folder, a start removes the closed trial sessions left behind and keeps the rest', async () => {
  const t = await tempDir();
  try {
    const owner = '00000000-0000-4000-8000-0000000000c1';
    const trial = '00000000-0000-4000-8000-0000000000c2';
    const openCodeTrial = '00000000-0000-4000-8000-0000000000c3';
    const record = (id: string, over: Record<string, unknown> = {}) => ({
      id, projectPath: t.dir, cwd: t.dir, name: id.slice(-2), nameSource: 'first-message', assistant: 'claude-code', permissionMode: 'default',
      status: 'closed', origin: 'battuta', createdAt: 1, updatedAt: 1, ...over,
    });
    const mark = (trialId: string) => ({ automation: { kind: 'routine', role: 'trial', sessionId: owner, trialId } });
    const c = await start(t.dir, {
      'sessions.json': { version: 1, sessions: [record(owner), record(trial, mark('t1')), record(openCodeTrial, { ...mark('t2'), assistant: 'opencode' })], broken: [] },
      'routines.json': { version: 1, routines: [], runs: [], scheduled: [], proposals: [], broken: [] },
    });
    try {
      await until(async () => { const ids = await recordsIn(c.home); return !ids.includes(trial) && !ids.includes(openCodeTrial); }, 'the trials left behind are removed');
      assert.ok((await recordsIn(c.home)).includes(owner), 'a session that is not a trial stays');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
