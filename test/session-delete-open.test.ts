import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager, SessionError } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Borrar» of an open session (`remove` with `close`): one operation of the server that closes it by the
 * usual way, waits for its process to be gone and only then moves it to the trash. The refusals of a
 * plain «Borrar» stay as they were (sessions.test.ts).
 */
type Deps = ConstructorParameters<typeof SessionManager>[0];

async function setup(extra: Partial<Deps> = {}) {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const rules = new PermissionRules(dir);
  await rules.load();
  const moved: { id: string; draft: string | undefined; status: string }[] = [];
  const events: string[] = [];
  const drafts = new Map<string, string>();
  let n = 0;
  const mgr: SessionManager = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', t: makeT('es'),
    publish: (type) => { events.push(type); }, newId: () => `00000000-0000-4000-8000-000000000${100 + ++n}`,
    registry: async () => [], registryPresent: async () => true,
    onDraft: (id, text) => { drafts.set(id, text); }, draftOf: (id) => drafts.get(id) ?? '',
    trash: { move: async (id, record, draft) => { moved.push({ id, draft, status: (record as { status: string }).status }); } },
    ...extra,
  });
  await mgr.load();
  const state = (id: string) => mgr.view(id)?.summary;
  const make = async (text: string, settled: string) => {
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text });
    await until(() => state(id)?.state === settled, `${text} is ${settled}`);
    return id;
  };
  const processOf = (id: string) => engine.sessions.find((x) => x.opts.sessionId === id)!;
  return { mgr, engine, moved, events, state, make, processOf, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}
const refused = (code: string, closed?: boolean) => (e: unknown): boolean =>
  e instanceof SessionError && e.code === code && (e.extra?.closed ?? false) === (closed ?? false);

test('an open session at rest is closed and goes to the trash, in one operation', async () => {
  const s = await setup();
  try {
    const id = await s.make('hola', 'idle');
    await s.mgr.remove(id, { close: true });
    assert.ok(s.processOf(id).calls.includes('close'), 'its process was closed first');
    assert.deepEqual(s.moved.map((m) => [m.id, m.status]), [[id, 'closed']]);
    assert.equal(s.mgr.view(id), null);
    assert.ok(s.events.includes('session-removed'));
  } finally { await s.cleanup(); }
});

test('without `close`, an open one is still refused', async () => {
  const s = await setup();
  try {
    const id = await s.make('hola', 'idle');
    await assert.rejects(s.mgr.remove(id), refused('still-open'));
    assert.equal(s.state(id)?.status, 'open');
  } finally { await s.cleanup(); }
});

test('a working one is cut, and the messages of its queue go to the trash with it as its draft', async () => {
  const s = await setup();
  try {
    const id = await s.make('hold', 'running');
    await s.mgr.send(id, 'luego la documentación', 'after');
    await s.mgr.remove(id, { close: true });
    assert.deepEqual(s.moved, [{ id, draft: 'luego la documentación', status: 'closed' }]);
    assert.equal(s.mgr.view(id), null);
  } finally { await s.cleanup(); }
});

test('a process that does not end in time: the session stays closed, not deleted, and the refusal says so', async () => {
  const s = await setup();
  try {
    const id = await s.make('hola', 'idle');
    const h = s.processOf(id).handle;
    let end: () => void = () => {};
    const ended = new Promise<void>((r) => { end = r; });
    const close = h.close.bind(h);
    h.close = async () => { await ended; await close(); };
    await assert.rejects(s.mgr.remove(id, { close: true, waitMs: 120 }), refused('still-running', true));
    assert.equal(s.moved.length, 0, 'nothing moved while a process could still write to it');
    assert.equal(s.state(id)?.status, 'closed');
    // Once it is gone, a second «Borrar» does it.
    end();
    await s.mgr.remove(id, { close: true });
    assert.deepEqual(s.moved.map((m) => m.id), [id]);
  } finally { await s.cleanup(); }
});

