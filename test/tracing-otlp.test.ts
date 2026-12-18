import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OtlpExporter, encode } from '../src/core/tracing/otlp.ts';
import type { Trace } from '../src/core/tracing/spans.ts';
import { createTracing, type TracedRecord } from '../src/core/tracing/index.ts';
import { until } from './until.ts';

/**
 * The traces leave by OTLP/HTTP in JSON (spec 5, «Trazas»): in batches a few seconds apart, with a cap
 * on what waits in memory, a time limit on each send, and nothing kept when the destination does not
 * take them (traces, not data). A fake destination on this machine answers as it is told.
 */

interface Got { headers: IncomingMessage['headers']; body: { resourceSpans: { resource: { attributes: { key: string; value: Record<string, unknown> }[] }; scopeSpans: { scope: { name: string }; spans: Record<string, unknown>[] }[] }[] } }

async function destination(answer: (req: IncomingMessage, res: ServerResponse) => void = (_q, s) => { s.writeHead(200).end('{}'); }) {
  const got: Got[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c.toString(); });
    req.on('end', () => { got.push({ headers: req.headers, body: JSON.parse(raw || '{}') }); answer(req, res); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/traces`;
  return { got, url, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

const trace = (n: number, spans = 1): Trace => ({
  resource: { 'service.name': 'battuta', 'battuta.tool_failed': n % 2 === 0, 'battuta.n': n },
  spans: Array.from({ length: spans }, (_, i) => ({
    traceId: n.toString(16).padStart(32, '0'), spanId: (i + 1).toString(16).padStart(16, '0'), ...(i ? { parentSpanId: '1'.padStart(16, '0') } : {}),
    name: i ? 'chat m' : 'invoke_agent claude-code', kind: i ? 'client' as const : 'internal' as const, start: 1_700_000_000_000 + n, end: 1_700_000_000_500 + n,
    attributes: { 'gen_ai.operation.name': i ? 'chat' : 'invoke_agent', 'battuta.cost_usd': 0.25, 'gen_ai.usage.input_tokens': 10, 'battuta.usage.estimated': true },
    ...(i === 0 && n === 2 ? { error: true as const } : {}),
  })),
});

test('OTLP in JSON: hex ids, times in nanoseconds, typed attributes, the error status, the resource of each trace', () => {
  const body = encode([trace(2, 2)]) as Got['body'];
  const rs = body.resourceSpans[0]!;
  assert.deepEqual(rs.resource.attributes.find((a) => a.key === 'battuta.tool_failed')!.value, { boolValue: true });
  assert.deepEqual(rs.resource.attributes.find((a) => a.key === 'battuta.n')!.value, { intValue: '2' });
  assert.equal(rs.scopeSpans[0]!.scope.name, 'battuta');
  const [root, chat] = rs.scopeSpans[0]!.spans as Record<string, unknown>[];
  assert.equal(root!.traceId, '00000000000000000000000000000002');
  assert.equal(root!.parentSpanId, undefined);
  assert.equal(chat!.parentSpanId, '0000000000000001');
  assert.equal(root!.startTimeUnixNano, '1700000000002000000');
  assert.equal(root!.kind, 1, 'internal');
  assert.equal(chat!.kind, 3, 'client');
  assert.deepEqual(root!.status, { code: 2 }, 'error, with no message: the engine\'s words never leave');
  assert.deepEqual(chat!.status, { code: 1 });
  const attrs = root!.attributes as { key: string; value: unknown }[];
  assert.deepEqual(attrs.find((a) => a.key === 'battuta.cost_usd')!.value, { doubleValue: 0.25 });
  assert.deepEqual(attrs.find((a) => a.key === 'gen_ai.usage.input_tokens')!.value, { intValue: '10' });
  assert.deepEqual(attrs.find((a) => a.key === 'battuta.usage.estimated')!.value, { boolValue: true });
});

test('a span link leaves as OpenTelemetry links: the trace and the span it points to, with its own attributes', () => {
  const linked: Trace = {
    resource: { 'service.name': 'battuta' },
    spans: [{
      traceId: 'c'.repeat(32), spanId: 'd'.repeat(16), name: 'invoke_agent claude-code', kind: 'internal', start: 1, end: 2,
      attributes: { 'gen_ai.operation.name': 'invoke_agent' },
      links: [{ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), attributes: { 'battuta.link.kind': 'spawned', 'battuta.repeated': true } }],
    }],
  };
  const body = encode([linked]) as Got['body'];
  const span = body.resourceSpans[0]!.scopeSpans[0]!.spans[0] as Record<string, unknown>;
  assert.deepEqual(span.links, [{ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), attributes: [
    { key: 'battuta.link.kind', value: { stringValue: 'spawned' } }, { key: 'battuta.repeated', value: { boolValue: true } },
  ] }]);
  assert.equal(span.parentSpanId, undefined, 'a link is not a parent: nothing hangs from another trace');
});

test('traces wait for the batch and leave together, with the headers, one send at a time', async () => {
  const d = await destination();
  const results: boolean[] = [];
  const x = new OtlpExporter({ fetch, target: async () => ({ url: d.url, headers: { 'x-mlflow-experiment-id': '1' } }), intervalMs: 30, onSent: (r) => results.push(r.ok) });
  try {
    x.add(trace(1)); x.add(trace(2)); x.add(trace(3));
    assert.equal(d.got.length, 0, 'not one request per trace');
    await until(() => d.got.length === 1, 'the batch');
    assert.equal(d.got[0]!.body.resourceSpans.length, 3);
    assert.equal(d.got[0]!.headers['x-mlflow-experiment-id'], '1');
    assert.equal(d.got[0]!.headers['content-type'], 'application/json');
    await until(() => results.length === 1);
    assert.equal(x.queued, 0);
    x.add(trace(4));
    await until(() => d.got.length === 2, 'the next batch');
    assert.equal(d.got[1]!.body.resourceSpans.length, 1);
  } finally { x.stop(); await d.close(); }
});

test('a cap on what waits: a trace beyond it is dropped, and counted', async () => {
  const x = new OtlpExporter({ fetch, target: async () => null, intervalMs: 60_000, maxSpans: 5 });
  try {
    x.add(trace(1, 3)); x.add(trace(2, 2)); x.add(trace(3, 1));
    assert.equal(x.queued, 5);
    assert.equal(x.dropped, 1);
  } finally { x.stop(); }
});

test('a destination that refuses or fails: the batch is dropped, never sent again, and the result says why', async () => {
  const d = await destination((_q, s) => { s.writeHead(503).end('busy'); });
  const results: { ok: boolean; reason?: string; at: number }[] = [];
  const x = new OtlpExporter({ fetch, target: async () => ({ url: d.url, headers: {} }), intervalMs: 20, onSent: (r) => results.push(r) });
  try {
    x.add(trace(1));
    await until(() => results.length === 1, 'the send');
    assert.deepEqual(results[0], { ok: false, reason: 'http-503', at: results[0]!.at });
    assert.equal(x.queued, 0, 'nothing kept');
    x.add(trace(2));
    await until(() => results.length === 2, 'the next send');
    assert.equal(d.got[1]!.body.resourceSpans.length, 1, 'only the new trace: the refused one is not sent again');
  } finally { x.stop(); await d.close(); }
  // A port nobody listens on: the one a destination had before it closed.
  const gone = await destination();
  await gone.close();
  const nobody = new OtlpExporter({ fetch, target: async () => null, intervalMs: 20 });
  try { assert.deepEqual(await nobody.send([trace(1)], { url: gone.url, headers: {} }), { ok: false, reason: 'refused' }); } finally { nobody.stop(); }
});

test('a destination that does not answer: the send ends at its time limit and the batch goes', async () => {
  const d = await destination(() => { /* never answers */ });
  const x = new OtlpExporter({ fetch, target: async () => ({ url: d.url, headers: {} }), intervalMs: 20, timeoutMs: 100 });
  try {
    const r = await x.send([trace(1)], { url: d.url, headers: {} });
    assert.deepEqual(r, { ok: false, reason: 'timeout' });
  } finally { x.stop(); await d.close(); }
});

test('a redirect is not followed: the headers never reach another address', async () => {
  const other = await destination();
  const d = await destination((_q, s) => { s.writeHead(307, { location: other.url }).end(); });
  const x = new OtlpExporter({ fetch, target: async () => ({ url: d.url, headers: { authorization: 'Bearer secreto' } }), intervalMs: 20 });
  try {
    assert.deepEqual(await x.send([trace(1)], { url: d.url, headers: { authorization: 'Bearer secreto' } }), { ok: false, reason: 'http-307' });
    assert.equal(other.got.length, 0);
  } finally { x.stop(); await d.close(); await other.close(); }
});

test('a saved address that is not allowed (a file written by hand): «Probar» says so, and no turn is sent', async () => {
  let asked = 0;
  const secrets = { kind: 'file' as const, get: async () => null, set: async () => {}, delete: async () => {} };
  for (const url of ['http://example.com/v1/traces', 'https://ana:clave@example.com/v1/traces', 'https://example.com/v1/traces?token=secreto', 'https://example.com/v1/traces#x']) {
    const tracing = createTracing({ settings: () => ({ on: true, url, text: false }), secrets, fetch: async () => { asked++; return { ok: true, status: 200 }; }, version: '0', exporter: { intervalMs: 10 } });
    try {
      assert.deepEqual(await tracing.test(), { ok: false, reason: 'bad-address' }, url);
      const record = { id: 's1', projectPath: '/p', assistant: 'claude-code', origin: 'battuta' } as TracedRecord;
      tracing.observe(record, { type: 'state', state: 'running' });
      tracing.observe(record, { type: 'result', ok: true, subtype: 'success', text: null, durationMs: 1, turnCostUsd: null, usage: null });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(asked, 0, url);
    } finally { tracing.stop(); }
  }
});

test('no destination (off, or nothing saved): what waits goes, nothing is sent', async () => {
  let asked = 0;
  const x = new OtlpExporter({ fetch: async () => { asked++; return { ok: true, status: 200 }; }, target: async () => null, intervalMs: 10 });
  try {
    x.add(trace(1));
    await until(() => x.queued === 0, 'the queue let go');
    assert.equal(asked, 0);
  } finally { x.stop(); }
});
