import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SelfUpdate, type SelfUpdateDeps } from '../src/core/self-update.ts';
import type { Facts } from '../src/system/self-update.ts';
import type { SelfUpdateResult, SelfUpdateTarget, SelfUpdateView, SelfUpdateWait } from '../src/shared/api.ts';
import { UNTIL_MS } from './until.ts';

/** The decisions of «Actualizar» with everything around them faked: no git, no processes. */
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
/**
 * Waits until `done()` holds, looking every 5 ms, at most `ms`; then lets what follows it land. The
 * wait for «free» runs on real timers, so a fixed sleep fails on a loaded machine.
 */
const until = async (done: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) { await new Promise((r) => setTimeout(r, 5)); await settle(); }
  await settle();
};
const handedOver = (calls: string[]) => () => calls.some((c) => c.startsWith('handOver'));
const target = (over: Partial<SelfUpdateTarget> = {}): SelfUpdateTarget => ({ sha: B, subject: 'new', at: 2, behind: 1, commits: [{ sha: B, subject: 'new', at: 2 }], unapplied: 0, unappliedCommits: [], install: false, build: true, restart: false, ...over });

function world(facts: Partial<Facts> = {}, over: Partial<SelfUpdateDeps> = {}) {
  const calls: string[] = [];
  const published: SelfUpdateView[] = [];
  let busy: SelfUpdateWait[] = [];
  let result: SelfUpdateResult | null = null;
  let head = A;
  let f: Facts = { refusal: null, detail: null, branch: 'main', head: { sha: A, subject: 'old', at: 1 }, running: { sha: A, subject: 'old', at: 1 }, target: target(), saved: [], local: false, switchTo: null, ...facts } as Facts;
  const deps: SelfUpdateDeps = {
    enabled: true,
    inspect: async (fetch) => { calls.push(fetch ? 'fetch' : 'inspect'); return head === A ? f : { ...f, head: { sha: head, subject: 'x', at: 3 }, target: null }; },
    head: async () => head,
    switchToMain: async (main) => { calls.push(`switch ${main}`); f = { ...f, refusal: null, detail: null, branch: main, target: target(), switchTo: null }; return { ok: true, detail: '' }; },
    park: async (to) => { calls.push(`park ${to[0]}`); return `refs/battuta/saved/t-${to.slice(0, 7)}`; },
    unpark: async () => true,
    relaunch: async () => ({ ok: true, detail: '' }),
    pageCommit: async () => null,
    fastForward: async (sha) => { calls.push(`ff ${sha[0]}`); head = sha; return { ok: true, detail: '' }; },
    resetTo: async (sha) => { calls.push(`reset ${sha[0]}`); head = sha; return { ok: true, detail: '' }; },
    install: async () => { calls.push('install'); return { ok: true, detail: '' }; },
    build: async () => { calls.push('build'); return { ok: true, detail: '' }; },
    handOver: async (p) => { calls.push(`handOver ${p.from[0]}→${p.to[0]} install=${p.install}`); return { ok: true, detail: '' }; },
    readResult: async () => result,
    writeResult: async (r) => { result = r; },
    pageBuilt: async () => { calls.push('page'); },
    waitingFor: () => busy,
    publish: (v) => published.push(v),
    pollMs: 5,
    ...over,
  };
  const su = new SelfUpdate(deps);
  return {
    su, calls, published,
    setBusy: (b: SelfUpdateWait[]) => { busy = b; },
    setFacts: (x: Partial<Facts>) => { f = { ...f, ...x }; },
    result: () => result,
    head: () => head,
    setHead: (h: string) => { head = h; },
  };
}
const working: SelfUpdateWait = { kind: 'working', id: 's1', name: 'Arreglar el login', n: 1 };

test('a check fetches and says what is new; up to date says nothing is', async () => {
  const w = world();
  const v = await w.su.check();
  assert.equal(v.target?.sha, B);
  assert.equal(typeof v.checkedAt, 'number');
  assert.deepEqual(w.calls, ['fetch']);
  w.setFacts({ target: null });
  assert.equal((await w.su.check()).target, null);
  assert.equal(await w.su.apply(B), 'up-to-date');
});

