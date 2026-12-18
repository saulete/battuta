import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile, readFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir, worktreeLetGo } from './helpers.ts';
import { trustProjectRepoIn } from './repo-trust-helper.ts';
import { seedOutsideSession } from './outside-session.ts';
import { until } from './until.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

/** A script that writes today's report and some noise, prints what it did and names only the report. */
const REPORT = 'const fs=require("fs");fs.mkdirSync("informes",{recursive:true});fs.writeFileSync("informes/informe-2026-11-04.md","# Hoy");fs.writeFileSync("ruido.txt","otro programa");console.log("3 pedidos nuevos");console.log("Escrito informes/informe-2026-11-04.md")';
const FAILS = 'require("fs").writeFileSync("a-medias.csv","x");console.error("Sin conexión con el servidor");process.exit(1)';

test('each run keeps what it said and left: a script\'s named files and last lines, a failed one too, an AI run\'s files and last message, a worktree run against its folder', async () => {
  const { dir, cleanup } = await tempDir();
  const proj = await realpath(await mkdir(join(dir, 'proyecto'), { recursive: true }).then(() => join(dir, 'proyecto')));
  git(proj, 'init', '-q', '-b', 'main');
  await writeFile(join(proj, 'a.txt'), 'a\n');
  // Reports go to a folder the repository ignores: a worktree that only left one stays clean.
  await writeFile(join(proj, '.gitignore'), 'informes/\n.claude/\n');
  git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'a');
  const script = (name: string, code: string, where = 'main') => [{ propose: { name, kind: 'script', schedule: '0 6 * * *', command: [process.execPath, '-e', code], where, tested: 'ok' } }];
  const engine = new FakeEngine({ turns: {
    'propose report': script('informe', REPORT),
    'propose fails': script('falla', FAILS),
    'propose wt': script('en-worktree', 'require("fs").writeFileSync("salida.txt","x");console.log("salida.txt escrito")', 'worktree'),
    'propose ai': [{ propose: { name: 'resumen', kind: 'ai', schedule: '0 7 * * *', prompt: 'haz el resumen' } }],
    'propose ai wt': [{ propose: { name: 'resumen-wt', kind: 'ai', schedule: '0 8 * * *', prompt: 'haz el resumen en tu worktree', where: 'worktree', notify: 'problems' } }],
    // A relative path is the session's folder: the run's own worktree.
    'haz el resumen en tu worktree': [{ files: { 'informes/resumen-wt.md': Buffer.from('# Resumen').toString('base64') } }, { text: 'Dejé informes/resumen-wt.md.' }],
    'haz el resumen': [{ files: { [join(proj, 'docs', 'resumen-2026-11-04.md')]: Buffer.from('# Resumen').toString('base64') } }, { text: 'Dejé el resumen en docs/resumen-2026-11-04.md: tres correos importantes.' }],
  } });
  const home = join(dir, 'home');
  const sid = '00000000-0000-4000-8000-0000000000d3';
  await seedOutsideSession(home, proj, sid);
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    // A repository made by hand: its person trusts it before a routine runs in a worktree.
    await trustProjectRepoIn(app, proj);
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    type Run = { id: string; status: string; worktree?: string; files?: { path: string }[]; said?: string };
    type View = { routines: { id: string; name: string; runs: Run[] }[]; proposals: { id: string; draft: { name: string } }[]; attention: Run[] };
    await post(`/api/sessions/${sid}/messages`, { text: 'propose report', mode: 'now' });
    const create = async (msg: string | null, name: string) => {
      if (msg) { await until(async () => app.sessions.view(sid)?.summary.state === 'idle'); await post(`/api/sessions/${sid}/messages`, { text: msg, mode: 'now' }); }
      await until(async () => (await get<View>('/api/routines')).proposals.some((p) => p.draft.name === name));
      const pid = (await get<View>('/api/routines')).proposals.find((p) => p.draft.name === name)!.id;
      return ((await (await post(`/api/routines/proposals/${pid}/accept`, {})).json()) as { id: string }).id;
    };
    const runOf = async (rid: string) => {
      const { id } = (await (await post(`/api/routines/${rid}/run`)).json()) as { id: string };
      let run: Run | undefined;
      await until(async () => { run = (await get<View>('/api/routines')).routines.find((r) => r.id === rid)!.runs.find((x) => x.id === id); return !!run && run.status !== 'running' && run.said !== undefined; });
      return run!;
    };

    // The session is asked for that: a script ends saying what it did and the files it wrote, dated if each run is a new one.
    // Its process starts once the folder was looked at again, right before the spawn.
    await until(async () => engine.sessions.length > 0);
    const opts = engine.sessions[0]!.opts;
    for (const text of [opts.startContext ?? '', opts.tools?.find((x) => x.name === 'propose_routine')?.description ?? '']) {
      assert.match(text, /printing, in a line or two, what it did and the path of each file it wrote/);
      assert.match(text, /put the date in its name/);
    }

    // A script: what it names wins over the noise it (or another program) wrote at the same time.
    const report = await runOf(await create(null, 'informe'));
    assert.equal(report.status, 'ok');
    assert.deepEqual(report.files?.map((f) => f.path), ['informes/informe-2026-11-04.md']);
    assert.equal(report.said, '3 pedidos nuevos\nEscrito informes/informe-2026-11-04.md');

    // A failed one: «falló · dejó …», with what it printed to stderr.
    const failed = await runOf(await create('propose fails', 'falla'));
    assert.equal(failed.status, 'failed');
    assert.deepEqual(failed.files?.map((f) => f.path), ['a-medias.csv']);
    assert.equal(failed.said, 'Sin conexión con el servidor');
    assert.ok((await get<View>('/api/routines')).attention.some((x) => x.id === failed.id && x.files?.length === 1), 'Te toca has it too');

    // In its own worktree: relative to that folder, looked at before the worktree's rule.
    const wt = await runOf(await create('propose wt', 'en-worktree'));
    assert.deepEqual(wt.files?.map((f) => f.path), ['salida.txt']);
    assert.equal(await readFile(join(wt.worktree!, 'salida.txt'), 'utf8'), 'x');

    // An AI run: its last message is what it said; the file it wrote is what it left.
    const ai = await runOf(await create('propose ai', 'resumen'));
    assert.equal(ai.status, 'ok');
    assert.equal(ai.said, 'Dejé el resumen en docs/resumen-2026-11-04.md: tres correos importantes.');
    assert.deepEqual(ai.files?.map((f) => f.path), ['docs/resumen-2026-11-04.md']);

    // An AI run in its own worktree that went fine: looked at first, then its session closes and the
    // worktree, clean (the report is ignored) and merged, is let go.
    const aiWt = await runOf(await create('propose ai wt', 'resumen-wt'));
    assert.equal(aiWt.status, 'ok');
    assert.ok(aiWt.worktree, 'it ran in a worktree');
    assert.deepEqual(aiWt.files?.map((f) => f.path), ['informes/resumen-wt.md']);
    assert.equal(aiWt.said, 'Dejé informes/resumen-wt.md.');
    await until(() => worktreeLetGo(home, aiWt.worktree!), 'its worktree is let go');
  } finally {
    await app.close();
    await cleanup();
  }
});
