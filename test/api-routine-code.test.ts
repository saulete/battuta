import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { RoutineCodeView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A script routine whose code changed (spec 6, «Rutinas»), over HTTP: its run does not start and says
 * so; the card reads the code as it is now and «Permitir» binds the routine to that very code.
 */
test('a script routine with changed code: refused, its code shown, approved by the print the card showed', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(join(work, 'scripts', 'lib'), { recursive: true });
  await writeFile(join(work, 'scripts', 'informe.mjs'), "import { n } from './lib/n.mjs'; console.log(n);\n");
  await writeFile(join(work, 'scripts', 'lib', 'n.mjs'), 'export const n = 1;\n');
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = (path: string) => fetch(`${base}${path}`, { headers: h });
    const r = await app.routines.add({ name: 'Informe', kind: 'script', command: ['node', 'scripts/informe.mjs'], schedule: '0 2 * * *', projectPath: work, notify: 'problems', missed: 'skip' });
    const lastRun = async (n: number) => until(() => {
      const runs = app.routines.view().routines.find((x) => x.id === r.id)!.runs;
      return runs.length >= n && runs.at(-1)!.status !== 'running' ? runs.at(-1)! : null;
    }, `run ${n}`);

    assert.equal((await post(`/api/routines/${r.id}/run`)).status, 200);
    assert.equal((await lastRun(1)).status, 'ok', 'as it was made: it runs');

    await writeFile(join(work, 'scripts', 'lib', 'n.mjs'), 'export const n = 2;\n');
    assert.equal((await post(`/api/routines/${r.id}/run`)).status, 200);
    const refused = await lastRun(2);
    assert.deepEqual([refused.status, refused.error], ['failed', 'code-changed'], 'a helper it imports changed: it does not run');

    const view = (await (await get(`/api/routines/${r.id}/code`)).json()) as Extract<RoutineCodeView, { print: string }>;
    assert.ok(view.files.includes('scripts/informe.mjs'));
    assert.equal(view.code?.file, 'scripts/informe.mjs');
    assert.match(view.code?.text ?? '', /lib\/n\.mjs/);
    assert.deepEqual(view.changed, ['scripts/lib/n.mjs'], 'the card names the file that changed');
    assert.equal((await post(`/api/routines/${r.id}/code`, { print: 'otra' })).status, 409, 'code other than the card showed');
    await writeFile(join(work, 'scripts', 'lib', 'n.mjs'), 'export const n = 3;\n');
    assert.equal((await post(`/api/routines/${r.id}/code`, { print: view.print })).status, 409, 'changed again after the card read it');
    const now = (await (await get(`/api/routines/${r.id}/code`)).json()) as Extract<RoutineCodeView, { print: string }>;
    assert.equal((await post(`/api/routines/${r.id}/code`, { print: now.print })).status, 204);
    assert.equal((await post(`/api/routines/${r.id}/run`)).status, 200);
    assert.equal((await lastRun(3)).status, 'ok', 'approved: it runs');

    const ai = await app.routines.add({ name: 'IA', kind: 'ai', prompt: 'x', schedule: '0 9 * * *', projectPath: work, notify: 'problems', missed: 'once' });
    assert.equal((await get(`/api/routines/${ai.id}/code`)).status, 404, 'only a script has code to approve');
    assert.equal((await post(`/api/routines/${ai.id}/code`, { print: 'x' })).status, 404, 'nor to bind');
  } finally { await app.close(); await cleanup(); }
});

test('with «Confiar en lo que hago en mi ordenador» on, a changed code runs and its log says why; turned off, the next change asks again', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(join(work, 'scripts', 'lib'), { recursive: true });
  await writeFile(join(work, 'scripts', 'informe.mjs'), "import { n } from './lib/n.mjs'; console.log('n', n);\n");
  await writeFile(join(work, 'scripts', 'lib', 'n.mjs'), 'export const n = 1;\n');
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const r = await app.routines.add({ name: 'Informe', kind: 'script', command: ['node', 'scripts/informe.mjs'], schedule: '0 2 * * *', projectPath: work, notify: 'problems', missed: 'skip' });
    const lastRun = async (n: number) => until(() => {
      const runs = app.routines.view().routines.find((x) => x.id === r.id)!.runs;
      return runs.length >= n && runs.at(-1)!.status !== 'running' ? runs.at(-1)! as typeof runs[number] & { logPath?: string } : null;
    }, `run ${n}`);

    assert.equal((await post('/api/permissions/trust', { on: true })).status, 200);
    await writeFile(join(work, 'scripts', 'lib', 'n.mjs'), 'export const n = 2;\n');
    assert.equal((await post(`/api/routines/${r.id}/run`)).status, 200);
    const taken = await lastRun(1);
    assert.deepEqual([taken.status, taken.error ?? null], ['ok', null], 'trust on: it runs');
    const log = await readFile(taken.logPath!, 'utf8');
    assert.match(log.split('\n')[0]!, /Código cambiado, aceptado por «Confiar en lo que hago en mi ordenador»/, 'said first in its log');
    assert.match(log, /n 2/, 'and the changed code ran');

    assert.equal((await post('/api/permissions/trust', { on: false })).status, 200);
    await writeFile(join(work, 'scripts', 'lib', 'n.mjs'), 'export const n = 3;\n');
    assert.equal((await post(`/api/routines/${r.id}/run`)).status, 200);
    const refused = await lastRun(2);
    assert.deepEqual([refused.status, refused.error], ['failed', 'code-changed'], 'trust off: it asks again');
  } finally { await app.close(); await cleanup(); }
});
