import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Routines } from '../src/core/routines.ts';
import type { CodeView } from '../src/core/routine-code.ts';
import { tempDir } from './helpers.ts';

/**
 * «Confiar en lo que hago en mi ordenador» and a script routine's code (spec 6): with the person's
 * setting on, through its one door, a code that changed, a routine with no print yet, or a move by
 * hand does not stop the run: the code as it is is bound and the run's log says why. Off, as before:
 * the run waits for «Permitir». Code that cannot be watched is never let through.
 */

const at = (s: string) => new Date(s).getTime();

async function setup() {
  const t = await tempDir();
  let now = at('2026-11-01T08:59:00');
  let trust = false;
  const asked: { cwd: string; id: string }[] = [];
  const ran: { cwd: string; codeTrusted?: boolean }[] = [];
  const code: Record<string, CodeView | { error: string }> = { '/a': { print: 'a1' }, '/b': { print: 'b1' } };
  // Every state of the runs the page and the notices ever see: a run asking for its code would show here.
  const seen: { status: string; error?: string }[] = [];
  const r = new Routines({
    home: t.dir, now: () => now, send: async () => {},
    publish: (type, data) => { if (type === 'routines') for (const x of (data as { routines: { runs: { status: string; error?: string }[] }[] }).routines) for (const run of x.runs) seen.push({ status: run.status, ...(run.error ? { error: run.error } : {}) }); },
    runAi: async () => 's',
    runScript: async (_x, _runId, cwd, o) => { ran.push({ cwd, ...(o?.codeTrusted ? { codeTrusted: true } : {}) }); return { exitCode: 0, logPath: '/log', durationMs: 5 }; },
    codeOf: async (_x, cwd) => code[cwd] ?? { print: 'vacío', files: [] },
    codeTrusted: (x, cwd) => { asked.push({ cwd, id: x.id }); return trust; },
  });
  await r.load();
  let day = 1;
  const runOnce = async () => {
    now = at(`2026-11-${String(day).padStart(2, '0')}T09:00:10`); day++;
    await r.tick(); await r.delivered();
    await r.flush();
    const run = r.view().routines[0]!.runs.at(-1)!;
    return [run.status, run.error ?? null];
  };
  const inner = () => (r as unknown as { routines: { code?: { print: string }; codeSeen?: unknown }[] }).routines[0]!;
  return { r, ran, code, asked, inner, runOnce, seen, trust: (on: boolean) => { trust = on; }, cleanup: async () => { await r.flush(); await t.cleanup(); } };
}

const script = { name: 'informe', projectPath: '/a', kind: 'script' as const, command: ['node', 'x.mjs'], schedule: '0 9 * * *', missed: 'once' as const, notify: 'problems' as const };

test('on: a changed code runs, is bound as it is, and the run says it was taken by trust; once bound, the next run asks nothing', async () => {
  const s = await setup();
  try {
    await s.r.add(script);
    s.code['/a'] = { print: 'a2' };
    s.trust(true);
    assert.deepEqual(await s.runOnce(), ['ok', null]);
    assert.deepEqual(s.ran, [{ cwd: '/a', codeTrusted: true }], 'its log gets the line');
    assert.equal(s.inner().code?.print, 'a2', 'bound as «Permitir» binds it');
    assert.deepEqual(s.asked.map((x) => x.cwd), ['/a'], 'asked at the one door, for the folder it runs in');
    assert.deepEqual(await s.runOnce(), ['ok', null]);
    assert.deepEqual(s.ran.at(-1), { cwd: '/a' }, 'the same code: nothing to say');
    assert.equal(s.asked.length, 1, 'and nothing asked');
  } finally { await s.cleanup(); }
});

test('on: a routine with no print yet runs and is bound', async () => {
  const s = await setup();
  try {
    await s.r.add(script);
    delete s.inner().code;
    s.trust(true);
    assert.deepEqual(await s.runOnce(), ['ok', null]);
    assert.equal(s.inner().code?.print, 'a1');
  } finally { await s.cleanup(); }
});

test('on: moved by hand, its code in the new project is approved; off, it asks there as before', async () => {
  const s = await setup();
  try {
    const made = await s.r.add(script);
    s.trust(true);
    await s.r.update(made.id, { projectPath: '/b' });
    assert.equal(s.inner().code?.print, 'b1', 'bound in B by the move');
    assert.deepEqual(await s.runOnce(), ['ok', null]);
    assert.deepEqual(s.ran, [{ cwd: '/b' }]);
    s.trust(false);
    await s.r.update(made.id, { projectPath: '/a' });
    assert.equal(s.inner().code, undefined);
    assert.deepEqual(await s.runOnce(), ['failed', 'code-unapproved']);
  } finally { await s.cleanup(); }
});

test('off: everything as before; turned off half way, a code changed after that asks again', async () => {
  const s = await setup();
  try {
    await s.r.add(script);
    s.code['/a'] = { print: 'a2' };
    assert.deepEqual(await s.runOnce(), ['failed', 'code-changed'], 'off, the value it comes with');
    assert.deepEqual(s.ran, []);
    s.trust(true);
    assert.deepEqual(await s.runOnce(), ['ok', null], 'on: taken');
    s.trust(false);
    s.code['/a'] = { print: 'a3' };
    assert.deepEqual(await s.runOnce(), ['failed', 'code-changed'], 'off again: asks');
    assert.equal(s.inner().code?.print, 'a2', 'what trust bound stays the approval');
  } finally { await s.cleanup(); }
});

test('on: code that cannot be watched is never let through, and its door is never asked', async () => {
  const s = await setup();
  try {
    await s.r.add(script);
    s.code['/a'] = { error: 'outside-code' };
    s.trust(true);
    assert.deepEqual(await s.runOnce(), ['failed', 'outside-code']);
    assert.deepEqual(s.ran, []);
    assert.equal(s.asked.length, 0);
  } finally { await s.cleanup(); }
});

test('on: moved by hand to a project whose code cannot be watched, trust is not asked (nothing written down) and nothing is bound', async () => {
  const s = await setup();
  try {
    const made = await s.r.add(script);
    s.code['/b'] = { error: 'outside-code' };
    s.trust(true);
    await s.r.update(made.id, { projectPath: '/b' });
    assert.equal(s.asked.length, 0, 'its door, which writes down what it lets pass, is not asked');
    assert.equal(s.inner().code, undefined, 'the approval of A is forgotten');
    assert.deepEqual(await s.runOnce(), ['failed', 'outside-code']);
    assert.deepEqual(s.ran, []);
    assert.equal(s.asked.length, 0);
  } finally { await s.cleanup(); }
});

test('on: the approval happens before any refusal: a changed code never shows, even for a moment, as a run waiting for its permission', async () => {
  const s = await setup();
  try {
    const made = await s.r.add(script);
    s.trust(true);
    s.code['/a'] = { print: 'a2' };
    assert.deepEqual(await s.runOnce(), ['ok', null]);
    delete s.inner().code;
    assert.deepEqual(await s.runOnce(), ['ok', null]);
    await s.r.update(made.id, { projectPath: '/b' });
    assert.deepEqual(await s.runOnce(), ['ok', null]);
    const asking = s.seen.filter((x) => x.error === 'code-changed' || x.error === 'code-unapproved' || x.status === 'failed');
    assert.deepEqual(asking, [], 'no published state ever had a run failed for its code: nothing to tell as «espera tu permiso»');
    assert.ok(s.seen.some((x) => x.status === 'running') && s.seen.some((x) => x.status === 'ok'), 'the states were watched');
  } finally { await s.cleanup(); }
});
