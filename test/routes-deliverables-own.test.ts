import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliverableRoutes } from '../src/server/routes/deliverables.ts';
import { pageRoutes } from '../src/server/routes/pages.ts';

/**
 * ¡Copies by id are the person's too: another person gets a 404 before the copy is
 * looked for, and nothing is read. The response shape does not change.
 */
test('another person gets 404 on a copy bundle and its pieces, and nothing is touched', async () => {
  let touched = 0;
  const deps = {
    view: async () => ({ delivered: [], suggested: [] }),
    owns: async () => false,
    bundle: async () => { touched++; return null; },
    asset: async () => { touched++; return null; },
  };
  const routes = deliverableRoutes(deps as never);
  for (const path of ['/api/deliverables/bundle', '/api/deliverables/asset']) {
    const r = routes.find((x) => x.method === 'GET' && x.path === path);
    assert.ok(r, path);
    const res = { writeHead: () => res, setHeader: () => res, end: () => { touched++; } };
    await assert.rejects(
      async () => r.handler({ req: {} as never, res: res as never, params: {}, url: new URL('http://127.0.0.1/?id=x1&src=x.png'), body: async () => ({}) } as never),
      (e: { status?: number }) => e.status === 404,
      `${path}: 404 for another person`,
    );
  }
  assert.equal(touched, 0, 'nothing read and nothing answered');
});

test('another person gets 404 on bringing a page up to date, and no version is written', async () => {
  let touched = 0;
  const routes = pageRoutes({ frame: async () => null, refresh: async () => { touched++; return { state: 'refreshed' }; }, owns: async () => false });
  const r = routes.find((x) => x.method === 'POST' && x.path === '/api/deliverables/page-refresh')!;
  const res = { writeHead: () => res, setHeader: () => res, end: () => { touched++; } };
  await assert.rejects(
    async () => r.handler({ req: {} as never, res: res as never, params: {}, url: new URL('http://127.0.0.1/'), body: async () => { touched++; return { id: 'x1' }; } } as never),
    (e: { status?: number }) => e.status === 404,
  );
  assert.equal(touched, 0, 'nothing read, nothing written');
});
