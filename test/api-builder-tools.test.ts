import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * A chat with a draft is a normal session (spec 6, «Automatizar en la sesión»): every tool and every
 * note, as any session. A trial still proposes nothing, and the list send_to_session offers never
 * includes a builder.
 */
type Row = Record<string, unknown>;
const draft = 'd-00000000-0000-4000-8000-000000000030';
const record = (id: string, dir: string, over: Row = {}): Row => ({
  id, projectPath: dir, cwd: dir, name: id.slice(-4), nameSource: 'first-message', assistant: 'claude-code', permissionMode: 'default',
  status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: 1, updatedAt: 2, ...over,
});
/** A trial's mark: the session whose draft it runs. */
const trialOf = (sessionId: string, trialId = 't1') => ({ kind: 'routine', role: 'trial', sessionId, trialId });

async function start(dir: string, sessions: Row[], links: Row[], engine = new FakeEngine()) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions }));
  await writeFile(join(home, 'routines.json'), JSON.stringify({ version: 1, routines: [], runs: [], scheduled: [], proposals: [], broken: [] }));
  // One record per session: its draft.
  const records = links.map((l) => ({ sessionId: l.sessionId, projectPath: l.projectPath, createdAt: 1, updatedAt: 1, draft: l, creations: [] }));
  await writeFile(join(home, 'builders.json'), JSON.stringify({ version: 2, sessions: records, legacy: [], broken: [] }));
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  return { a, engine, post, get: async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T };
}

test('a chat with a draft sees every tool and every note, as a normal session', async () => {
  const t = await tempDir();
  try {
    const builder = '00000000-0000-4000-8000-000000000031';
    const c = await start(t.dir, [record(builder, t.dir)], [{ key: draft, kind: 'routine', projectPath: t.dir, sessionId: builder, createdAt: 1, messages: 1, trials: [] }]);
    try {
      assert.equal((await c.post(`/api/sessions/${builder}/messages`, { text: 'hola', mode: 'now' })).status, 202);
      await until(() => c.engine.sessions.some((s) => s.opts.sessionId === builder));
      const launched = c.engine.sessions.find((s) => s.opts.sessionId === builder)!;
      const names = (launched.opts.tools ?? []).map((x) => x.name);
      for (const tool of ['export_file', 'propose_routine', 'propose_recipe', 'propose_session', 'propose_skill', 'read_document', 'read_skill', 'send_to_session', 'show_file']) {
        assert.ok(names.includes(tool), `it has ${tool}`);
      }
      const ctx = launched.opts.startContext ?? '';
      for (const told of ['propose_routine', 'propose_session', 'send_to_session', 'propose_skill', 'propose_recipe', 'show_file']) {
        assert.match(ctx, new RegExp(told), `the notes name ${told}`);
      }
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('send_to_session lists the sessions that answer to one, one with a draft too, never a trial', async () => {
  const t = await tempDir();
  try {
    const coord = '00000000-0000-4000-8000-000000000032';
    const kid = '00000000-0000-4000-8000-000000000033';
    const bkid = '00000000-0000-4000-8000-000000000034';
    const tkid = '00000000-0000-4000-8000-000000000037';
    const c = await start(t.dir, [
      record(coord, t.dir),
      record(kid, t.dir, { parentId: coord, origin: 'child' }),
      record(bkid, t.dir, { parentId: coord }),
      record(tkid, t.dir, { parentId: coord, automation: trialOf(bkid) }),
    ], [{ key: draft, kind: 'routine', projectPath: t.dir, sessionId: bkid, createdAt: 1, messages: 1, trials: [{ id: 't1', kind: 'ai', startedAt: 1, endedAt: 2, cwd: t.dir, status: 'ok', sessionId: tkid }] }]);
    try {
      await c.post(`/api/sessions/${coord}/messages`, { text: 'coordina', mode: 'now' });
      await until(() => c.engine.sessions.some((s) => s.opts.sessionId === coord));
      const launched = c.engine.sessions.find((s) => s.opts.sessionId === coord)!;
      const tool = (launched.opts.tools ?? []).find((x) => x.name === 'send_to_session')!;
      assert.ok(tool, 'the coordinator has it');
      const listing = String(await tool.run({}));
      assert.match(listing, new RegExp(kid), 'the session that answers to it is offered');
      assert.match(listing, new RegExp(bkid), 'one with a draft is offered as any other');
      assert.doesNotMatch(listing, new RegExp(tkid), 'a trial is not');
      // A normal session is told about the tools a builder is not.
      assert.match(launched.opts.startContext ?? '', /propose_session/);
      assert.ok((launched.opts.tools ?? []).some((x) => x.name === 'propose_skill'));
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a trial runs with the tools of a run, and its propose_routine reaches nothing', async () => {
  const t = await tempDir();
  try {
    const trial = '00000000-0000-4000-8000-000000000036';
    const chat = '00000000-0000-4000-8000-000000000035';
    const c = await start(t.dir, [record(chat, t.dir), record(trial, t.dir, { automation: trialOf(chat) })], [
      { key: draft, kind: 'routine', projectPath: t.dir, sessionId: chat, createdAt: 1, messages: 1, trials: [{ id: 't1', kind: 'ai', startedAt: 1, cwd: t.dir, status: 'ok', sessionId: trial }] },
    ]);
    try {
      const sent = await c.post(`/api/sessions/${trial}/messages`, { text: 'hola', mode: 'now' });
      assert.equal(sent.status, 202, await sent.clone().text());
      await until(() => c.engine.sessions.some((s) => s.opts.sessionId === trial));
      const tools = c.engine.sessions.find((s) => s.opts.sessionId === trial)!.opts.tools ?? [];
      const names = tools.map((x) => x.name);
      // As a real run, with the tools that read and hand over files and the connectors; no proposing one.
      assert.ok(names.includes('send_to_session') && names.includes('read_document'), 'the tools of a run');
      assert.equal(names.some((x) => x.startsWith('propose_')), false, 'a trial proposes nothing');
      const pending = await c.get<{ proposals: unknown[] }>('/api/routines');
      assert.deepEqual(pending.proposals, [], 'nothing reached the routines');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