test('«Volver a main»: only the branch, then a look at the origin at once', async () => {
  const w = world({ refusal: 'branch', detail: 'docs/x', branch: 'docs/x', target: null, switchTo: { branch: 'docs/x', main: 'main', merged: true, dirty: [] } });
  assert.deepEqual(await w.su.switchToMain(), { ok: true });
  assert.deepEqual(w.calls, ['inspect', 'switch main', 'fetch'], 'the switch and an immediate fetch, nothing else');
  assert.equal(w.su.view().branch, 'main');
  assert.equal(typeof w.su.view().checkedAt, 'number');
});

test('«Volver a main» with changes: says which and touches nothing', async () => {
  const w = world({ refusal: 'branch', detail: 'docs/x', branch: 'docs/x', target: null, switchTo: { branch: 'docs/x', main: 'main', merged: false, dirty: ['web/app.tsx', 'docs/notes.md'] } });
  assert.deepEqual(await w.su.switchToMain(), { ok: false, reason: 'dirty', detail: 'web/app.tsx, docs/notes.md' });
  assert.deepEqual(w.calls, ['inspect']);
});

test('«Volver a main» that fails: says why and stays on the branch', async () => {
  let switches = 0;
  const w = world({ refusal: 'branch', detail: 'docs/x', branch: 'docs/x', target: null, switchTo: { branch: 'docs/x', main: 'main', merged: true, dirty: [] } }, { switchToMain: async () => { switches++; return { ok: false, detail: 'error: Your local changes would be overwritten' }; } });
  assert.deepEqual(await w.su.switchToMain(), { ok: false, reason: 'switch-failed', detail: 'error: Your local changes would be overwritten' });
  assert.equal(switches, 1);
  assert.deepEqual(w.calls, ['inspect'], 'the failed switch is not followed by a fetch');
});

test('only the page changes: forward, build, the tabs offer to reload, no restart', async () => {
  const w = world();
  await w.su.check();
  assert.equal(await w.su.apply(B), 'ok');
  await settle();
  assert.deepEqual(w.calls, ['fetch', 'inspect', 'ff b', 'build', 'page', 'inspect']);
  assert.equal(w.su.view().phase, 'idle');
  assert.deepEqual({ ok: w.result()?.ok, from: w.result()?.from, to: w.result()?.to }, { ok: true, from: A, to: B });
  assert.ok(w.published.some((v) => v.phase === 'applying' && v.step === 'build'));
});

test('docs only: forward and nothing else', async () => {
  const w = world({ target: target({ build: false }) });
  await w.su.apply(B);
  await settle();
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'inspect']);
});

test('a server change waits until Battuta is free, touching nothing meanwhile, then restarts', async () => {
  const w = world({ target: target({ restart: true, install: true }) });
  w.setBusy([working]);
  assert.equal(await w.su.apply(B), 'ok');
  await settle();
  let v = w.su.view();
  assert.equal(v.phase, 'waiting');
  assert.deepEqual(v.waitingFor, [working]);
  assert.deepEqual(w.calls, ['inspect'], 'nothing is applied while it waits');
  // Asking again while it waits is refused.
  assert.equal(await w.su.apply(B), 'in-progress');
  w.setBusy([]);
  await until(handedOver(w.calls));
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'install', 'build', 'handOver a→b install=true']);
  v = w.su.view();
  assert.equal(v.phase, 'restarting');
});

test('something starts while it applies: back to where it was, and it waits again (the old server never runs over new files)', async () => {
  const w = world({ target: target({ restart: true }) }, {});
  let builds = 0;
  const su = new SelfUpdate({ ...w.su.deps, build: async () => { builds++; w.calls.push('build'); if (builds === 1) w.setBusy([working]); return { ok: true, detail: '' }; } });
  await su.apply(B);
  await settle();
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'build', 'reset a', 'build']);
  assert.equal(w.head(), A);
  assert.equal(su.view().phase, 'waiting');
  assert.equal(w.calls.some((c) => c.startsWith('handOver')), false);
  // «Reiniciar ya» from there applies and restarts in one go, without waiting again.
  assert.equal(await su.restartNow(), true);
  await settle();
  assert.deepEqual(w.calls.slice(5), ['ff b', 'build', 'handOver a→b install=false']);
});

test('two confirmed clicks at once (two tabs) run one update', async () => {
  const w = world({ target: target({ restart: true, install: true }) });
  const [a, b] = await Promise.all([w.su.apply(B), w.su.apply(B)]);
  await settle();
  assert.deepEqual([a, b], ['ok', 'in-progress']);
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'install', 'build', 'handOver a→b install=true']);
});

