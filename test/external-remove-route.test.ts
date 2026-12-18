import { test } from 'node:test';
import assert from 'node:assert/strict';
import { externalRoutes, outsideSessions, type ExternalDeps } from '../src/server/routes/external.ts';
import { HttpError } from '../src/server/http.ts';
import type { RegistryEntry } from '../src/core/conversation-reader.ts';
import type { ExternalView } from '../src/shared/api.ts';

const ID = '7a7a7a7a-0000-4000-8000-000000000001';
const view: ExternalView = { id: ID, cwd: '/w', projectPath: '/w', name: 'Vieja', entrypoint: 'claude-vscode', automatic: false, alive: false, status: 'stopped', pid: null, lastActivity: 0, handedOut: false, provider: null };
const entry = (status = 'busy'): RegistryEntry => ({ pid: 1, sessionId: ID, cwd: '/w', status, entrypoint: 'claude-vscode', kind: null, name: null, procStart: null, startedAt: 1, alive: true });

/** The routes with fake deps; `afterMove` runs once the session is in the trash. */
function setup(o: { registry?: RegistryEntry[]; present?: boolean; readFails?: boolean; restore?: () => Promise<unknown>; afterMove?: () => void; owns?: () => boolean; registryRead?: () => Promise<RegistryEntry[]>; moveWait?: () => Promise<void>; moveFails?: Error; mtime?: () => number } = {}) {
  const state = { registry: o.registry ?? [], moved: 0, restored: 0, events: [] as string[] };
  const d = {
    external: {
      one: async () => view,
      live: async () => { if (o.readFails) throw new Error('EACCES'); return o.registryRead ? o.registryRead() : state.registry; },
      registryPresent: async () => o.present ?? true,
      invalidate: () => {},
    },
    sessions: { owns: o.owns ?? (() => false), adopt: async () => {} },
    hub: { publish: (type: string) => { state.events.push(type); } },
    history: async () => [],
    transcriptMtime: async () => (o.mtime ? o.mtime() : 1),
    terminate: async () => {},
    sleep: async () => {},
    trash: {
      move: async () => { await o.moveWait?.(); if (o.moveFails) throw o.moveFails; state.moved++; o.afterMove?.(); return 'tid-1'; },
      restore: async () => { state.restored++; return o.restore ? o.restore() : {}; },
    },
  } as unknown as ExternalDeps;
  const routes = externalRoutes(d);
  const call = async (path: string) => {
    const r = routes.find((x) => x.method === 'POST' && x.path === path)!;
    let out: { status: number; body: unknown } | null = null;
    const res = { writeHead: (status: number) => { out = { status, body: null }; }, end: (b: string) => { out!.body = JSON.parse(b); } };
    try {
      await r.handler({ res, params: { id: ID }, body: async () => ({}) } as never);
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
      throw e;
    }
    return out!;
  };
  return { state, remove: () => call('/api/external/:id/remove'), adopt: () => call('/api/external/:id/adopt') };
}

test('«Borrar…»: a process that registers while it moves gets it back, and the answer is 409', async () => {
  const t = setup({ afterMove: () => { t.state.registry = [entry()]; } });
  assert.deepEqual(await t.remove(), { status: 409, body: { error: 'live' } });
  assert.deepEqual([t.state.moved, t.state.restored], [1, 1]);
  assert.deepEqual(t.state.events, [], 'nothing changed for other tabs');
});

test('«Borrar…»: if it cannot go back, it says it is in the trash (Deshacer), never «not deleted»', async () => {
  const t = setup({ afterMove: () => { t.state.registry = [entry()]; }, restore: async () => { throw Object.assign(new Error('exists'), { code: 'EEXIST' }); } });
  assert.deepEqual(await t.remove(), { status: 200, body: { trashId: 'tid-1', retaken: 'live' } });
  assert.deepEqual(t.state.events, ['external-changed']);
  const n = setup({ afterMove: () => { n.state.registry = [entry()]; }, restore: async () => null });
  assert.deepEqual(await n.remove(), { status: 200, body: { trashId: 'tid-1', retaken: 'live' } });
});

