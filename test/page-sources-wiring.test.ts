import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { tempDir } from './helpers.ts';
import { Access } from '../src/core/access.ts';
import type { Connectors } from '../src/core/connectors.ts';
import { askSources, keepPageSecret, pageApprovals, pageConnectors, pageSecretName, pageWeb } from '../src/wiring/page-sources.ts';

let dir: string;
let cleanup: () => Promise<void>;
before(async () => { ({ dir, cleanup } = await tempDir('page-src-wiring-')); });
after(async () => { await cleanup(); });

const W = { cwd: '/p/tienda', projectPath: '/p/tienda' };
const CALL = { kind: 'connector' as const, id: 'analytics', tool: 'run_report' };

/** The person's connectors as a flow sees them: one read-only tool, the calls made and the yes given. */
function connectors(decision: 'yes' | 'ask' | 'no' = 'ask') {
  const runs: { input: Record<string, unknown>; asked: string | null }[] = [];
  const tool = { name: 'analytics__run_report', connector: 'analytics', tool: 'run_report', description: 'Runs a report', schema: '{}', readOnly: true, decision };
  const c = {
    find: async () => (decision === 'no' ? [] : [tool]),
    view: async () => ({ connectors: [] }),
    run: async (o: { input: Record<string, unknown>; ask?: () => Promise<string> }) => {
      // The connector asks about a tool set to ask; the page's approval answers yes.
      const asked = decision === 'ask' && o.ask ? await o.ask() : null;
      runs.push({ input: o.input, asked });
      return '[External content from analytics · run_report · 0123456789abcdef: x]\n{"rows":[]}\n[End of external content · 0123456789abcdef]';
    },
  } as unknown as Connectors;
  return { c, runs };
}

test('a source\'s approval is kept in access.json for its project, bound to what it reads; Ajustes lists it and it can be taken away', async () => {
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const { c, runs } = connectors();
  const d = { ...pageConnectors({ connectors: () => c, caller: 'page' }), ...pageApprovals({ access }) };
  assert.equal(d.approval(W, CALL, 'print-1'), 'ask');
  await d.approve(W, CALL, 'print-1');
  assert.equal(d.approval(W, CALL, 'print-1'), 'yes');
  assert.equal(d.approval(W, CALL, 'print-2'), 'ask', 'another call is another approval');
  assert.equal(d.approval({ cwd: '/p/otro', projectPath: '/p/otro' }, CALL, 'print-1'), 'ask', 'another project too');
  const [row] = access.rows();
  assert.equal(row!.kind, 'page-source');
  assert.equal(row!.rule, 'page-source:analytics:run_report');
  assert.equal(row!.projectPath, '/p/tienda');
  await access.remove(row!.id);
  assert.equal(d.approval(W, CALL, 'print-1'), 'ask');
  // The call goes through the connectors with the person's yes, its answer unmarked.
  assert.deepEqual(await d.describe(W, 'analytics', 'run_report'), { readOnly: true });
  const r = await d.call(W, 'analytics', 'run_report', { a: 1 }, AbortSignal.timeout(1000));
  assert.deepEqual(r, { ok: true, text: '{"rows":[]}' });
  assert.deepEqual(runs, [{ input: { a: 1 }, asked: 'allow' }]);
});

test('a tool the person set to no is not there for a page, whatever was approved', async () => {
  const access = new Access(join(dir, 'access-no.json'), 'p1');
  await access.load();
  const { c } = connectors('no');
  const d = pageConnectors({ connectors: () => c, caller: 'page' });
  assert.equal(await d.describe(W, 'analytics', 'run_report'), null);
});