test('HEAD moved during the update (a session committed on main): the commit is parked on a ref, then the usual rollback', async () => {
  const w = world({ target: target({ restart: true }) }, {});
  let builds = 0;
  const su = new SelfUpdate({ ...w.su.deps, build: async () => { w.calls.push('build'); builds++; if (builds === 1) { w.setHead('c'.repeat(40)); return { ok: false, detail: 'build broke' }; } return { ok: true, detail: '' }; } });
  await su.apply(B);
  await settle();
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'build', 'park b', 'reset a', 'build', 'inspect']);
  assert.equal(w.head(), A);
  const r = w.result()!;
  assert.deepEqual({ reason: r.reason, rolledBack: r.rolledBack, saved: r.saved, seen: r.seen }, { reason: 'build-failed', rolledBack: true, saved: ['refs/battuta/saved/t-bbbbbbb'], seen: false });
  assert.match(r.detail, /saved in refs\/battuta\/saved\/t-bbbbbbb \(git cherry-pick bbbbbbb\.\.refs\/battuta\/saved\/t-bbbbbbb\)/);
  assert.equal(su.view().phase, 'idle', 'nothing left half applied');
});

test('a routine that starts in every apply window: free must hold 3 looks in a row, and after going back twice it stops trying by itself', async () => {
  const w = world({ target: target({ restart: true, install: true }) }, {});
  let installs = 0;
  // The routine starts right when the dependencies are being installed, every time.
  // Looks counted, and one of them can be made free, so the test does not depend on how fast the timers run.
  let looks = 0;
  let freeLooks = 0;
  const su = new SelfUpdate({
    ...w.su.deps,
    install: async () => { w.calls.push('install'); installs++; w.setBusy([working]); return { ok: true, detail: '' }; },
    waitingFor: () => { looks++; if (freeLooks > 0) { freeLooks--; return []; } return w.su.deps.waitingFor(); },
  });
  w.setBusy([working]);
  await su.apply(B);
  // Free for one look between busy ones: not enough.
  freeLooks = 1;
  const before = looks;
  await until(() => looks >= before + 5);
  assert.equal(freeLooks, 0, 'the free look was taken');
  assert.equal(installs, 0, 'one free look does not start it');
  // Free long enough, twice: it applies, the routine starts, it goes back. Then it gives up.
  for (const end = Date.now() + UNTIL_MS; su.view().undos < 2 && Date.now() < end;) { if (su.view().phase === 'waiting') w.setBusy([]); await new Promise((r) => setTimeout(r, 20)); await settle(); }
  // Free for a long while after giving up (far more looks than it needs): it does not try again by itself.
  w.setBusy([]);
  const after = looks;
  await until(() => looks >= after + 20);
  assert.equal(w.calls.filter((c) => c.startsWith('reset')).length, 2);
  assert.equal(installs, 4, 'two applies and two undos, no more');
  let v = su.view();
  assert.deepEqual({ phase: v.phase, undos: v.undos, gaveUp: v.gaveUp }, { phase: 'waiting', undos: 2, gaveUp: true });
  assert.equal(w.head(), A);
  // «Reiniciar ya» is still there and goes through.
  assert.equal(await su.restartNow(), true);
  await settle();
  v = su.view();
  assert.equal(v.phase, 'restarting');
  assert.equal(w.calls.at(-1), 'handOver a→b install=true');
});

test('«Reiniciar ya» while waiting applies and restarts now; «Cancelar» leaves everything as it was', async () => {
  const w = world({ target: target({ restart: true }) });
  w.setBusy([working]);
  await w.su.apply(B);
  assert.equal(w.su.cancel(), true);
  assert.equal(w.su.view().phase, 'idle');
  assert.equal(w.su.cancel(), false);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(w.calls, ['inspect']);
  await w.su.apply(B);
  assert.equal(await w.su.restartNow(), true);
  await settle();
  assert.deepEqual(w.calls.slice(2), ['ff b', 'build', 'handOver a→b install=false']);
  assert.equal(await w.su.restartNow(), false, 'nothing to restart any more');
});

