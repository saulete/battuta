import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RestartPrep, pendingAtRestart, type RestartPrepDeps, type RestartPrepView } from '../src/core/restart-prep.ts';
import { nameFrom } from '../src/shared/session-name.ts';
import type { SelfUpdateWait } from '../src/shared/api.ts';
import { until } from './until.ts';

/**
 * The prepared restart's wait: the gate, the lines, «No esperar», the end of the wait (asked on
 * the desktop, then on by itself; at once on a server), «Reiniciar ya», «Cancelar» and a restart that fails.
 */


function setup(o: { askAtDeadline?: boolean; work?: SelfUpdateWait[] } = {}) {
  let clock = 1_000_000;
  const log: string[] = [];
  let work: SelfUpdateWait[] = o.work ?? [];
  let closed = false;
  const views: RestartPrepView[] = [];
  const deps: RestartPrepDeps = {
    whatWorks: () => work,
    setClosed: (c) => { closed = c; log.push(c ? 'closed' : 'open'); },
    begin: async (id) => { log.push(`begin ${id}`); return work.filter((w) => w.kind !== 'routine').map((w) => w.id); },
    goes: async (id) => { log.push(`goes ${id}`); },
    cancelled: async (id) => { log.push(`cancelled ${id}`); },
    nameOf: (id) => `name of ${id}`,
    publish: (v) => views.push(v),
    newId: () => 'r1',
    askAtDeadline: o.askAtDeadline ?? true,
    maxWaitMs: 1000, askMarginMs: 500, pollMs: 2,
    now: () => clock,
  };
  const prep = new RestartPrep(deps);
  const ran: string[] = [];
  return {
    prep, log, views, ran,
    run: () => { ran.push('run'); log.push('run'); },
    setWork: (w: SelfUpdateWait[]) => { work = w; },
    tick: (ms: number) => { clock += ms; },
    closed: () => closed,
  };
}

const working = (id: string, kind: SelfUpdateWait['kind'] = 'working'): SelfUpdateWait => ({ kind, id, name: id.toUpperCase(), n: 1 });

test('nothing working: it closes the gate, writes the restart and runs it at once', async () => {
  const s = setup();
  assert.equal(await s.prep.prepare('relaunch', s.run), 'ok');
  await until(() => s.ran.length === 1, 'the restart');
  assert.deepEqual(s.log, ['closed', 'begin r1', 'goes r1', 'run']);
  assert.equal(s.prep.view().phase, 'restarting');
});

test('it waits for what works, shows the stopped ones, and goes when all stopped; a second prepare is refused', async () => {
  const s = setup({ work: [working('a'), working('b'), working('rut', 'routine')] });
  await s.prep.prepare('relaunch', s.run);
  assert.equal(await s.prep.prepare('relaunch', s.run), 'in-progress');
  assert.deepEqual(s.prep.view().rows.map((r) => [r.id, r.kind, r.state]), [['a', 'session', 'working'], ['b', 'session', 'working'], ['rut', 'routine', 'working']]);
  s.setWork([working('b'), working('rut', 'routine')]);
  await until(() => s.prep.view().rows.find((r) => r.id === 'a')?.state === 'stopped', 'a stopped');
  assert.equal(s.ran.length, 0);
  s.setWork([]);
  await until(() => s.ran.length === 1, 'the restart');
});

test('«No esperar» lets a line go; one that is not a line of the wait is refused', async () => {
  const s = setup({ work: [working('a'), working('b', 'asking')] });
  await s.prep.prepare('relaunch', s.run);
  assert.equal(s.prep.skip('otra'), false);
  assert.equal(s.prep.skip('a'), true);
  assert.equal(s.ran.length, 0);
  assert.equal(s.prep.skip('b'), true);
  await until(() => s.ran.length === 1, 'the restart');
});

test('a background or scheduled task: background tasks are waited for, scheduled ones are not', async () => {
  const s = setup({ work: [working('a', 'crons')] });
  await s.prep.prepare('relaunch', s.run);
  await until(() => s.ran.length === 1, 'the restart, without waiting for a /loop');
  const t = setup({ work: [working('b', 'tasks')] });
  await t.prep.prepare('relaunch', t.run);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(t.ran.length, 0);
  assert.equal(t.prep.view().rows[0]!.state, 'tasks');
  await t.prep.cancel();
});

test('desktop: at the end of the wait it asks; nobody answers, and after the margin it restarts by itself', async () => {
  const s = setup({ work: [working('a')] });
  await s.prep.prepare('relaunch', s.run);
  s.tick(1000);
  await until(() => s.prep.view().phase === 'asking', 'the question');
  assert.equal(s.ran.length, 0);
  assert.ok(s.prep.view().goesAt);
  s.tick(499);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.ran.length, 0);
  s.tick(1);
  await until(() => s.ran.length === 1, 'the restart nobody answered');
});

