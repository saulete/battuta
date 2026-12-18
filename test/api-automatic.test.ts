import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, utimes, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

test('«Borrar las automáticas»: stopped automatic sessions of the project go to the trash and come back; nothing else is touched', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const claude = join(dir, 'claude');
  const proj = join(claude, 'projects', '-work');
  await mkdir(proj, { recursive: true });
  // The registry folder is there (with nobody): without it, deleting cannot tell.
  await mkdir(join(claude, 'sessions'), { recursive: true });
  const L = (o: Record<string, unknown>) => JSON.stringify(o);
  const auto = '5a5a5a5a-0000-4000-8000-000000000001';
  const human = '5a5a5a5a-0000-4000-8000-000000000002';
  await writeFile(join(proj, `${auto}.jsonl`), L({ type: 'user', uuid: 'u', cwd: work, entrypoint: 'sdk-cli', message: { role: 'user', content: 'Informe nocturno' } }) + '\n');
  await writeFile(join(proj, `${human}.jsonl`), L({ type: 'user', uuid: 'u', cwd: work, entrypoint: 'cli', message: { role: 'user', content: 'Hola' } }) + '\n');
  const old = new Date(Date.now() - 60_000);
  for (const id of [auto, human]) await utimes(join(proj, `${id}.jsonl`), old, old);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const pid = ((await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[]).find((p) => p.path === work)!.id;
    const r = (await (await fetch(`${base}/api/projects/${pid}/automatic/remove`, { method: 'POST', headers: h, body: JSON.stringify({ ids: [auto, human] }) })).json()) as { trashed: string[]; skipped: Record<string, number> };
    assert.deepEqual(r.skipped, {}, 'one that is not automatic is not a candidate, not a skip');
    assert.equal(r.trashed.length, 1, 'only the automatic one');
    assert.equal(await stat(join(proj, `${auto}.jsonl`)).then(() => true, () => false), false);
    assert.equal(await stat(join(proj, `${human}.jsonl`)).then(() => true, () => false), true);
    assert.equal((await fetch(`${base}/api/trash/${r.trashed[0]}/restore`, { method: 'POST', headers: h, body: '{}' })).status, 200);
    assert.equal(await stat(join(proj, `${auto}.jsonl`)).then(() => true, () => false), true, 'back with Deshacer');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('«Borrar las automáticas» over HTTP for runs of a routine: what was left is counted by why', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const claude = join(dir, 'claude');
  const proj = join(claude, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(proj, { recursive: true });
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const run = '5b5b5b5b-0000-4000-8000-000000000001';
  const t = Date.now() - 40 * 864e5;
  await writeFile(join(proj, `${run}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u', cwd: work, entrypoint: 'sdk-ts', message: { role: 'user', content: 'Informe' } }) + '\n');
  await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [{
    id: run, projectPath: work, cwd: work, name: 'Informe', nameSource: 'user', permissionMode: 'default', status: 'closed', origin: 'routine', routineId: 'r1',
    totalCostUsd: 0, createdAt: t, updatedAt: t, closedAt: t,
  }] }));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const pid = ((await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[]).find((p) => p.path === work)!.id;
    const remove = async () => (await (await fetch(`${base}/api/projects/${pid}/automatic/remove`, { method: 'POST', headers: h, body: JSON.stringify({ ids: [run] }) })).json()) as { trashed: string[]; skipped: Record<string, number> };
    // No registry folder: cannot tell whether a process has it.
    assert.deepEqual(await remove(), { trashed: [], skipped: { unknown: 1 } });
    await mkdir(join(claude, 'sessions'), { recursive: true });
    // The trash cannot note it down: its own reason, not «an error».
    await rm(join(home, 'trash.json'), { force: true });
    await mkdir(join(home, 'trash.json', 'x'), { recursive: true });
    assert.deepEqual(await remove(), { trashed: [], skipped: { unsaved: 1 } });
    assert.equal(await stat(join(proj, `${run}.jsonl`)).then(() => true, () => false), true, 'still in its place');
    await rm(join(home, 'trash.json'), { recursive: true });
    const ok = await remove();
    assert.equal(ok.trashed.length, 1);
    assert.deepEqual(ok.skipped, {});
  } finally {
    await app.close();
    await cleanup();
  }
});