test('a step that fails goes back to the previous commit, rebuilds it and says why', async () => {
  const w = world({ target: target({ restart: true, install: true }) }, {});
  const deps = w.su.deps;
  let builds = 0;
  const su = new SelfUpdate({ ...deps, build: async () => { w.calls.push('build'); builds++; return builds === 1 ? { ok: false, detail: 'esbuild: error in app.tsx' } : { ok: true, detail: '' }; } });
  await su.apply(B);
  await settle();
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'install', 'build', 'reset a', 'install', 'build', 'inspect']);
  const r = w.result()!;
  assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, restarted: r.restarted }, { ok: false, reason: 'build-failed', rolledBack: true, restarted: null });
  assert.match(r.detail, /esbuild/);
  assert.equal(w.head(), A);
  assert.equal(su.view().phase, 'idle');
  assert.equal(su.view().last?.reason, 'build-failed');
});

test('the helper cannot start: back to the previous commit, no restart', async () => {
  const w = world({ target: target({ restart: true }) }, { handOver: async () => ({ ok: false, detail: 'helper-missing' }) });
  await w.su.apply(B);
  await settle();
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'build', 'reset a', 'build', 'inspect']);
  assert.equal(w.result()?.reason, 'helper-failed');
});

test('refusals: the reason, and nothing touched; a sha that is not the one shown; disabled in a container', async () => {
  for (const refusal of ['dirty', 'branch', 'diverged', 'not-git', 'no-upstream', 'offline'] as const) {
    const w = world({ refusal });
    assert.equal(await w.su.apply(B), refusal);
    assert.deepEqual(w.calls, ['inspect']);
  }
  const w = world();
  assert.equal(await w.su.apply('c'.repeat(40)), 'changed');
  const off = world({}, { enabled: false });
  assert.equal(await off.su.apply(B), 'disabled');
  assert.equal((await off.su.check()).enabled, false);
  assert.deepEqual(off.calls, [], 'a container never asks git');
});

test('the result the helper left is read, and «seen» is kept', async () => {
  const w = world();
  await w.su.deps.writeResult({ ok: false, from: A, to: B, at: 1, reason: 'no-answer', detail: 'boom', rolledBack: true, restarted: true, seen: false });
  await w.su.refreshLast();
  assert.equal(w.su.view().last?.reason, 'no-answer');
  await w.su.seen();
  assert.equal(w.result()?.seen, true);
  assert.equal(w.su.view().last?.seen, true);
});

// The checkout was pulled by hand to B; this Battuta still runs A.
const C = 'c'.repeat(40);
function pulled(t: Partial<SelfUpdateTarget> = {}, facts: Partial<Facts> = {}, over: Partial<SelfUpdateDeps> = {}) {
  const w = world();
  w.setHead(B);
  const tgt = target({ behind: 0, commits: [], unapplied: 1, unappliedCommits: [{ sha: B, subject: 'pulled', at: 2 }], restart: true, ...t });
  // What a look says: the checkout's HEAD now, and something to apply only while it is on B.
  const inspect = async (fetch: boolean): Promise<Facts> => {
    w.calls.push(fetch ? 'fetch' : 'inspect');
    return { refusal: null, detail: null, branch: 'main', head: { sha: w.head(), subject: 'x', at: 3 }, running: { sha: A, subject: 'old', at: 1 }, target: w.head() === B ? tgt : null, saved: [], local: false, switchTo: null, ...facts };
  };
  return { ...w, su: new SelfUpdate({ ...w.su.deps, inspect, ...over }) };
}

test('«sin aplicar» (pulled by hand): nothing to bring, build and restart from the commit Battuta runs', async () => {
  const w = pulled();
  const v = await w.su.check(false);
  assert.deepEqual({ running: v.running?.sha, head: v.head?.sha, sha: v.target?.sha, unapplied: v.target?.unapplied }, { running: A, head: B, sha: B, unapplied: 1 });
  assert.equal(await w.su.apply(B), 'ok');
  await settle();
  // The checkout is already there (the forward is a no-op, or puts it back after a wait). The rollback target is A.
  assert.deepEqual(w.calls, ['inspect', 'inspect', 'ff b', 'build', 'handOver a→b install=false']);
});

test('«sin aplicar»: a step that fails goes back to the commit Battuta runs, not to where the checkout was', async () => {
  let installs = 0;
  const w = pulled({ install: true }, {}, {});
  const su = new SelfUpdate({ ...w.su.deps, install: async () => { w.calls.push('install'); installs++; return installs === 1 ? { ok: false, detail: 'npm ci: no network' } : { ok: true, detail: '' }; } });
  await su.apply(B);
  await settle();
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'install', 'reset a', 'install', 'build', 'inspect']);
  assert.equal(w.head(), A);
  const r = w.result()!;
  assert.deepEqual({ from: r.from, to: r.to, reason: r.reason, rolledBack: r.rolledBack, saved: r.saved }, { from: A, to: B, reason: 'install-failed', rolledBack: true, saved: [] });
});

