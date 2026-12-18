import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { draftSaver } from '../web/src/draft-saver.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/** Timers the test fires by hand, and a server that answers when told. */
function fake() {
  const timers = new Map<number, () => void>();
  let n = 0;
  const log: string[] = [];
  const answers: (() => void)[] = [];
  const saver = draftSaver({
    save: (id, text) => { log.push(`save ${id} ${text}`); return new Promise<void>((r) => answers.push(() => { log.push(`saved ${id} ${text}`); r(); })); },
    onSaved: (id, text) => log.push(`page ${id} ${text}`),
    setTimer: (f) => { timers.set(++n, f); return n; },
    clearTimer: (t) => { timers.delete(t as number); },
  });
  const fire = () => { for (const [k, f] of [...timers]) { timers.delete(k); f(); } };
  const answer = async () => { await new Promise((r) => setImmediate(r)); answers.shift()?.(); await new Promise((r) => setImmediate(r)); };
  return { saver, log, timers, fire, answer };
}

test('the box’s draft: flushing sends what is pending now and waits for it before the action', async () => {
  const f = fake();
  f.saver.later('s', 'h');
  f.saver.later('s', 'ho');
  f.saver.later('s', 'hola');
  assert.equal(f.timers.size, 1, 'one save pending, the latest');
  let acted = false;
  const action = (async () => { assert.equal(await f.saver.flush('s'), true); f.log.push('release'); acted = true; })();
  await new Promise((r) => setImmediate(r));
  assert.equal(f.timers.size, 0, 'the timer is gone');
  assert.equal(acted, false, 'the action waits for the server');
  await f.answer();
  await action;
  assert.deepEqual(f.log, ['save s hola', 'saved s hola', 'page s hola', 'release'], 'the page’s copy changes once the server has it');
  // Nothing pending: flushing is immediate and sends nothing.
  assert.equal(await f.saver.flush('s'), true);
  assert.equal(f.log.filter((l) => l.startsWith('save ')).length, 1);
});

test('the box’s draft: a save already on its way is waited for too, and saves keep their order', async () => {
  const f = fake();
  f.saver.later('s', 'uno');
  f.fire();
  f.saver.later('s', 'dos');
  const done = f.saver.flush('s');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(f.log.filter((l) => l.startsWith('save ')), ['save s uno'], 'the second waits for the first');
  await f.answer();
  await f.answer();
  await done;
  assert.deepEqual(f.log.filter((l) => !l.startsWith('page')), ['save s uno', 'saved s uno', 'save s dos', 'saved s dos']);
  // Only the one on its way: flush still waits for it.
  f.saver.later('s', 'tres');
  f.fire();
  let waited = false;
  const p = f.saver.flush('s').then(() => { waited = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(waited, false);
  await f.answer();
  await p;
  assert.equal(waited, true);
});

test('the box’s draft: dropping forgets what is pending, so a session deleted or let go does not get it back', async () => {
  const f = fake();
  const fired: string[] = [];
  f.saver.later('s', 'a medias', (t) => fired.push(t));
  f.saver.later('otra', 'sigue');
  f.saver.drop('s');
  f.fire();
  await f.answer();
  assert.deepEqual(f.log.filter((l) => l.startsWith('save ')), ['save otra sigue'], 'only the other session’s');
  assert.deepEqual(fired, []);
  await f.saver.flush('s');
  assert.equal(f.log.filter((l) => l.startsWith('save s')).length, 0);
});

test('the box’s draft: a save that fails says so, the page keeps its copy, and the next flush tries it again', async () => {
  const saved: string[] = [];
  const page: string[] = [];
  let down = true;
  let fire: (() => void) | null = null;
  const g = draftSaver({
    save: async (_id, t) => { if (down) throw new Error('400'); saved.push(t); },
    onSaved: (_id, t) => page.push(t),
    setTimer: (f) => { fire = f; return 1; }, clearTimer: () => { fire = null; },
  });
  g.later('s', 'demasiado');
  assert.equal(await g.flush('s'), false, 'the action must not run');
  assert.deepEqual(page, [], 'the page’s copy does not change');
  // Failed from its timer, nothing pending in sight: flush still knows and tries it again.
  g.later('s', 'otra vez');
  (fire as (() => void) | null)?.();
  await new Promise((r) => setImmediate(r));
  assert.equal(await g.flush('s'), false);
  down = false;
  assert.equal(await g.flush('s'), true);
  assert.deepEqual(saved, ['otra vez']);
  assert.deepEqual(page, ['otra vez']);
  // A newer text replaces the failed one.
  down = true;
  g.later('s', 'vieja');
  assert.equal(await g.flush('s'), false);
  down = false;
  g.later('s', 'nueva');
  assert.equal(await g.flush('s'), true);
  assert.deepEqual(saved, ['otra vez', 'nueva']);
  // Dropped: the failed one is forgotten too.
  down = true;
  g.later('s', 'perdida');
  await g.flush('s');
  g.drop('s');
  down = false;
  assert.equal(await g.flush('s'), true);
  assert.deepEqual(saved, ['otra vez', 'nueva']);
});

test('over HTTP: the draft posted before «Llevar a la terminal» goes with it, a late one is refused; closing with a queue keeps both', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: '' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const until = async (fn: () => Promise<boolean>, ms = 5000) => { const end = Date.now() + ms; while (!(await fn())) { if (Date.now() > end) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 20)); } };
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const idle = (id: string) => until(async () => (await get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state === 'idle');

    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await idle(id);
    assert.equal((await post(`/api/drafts/${id}`, { text: 'lo último' })).status, 204);
    assert.equal((await post(`/api/sessions/${id}/release`)).status, 200);
    const saved = JSON.parse(await readFile(join(home, 'sessions.json'), 'utf8')) as { handedOut: Record<string, { draft?: string }> };
    assert.equal(saved.handedOut[id]!.draft, 'lo último', 'handedOut.draft has the text');
    // The page's save arriving after it was let go: refused, so adopting it again does not double it.
    assert.equal((await post(`/api/drafts/${id}`, { text: 'lo último' })).status, 404);
    await until(async () => !(id in (await get<Record<string, string>>('/api/drafts'))));

    const { id: other } = (await (await post('/api/sessions', { cwd: work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    // Working, not still starting (its folder is looked at again right before the spawn).
    await until(async () => (await get<{ summary: { state: string } }>(`/api/sessions/${other}`)).summary.state === 'running');
    await post(`/api/sessions/${other}/messages`, { text: 'en cola', mode: 'after' });
    assert.equal((await post(`/api/drafts/${other}`, { text: 'en la caja' })).status, 204);
    assert.equal((await post(`/api/sessions/${other}/close`)).status, 204);
    await until(async () => (await get<Record<string, string>>('/api/drafts'))[other] === 'en la caja\n\nen cola');
  } finally {
    await app.close();
    await cleanup();
  }
});
