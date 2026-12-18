import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { writeJsonAtomic } from '../src/system/store.ts';
import type { AppState } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

// The page's side: a message left in a queue while sessions.json cannot be written is
// accepted (202 with `notSaved`), never refused, so the page does not send it again; Estado says
// it until a write lands, and the message goes once.

test('a queued message with the disk failing: 202 with notSaved, Estado says so, and it goes once', async () => {
  const { dir, cleanup } = await tempDir('battuta-api-not-saved-');
  const home = join(dir, 'data');
  const work = join(dir, 'work');
  await mkdir(work, { recursive: true });
  const engine = new FakeEngine({ turns: { hold: [{ hold: true }] } });
  let failing = false;
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine,
    sessionsStore: {
      writeJson: async (file, data) => { if (failing) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); await writeJsonAtomic(file, data); },
      saveRetryMs: [50],
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const state = async () => (await (await fetch(`${base}/api/state`, { headers: h })).json()) as AppState;
    const { id } = (await (await fetch(`${base}/api/sessions`, { method: 'POST', headers: h, body: JSON.stringify({ cwd: work, text: 'hold', permissionMode: 'default' }) })).json()) as { id: string };
    await until(() => app.sessions.view(id)?.summary.state === 'running');

    failing = true;
    const res = await fetch(`${base}/api/sessions/${id}/messages`, { method: 'POST', headers: h, body: JSON.stringify({ text: 'después', mode: 'after' }) });
    assert.equal(res.status, 202, 'accepted, not an error the page would send again');
    assert.deepEqual(await res.json(), { notSaved: true });
    assert.deepEqual(app.sessions.view(id)!.summary.queue.map((q) => q.text), ['después']);
    assert.equal((await state()).sessionsNotSaved?.code, 'ENOSPC');

    // The disk takes it again: Estado clears, the queue is on disk once, and the message goes once.
    failing = false;
    await until(async () => (await state()).sessionsNotSaved == null);
    const saved = JSON.parse(await readFile(join(home, 'sessions.json'), 'utf8')) as { queues?: Record<string, { text: string }[]> };
    assert.deepEqual((saved.queues?.[id] ?? []).map((q) => q.text), ['después']);
    // A message that is saved answers as before: nothing in the body.
    const ok = await fetch(`${base}/api/sessions/${id}/messages`, { method: 'POST', headers: h, body: JSON.stringify({ text: 'otra', mode: 'after' }) });
    assert.equal(ok.status, 202);
    assert.equal(await ok.text(), '');
    const fake = engine.sessions[0]!;
    fake.release();
    await until(() => fake.received.some((m) => m.includes('después')) && app.sessions.view(id)!.summary.queue.length === 0);
    const sent = fake.received.join('\n');
    assert.equal(sent.split('después').length - 1, 1, sent);
  } finally {
    failing = false;
    await app.close().catch(() => {});
    await cleanup();
  }
});