test('«Esperar más» after it asked gives another full wait', async () => {
  const s = setup({ work: [working('a')] });
  await s.prep.prepare('relaunch', s.run);
  s.tick(1000);
  await until(() => s.prep.view().phase === 'asking', 'the question');
  assert.equal(s.prep.waitMore(), true);
  assert.equal(s.prep.view().phase, 'waiting');
  s.tick(999);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.prep.view().phase, 'waiting');
  await s.prep.cancel();
});

test('server: at the end of the wait it restarts without asking', async () => {
  const s = setup({ askAtDeadline: false, work: [working('a')] });
  await s.prep.prepare('server-restart', s.run);
  s.tick(1000);
  await until(() => s.ran.length === 1, 'the restart');
});

test('«Reiniciar ya» restarts with what still works; «Cancelar» opens the gate and tells the sessions', async () => {
  const s = setup({ work: [working('a')] });
  await s.prep.prepare('relaunch', s.run);
  assert.equal(await s.prep.restartNow(), true);
  assert.deepEqual(s.log.slice(-2), ['goes r1', 'run']);
  const t = setup({ work: [working('a')] });
  await t.prep.prepare('relaunch', t.run);
  assert.equal(await t.prep.cancel(), true);
  assert.equal(t.closed(), false);
  assert.deepEqual(t.log.slice(-2), ['open', 'cancelled r1']);
  assert.equal(t.prep.view().phase, 'idle');
  assert.equal(await t.prep.cancel(), false);
});

test('a restart that fails is as if cancelled: the gate opens and nothing stays marked', async () => {
  const s = setup();
  await s.prep.prepare('relaunch', () => { throw new Error('no'); });
  await until(() => s.log.includes('cancelled r1'), 'cancelled');
  assert.equal(s.closed(), false);
  assert.equal(s.prep.view().phase, 'idle');
});

test('Battuta stopping during the wait: nothing is written nor run, even when what worked ends', async () => {
  const s = setup({ work: [working('a')] });
  await s.prep.prepare('relaunch', s.run);
  s.prep.stop();
  s.setWork([]);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!s.log.includes('goes r1'));
  assert.equal(s.ran.length, 0);
  assert.equal(s.prep.view().phase, 'idle');
});

test('Battuta stopping after the restart was written but before it ran: it is undone', async () => {
  const log: string[] = [];
  let written: () => void = () => {};
  const prep = new RestartPrep({
    whatWorks: () => [], setClosed: () => {}, begin: async () => [],
    goes: () => new Promise<void>((r) => { written = () => { log.push('goes'); r(); }; }), cancelled: async (id) => { log.push(`cancelled ${id}`); },
    nameOf: () => null, publish: () => {}, newId: () => 'r5', askAtDeadline: true, pollMs: 2,
  });
  await prep.prepare('relaunch', () => { log.push('run'); });
  await until(() => prep.view().phase === 'restarting', 'going ahead');
  prep.stop();
  written();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(log, ['cancelled r5', 'goes']);
});

test('a deploy prepares with its own wait, without asking and without marking those waiting for the user', async () => {
  let clock = 0;
  let asked: { markAsking: boolean } | null = null;
  const ran: string[] = [];
  const prep = new RestartPrep({
    whatWorks: () => [working('a')], setClosed: () => {}, begin: async (_id, o) => { asked = o; return ['a']; },
    goes: async () => {}, cancelled: async () => {}, nameOf: () => null, publish: () => {}, newId: () => 'r3',
    askAtDeadline: true, maxWaitMs: 1000, pollMs: 2, now: () => clock,
  });
  await prep.prepare('drain', () => { ran.push('run'); }, { maxWaitMs: 50, askAtDeadline: false, markAsking: false });
  assert.deepEqual(asked, { markAsking: false, kind: 'drain' });
  assert.equal(prep.view().deadline, 50);
  clock = 50;
  await until(() => ran.length === 1, 'cut at its own deadline, without asking');
});

test('a deploy adopts the restart being prepared: no question, its own deadline at the latest, its run', async () => {
  const s = setup({ work: [working('a')] });
  await s.prep.prepare('relaunch', s.run);
  const deploy: string[] = [];
  assert.equal(s.prep.adopt(() => { deploy.push('deploy'); }, 100), true);
  assert.equal(s.prep.view().kind, 'drain');
  s.tick(100);
  await until(() => deploy.length === 1, 'the deploy’s run, without asking');
  assert.equal(s.ran.length, 0, 'not the relaunch');
  const idle = setup();
  assert.equal(idle.prep.adopt(() => {}, 100), false, 'nothing being prepared: nothing to adopt');
});