test('a process still in the registry for a moment after its close is waited for', async () => {
  const seen = { left: 3 };
  let closing = false;
  let id = '';
  const s = await setup({ registry: async () => (closing && seen.left-- > 0 ? [{ pid: 9, sessionId: id, alive: true }] as never : []) });
  try {
    id = await s.make('hola', 'idle');
    closing = true;
    await s.mgr.remove(id, { close: true });
    assert.deepEqual(s.moved.map((m) => m.id), [id]);
  } finally { await s.cleanup(); }
});

test('two deletes at once are one: one entry in the trash and no error in either', async () => {
  const s = await setup();
  try {
    const id = await s.make('hold', 'running');
    await Promise.all([s.mgr.remove(id, { close: true }), s.mgr.remove(id, { close: true })]);
    assert.deepEqual(s.moved.map((m) => m.id), [id]);
  } finally { await s.cleanup(); }
});

test('what would refuse the delete is looked at before closing: the session stays open', async () => {
  // Claude Code's list of processes cannot be read: nothing proves nobody else has it.
  let readable = true;
  const s = await setup({ registry: async () => { if (!readable) throw new Error('unreadable'); return []; } });
  try {
    const id = await s.make('hola', 'idle');
    readable = false;
    await assert.rejects(s.mgr.remove(id, { close: true }), refused('unknown'));
    assert.equal(s.state(id)?.status, 'open');
    assert.deepEqual(s.moved, []);
  } finally { await s.cleanup(); }
});

test('open also outside Battuta: refused, and not closed', async () => {
  let id = '';
  let outside = false;
  const s = await setup({ registry: async () => (outside ? [{ pid: 1, sessionId: id, alive: true }, { pid: 2, sessionId: id, alive: true, startedAt: 5 }] as never : []) });
  try {
    id = await s.make('hola', 'idle');
    outside = true;
    await s.mgr.checkOrphans();
    assert.equal(s.state(id)?.alsoOutside, true);
    await assert.rejects(s.mgr.remove(id, { close: true }), refused('still-running'));
    assert.equal(s.state(id)?.status, 'open');
  } finally { await s.cleanup(); }
});

test('the trash cannot take it: it is closed, not deleted, and the refusal carries both', async () => {
  const s = await setup({ trash: { move: async () => { throw new SessionError('trash-unsaved'); } } });
  try {
    const id = await s.make('hola', 'idle');
    await assert.rejects(s.mgr.remove(id, { close: true }), refused('trash-unsaved', true));
    assert.equal(s.state(id)?.status, 'closed');
  } finally { await s.cleanup(); }
});

test('gone while it was closing (Battuta takes away one that only waited): not an error', async () => {
  const s = await setup({ onClosed: async (record) => { gone(record as { id: string }); } });
  const gone = (r: { id: string }) => { (s.mgr as unknown as { live: Map<string, unknown> }).live.delete(r.id); };
  try {
    const id = await s.make('hola', 'idle');
    await s.mgr.remove(id, { close: true });
    assert.deepEqual(s.moved, []);
    assert.equal(s.mgr.view(id), null);
  } finally { await s.cleanup(); }
});

test('a closed or archived one is deleted as always, with `close` or without it', async () => {
  const s = await setup();
  try {
    const closed = await s.make('hola', 'idle');
    const archived = await s.make('otra', 'idle');
    await s.mgr.close(closed);
    await s.mgr.archive(archived);
    await s.mgr.remove(closed, { close: true });
    await s.mgr.remove(archived, { close: true });
    assert.deepEqual(s.moved.map((m) => m.id), [closed, archived]);
  } finally { await s.cleanup(); }
});

test('a coordinator deleted while open leaves the one that answers to it as it was', async () => {
  const s = await setup();
  try {
    const mother = await s.make('hola', 'idle');
    const child = await s.make('hija', 'idle');
    await s.mgr.setParent(child, mother);
    await s.mgr.remove(mother, { close: true });
    assert.equal(s.state(child)?.status, 'open');
    await s.mgr.remove(child, { close: true });
    assert.deepEqual(s.moved.map((m) => m.id), [mother, child]);
  } finally { await s.cleanup(); }
});