test('the one card a session shows for a page\'s new sources carries each approval once, with what each source reads, and its answer is the page\'s', async () => {
  const asks: unknown[] = [];
  const sessions = { battutaToolAsk: async (_id: string, r: unknown) => { asks.push(r); return 'always' as const; } };
  const asked = [
    { kind: 'connector' as const, id: 'analytics', tool: 'run_report', sources: [{ label: 'Web', says: 'Lee las sesiones.', system: 'Analytics' }], detail: { a: '2026-12-15' } },
    { kind: 'script' as const, id: 'scripts/g.sh', tool: 'sh scripts/g.sh', sources: [{ label: 'Días', says: 'Lee los días.' }, { label: 'Páginas', says: 'Lee las páginas.' }], detail: { command: ['sh', 'scripts/g.sh', 'dia'] } },
  ];
  assert.equal(await askSources(sessions as never, 's1', asked), 'allow');
  assert.deepEqual(asks[0], {
    tool: 'create_page',
    input: { sources: [{ connector: 'analytics', tool: 'run_report', reads: ['Web'] }, { program: 'scripts/g.sh', runs: 'sh scripts/g.sh', reads: ['Días', 'Páginas'] }] },
    toolCall: { kind: 'other', title: 'analytics · run_report, scripts/g.sh · sh scripts/g.sh' },
    sources: [
      { kind: 'connector', id: 'analytics', tool: 'run_report', sources: [{ label: 'Web', says: 'Lee las sesiones.', system: 'Analytics' }], detail: { a: '2026-12-15' } },
      { kind: 'script', id: 'scripts/g.sh', tool: 'sh scripts/g.sh', sources: [{ label: 'Días', says: 'Lee los días.' }, { label: 'Páginas', says: 'Lee las páginas.' }], detail: { command: ['sh', 'scripts/g.sh', 'dia'] } },
    ],
  });
  assert.equal(await askSources({ battutaToolAsk: async () => 'deny' } as never, 's1', asked), 'deny');
  assert.equal(await askSources(null, 's1', asked), 'cancelled');
});

test('a key typed on a web source\'s card is kept by its name and origin: another origin finds none', async () => {
  const kept = new Map<string, string>();
  const secrets = { kind: 'file', get: async (n: string) => kept.get(n) ?? null, set: async (n: string, v: string) => { kept.set(n, v); }, delete: async () => {}, check: async () => ({ ok: true }) };
  await keepPageSecret(secrets as never, 'holded', 'https://api.holded.com', 'k-1');
  const web = pageWeb({ secrets: secrets as never, allowPrivate: () => false });
  assert.equal(await web.secret('holded', 'https://api.holded.com'), 'k-1');
  assert.equal(await web.secret('holded', 'https://evil.example'), null);
  assert.notEqual(pageSecretName('holded', 'https://api.holded.com'), pageSecretName('holded', 'https://api.holded.com:8443'));
  assert.match(pageSecretName('Mi clave!', 'https://a.b'), /^page-source\.mi-clave-\.[0-9a-f]{12}$/);
  assert.equal(await pageWeb({ secrets: null, allowPrivate: () => false }).secret('holded', 'https://api.holded.com'), null);
});

test('an approved web source is a row of Ajustes › Permisos with its origin', async () => {
  const access = new Access(join(dir, 'access-web.json'), 'p1');
  await access.load();
  await pageApprovals({ access }).approve(W, { kind: 'http', id: 'https://api.holded.com', tool: 'GET' }, 'p');
  const [row] = access.rows();
  assert.equal(row!.rule, 'page-source-web:GET@https://api.holded.com');
  assert.equal(row!.kind, 'page-source');
  assert.equal(pageApprovals({ access }).approval(W, { kind: 'connector', id: 'https://api.holded.com', tool: 'GET' }, 'p'), 'ask', 'a connector of that name is another thing');
});

test('an approval names the keys of its source in the store; a program\'s row says its command', async () => {
  const access = new Access(join(dir, 'access-keys.json'), 'p1');
  await access.load();
  const a = pageApprovals({ access });
  await a.approve(W, { kind: 'http', id: 'https://api.holded.com', tool: 'GET /api/x', keys: ['holded'] }, 'w-1');
  await a.approve(W, { kind: 'script', id: 'scripts/erp.py', tool: 'python3 scripts/erp.py', keys: ['erp'] }, 's-1');
  const [web, script] = access.list();
  assert.deepEqual(web!.keys, [pageSecretName('holded', 'https://api.holded.com')]);
  assert.deepEqual(script!.keys, [pageSecretName('erp', 'script')], 'a program\'s keys are kept for programs, apart from any origin');
  assert.equal(a.approval(W, { kind: 'script', id: 'scripts/erp.py', tool: 'python3 scripts/erp.py' }, 's-1'), 'yes');
  assert.equal(a.approval(W, { kind: 'script', id: 'scripts/erp.py', tool: 'python3 scripts/erp.py' }, 's-2'), 'ask', 'the program changed');
  assert.deepEqual(access.rows().map((r) => r.rule).sort(), ['page-source-script:python3 scripts/erp.py', 'page-source-web:GET /api/x@https://api.holded.com']);
});