test('«sin aplicar» and something new in main: one «Actualizar» forwards and applies both, from the commit Battuta runs', async () => {
  const w = pulled({ sha: C, behind: 1, commits: [{ sha: C, subject: 'new', at: 4 }] });
  const su = new SelfUpdate({ ...w.su.deps, inspect: async () => { w.calls.push('inspect'); return { refusal: null, detail: null, branch: 'main', head: { sha: B, subject: 'x', at: 3 }, running: { sha: A, subject: 'old', at: 1 }, target: target({ sha: C, behind: 1, unapplied: 1, restart: true }), saved: [], local: false, switchTo: null }; } });
  assert.equal(await su.apply(C), 'ok');
  await settle();
  assert.deepEqual(w.calls, ['inspect', 'ff c', 'build', 'handOver a→c install=false']);
});

test('local commits on main (not in the origin): going back parks them first, from the commit Battuta runs; the helper is told', async () => {
  let builds = 0;
  const w = pulled({}, { local: true });
  const su = new SelfUpdate({ ...w.su.deps, build: async () => { w.calls.push('build'); builds++; return builds === 1 ? { ok: false, detail: 'build broke' } : { ok: true, detail: '' }; } });
  await su.apply(B);
  await settle();
  // HEAD did not move, but B is only here: kept on a ref before going back to A.
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'build', 'park a', 'reset a', 'build', 'inspect']);
  const r = w.result()!;
  assert.deepEqual(r.saved, ['refs/battuta/saved/t-aaaaaaa']);
  assert.match(r.detail, /not in the origin.*saved in refs\/battuta\/saved\/t-aaaaaaa \(git cherry-pick aaaaaaa\.\.refs\/battuta\/saved\/t-aaaaaaa\)/s);
  const handed: boolean[] = [];
  const w2 = pulled({}, { local: true }, { handOver: async (p) => { handed.push(p.local); return { ok: true, detail: '' }; } });
  await w2.su.apply(B);
  await settle();
  assert.deepEqual(handed, [true]);
});

test('«sin aplicar» with new dependencies and something starts mid-apply: back to the commit Battuta runs, then forward again when free', async () => {
  let installs = 0;
  const w = pulled({ install: true }, { local: true });
  const unparked: string[] = [];
  const su = new SelfUpdate({
    ...w.su.deps,
    install: async () => { w.calls.push('install'); installs++; if (installs === 1) w.setBusy([working]); return { ok: true, detail: '' }; },
    unpark: async (ref, sha) => { unparked.push(`${ref} ${sha[0]}`); return true; },
  });
  await su.apply(B);
  await settle();
  // Back to A with A's dependencies (B parked: it is only here), waiting.
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'install', 'build', 'park a', 'reset a', 'install', 'build']);
  assert.equal(su.view().phase, 'waiting');
  w.setBusy([]);
  await until(() => handedOver(w.calls)() && unparked.length > 0);
  // The checkout is not left on A when it goes on.
  assert.deepEqual(w.calls.slice(8), ['ff b', 'install', 'build', 'handOver a→b install=true']);
  assert.equal(w.head(), B);
  // B is in main again: the ref parked only for the wait is dropped, nothing to recover.
  assert.deepEqual(unparked, ['refs/battuta/saved/t-aaaaaaa b']);
});

test('«sin aplicar» with nothing installed and something starts mid-apply: it just waits, the checkout stays where the user left it', async () => {
  let builds = 0;
  const w = pulled({}, { local: true });
  // The build stamps the page with B, as build-web does.
  const su = new SelfUpdate({
    ...w.su.deps,
    build: async () => { w.calls.push('build'); builds++; if (builds === 1) w.setBusy([working]); return { ok: true, detail: '' }; },
    pageCommit: async () => (builds > 0 ? B : null),
  });
  await su.apply(B);
  await settle();
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'build']);
  assert.equal(w.head(), B);
  assert.equal(su.view().phase, 'waiting');
  w.setBusy([]);
  await until(handedOver(w.calls));
  // The page is already built from B: no second build under the old server.
  assert.deepEqual(w.calls.slice(3), ['ff b', 'handOver a→b install=false']);
  assert.equal(w.result(), null, 'nothing saved, nothing to recover');
});

