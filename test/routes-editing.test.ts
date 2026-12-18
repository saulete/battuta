import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Routines } from '../src/core/routines.ts';
import { tempDir } from './helpers.ts';
import { routineRoutes } from '../src/server/routes/routines.ts';
import { libraryRoutes } from '../src/server/routes/library.ts';
import { recipeRoutes } from '../src/server/routes/recipes.ts';
import type { RoutinesView } from '../src/shared/api.ts';

/**
 * Who is editing a routine, a recipe or a skill (4B): the session with the open draft is only said
 * to the person it belongs to, as the proposals are. Another person reading the list gets `null`
 * where the session would be, so their page offers no «Descartar el borrador».
 */

/** A response the route writes into: its status and its JSON. */
function sink() {
  const out: { status: number; body: unknown } = { status: 0, body: null };
  const res = {
    writeHead: (status: number) => { out.status = status; return res; },
    setHeader: () => res,
    end: (text: string) => { out.body = JSON.parse(text); },
  };
  return { res, out };
}

const get = (routes: ReturnType<typeof routineRoutes>, path: string) => routes.find((r) => r.method === 'GET' && r.path === path)!;

test('a routine, a recipe and a skill: the editing session is only for its owner; another person gets null', async () => {
  const owner = { owns: async () => true };
  const stranger = { owns: async () => false };

  // What is the person's own besides: a scheduled message (its text), the runs that wait for them and
  // those set aside for later. Their own routes answer another person 404; the list leaves them out too.
  const routinesView = {
    routines: [{ id: 'r1', name: 'informe', editing: { sessionId: 's1' } }], proposals: [{ id: 'p1' }],
    scheduled: [{ id: 'sc1', text: 'recuérdame la factura' }], attention: [{ id: 'run1' }], later: [{ id: 'run2' }],
  };
  const routinesDeps = (owns: () => Promise<boolean>) => ({ ...owner, owns, editing: () => ({ sessionId: 's1' }), routines: { view: () => routinesView } }) as never;
  for (const [owns, expected, proposals] of [[true, { sessionId: 's1' }, 1], [false, null, 0]] as const) {
    const { res, out } = sink();
    const routes = routineRoutes(routinesDeps(async () => owns));
    await get(routes, '/api/routines').handler({ req: {} as never, res, params: {}, body: async () => ({}) } as never);
    const body = out.body as RoutinesView;
    assert.deepEqual(body.routines[0]!.editing ?? null, expected, `the routine, owns=${owns}`);
    assert.equal(body.proposals.length, proposals, 'the proposals follow the same rule');
    assert.equal(body.scheduled.length, proposals, `the scheduled messages too, owns=${owns}`);
    assert.equal(body.attention.length, proposals, `the runs that wait too, owns=${owns}`);
    assert.equal(body.later?.length, proposals, `the runs set aside too, owns=${owns}`);
    assert.equal(body.routines.length, 1, 'the routines themselves are shared');
  }

  const libraryView = {
    layers: [{ id: 'user-local', kind: 'library', pieces: [{ name: 'informe-semanal', editing: { sessionId: 's2' } }] }],
    proposals: [{ id: 'p1' }],
  };
  for (const [owns, expected, proposals] of [[true, { sessionId: 's2' }, 1], [false, null, 0]] as const) {
    const { res, out } = sink();
    const routes = libraryRoutes({ owns: async () => owns, view: async () => libraryView } as never);
    await get(routes, '/api/library').handler({ req: {} as never, res, params: {}, body: async () => ({}) } as never);
    const body = out.body as { layers: { kind: string; pieces: { editing?: unknown }[] }[]; proposals: unknown[] };
    assert.deepEqual(body.layers[0]!.pieces[0]!.editing ?? null, expected, `the piece, owns=${owns}`);
    assert.equal(body.proposals.length, proposals, 'the proposals follow the same rule');
  }

  const recipesView = { recipes: [{ name: 'informe-semanal', editing: { sessionId: 's3' } }], proposals: [{ id: 'p1' }], bridge: null };
  for (const [owns, expected, proposals] of [[true, { sessionId: 's3' }, 1], [false, null, 0]] as const) {
    const { res, out } = sink();
    const routes = recipeRoutes({ owns: async () => owns, view: async () => recipesView } as never);
    await get(routes, '/api/recipes').handler({ req: {} as never, res, params: {}, body: async () => ({}) } as never);
    const body = out.body as { recipes: { editing?: unknown }[]; proposals: unknown[] };
    assert.deepEqual(body.recipes[0]!.editing ?? null, expected, `the recipe, owns=${owns}`);
    assert.equal(body.proposals.length, proposals, 'the proposals follow the same rule');
  }
});

test('two saves in flight with the same version: the check is where the write is, so only one wins', async () => {
  const t = await tempDir();
  try {
    const r = new Routines({ home: t.dir, publish: () => {}, runAi: async () => 's', runScript: async () => ({ exitCode: 0, logPath: '/log', durationMs: 1 }), send: async () => {} });
    await r.load();
    const made = await r.add({ name: 'informe', kind: 'ai', prompt: 'hazlo', schedule: '0 9 * * *', projectPath: '/w', notify: 'files', missed: 'once' });
    const rev = r.view().routines.find((x) => x.id === made.id)!.rev ?? 0;
    // The effort is fitted between the route's reading and its write: the gap where two saves met.
    let open!: () => void;
    const gate = new Promise<void>((done) => { open = done; });
    const routes = routineRoutes({
      routines: r, editing: () => null, sessionExists: () => true, checkMode: () => {},
      fitEffort: async (_assistant: unknown, _model: unknown, effort: unknown) => { await gate; return effort; },
    } as never);
    const edit = routes.find((x) => x.method === 'POST' && x.path === '/api/routines/:id')!;
    const call = (body: unknown) => {
      const { res } = sink();
      return edit.handler({ res, params: { id: made.id }, body: async (schema: { parse: (v: unknown) => unknown }) => schema.parse(body) } as never);
    };
    const first = call({ rev, name: 'Primera', effort: 'low' });
    const second = call({ rev, name: 'Segunda', effort: 'high' });
    open();
    const settled = await Promise.allSettled([first, second]);
    assert.equal(settled.filter((x) => x.status === 'fulfilled').length, 1, 'one save wins');
    const refused = settled.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    assert.equal((refused.reason as { status?: number }).status, 409, 'the other is refused');
    assert.equal((refused.reason as { message?: string }).message, 'changed');
    const now = r.view().routines.find((x) => x.id === made.id)!;
    assert.equal(now.rev, rev + 1, 'one change, one version');
    assert.ok(['Primera', 'Segunda'].includes(now.name), 'one of them, whole');
  } finally {
    await t.cleanup();
  }
});
