import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { readSources, type Approvals, type Asked, type WebCalls } from '../src/core/pages/sources/index.ts';
import { validateRecipe } from '../src/shared/pages/validate.ts';
import type { PageData } from '../src/shared/pages/types.ts';

/**
 * A web source (spec 6, «Páginas»): any API Battuta asks itself. A stand-in of Search Console (POST
 * with dates in its body and a bearer key) and of an ERP (GET with a key header and pages), on this
 * computer. Keys named, kept per origin, never followed elsewhere.
 */

const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

let url = '';
let other = '';
const hits: { path: string; auth: string | undefined; key: string | undefined; body: string }[] = [];
let close: () => Promise<void>;
before(async () => {
  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    hits.push({ path: `${u.pathname}${u.search}`, auth: req.headers.authorization, key: req.headers.key as string | undefined, body: await read(req) });
    if (u.pathname === '/gsc/query') {
      if (req.headers.authorization !== 'Bearer gsc-key') return json(res, 401, { error: { message: 'unauthorized' } });
      return json(res, 200, { rows: [{ keys: ['2026-12-01'], clicks: 12, impressions: 300, position: 4.5 }, { keys: ['2026-12-02'], clicks: 9, impressions: 280, position: 5.1 }] });
    }
    if (u.pathname === '/erp/invoices') {
      if (req.headers.key !== 'erp-key') return json(res, 401, { error: 'bad key' });
      const page = Number(u.searchParams.get('page') ?? '1');
      return json(res, 200, page <= 2 ? [{ num: `F-${page}`, total: page * 100, date: 1797289200 + page }] : []);
    }
    if (u.pathname === '/linked') {
      const n = Number(u.searchParams.get('n') ?? '1');
      return json(res, 200, { items: [{ n }], next: n < 3 ? `/linked?n=${n + 1}` : n === 3 ? `${other}/linked?n=4` : null });
    }
    if (u.pathname === '/moved') { res.writeHead(302, { location: '/gsc/query' }); return res.end(); }
    if (u.pathname === '/broken') return json(res, 500, { error: 'boom' });
    json(res, 404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  other = `http://localhost:${(server.address() as AddressInfo).port}`;
  close = () => new Promise<void>((r) => server.close(() => r()));
});
after(async () => { await close(); });

/** The person: the keys they keep by name and origin, their approvals, and the cards they answer (typing a key when it asks for one). */
function person(o: { card?: 'allow' | 'deny' | null; type?: Record<string, string>; open?: boolean } = {}) {
  const keys = new Map<string, string>();
  const grants = new Set<string>();
  const named: (string[] | undefined)[] = [];
  const cards: Asked[] = [];
  const fetched: string[] = [];
  const web: WebCalls = {
    fetch: (u, init) => { fetched.push(u); return fetch(u, init); },
    allowPrivate: () => o.open ?? true,
    secret: async (name, origin) => keys.get(`${name}@${origin}`) ?? null,
    keyName: (name, origin) => `${name}@${origin}`,
  };
  const approvals: Approvals = {
    approval: (_w, _a, print) => (grants.has(print) ? 'yes' : 'ask'),
    approve: async (_w, a, print) => { grants.add(print); named.push(a.keys); },
    ...(o.card === null ? {} : {
      card: async (asked: Asked[]) => {
        for (const shown of asked) {
          cards.push(shown);
          for (const x of shown.secrets ?? []) if (!x.kept && o.type?.[x.name]) keys.set(`${x.name}@${shown.id}`, o.type[x.name]!);
        }
        return o.card ?? 'allow';
      },
    }),
  };
  return { keys, grants, named, cards, fetched, deps: { forbidden: [], trashDir: '/nonexistent', now: () => Date.UTC(2026, 11, 15, 7), web, approvals } };
}

const W = { cwd: '/p/tienda', projectPath: '/p/tienda' };
const gsc = () => ({
  id: 'busquedas', kind: 'http', label: 'Búsquedas', system: 'Search Console', says: 'Lee los clics de Google de cada día.', date: 'fecha', time_zone: 'America/Los_Angeles',
  request: { method: 'POST', url: `${url}/gsc/query`, headers: { Authorization: 'Bearer {{secret:gsc}}' }, body: { startDate: '{{today-30d}}', endDate: '{{today}}', dimensions: ['date'] } },
  rows: { at: 'rows', columns: [{ name: 'fecha', at: 'keys.0', type: 'date' }, { name: 'clics', at: 'clicks', type: 'number' }, { name: 'posicion', at: 'position', type: 'number' }] },
});
const recipe = (...sources: unknown[]) => ({ template: 'panel', time_zone: 'Europe/Madrid', sources });

test('a web source is approved once on its card, where the person types the key it names; its body carries the dates', async () => {
  const p = person({ type: { gsc: 'gsc-key' } });
  hits.length = 0;
  const r = await readSources(p.deps, W, recipe(gsc()));
  assert.deepEqual(r.problems, {});
  assert.deepEqual(r.data.sources!.busquedas!.rows, [['2026-12-01', 12, 4.5], ['2026-12-02', 9, 5.1]]);
  assert.equal(r.data.sources!.busquedas!.origin.host, new URL(url).host);
  assert.equal(p.cards.length, 1);
  const card = p.cards[0]!;
  assert.deepEqual([card.kind, card.id, card.tool, card.sources[0]!.says], ['http', url, 'POST /gsc/query', 'Lee los clics de Google de cada día.']);
  assert.deepEqual(card.secrets, [{ name: 'gsc', kept: false }]);
  assert.equal((card.detail.headers as Record<string, string>).Authorization, 'Bearer {{secret:gsc}}', 'the card shows the key by its name');
  assert.deepEqual(JSON.parse(hits[0]!.body), { startDate: '2026-11-14', endDate: '2026-12-14', dimensions: ['date'] }, 'its dates, in the source\'s zone');
  assert.doesNotMatch(JSON.stringify(r.data), /gsc-key/);
  assert.deepEqual(p.named, [['gsc']], 'the approval names its key, to take it away with the last one');
  // Read again with nobody to ask: approved, and the key is kept.
  const { card: _c, ...noCard } = p.deps.approvals;
  const again = await readSources({ ...p.deps, approvals: noCard }, W, recipe(gsc()), r.data, { force: true });
  assert.deepEqual(again.problems, {});
  assert.equal(again.changed, false, 'the same answer');
});

test('a key is kept for its origin only: the same name at another address is asked again, and a key taken away is said', async () => {
  const p = person({ type: { gsc: 'gsc-key' } });
  await readSources(p.deps, W, recipe(gsc()));
  const elsewhere = { ...gsc(), request: { ...gsc().request, url: `${other}/gsc/query` } };
  const r = await readSources(p.deps, W, recipe(elsewhere));
  assert.deepEqual(p.cards.at(-1)!.secrets, [{ name: 'gsc', kept: false }], 'not kept for that origin');
  assert.deepEqual(r.problems, {});
  p.keys.clear();
  const gone = await readSources({ ...p.deps, approvals: { ...p.deps.approvals, card: undefined } as Approvals }, W, recipe(gsc()), {}, { force: true });
  assert.deepEqual(gone.problems.busquedas, { error: 'no-secret', detail: 'gsc' });
});

test('pages by a number until one comes empty, and pages by the next address of the same origin only', async () => {
  const p = person({ type: { erp: 'erp-key' } });
  const erp = {
    id: 'facturas', kind: 'http', label: 'Facturas', system: 'ERP', says: 'Lee las facturas emitidas.', date: 'fecha',
    request: { url: `${url}/erp/invoices`, headers: { key: '{{secret:erp}}', Accept: 'application/json' } }, pages: { param: 'page' },
    rows: { columns: [{ name: 'num' }, { name: 'total', type: 'number' }, { name: 'fecha', at: 'date', type: 'date', parse: 'unix' }] },
  };
  hits.length = 0;
  const r = await readSources(p.deps, W, recipe(erp));
  assert.deepEqual(r.problems, {});
  assert.deepEqual(r.data.sources!.facturas!.rows.map((x) => x[0]), ['F-1', 'F-2']);
  assert.deepEqual(hits.map((h) => h.path), ['/erp/invoices?page=1', '/erp/invoices?page=2', '/erp/invoices?page=3']);
  const linked = { id: 'l', kind: 'http', label: 'L', says: 'Lee la lista.', request: { url: `${url}/linked` }, pages: { next: 'next' }, rows: { at: 'items' } };
  const l = await readSources(p.deps, W, recipe(linked));
  assert.deepEqual(l.problems.l, { error: 'redirect', detail: other }, 'the fourth page is elsewhere: never asked');
  assert.equal(p.fetched.filter((x) => x.startsWith(other)).length, 0);
});

test('a redirect is never followed, an error is said with what came, and a private address needs the person\'s yes in Ajustes', async () => {
  const p = person({ type: { gsc: 'gsc-key' } });
  const moved = { ...gsc(), request: { ...gsc().request, url: `${url}/moved` } };
  hits.length = 0;
  assert.deepEqual((await readSources(p.deps, W, recipe(moved))).problems.busquedas, { error: 'redirect', detail: '302' });
  assert.deepEqual(hits.map((h) => h.path), ['/moved'], 'its key went nowhere else');
  const broken = { ...gsc(), request: { ...gsc().request, url: `${url}/broken` } };
  const b = await readSources(p.deps, W, recipe(broken));
  assert.equal(b.problems.busquedas?.error, 'http-status');
  assert.match(b.problems.busquedas?.detail ?? '', /^500: .*boom/);
  const closed = person({ open: false });
  assert.equal((await readSources(closed.deps, W, recipe(gsc()))).problems.busquedas?.error, 'private-address');
  assert.equal(closed.fetched.length + closed.cards.length, 0, 'nothing asked, nobody asked');
  const no = person({ card: 'deny' });
  assert.equal((await readSources(no.deps, W, recipe(gsc()))).problems.busquedas?.error, 'denied');
  assert.equal(no.fetched.length, 0);
});

test('what is approved of a web source is its origin\'s GET, whatever its path; a POST, its whole request; a new key asks', async () => {
  const p = person({ type: { erp: 'erp-key', other: 'k2' } });
  const list = (path: string, more: Record<string, unknown> = {}) => ({ id: path, kind: 'http', label: path, says: 'Lee la lista.', request: { url: `${url}${path}`, headers: { key: '{{secret:erp}}' } }, rows: { at: 'items' }, ...more });
  assert.deepEqual((await readSources(p.deps, W, recipe(list('/linked')))).problems, {});
  assert.equal(p.cards.length, 1);
  assert.deepEqual([p.cards[0]!.tool, p.cards[0]!.sources[0]!.label], ['GET', '/linked'], 'the origin\'s GET, whatever its path');
  await readSources(p.deps, W, recipe(list('/linked?page=2', { label: 'Otra' })));
  assert.equal(p.cards.length, 1, 'another path and another name: nothing asked');
  await readSources(p.deps, W, recipe({ ...list('/linked'), request: { url: `${url}/linked`, headers: { key: '{{secret:erp}}', more: '{{secret:other}}' } } }));
  assert.equal(p.cards.length, 2, 'a new key is asked, and typed, on its card');
  const post = (path: string) => ({ ...gsc(), request: { ...gsc().request, url: `${url}${path}` } });
  const q = person({ type: { gsc: 'gsc-key' } });
  await readSources(q.deps, W, recipe(post('/gsc/query')));
  await readSources(q.deps, W, recipe({ ...post('/gsc/query'), label: 'Otra' }));
  assert.equal(q.cards.length, 1, 'the same request under another name: nothing asked');
  // A mutation on the same path, with the person's key: asked, never ridden on the first one.
  const mutation = { ...post('/gsc/query'), id: 'borrar', label: 'Borrar', request: { ...post('/gsc/query').request, body: { query: 'mutation { deleteSite(id: 1) }' } } };
  await readSources(q.deps, W, recipe(mutation));
  assert.equal(q.cards.length, 2, 'the same POST path with another body asks');
  await readSources(q.deps, W, recipe({ ...post('/gsc/query'), request: { ...post('/gsc/query').request, url: `${url}/gsc/query?dry=0` } }));
  assert.equal(q.cards.length, 3, 'and with another query');
  await readSources(q.deps, W, recipe(post('/gsc/other')));
  assert.equal(q.cards.at(-1)!.tool, 'POST /gsc/other', 'and another path');
  // Two POSTs of a page with different bodies are two approvals on its card, each with its body.
  const r = person({ type: { gsc: 'gsc-key' } });
  await readSources(r.deps, W, recipe(post('/gsc/query'), mutation));
  assert.deepEqual(r.cards.map((c) => (c.detail.body as Record<string, unknown>).query ?? 'dates'), ['dates', 'mutation { deleteSite(id: 1) }']);
});

test('a web source never writes a key: only named in a header, never in its address or its body; https only, and no name in it', () => {
  const data: PageData = { sources: { w: { origin: { kind: 'http', host: 'x', readAt: '2026-12-15T07:00:00Z' }, columns: [{ name: 'fecha', type: 'date' }], rows: [] } } };
  const at = (request: unknown, more: Record<string, unknown> = {}) => validateRecipe({ template: 'panel', title: 'T', sources: [{ id: 'w', kind: 'http', label: 'W', says: 'x', date: 'fecha', request, ...more }], tabs: [{ id: 't', title: 'T', blocks: [] }] }, data).map((x) => `${x.at} ${x.code}`).sort();
  assert.deepEqual(at({ url: 'https://api.holded.com/api/invoicing/v1/documents/invoice?starttmp={{year_start|unix}}', headers: { key: '{{secret:holded}}' } }, { pages: { param: 'page', max: 20 } }), []);
  assert.deepEqual(at({ url: 'https://api.example.com/x', headers: { Authorization: 'Bearer abc123', 'X-Api-Key': 'abc', Accept: '{{ayer}}' } }), [
    'sources[0].request.headers.Accept bad-placeholder',
    'sources[0].request.headers.Authorization key-argument',
    'sources[0].request.headers.X-Api-Key key-argument',
  ]);
  assert.deepEqual(at({ url: 'https://api.example.com/x?token={{secret:t}}', body: { q: '{{secret:t}}', api_key: 'x' } }), [
    'sources[0].request.body.api_key key-argument',
    'sources[0].request.body.q secret-outside-header',
    'sources[0].request.url secret-outside-header',
  ]);
  assert.deepEqual(at({ url: 'https://api.example.com/x?api_key=abc' }), ['sources[0].request.url secret-outside-header']);
  assert.deepEqual(at({ url: 'http://api.example.com/x' }), ['sources[0].request.url bad-url']);
  assert.deepEqual(at({ url: 'https://ana:pw@api.example.com/x' }), ['sources[0].request.url bad-url']);
  assert.deepEqual(at({ url: 'https://api.example.com/x', method: 'DELETE' }), ['sources[0].request.method bad-value']);
  assert.deepEqual(at({ url: 'https://api.example.com/x' }, { pages: { max: 80 } }), ['sources[0].pages.max bad-value', 'sources[0].pages.param missing-field']);
});