test('the same wait, with the page no longer stamped with the checkout’s commit (rebuilt by hand meanwhile, with changes): it rebuilds', async () => {
  let builds = 0;
  const w = pulled();
  const su = new SelfUpdate({
    ...w.su.deps,
    build: async () => { w.calls.push('build'); builds++; if (builds === 1) w.setBusy([working]); return { ok: true, detail: '' }; },
    pageCommit: async () => null,
  });
  await su.apply(B);
  await settle();
  w.setBusy([]);
  await until(handedOver(w.calls));
  assert.deepEqual(w.calls, ['inspect', 'ff b', 'build', 'ff b', 'build', 'handOver a→b install=false']);
});

test('after going back to wait, HEAD moved and the forward fails: «pull-failed», and the parked ref is kept', async () => {
  let installs = 0;
  let ffs = 0;
  const w = pulled({ install: true }, { local: true });
  const unparked: string[] = [];
  const su = new SelfUpdate({
    ...w.su.deps,
    install: async () => { w.calls.push('install'); installs++; if (installs === 1) w.setBusy([working]); return { ok: true, detail: '' }; },
    fastForward: async (sha) => { w.calls.push(`ff ${sha[0]}`); ffs++; if (ffs === 1) { w.setHead(sha); return { ok: true, detail: '' }; } return { ok: false, detail: 'Not possible to fast-forward' }; },
    unpark: async (ref, sha) => { unparked.push(`${ref} ${sha[0]}`); return true; },
  });
  await su.apply(B);
  await settle();
  assert.equal(su.view().phase, 'waiting');
  // Meanwhile someone commits on top of A in the checkout.
  w.setHead(C);
  w.setBusy([]);
  await until(() => w.result() !== null && su.view().phase === 'idle');
  const r = w.result()!;
  assert.deepEqual({ ok: r.ok, reason: r.reason, rolledBack: r.rolledBack, saved: r.saved }, { ok: false, reason: 'pull-failed', rolledBack: false, saved: ['refs/battuta/saved/t-aaaaaaa'] });
  assert.deepEqual(unparked, [], 'B is not in main: its ref stays');
  assert.equal(su.view().phase, 'idle');
});

test('a local look is reused for 2 s while HEAD stays; a moved HEAD or a fetch looks again', async () => {
  let t = 1000;
  const w = pulled({}, {}, { now: () => t });
  await w.su.check(false);
  await w.su.check(false);
  assert.deepEqual(w.calls, ['inspect']);
  w.setHead(C);
  await w.su.check(false);
  assert.deepEqual(w.calls, ['inspect', 'inspect']);
  await w.su.check(false);
  t += 2500;
  await w.su.check(false);
  await w.su.check(true);
  assert.deepEqual(w.calls, ['inspect', 'inspect', 'inspect', 'fetch']);
});

test('«Reiniciar Battuta»: busy without force, then forced; refused during an update and in a container', async () => {
  const relaunched: string[] = [];
  const w = pulled({}, { refusal: 'started-gone' }, { relaunch: async () => { relaunched.push('relaunch'); return { ok: true, detail: '' }; } });
  w.setBusy([working]);
  assert.equal(await w.su.relaunch(false), 'busy');
  assert.deepEqual(relaunched, []);
  assert.equal(await w.su.relaunch(true), 'ok');
  assert.deepEqual(relaunched, ['relaunch']);
  assert.equal(w.su.view().phase, 'restarting');
  assert.equal(await w.su.relaunch(true), 'in-progress');
  const failing = pulled({}, {}, { relaunch: async () => ({ ok: false, detail: 'helper-missing' }) });
  assert.equal(await failing.su.relaunch(false), 'failed');
  assert.equal(failing.su.view().phase, 'idle');
  assert.equal(await world({}, { enabled: false }).su.relaunch(true), 'disabled');
});

test('refused: started with changes, or from a commit main no longer has; nothing touched', async () => {
  for (const refusal of ['started-dirty', 'started-gone'] as const) {
    const w = pulled({}, { refusal });
    assert.equal(await w.su.apply(B), refusal);
    assert.deepEqual(w.calls, ['inspect']);
  }
});