test('whoever waits on it hears when it ends without running: cancelled, stopped, or its run failed after starting', async () => {
  for (const end of ['cancel', 'stop'] as const) {
    const s = setup({ work: [working('a')] });
    let aborted = 0;
    await s.prep.prepare('drain', s.run, { onAbort: () => { aborted++; } });
    if (end === 'cancel') await s.prep.cancel(); else s.prep.stop();
    assert.equal(aborted, 1, end);
  }
  const s = setup();
  await s.prep.prepare('update', s.run);
  await until(() => s.ran.length === 1, 'the update started');
  assert.equal(await s.prep.failed(), true);
  assert.equal(s.closed(), false, 'the gate opens');
  assert.equal(s.log.at(-1), 'cancelled r1', 'the sessions are told to go on, and nothing stays marked');
  assert.equal(s.prep.view().phase, 'idle');
});

test('cancelled while the sessions are being told: no wait is left running behind', async () => {
  const s = setup({ work: [working('a')] });
  let told: (ids: string[]) => void = () => {};
  const prep = new RestartPrep({
    whatWorks: () => [working('a')], setClosed: () => {}, begin: () => new Promise((r) => { told = r; }),
    goes: async () => { s.log.push('goes'); }, cancelled: async () => { s.log.push('cancelled'); }, nameOf: () => null,
    publish: () => {}, newId: () => 'r9', askAtDeadline: true, pollMs: 2,
  });
  const preparing = prep.prepare('relaunch', s.run);
  await prep.cancel();
  told(['a']);
  assert.equal(await preparing, 'ok');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(prep.view().phase, 'idle');
  assert.deepEqual(s.log.filter((x) => x === 'goes' || x === 'cancelled'), ['cancelled']);
});

test('the marked session that was waiting for the user is followed on every look', async () => {
  const followed: string[] = [];
  const prep = new RestartPrep({
    whatWorks: () => [working('a', 'asking')], setClosed: () => {}, begin: async () => ['a'],
    goes: async () => {}, cancelled: async () => {}, nameOf: () => null, follow: (id) => followed.push(id),
    publish: () => {}, newId: () => 'r7', askAtDeadline: true, pollMs: 2,
  });
  await prep.prepare('relaunch', () => {});
  await until(() => followed.length >= 2, 'two looks');
  assert.ok(followed.every((id) => id === 'r7'));
  await prep.cancel();
});

test('what a restart loses: proposals of sessions, skills and recipes, named as their cards, only of modules on, oldest first', () => {
  const skill = (id: string, name: string, at: number, recipe = false) => ({ id, sessionId: 's2', createdAt: at, draft: { name, description: 'D', instructions: 'I', replaces: false, ...(recipe ? { recipe: { title: 'Informe semanal', fields: [], needsFiles: false, modelMayUse: false } } : {}) } });
  const sessions = [
    { id: 'c1', sessionId: 's1', projectPath: '/p', createdAt: 3, draft: { prompt: 'Haz los textos', name: 'textos' } },
    { id: 'c2', sessionId: 's1', projectPath: '/p', createdAt: 1, draft: { prompt: 'Revisa la portada del informe' } },
  ];
  const skills = [skill('k1', 'resumen', 2), skill('k2', 'informe-semanal', 4, true)];
  const names: Record<string, string> = { s1: 'Uno', s2: 'Dos' };
  const all = pendingAtRestart({ sessions, skills, library: true, recipes: true, sessionName: (id) => names[id] ?? null });
  assert.deepEqual(all.map((p) => [p.id, p.sessionName, p.name]), [
    ['c2', 'Uno', nameFrom('Revisa la portada del informe')], ['k1', 'Dos', '/battuta:resumen'], ['c1', 'Uno', 'textos'], ['k2', 'Dos', 'Informe semanal'],
  ]);
  assert.deepEqual(pendingAtRestart({ sessions, skills, library: true, recipes: false, sessionName: () => null }).map((p) => p.id), ['c2', 'k1', 'c1'], 'Recetas off');
  assert.deepEqual(pendingAtRestart({ sessions, skills, library: false, recipes: true, sessionName: () => null }).map((p) => [p.id, p.sessionName]), [['c2', 's1'], ['c1', 's1']], 'Biblioteca off; a session without a name: its id');
});

test('the view says which waiting proposals would be lost, also before anything is prepared, and follows their changes', async () => {
  let pending = [{ id: 'p1', sessionId: 'a', sessionName: 'A', name: 'textos' }];
  const views: RestartPrepView[] = [];
  const prep = new RestartPrep({
    whatWorks: () => [working('a')], setClosed: () => {}, begin: async () => ['a'],
    goes: async () => {}, cancelled: async () => {}, nameOf: () => null, pending: () => pending,
    publish: (v) => views.push(v), newId: () => 'r8', askAtDeadline: true, pollMs: 2,
  });
  assert.deepEqual(prep.view().proposals, pending, 'idle: a confirmation reads it');
  await prep.prepare('relaunch', () => {});
  assert.deepEqual(prep.view().proposals, pending);
  pending = [];
  await until(() => views.at(-1)?.proposals.length === 0, 'published again');
  await prep.cancel();
});