test('«Borrar…»: adopted while it moves → back and 409; no registry folder or a failed reading → 409 unknown', async () => {
  let owned = false;
  const a = setup({ afterMove: () => { owned = true; }, owns: () => owned });
  assert.deepEqual(await a.remove(), { status: 409, body: { error: 'adopting' } });
  assert.equal(a.state.restored, 1);
  const gone = setup({ present: false });
  assert.deepEqual(await gone.remove(), { status: 409, body: { error: 'unknown' } });
  const broken = setup({ readFails: true });
  assert.deepEqual(await broken.remove(), { status: 409, body: { error: 'unknown' } });
  assert.equal(gone.state.moved + broken.state.moved, 0);
  const ok = setup();
  assert.deepEqual(await ok.remove(), { status: 200, body: { trashId: 'tid-1' } });
  assert.deepEqual(ok.state.events, ['external-changed'], 'other tabs drop it');
});

test('«Seguir en Battuta» that read the registry while a delete check started is refused with «deleting»', async () => {
  let openRead: () => void = () => {};
  let openMove: () => void = () => {};
  const readGate = new Promise<void>((r) => { openRead = r; });
  const moveGate = new Promise<void>((r) => { openMove = r; });
  let reads = 0;
  const t = setup({ registryRead: async () => { if (reads++ === 0) await readGate; return []; }, moveWait: () => moveGate });
  const adopting = t.adopt();
  await new Promise((r) => setImmediate(r));
  const removing = t.remove();
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  openRead();
  assert.deepEqual(await adopting, { status: 409, body: { error: 'deleting' } });
  openMove();
  assert.deepEqual(await removing, { status: 200, body: { trashId: 'tid-1' } });
  assert.deepEqual(await t.adopt().then((r) => r.status), 200, 'after the delete, adopting is not blocked');
});

test('«Borrar…» that failed midway with part of it kept in the trash: 200 «stuck» with that entry, and other tabs hear of it', async () => {
  const t = setup({ moveFails: Object.assign(new Error('stuck'), { entryId: 'tid-kept' }) });
  assert.deepEqual(await t.remove(), { status: 200, body: { trashId: 'tid-kept', stuck: true } });
  assert.deepEqual(t.state.events, ['external-changed']);
  const other = setup({ moveFails: Object.assign(new Error('EIO'), { code: 'EIO' }) });
  await assert.rejects(other.remove(), /EIO/);
  assert.deepEqual(other.state.events, []);
});

test('«Borrar…» retaken by «Seguir en Battuta»: says so (adopting), and a wait to adopt a session in the trash never adopts it', async () => {
  let owned = false;
  const a = setup({ afterMove: () => { owned = true; }, owns: () => owned, restore: async () => null });
  assert.deepEqual(await a.remove(), { status: 200, body: { trashId: 'tid-1', retaken: 'adopting' } });
  // A wait to adopt (its process is still there), then the transcript goes: it gives up, never adopts.
  let mtime = 1;
  const w = setup({ registry: [entry('idle')], mtime: () => mtime });
  assert.deepEqual((await w.adopt()).body, { result: 'close-outside' }, 'waits for its process to go');
  w.state.registry = [];
  mtime = 0;
  await new Promise((r) => setTimeout(r, 2300));
  assert.deepEqual(w.state.events, [], 'no «adopted»: there is nothing to adopt');
  assert.deepEqual(await w.remove().then((r) => r.status), 200, 'and the wait is gone: deleting is not «adopting»');
});

test('«Borrar las automáticas»: one pair of readings for the batch; a live one and one just written stay, the two quiet ones go, and the answer says why', async () => {
  const ids = ['8a8a8a8a-0000-4000-8000-000000000001', '8a8a8a8a-0000-4000-8000-000000000002', '8a8a8a8a-0000-4000-8000-000000000003', '8a8a8a8a-0000-4000-8000-000000000004'];
  const [live, written, quietA, quietB] = ids as [string, string, string, string];
  const views = ids.map((id) => ({ ...view, id, automatic: true, entrypoint: 'sdk-cli' }));
  let reads = 0;
  let sleeps = 0;
  const moved: string[] = [];
  const events: string[] = [];
  const d = {
    external: {
      one: async () => null,
      // The live one shows up only in the second reading: one reading alone would have missed it.
      live: async () => (reads++ === 1 ? [{ ...entry('busy'), sessionId: live }] : []),
      registryPresent: async () => true,
      invalidate: () => {},
    },
    sessions: { owns: () => false, adopt: async () => {} },
    hub: { publish: (type: string) => { events.push(type); } },
    history: async () => [],
    transcriptMtime: async (id: string) => (id === written ? Date.now() - 1000 : 1),
    terminate: async () => {},
    sleep: async () => { sleeps++; },
    trash: { move: async (id: string) => { moved.push(id); return `t-${id}`; }, restore: async () => ({}) },
  } as unknown as ExternalDeps;
  const { removeMany } = outsideSessions(d);
  const r = await removeMany(views);
  assert.deepEqual(r, { trashed: [`t-${quietA}`, `t-${quietB}`], skipped: { live: 1, writing: 1 } });
  assert.deepEqual(moved, [quietA, quietB]);
  assert.equal(sleeps, 1, 'one wait of 3 s for the whole batch, not one per session');
  assert.equal(reads, 4, 'two readings for all, then one check after each move');
  assert.deepEqual(events, ['external-changed', 'external-changed']);
});

