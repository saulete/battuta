import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { trustProjectRepoIn } from './repo-trust-helper.ts';
import { seedOutsideSession } from './outside-session.ts';
import { until } from './until.ts';

/**
 * An AI routine with the default of new routines, «si falla, pregunta o deja algo nuevo» (spec 6),
 * with the fake engine: a run that left a file keeps its session in Te toca; one that left nothing
 * is seen as soon as its look ends.
 */
test('an AI run that left a file waits in Te toca; one that left nothing does not', async () => {
  const { dir, cleanup } = await tempDir();
  const proj = await realpath(await mkdir(join(dir, 'proyecto'), { recursive: true }).then(() => join(dir, 'proyecto')));
  const engine = new FakeEngine({ turns: {
    'propose both': [
      { propose: { name: 'informe', kind: 'ai', schedule: '0 7 * * *', prompt: 'escribe el informe' } },
      { propose: { name: 'mira', kind: 'ai', schedule: '0 8 * * *', prompt: 'solo mira' } },
    ],
    'escribe el informe': [{ files: { [join(proj, 'informe-2026-11-13.md')]: Buffer.from('# Hoy').toString('base64') } }, { text: 'Dejé informe-2026-11-13.md.' }],
    'solo mira': [{ text: 'Todo en orden, nada que dejar.' }],
  } });
  const sid = '00000000-0000-4000-8000-0000000000d1';
  await seedOutsideSession(join(dir, 'home'), proj, sid);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  try {
    await app.sessions.send(sid, 'propose both', 'now');
    await until(() => app.routines.view().proposals.length === 2);
    // The tool the session gets says the default notice, and that only the person changes it.
    const { ROUTINE_NOTIFY_NOTE } = await import('../src/core/routines.ts');
    const tool = engine.sessions.find((x) => x.opts.sessionId === sid)!.opts.tools!.find((t) => t.name === 'propose_routine')!;
    assert.ok(tool.description.includes(ROUTINE_NOTIFY_NOTE));
    const made: Awaited<ReturnType<typeof app.routines.accept>>[] = [];
    for (const p of [...app.routines.view().proposals]) made.push(await app.routines.accept(p.id));
    assert.deepEqual(made.map((r) => r.notify), ['files', 'files']);
    await until(() => app.sessions.view(sid)?.summary.state === 'idle');
    const finished = async (name: string) => {
      const run = await app.routines.runNow(made.find((r) => r.name === name)!.id);
      await until(() => { const x = app.routines.run(run.id)!; return x.status === 'ok' && x.said !== undefined; });
      return app.routines.run(run.id)!;
    };
    const report = await finished('informe');
    assert.deepEqual(report.files?.map((f) => f.path), ['informe-2026-11-13.md']);
    // Given the time a «solo si falla» run takes to be seen: still unseen, still in Te toca.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(app.sessions.view(report.sessionId!)!.summary.unseen, true, 'it left something: it waits');
    const quiet = await finished('mira');
    assert.equal(quiet.files, undefined);
    await until(() => app.sessions.view(quiet.sessionId!)!.summary.unseen === false);
    // The routine changed to «solo si falla o pregunta» afterwards: the run that already ended keeps
    // its card, also when its session changes again (renamed here).
    await app.routines.update(made.find((r) => r.name === 'informe')!.id, { notify: 'problems' });
    await app.sessions.rename(report.sessionId!, 'informe de hoy');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(app.sessions.view(report.sessionId!)!.summary.unseen, true, 'it ended under «si deja algo nuevo»');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('an AI run in its own worktree that left a file stays open, also after the routine changes to «solo si falla»', async () => {
  const { dir, cleanup } = await tempDir();
  const proj = await realpath(await mkdir(join(dir, 'proyecto'), { recursive: true }).then(() => join(dir, 'proyecto')));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: proj, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  await writeFile(join(proj, '.gitignore'), 'informes/\n.claude/\n');
  git('add', '.'); git('commit', '-qm', 'a');
  const engine = new FakeEngine({ turns: {
    'propose wt': [{ propose: { name: 'informe-wt', kind: 'ai', schedule: '0 7 * * *', prompt: 'informe en tu worktree', where: 'worktree' } }],
    'informe en tu worktree': [{ files: { 'informes/informe-2026-11-13.md': Buffer.from('# Hoy').toString('base64') } }, { text: 'Dejé informes/informe-2026-11-13.md.' }],
  } });
  const wtSid = '00000000-0000-4000-8000-0000000000d2';
  await seedOutsideSession(join(dir, 'home'), proj, wtSid);
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  try {
    // A repository made by hand: its person trusts it before its routine runs in a worktree.
    await trustProjectRepoIn(app, proj);
    await app.sessions.send(wtSid, 'propose wt', 'now');
    await until(() => app.routines.view().proposals.length === 1);
    const routine = await app.routines.accept(app.routines.view().proposals[0]!.id);
    assert.equal(routine.notify, 'files');
    const started = await app.routines.runNow(routine.id);
    await until(() => { const x = app.routines.run(started.id)!; return x.status === 'ok' && x.said !== undefined; });
    const run = app.routines.run(started.id)!;
    assert.ok(run.worktree, 'it ran in a worktree');
    assert.deepEqual(run.files?.map((f) => f.path), ['informes/informe-2026-11-13.md']);
    await new Promise((r) => setTimeout(r, 200));
    const open = () => app.sessions.view(run.sessionId!)!.summary;
    assert.equal(open().status, 'open', 'it left something: someone will look at it');
    assert.equal(open().unseen, true);
    await app.routines.update(routine.id, { notify: 'problems' });
    await app.sessions.rename(run.sessionId!, 'informe de hoy');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(open().status, 'open', 'not closed by the new setting');
    assert.equal(open().unseen, true);
  } finally {
    await app.close();
    await cleanup();
  }
});
