import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { Routines } from '../src/core/routines.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { seedOutsideSessions } from './outside-session.ts';
import { UNTIL_MS } from './until.ts';

// A routine is never saved with its project in a forbidden place (spec 6).
// Only temp folders: the home folder here is a temp one, never the machine's.

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', ...args], { cwd, stdio: 'pipe' }).toString();
const until = async (ok: () => boolean | Promise<boolean>) => { for (const end = Date.now() + UNTIL_MS; !(await ok()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 20)); assert.ok(await ok()); };
const DRAFT = { name: 'Informe', kind: 'ai', schedule: '0 9 * * 1-5', prompt: 'Resume lo de ayer' };

test('a routine is never saved in a forbidden place: «Crear», propose_routine, «Convertir en rutina» and the core; edits never move one; a normal folder and the home folder still go; one saved before stays', async () => {
  const t = await tempDir('battuta-routine-forbidden-');
  const base = await realpath(t.dir);
  const home = join(base, 'home');
  await mkdir(join(home, '.ssh', 'keys'), { recursive: true });
  const work = join(home, 'work', 'shop');
  await mkdir(work, { recursive: true });
  const links = join(base, 'links');
  await mkdir(links);
  await symlink(join(home, '.ssh'), join(links, 'to-ssh'));
  await symlink(join(home, '.ssh', 'keys'), join(links, 'to-keys'));
  // A repository in a versioned ~/.claude, with a worktree outside of it: its main folder counts.
  const repo = join(home, '.claude', 'repo');
  await mkdir(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const wt = join(base, 'wt-outside');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', wt);
  const refused = [join(home, '.ssh'), join(home, '.ssh', 'keys'), join(links, 'to-ssh'), join(links, 'to-keys'), join(home, '.SSH'), wt];

  // Saved before this check: a routine in ~/.ssh and a proposal waiting there.
  const data = join(base, 'data');
  await mkdir(data, { recursive: true });
  const old = { id: 'old-ssh', name: 'Vieja', projectPath: join(home, '.ssh'), kind: 'script', command: ['true'], schedule: '0 9 * * *', missed: 'skip', notify: 'problems', paused: false, createdAt: 1, lastCheck: Date.now() };
  const waiting = { id: 'p-ssh', sessionId: 'gone', projectPath: join(home, '.ssh', 'keys'), draft: DRAFT, createdAt: 1 };
  await writeFile(join(data, 'routines.json'), JSON.stringify({ version: 1, routines: [old], proposals: [waiting] }));
  // Two sessions brought from elsewhere: their routine proposals wait among the pending ones.
  const s1 = '00000000-0000-4000-8000-0000000000e5';
  const s2 = '00000000-0000-4000-8000-0000000000e6';
  const notes = join(home, 'work', 'notes');
  await mkdir(notes, { recursive: true });
  await seedOutsideSessions(data, [{ id: s1, cwd: work }, { id: s2, cwd: notes }]);

  const engine = new FakeEngine();
  const app = await createApp({ env: { HOME: home, BATTUTA_HOME: data, CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: join(home, 'Projects'), PATH: process.env.PATH }, port: 0, webRoot: base, engine });
  const url = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = async (path: string, body: unknown = {}) => { const r = await fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }); const text = await r.text(); return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : null }; };
    type View = { routines: { id: string; name: string; projectPath: string }[]; proposals: { id: string; sessionId: string; projectPath: string }[] };
    const view = async () => (await (await fetch(`${url}/api/routines`, { headers: h })).json()) as View;
    const forbidden = { status: 400, body: { error: 'forbidden' } };

    // One saved before stays as it was; a proposal waiting there is refused at «Crear» and stays on its card.
    assert.ok((await view()).routines.some((r) => r.id === 'old-ssh' && r.projectPath === old.projectPath));
    assert.deepEqual(await post('/api/routines/proposals/p-ssh/accept'), forbidden);
    assert.ok((await view()).proposals.some((p) => p.id === 'p-ssh'), 'still waiting');
    assert.equal((await view()).routines.length, 1, 'nothing created');

    // The core: no proposal and no routine there, in a subfolder, through a link, in another case, in a worktree of a forbidden repository.
    for (const projectPath of refused) {
      assert.equal(await app.routines.propose('s', projectPath, DRAFT), 'forbidden', projectPath);
      await assert.rejects(app.routines.add({ name: 'x', projectPath, kind: 'script', command: ['true'], schedule: '0 9 * * *', missed: 'skip', notify: 'problems' }), /forbidden/, projectPath);
    }
    assert.equal((await view()).routines.length, 1);

    // A normal folder, with Battuta's tool from a session brought from elsewhere: proposed and created.
    await post(`/api/sessions/${s1}/messages`, { text: 'propose one', mode: 'now' });
    const sid = s1;
    await until(async () => (await view()).proposals.some((p) => p.sessionId === sid));
    const pid = (await view()).proposals.find((p) => p.sessionId === sid)!.id;
    const made = await post(`/api/routines/proposals/${pid}/accept`);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.equal(made.body!.projectPath, work);
    assert.equal((await post('/api/routines/from-session', { sessionId: sid })).status, 200, '«Convertir en rutina» in a normal folder');

    // The home folder holds forbidden places but is not one: a routine there is saved.
    const atHome = await app.routines.propose('s-home', home, { ...DRAFT, name: 'En casa' });
    assert.equal(typeof atHome, 'object');
    const homeMade = await post(`/api/routines/proposals/${(atHome as { id: string }).id}/accept`);
    assert.equal(homeMade.status, 200, JSON.stringify(homeMade.body));
    assert.equal(homeMade.body!.projectPath, home);

    // An edit that moves a routine to a forbidden place is refused whole: ~/.ssh is not taken, nor the name with it.
    assert.equal((await post(`/api/routines/${made.body!.id as string}`, { name: 'Renombrada', projectPath: join(home, '.ssh') })).status, 400);
    assert.equal((await post(`/api/routines/${made.body!.id as string}`, { name: 'Renombrada' })).status, 204);
    const edited = (await view()).routines.find((r) => r.id === made.body!.id)!;
    assert.equal(edited.name, 'Renombrada');
    assert.equal(edited.projectPath, work);

    // A session whose folder became a link to ~/.ssh after it proposed: «Crear» refused, the tool says why, «Convertir en rutina» too.
    await post(`/api/sessions/${s2}/messages`, { text: 'propose one', mode: 'now' });
    const sid2 = s2;
    await until(async () => (await view()).proposals.some((p) => p.sessionId === sid2));
    await until(() => app.sessions.view(sid2)?.summary.state === 'idle');
    assert.equal((await post(`/api/sessions/${sid2}/close`)).status, 204);
    await rm(notes, { recursive: true });
    await symlink(join(home, '.ssh', 'keys'), notes);
    const pid2 = (await view()).proposals.find((p) => p.sessionId === sid2)!.id;
    const count = (await view()).routines.length;
    assert.deepEqual(await post(`/api/routines/proposals/${pid2}/accept`), forbidden);
    assert.ok((await view()).proposals.some((p) => p.id === pid2), 'its card stays');
    assert.equal((await view()).routines.length, count);
    const tool = engine.sessions.find((x) => x.opts.sessionId === sid2)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
    const said = await tool.run({ ...DRAFT, name: 'Otra' });
    assert.match(typeof said === 'string' ? said : said.text, /never touches/);
    const launches = engine.sessions.length;
    assert.deepEqual(await post('/api/routines/from-session', { sessionId: sid2 }), forbidden);
    assert.equal(engine.sessions.length, launches, 'the session was not resumed to propose it');

    // «Probar ahora una vez» opens a session there: 400 forbidden, not a bare 500.
    assert.deepEqual(await post(`/api/routines/proposals/${pid2}/try`), forbidden, '«Probar»');
    assert.equal(engine.sessions.length, launches, 'no session started');
  } finally {
    await app.close().catch(() => {});
    await t.cleanup();
  }
});