test('«Borrar las automáticas»: no registry folder or a failed reading leaves them all, and one that «Borrar…» is checking is skipped', async () => {
  const deps = (o: { present?: boolean; live?: () => Promise<RegistryEntry[]> }) => ({
    external: { one: async () => view, live: o.live ?? (async () => []), registryPresent: async () => o.present ?? true, invalidate: () => {} },
    sessions: { owns: () => false, adopt: async () => {} },
    hub: { publish: () => {} }, history: async () => [], transcriptMtime: async () => 1, terminate: async () => {}, sleep: async () => {},
    trash: { move: async () => 'tid', restore: async () => ({}) },
  }) as unknown as ExternalDeps;
  const two = [view, { ...view, id: '8a8a8a8a-0000-4000-8000-000000000009' }];
  assert.deepEqual(await outsideSessions(deps({ present: false })).removeMany(two), { trashed: [], skipped: { unknown: 2 } });
  assert.deepEqual(await outsideSessions(deps({ live: async () => { throw new Error('EACCES'); } })).removeMany(two), { trashed: [], skipped: { unknown: 2 } });
  // While «Borrar…» of one checks it, the batch leaves it.
  let open: () => void = () => {};
  const gate = new Promise<void>((r) => { open = r; });
  const o = outsideSessions(deps({ live: async () => { await gate; return []; } }));
  const single = o.routes.find((x) => x.path === '/api/external/:id/remove')!;
  const res = { writeHead: () => {}, end: () => {} };
  const one = single.handler({ res, params: { id: ID }, body: async () => ({}) } as never);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  const batch = o.removeMany([view]);
  open();
  await one;
  assert.deepEqual(await batch, { trashed: [], skipped: { busy: 1 } });
});

test('«Borrar…» whose trash entry cannot be written down answers 507 trash-unsaved, and nothing changed for other tabs', async () => {
  const t = setup({ moveFails: new Error('trash-unsaved') });
  assert.deepEqual(await t.remove(), { status: 507, body: { error: 'trash-unsaved' } });
  assert.deepEqual(t.state.events, []);
});

test('«Borrar las automáticas»: retaken, moved in part and not noted down are counted apart, never as deleted', async () => {
  const ids = ['8b8b8b8b-0000-4000-8000-000000000001', '8b8b8b8b-0000-4000-8000-000000000002', '8b8b8b8b-0000-4000-8000-000000000003', '8b8b8b8b-0000-4000-8000-000000000004'];
  const [retaken, stuck, unsaved, fine] = ids as [string, string, string, string];
  let reads = 0;
  let afterMove = false;
  const d = {
    external: {
      one: async () => null,
      // After the retaken one moves, a process shows up for it (the check after the move).
      live: async () => { reads++; return afterMove ? [{ ...entry('busy'), sessionId: retaken }] : []; },
      registryPresent: async () => true,
      invalidate: () => {},
    },
    sessions: { owns: () => false, adopt: async () => {} },
    hub: { publish: () => {} }, history: async () => [], transcriptMtime: async () => 1, terminate: async () => {}, sleep: async () => {},
    trash: {
      move: async (id: string) => {
        if (id === stuck) throw Object.assign(new Error('stuck'), { entryId: 'kept' });
        if (id === unsaved) throw new Error('trash-unsaved');
        afterMove = id === retaken;
        return `t-${id}`;
      },
      // It cannot go back: it stays in the trash, said as «retaken».
      restore: async () => null,
    },
  } as unknown as ExternalDeps;
  const r = await outsideSessions(d).removeMany(ids.map((id) => ({ ...view, id, automatic: true })));
  assert.deepEqual(r, { trashed: [`t-${fine}`], skipped: { retaken: 1, stuck: 1, unsaved: 1 } });
  assert.ok(reads >= 2);
});
