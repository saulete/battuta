import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A scheduled run that is refused or fails reaches the person (spec 6, «Rutinas»): with a tab
 * listening, as a `notify` event on its stream, once per run; «Lanzar ahora» is not told.
 */

async function start(dir: string) {
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  // The event stream, as a tab reads it.
  const ctl = new AbortController();
  const res = await fetch(`${base}/api/events`, { headers: { 'x-battuta-session': session }, signal: ctl.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const got: { type: string; data: Record<string, unknown> }[] = [];
  let buf = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const type = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (type && data) got.push({ type, data: JSON.parse(data) as Record<string, unknown> });
        }
      }
    } catch { /* closed */ }
  })();
  await until(() => got.some((e) => e.type === 'hello'), 'the stream says hello');
  return { app, post, notices: () => got.filter((e) => e.type === 'notify').map((e) => e.data), close: () => ctl.abort() };
}

test('a scheduled run refused for its changed code is told once on the stream; «Lanzar ahora» is not; a run that fails later is told too', async () => {
  const { dir, cleanup } = await tempDir();
  const project = await realpath(await mkdir(join(dir, 'p'), { recursive: true }).then(() => join(dir, 'p')));
  await writeFile(join(project, 'x.mjs'), 'process.exit(0);\n');
  const c = await start(dir);
  try {
    await c.post('/api/projects', { path: project });
    const r = await c.app.routines.add({ name: 'Informe', kind: 'script', command: ['node', 'x.mjs'], schedule: '* * * * *', projectPath: project, notify: 'problems', missed: 'skip' });
    // Changed after its approval: its next run is refused and waits for «Permitir».
    await writeFile(join(project, 'x.mjs'), 'process.exit(3);\n');
    const runs = () => c.app.routines.view().routines.find((x) => x.id === r.id)!.runs;
    const ended = (n: number) => until(() => runs().length >= n && runs().every((x) => x.status !== 'running'), `run ${n} ended`);
    // «Lanzar ahora»: the person is there; it fails, nothing is told.
    await c.app.routines.runNow(r.id, true);
    await ended(1);
    // The clock's: a minute went by since it last looked.
    (c.app.routines as unknown as { routines: { id: string; lastCheck: number }[] }).routines.find((x) => x.id === r.id)!.lastCheck = Date.now() - 61_000;
    await c.app.routines.tick();
    await ended(2);
    const byClock = runs().at(-1)!;
    assert.deepEqual([byClock.status, byClock.error, byClock.byClock], ['failed', 'code-changed', true]);
    await until(() => c.notices().length > 0, 'the notice');
    assert.deepEqual(c.notices(), [{ sessionId: '', askId: `routine-${byClock.id}`, title: 'Informe', body: 'Espera tu permiso para su código', routineId: r.id, runId: byClock.id }], 'once, and never the run by hand');
    // More events of the routines (a pause) tell nothing again.
    await c.post(`/api/routines/${r.id}`, { paused: true });
    await c.post(`/api/routines/${r.id}`, { paused: false });
    assert.equal(c.notices().length, 1);
  } finally { c.close(); await c.app.close(); await cleanup(); }
});

test('a scheduled AI run whose turn fails is told once: by its session\'s «Ha fallado», never a second time by the routine', async () => {
  const { dir, cleanup } = await tempDir();
  const project = await realpath(await mkdir(join(dir, 'p'), { recursive: true }).then(() => join(dir, 'p')));
  const c = await start(dir);
  try {
    await c.post('/api/projects', { path: project });
    const r = await c.app.routines.add({ name: 'Resumen', kind: 'ai', prompt: 'fail', schedule: '* * * * *', projectPath: project, notify: 'problems', missed: 'skip' });
    const runs = () => c.app.routines.view().routines.find((x) => x.id === r.id)!.runs;
    (c.app.routines as unknown as { routines: { id: string; lastCheck: number }[] }).routines.find((x) => x.id === r.id)!.lastCheck = Date.now() - 61_000;
    await c.app.routines.tick();
    await until(() => runs().length >= 1 && runs().at(-1)!.status === 'failed', 'the run failed');
    const failed = runs().at(-1)!;
    assert.deepEqual([failed.byClock, failed.error ?? null, !!failed.sessionId], [true, null, true], 'its turn failed in its session');
    await until(() => c.notices().length > 0, 'the notice');
    // More events of the routines: a notice the routine would send has had every chance to go.
    await c.post(`/api/routines/${r.id}`, { paused: true });
    await c.post(`/api/routines/${r.id}`, { paused: false });
    await until(async () => (await c.app.routines.view()).routines.find((x) => x.id === r.id)?.paused === false, 'resumed');
    assert.deepEqual(c.notices().map((n) => n.askId), [`turn-${failed.sessionId}`], 'one notice, the session\'s');
  } finally { c.close(); await c.app.close(); await cleanup(); }
});
