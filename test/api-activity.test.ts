import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/**
 * The Activity endpoint over HTTP: one Battuta session, its transcript read from the
 * Claude home. Synthetic lines only; no real session or project content.
 */
async function open(dir: string) {
  const home = join(dir, 'home');
  const claude = join(dir, 'claude');
  const work = join(dir, 'work');
  await mkdir(home, { recursive: true });
  await mkdir(claude, { recursive: true });
  await mkdir(work, { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return { app, home, claude, work, base, h };
}

const T0 = Date.parse('2026-11-12T11:00:00Z');
const ts = (m: number) => new Date(T0 + m * 60_000).toISOString();
const line = (o: Record<string, unknown>) => JSON.stringify(o);

test('Activity over HTTP: skills and hooks of a session, and 404 for one that is not Battuta’s', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    // The master token reaches the route as well as a page session: an unknown id is a 404, not a 401.
    const master = await fetch(`${c.base}/api/sessions/nope/activity`, { headers: { 'x-battuta-token': c.app.token } });
    assert.equal(master.status, 404);
    const created = await fetch(`${c.base}/api/sessions`, {
      method: 'POST', headers: c.h,
      body: JSON.stringify({ cwd: c.work, text: 'Hola', permissionMode: 'default' }),
    });
    assert.equal(created.status, 201);
    const { id } = (await created.json()) as { id: string };
    const lines = [
      line({ type: 'user', uuid: 'm1', parentUuid: null, timestamp: ts(0), message: { role: 'user', content: 'Revisa el cambio' } }),
      line({ type: 'assistant', uuid: 'a1', parentUuid: 'm1', timestamp: ts(1), message: { id: 'msg1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Skill', input: { skill: 'code-review' } }], usage: { input_tokens: 10, output_tokens: 2 } } }),
      line({ type: 'attachment', uuid: 'h1', parentUuid: 'a1', timestamp: ts(1), attachment: { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'guard', command: 'guard.js', durationMs: 104, exitCode: 0, toolUseID: 'tu1' } }),
      line({ type: 'user', uuid: 'r1', parentUuid: 'a1', timestamp: ts(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } }),
    ].join('\n') + '\n';
    await mkdir(join(c.claude, 'projects', 'fake-project'), { recursive: true });
    await writeFile(join(c.claude, 'projects', 'fake-project', `${id}.jsonl`), lines);
    const r = await fetch(`${c.base}/api/sessions/${id}/activity`, { headers: c.h });
    assert.equal(r.status, 200);
    const v = (await r.json()) as { totals: { skills: number; hooks: number; messages: number }; events: { kind: string }[] };
    assert.equal(v.totals.skills, 1);
    assert.equal(v.totals.hooks, 1);
    assert.equal(v.totals.messages, 1);
    assert.ok(v.events.some((e) => e.kind === 'skill'));
    assert.equal((await fetch(`${c.base}/api/sessions/no-such-session/activity`, { headers: c.h })).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Activity follows a working session over HTTP: since a revision, only what changed', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const created = await fetch(`${c.base}/api/sessions`, {
      method: 'POST', headers: c.h,
      body: JSON.stringify({ cwd: c.work, text: 'Hola', permissionMode: 'default' }),
    });
    const { id } = (await created.json()) as { id: string };
    const folder = join(c.claude, 'projects', 'fake-project');
    await mkdir(folder, { recursive: true });
    const file = join(folder, `${id}.jsonl`);
    const first = [
      line({ type: 'user', uuid: 'm1', parentUuid: null, timestamp: ts(0), message: { role: 'user', content: 'Revisa el cambio' } }),
      line({ type: 'assistant', uuid: 'a1', parentUuid: 'm1', timestamp: ts(1), message: { id: 'msg1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Skill', input: { skill: 'code-review' } }] } }),
    ].join('\n') + '\n';
    await writeFile(file, first);
    const get = async (query = '') => (await fetch(`${c.base}/api/sessions/${id}/activity${query}`, { headers: c.h })).json();
    const v1 = (await get()) as { revision: string };
    assert.ok(v1.revision);
    assert.deepEqual(await get(`?since=${v1.revision}`), { unchanged: true, revision: v1.revision });
    const second = line({ type: 'assistant', uuid: 'a2', parentUuid: 'a1', timestamp: ts(2), message: { id: 'msg2', role: 'assistant', content: [{ type: 'tool_use', id: 'tu2', name: 'Skill', input: { skill: 'simplify' } }] } });
    await writeFile(file, `${first}${second}\n`);
    const d = (await get(`?since=${v1.revision}`)) as { delta?: boolean; base: string; upsert: { id: string }[]; events?: unknown };
    assert.equal(d.delta, true);
    assert.equal(d.base, v1.revision);
    assert.deepEqual(d.upsert.map((e) => e.id), ['skill:tu2']);
    assert.equal(d.events, undefined, 'not the whole list of events');
    const whole = (await get('?since=unknown')) as { events: { id: string }[] };
    assert.ok(whole.events.some((e) => e.id === 'skill:tu2'), 'an unknown revision gets the whole view');
    assert.equal((await fetch(`${c.base}/api/sessions/no-such-session/activity?since=x`, { headers: c.h })).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
