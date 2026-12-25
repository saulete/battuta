import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { readSources } from '../src/core/pages/sources/index.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { pageApprovals, pageConnectors } from '../src/wiring/page-sources.ts';
import { tempDir } from './helpers.ts';

/**
 * A connector source against a real connector (spec 6, «Páginas»): a stand-in of Google Analytics'
 * MCP server, with `run_report` (reads) and `create_property` (changes things), reached by
 * Battuta's own connectors. The person's approval, the dates filled in its call, the rows by the
 * recipe's paths, and the person's «no» for a tool, which always wins.
 */

const read = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
};
const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function analytics(): Promise<{ url: string; asked: unknown[]; close(): Promise<void> }> {
  const asked: unknown[] = [];
  const server = createServer(async (req, res) => {
    if (new URL(req.url ?? '/', 'http://127.0.0.1').pathname !== '/mcp' || req.method !== 'POST') { res.writeHead(405); return res.end(); }
    const msg = JSON.parse(await read(req)) as { id?: number; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: { date_ranges?: { start_date: string; end_date: string }[] } } };
    if (msg.method === 'initialize') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'analytics', version: '1' } } });
    if (msg.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (msg.method === 'tools/list') return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'run_report', description: 'Runs a Google Analytics report.', inputSchema: { type: 'object', properties: { property_id: { type: 'string' }, date_ranges: { type: 'array' } } }, annotations: { readOnlyHint: true } },
      { name: 'create_property', description: 'Creates a property.', inputSchema: { type: 'object', properties: {} }, annotations: {} },
    ] } });
    if (msg.method === 'tools/call') {
      asked.push(msg.params?.arguments);
      const end = msg.params?.arguments?.date_ranges?.[0]?.end_date ?? '2026-12-15';
      const day = end.replace(/-/g, '');
      const text = JSON.stringify({ dimensionHeaders: [{ name: 'date' }], metricHeaders: [{ name: 'sessions' }], rows: [
        { dimensionValues: [{ value: '20261201' }], metricValues: [{ value: '120' }] },
        { dimensionValues: [{ value: day }], metricValues: [{ value: '95' }] },
      ] });
      return json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } });
    }
    return json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, asked, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function memorySecrets(): Secrets {
  const kept = new Map<string, string>();
  return withLongSecrets({ kind: 'file', get: async (n) => kept.get(n) ?? null, set: async (n, v) => { kept.set(n, v); }, delete: async (n) => { kept.delete(n); }, check: async () => ({ ok: true }) }) as Secrets;
}

test('a page reads Google Analytics through the person\'s connector, once approved; the person\'s no for the tool wins', async () => {
  const { dir, cleanup } = await tempDir('pages-ga-');
  const srv = await analytics();
  const project = join(dir, 'tienda');
  const access = new Access(join(dir, 'access.json'), 'p1');
  await access.load();
  const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets: memorySecrets(), autoDetect: false, allowPrivateNetworks: true, fetch: (u, i) => fetch(u, i) });
  await c.load();
  try {
    await c.addRemote('analytics', `${srv.url}/mcp`, { auth: 'none' });
    await c.probe('analytics');
    await c.setProject('analytics', project, true);
    const cards: string[] = [];
    const d = { connectors: pageConnectors({ connectors: () => c, caller: 'test' }), approvals: pageApprovals({ access, card: async (asked) => { cards.push(...asked.flatMap((x) => x.sources.map((n) => n.says))); return 'allow'; } }) };
    const noCard = { connectors: d.connectors, approvals: pageApprovals({ access }) };
    const recipe = {
      template: 'panel', time_zone: 'Europe/Madrid', sources: [{
        id: 'web', kind: 'connector', label: 'Web', system: 'Google Analytics', says: 'Lee las visitas de cada día de tu web.', date: 'fecha',
        call: { connector: 'analytics', tool: 'run_report', arguments: { property_id: 'properties/1', date_ranges: [{ start_date: '{{today-30d}}', end_date: '{{today}}' }] } },
        rows: { at: 'rows', columns: [{ name: 'fecha', at: 'dimensionValues.0.value', type: 'date', parse: 'yyyymmdd' }, { name: 'sesiones', at: 'metricValues.0.value', type: 'number' }] },
      }],
    };
    const now = Date.UTC(2026, 11, 15, 23, 30);
    const w = { cwd: project, projectPath: project };
    const r = await readSources({ forbidden: [], trashDir: join(dir, 'trash'), now: () => now, ...d }, w, recipe);
    assert.deepEqual(r.problems, {});
    assert.deepEqual(cards, ['Lee las visitas de cada día de tu web.']);
    assert.deepEqual(srv.asked, [{ property_id: 'properties/1', date_ranges: [{ start_date: '2026-11-16', end_date: '2026-12-16' }] }], 'its dates, in Madrid');
    assert.deepEqual(r.data.sources!.web!.rows, [['2026-12-01', 120], ['2026-12-16', 95]]);
    // Opened later, with nobody to ask: approved, so read.
    const again = await readSources({ forbidden: [], trashDir: join(dir, 'trash'), now: () => now, ...noCard }, w, recipe, {}, { force: true });
    assert.deepEqual(again.problems, {});
    assert.equal(srv.asked.length, 2);
    // A tool that changes things is never a source; a tool the person set to no is not there.
    const writes = await readSources({ forbidden: [], trashDir: join(dir, 'trash'), now: () => now, ...d }, w, { ...recipe, sources: [{ ...recipe.sources[0]!, call: { connector: 'analytics', tool: 'create_property' } }] });
    assert.equal(writes.problems.web?.error, 'not-read-only');
    // Its connector says nothing of it: once the person marks it «Solo lectura» it is a source (after
    // its card), and without the mark it stops being one, although the source was approved.
    const unsaid = { ...recipe, sources: [{ ...recipe.sources[0]!, call: { connector: 'analytics', tool: 'create_property' } }] };
    const open = (deps: typeof noCard) => readSources({ forbidden: [], trashDir: join(dir, 'trash'), now: () => now, ...deps }, w, unsaid, {}, { force: true });
    const mark = [{ tool: 'create_property', print: (await c.view({ project })).connectors[0]!.tools.find((x) => x.name === 'create_property')!.mark!.print }];
    await c.setReadMarks('analytics', mark, true);
    assert.equal((await open(noCard)).problems.web?.error, 'not-approved', 'the mark is not the source\'s approval');
    assert.deepEqual((await open(d)).problems, {});
    assert.deepEqual((await open(noCard)).data.sources!.web!.rows, [['2026-12-01', 120], ['2026-12-15', 95]]);
    await c.setReadMarks('analytics', mark, false);
    assert.equal((await open(noCard)).problems.web?.error, 'not-read-only');
    srv.asked.length = 2;
    await c.setTool('analytics', 'run_report', 'no');
    const refused = await readSources({ forbidden: [], trashDir: join(dir, 'trash'), now: () => now, ...noCard }, w, recipe, {}, { force: true });
    assert.equal(refused.problems.web?.error, 'no-tool');
    assert.equal(srv.asked.length, 2, 'not called');
  } finally {
    await c.close?.();
    await srv.close();
    await cleanup();
  }
});