test('«Crear» twice at once with a slow look at the place: one routine and one not-found; refused, the proposal stays', async () => {
  const t = await tempDir('battuta-routine-race-');
  let banned = false;
  let looks = 0;
  const r = new Routines({
    home: t.dir, publish: () => {}, send: async () => {},
    runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }),
    // As slow as a call to git: the second «Crear» comes while the first still looks.
    placeForbidden: async () => { looks += 1; await new Promise((x) => setTimeout(x, 30)); return banned; },
  });
  await r.load();
  try {
    const p = await r.propose('s1', '/w/shop', DRAFT);
    assert.equal(typeof p, 'object');
    const pid = (p as { id: string }).id;
    const both = await Promise.allSettled([r.accept(pid), r.accept(pid)]);
    assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1, 'exactly one created');
    const lost = both.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    assert.equal((lost.reason as Error).message, 'not-found');
    assert.equal(r.view().routines.length, 1);
    assert.equal(r.view().proposals.length, 0);
    assert.equal(looks, 2, 'one look at propose, one at «Crear»');

    // The place became forbidden after it was proposed: refused, back on its card, nothing created.
    const q = (await r.propose('s1', '/w/notes', { ...DRAFT, name: 'Otra' })) as { id: string };
    banned = true;
    await assert.rejects(r.accept(q.id), /forbidden/);
    assert.deepEqual(r.view().proposals.map((x) => x.id), [q.id]);
    assert.equal(r.view().routines.length, 1);
    // Twice at once, refused: one says forbidden, the other not-found, and it stays once.
    const again = await Promise.allSettled([r.accept(q.id), r.accept(q.id)]);
    assert.deepEqual(again.map((x) => ((x as PromiseRejectedResult).reason as Error).message).sort(), ['forbidden', 'not-found']);
    assert.deepEqual(r.view().proposals.map((x) => x.id), [q.id]);
  } finally {
    await r.flush();
    await t.cleanup();
  }
});
