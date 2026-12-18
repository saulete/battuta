import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routineRoutes } from '../src/server/routes/routines.ts';
import { calendarRoutes } from '../src/server/routes/routine-calendar.ts';

/**
 * Every route of Rutinas checks that the request comes from this core's own person (`own`), as
 * defence in depth behind the HTTP door, which already turns anyone else away:
 * another person gets a 404 and nothing is read, written, run or sent. The list
 * (`GET /api/routines`) is the one exception: it answers with what is shared and leaves out what is
 * the person's own (proposals, the session editing a draft), as Biblioteca and Recetas do
 * (test/routes-editing.test.ts).
 */

test('another person: every route of Rutinas but the list answers 404 and touches nothing', async () => {
  const touched: string[] = [];
  // Any dependency a route reaches is recorded: none may be reached.
  const spy = (name: string): unknown => new Proxy(() => {}, {
    get: (_t, key) => (key === 'then' ? undefined : spy(`${name}.${String(key)}`)),
    apply: () => { touched.push(name); return undefined; },
  });
  const deps = new Proxy({ owns: async () => false }, {
    get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : spy(String(key))),
  });
  const routes = routineRoutes(deps as never);
  const checked = routes.filter((r) => !(r.method === 'GET' && r.path === '/api/routines'));
  assert.ok(checked.length >= 20, `every route is looked at (${checked.length})`);
  for (const r of checked) {
    touched.length = 0;
    const res = { writeHead: () => res, setHeader: () => res, end: () => { touched.push('response'); } };
    // A body each route takes as valid: reading it (to check its shape first) is no harm; acting is.
    const call = async () => r.handler({
      req: {} as never, res: res as never, params: { id: 'x1', pid: 'p1' },
      url: new URL('http://127.0.0.1/?schedule=0+9+*+*+*&path=%2Fw'),
      body: async () => ({}),
    } as never);
    await assert.rejects(call, (e: { status?: number }) => e.status === 404, `${r.method} ${r.path}: 404 for another person`);
    assert.deepEqual(touched, [], `${r.method} ${r.path}: nothing touched`);
  }
});

test('the calendar\'s subscription (its address carries a live token) is the person\'s own: 404 to another, nothing issued nor revoked', async () => {
  const touched: string[] = [];
  const tokens = {
    view: async () => { touched.push('view'); return { token: 'live-token', createdAt: 1 }; },
    issue: async () => { touched.push('issue'); return { token: 'new-token', createdAt: 2 }; },
    revoke: async () => { touched.push('revoke'); },
    verify: async () => true,
  };
  const routes = calendarRoutes({ owns: async () => false, tokens, routines: () => [], now: () => 0, view: () => ({}) } as never);
  const paths = ['GET /api/routines/calendar', 'GET /api/routines/calendar/subscription', 'POST /api/routines/calendar/subscription', 'POST /api/routines/calendar/subscription/revoke'];
  for (const p of paths) {
    const r = routes.find((x) => `${x.method} ${x.path}` === p);
    assert.ok(r, p);
    const res = { writeHead: () => res, setHeader: () => res, end: () => { touched.push('response'); } };
    await assert.rejects(async () => r.handler({ req: { headers: { host: 'x' } } as never, res: res as never, params: {}, url: new URL('http://127.0.0.1/?from=0&to=1&unit=hour'), body: async () => ({}) } as never),
      (e: { status?: number }) => e.status === 404, `${p}: 404 for another person`);
  }
  assert.deepEqual(touched, [], 'the link never read, issued nor revoked, and nothing answered');
  // The person themself: the link as before.
  const mine = calendarRoutes({ owns: async () => true, tokens, routines: () => [], now: () => 0, view: () => ({}) } as never);
  let sent: unknown = null;
  const res = { writeHead: () => res, setHeader: () => res, end: (t: string) => { sent = JSON.parse(t); } };
  await mine.find((x) => x.method === 'GET' && x.path === '/api/routines/calendar/subscription')!.handler({ req: { headers: { host: 'b.test' } } as never, res: res as never, params: {}, body: async () => ({}) } as never);
  assert.match((sent as { url: string }).url, /live-token\.ics$/);
});

test('the list is answered to another person, without what is the person\'s own', async () => {
  const view = { routines: [{ id: 'r1', name: 'informe' }], scheduled: [], proposals: [{ id: 'p1' }], attention: [] };
  const routes = routineRoutes({ owns: async () => false, routines: { view: () => view } } as never);
  const out: { status: number; body: unknown } = { status: 0, body: null };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, setHeader: () => res, end: (t: string) => { out.body = JSON.parse(t); } };
  await routes.find((r) => r.method === 'GET' && r.path === '/api/routines')!.handler({ req: {} as never, res, params: {}, body: async () => ({}) } as never);
  assert.equal(out.status, 200);
  assert.deepEqual((out.body as { proposals: unknown[] }).proposals, [], 'no proposals of the person');
});

test('another person: every route of a routine with steps (its card, «Qué hace», «Cambiar», the box, its sessions, the drawing of a session writing one) answers 404 and touches nothing', async () => {
  const { flowRoutineRoutes } = await import('../src/server/routes/flow-routines.ts');
  const touched: string[] = [];
  const spy = (name: string): never => (async () => { touched.push(name); return {}; }) as never;
  const routes = flowRoutineRoutes({
    owns: async () => false, card: spy('card'), tryProposal: () => { touched.push('try'); }, routineView: spy('routineView'),
    confirm: spy('confirm'), choose: spy('choose'), stepModel: spy('stepModel'), session: spy('session'), hint: spy('hint'), restoreVersion: spy('restoreVersion'), sessionDraft: spy('sessionDraft'),
    memory: spy('memory'), memoryReset: spy('memoryReset'), memoryBack: spy('memoryBack'),
  });
  assert.ok(routes.some((r) => r.path === '/api/routines/:id/flow/chosen'), '«Cambiar» is one of them');
  assert.ok(routes.some((r) => r.path === '/api/routines/session-flow/:sid'), 'the drawing of «Nuevo flujo» is one of them');
  for (const r of routes) {
    const res = { writeHead: () => res, setHeader: () => res, end: () => { touched.push('response'); } };
    await assert.rejects(async () => r.handler({ req: {} as never, res: res as never, params: { id: 'x1', pid: 'p1', sid: 's1' }, url: new URL('http://127.0.0.1/'), body: async () => ({}) } as never),
      (e: { status?: number }) => e.status === 404, `${r.method} ${r.path}: 404 for another person`);
  }
  assert.deepEqual(touched, [], 'nothing read, changed, started or answered');
});
