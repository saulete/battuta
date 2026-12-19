import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rename, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const exists = (p: string) => stat(p).then(() => true, () => false);
const L = (o: Record<string, unknown>) => JSON.stringify(o);

test('«Borrar…» on an outside session: only a stopped one, checked on the server at that moment; to the trash and back', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const claude = join(dir, 'claude');
  const proj = join(claude, 'projects', '-work');
  const reg = join(claude, 'sessions');
  const elsewhere = join(dir, 'elsewhere');
  await mkdir(proj, { recursive: true });
  await mkdir(reg, { recursive: true });
  await mkdir(elsewhere, { recursive: true });
  const id = (n: number) => `6e6e6e6e-0000-4000-8000-00000000000${n}`;
  const [stopped, live, recent, race, linked] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];
  const transcript = (folder: string, sid: string, text: string) =>
    writeFile(join(folder, `${sid}.jsonl`), [L({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, entrypoint: 'claude-vscode', message: { role: 'user', content: text } }), L({ type: 'assistant', uuid: 'a', parentUuid: 'u', cwd: work, message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Hecho' }] } })].join('\n') + '\n');
  for (const [sid, text] of [[stopped, 'Vieja del IDE'], [live, 'Abierta en el IDE'], [recent, 'Recién escrita'], [race, 'La retoman ahora']] as const) await transcript(proj, sid, text);
  // What Claude Code keeps next to a transcript: a folder with the same id (subagents, tool results).
  await mkdir(join(proj, stopped, 'subagents'), { recursive: true });
  await writeFile(join(proj, stopped, 'subagents', 'agent-1.jsonl'), '{}\n');
  // A project folder that is a link to somewhere else: never moved from there.
  await mkdir(join(elsewhere, 'p'), { recursive: true });
  await transcript(join(elsewhere, 'p'), linked, 'Por un enlace');
  await symlink(join(elsewhere, 'p'), join(claude, 'projects', '-linked'));
  const old = new Date(Date.now() - 60_000);
  for (const sid of [stopped, live, recent, race]) await utimes(join(proj, `${sid}.jsonl`), old, old);
  await utimes(join(elsewhere, 'p', `${linked}.jsonl`), old, old);
  // An idle process still counts: a live session is never deleted.
  await writeFile(join(reg, `${process.pid}.json`), L({ pid: process.pid, sessionId: live, cwd: work, status: 'idle', entrypoint: 'claude-vscode', startedAt: Date.now() }));

  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const remove = async (sid: string) => { const r = await post(`/api/external/${sid}/remove`); return { status: r.status, body: (await r.json()) as { error?: string; trashId?: string } }; };

    // The page saw the race one with no process.
    assert.equal(((await (await fetch(`${base}/api/external/${race}`, { headers: h })).json()) as { view: { alive: boolean } }).view.alive, false);

    const [a, b, c, d, e] = await Promise.all([
      remove(stopped),
      remove(live),
      (async () => {
        const pending = remove(recent);
        // Something writes to it without being in the registry (a process that never registered).
        await new Promise((r) => setTimeout(r, 1000));
        await writeFile(join(proj, `${recent}.jsonl`), L({ type: 'user', uuid: 'v', cwd: work, message: { role: 'user', content: 'más' } }) + '\n', { flag: 'a' });
        return pending;
      })(),
      (async () => {
        const pending = remove(race);
        // Between the page and the click (here, between the two readings) the IDE takes it up again.
        await new Promise((r) => setTimeout(r, 1000));
        await writeFile(join(reg, `${process.ppid}.json`), L({ pid: process.ppid, sessionId: race, cwd: work, status: 'busy', entrypoint: 'claude-vscode', startedAt: Date.now() }));
        return pending;
      })(),
      remove(linked),
      // While it is being checked, «Seguir en Battuta» waits its turn: never both.
      (async () => { await new Promise((r) => setTimeout(r, 300)); const r = await post(`/api/external/${stopped}/adopt`, {}); assert.deepEqual([r.status, ((await r.json()) as { error: string }).error], [409, 'deleting']); })(),
    ]);
    assert.deepEqual([b.status, b.body.error], [409, 'live'], 'live: refused');
    assert.deepEqual([c.status, c.body.error], [409, 'writing'], 'transcript written a moment ago: refused');
    assert.deepEqual([d.status, d.body.error], [409, 'live'], 'became live meanwhile: refused');
    assert.equal(e.status, 403, 'only inside Claude Code’s projects folder');
    for (const sid of [live, recent, race]) assert.equal(await exists(join(proj, `${sid}.jsonl`)), true, 'refused ones untouched');
    assert.equal(await exists(join(elsewhere, 'p', `${linked}.jsonl`)), true);

    assert.equal(a.status, 200);
    assert.ok(a.body.trashId);
    assert.equal(await exists(join(proj, `${stopped}.jsonl`)), false);
    assert.equal(await exists(join(proj, stopped)), false, 'its folder goes with it');
    assert.equal((await fetch(`${base}/api/external/${stopped}`, { headers: h })).status, 404);
    assert.equal(((await (await fetch(`${base}/api/external`, { headers: h })).json()) as { id: string }[]).some((x) => x.id === stopped), false, 'gone from the list at once');
    const trash = (await (await fetch(`${base}/api/trash`, { headers: h })).json()) as { id: string; kind: string; name: string; outside: boolean }[];
    assert.deepEqual(trash.map((x) => [x.id, x.kind, x.name, x.outside]), [[a.body.trashId, 'session', 'Vieja del IDE', true]]);
    assert.equal((await remove(id(9))).status, 404, 'unknown');

    // Deshacer: back where it was, with its folder, and outside again (not Battuta's).
    const back = await post(`/api/trash/${a.body.trashId}/restore`);
    assert.equal(back.status, 200);
    assert.deepEqual(await back.json(), { id: null });
    assert.match(await readFile(join(proj, `${stopped}.jsonl`), 'utf8'), /Vieja del IDE/);
    assert.equal(await readFile(join(proj, stopped, 'subagents', 'agent-1.jsonl'), 'utf8'), '{}\n');
    assert.equal(((await (await fetch(`${base}/api/external`, { headers: h })).json()) as { id: string }[]).some((x) => x.id === stopped), true, 'listed again at once');
    assert.deepEqual(((await (await fetch(`${base}/api/sessions`, { headers: h })).json()) as unknown[]), [], 'not adopted by restoring');

    // One of Battuta's own: not an outside session.
    const created = await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' });
    const { id: ours } = (await created.json()) as { id: string };
    assert.equal((await remove(ours)).status, 404);
    // No registry folder: «cannot tell», never «no process». Battuta's look at the registry every
    // 2 seconds has its files open for a moment, and Windows refuses to rename a folder then (EPERM):
    // the rename is tried again until that look is done.
    await until(() => rename(reg, `${reg}-away`).then(() => true, (e: NodeJS.ErrnoException) => {
      if (e.code === 'EPERM' && process.platform === 'win32') return false;
      throw e;
    }), 'the registry folder free of the look at it');
    const noRegistry = await remove(stopped);
    assert.deepEqual([noRegistry.status, noRegistry.body.error], [409, 'unknown']);
    assert.equal(await exists(join(proj, `${stopped}.jsonl`)), true);
  } finally {
    await app.close();
    await cleanup();
  }
});
