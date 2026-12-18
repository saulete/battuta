import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { TracingView } from '../src/shared/tracing.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Ajustes › Datos › Trazas (spec 6): off by default, and nothing leaves; on, each turn of a session
 * reaches the address as a trace. Only whoever administers changes it or sends a test; the headers'
 * values go to the secret store and never come back.
 */

function memorySecrets(): Secrets & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values, kind: 'keychain',
    async get(name) { return values.get(name) ?? null; },
    async set(name, value) { values.set(name, value); },
    async delete(name) { values.delete(name); },
    async check() { return { ok: true }; },
  };
}

interface Got { headers: IncomingMessage['headers']; body: { resourceSpans: { resource: { attributes: { key: string; value: { stringValue?: string; boolValue?: boolean; intValue?: number } }[] }; scopeSpans: { spans: { traceId?: string; spanId?: string; name: string; parentSpanId?: string; links?: unknown[]; attributes: { key: string; value: { stringValue?: string; boolValue?: boolean; intValue?: number } }[] }[] }[] }[] } }
async function destination() {
  const got: Got[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c.toString(); });
    req.on('end', () => { got.push({ headers: req.headers, body: JSON.parse(raw) }); res.writeHead(200).end('{}'); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { got, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/traces`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

async function signIn(app: { port: number; token: string }) {
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    view: async () => (await (await fetch(`${base}/api/settings/tracing`, { headers: h })).json()) as TracingView,
    save: (body: unknown) => fetch(`${base}/api/settings/tracing`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
    test: () => fetch(`${base}/api/settings/tracing/test`, { method: 'POST', headers: h, body: '{}' }),
    post: (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
    get: async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T,
  };
}

const attr = (list: { key: string; value: { stringValue?: string; boolValue?: boolean; intValue?: number } }[], key: string) => { const v = list.find((a) => a.key === key)?.value; return v?.stringValue ?? v?.boolValue ?? v?.intValue; };

test('off by default; the address is checked, the headers go to the secret store and never come back', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const secrets = memorySecrets();
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets });
  try {
    const c = await signIn(app);
    assert.deepEqual(await c.view(), { administers: true, on: false, url: null, text: false, headers: [], last: null, secretsReadOnly: false });
    for (const url of ['http://example.com/v1/traces', 'https://ana:clave@example.com/v1/traces', 'https://example.com/v1/traces?token=secreto', 'https://example.com/v1/traces#x', 'ftp://127.0.0.1/x', 'nada']) {
      const r = await c.save({ url });
      assert.equal(r.status, 400, url);
      assert.equal(((await r.json()) as { error: string }).error, 'bad-address', url);
    }
    assert.equal(((await (await c.save({ on: true })).json()) as { error: string }).error, 'no-address', 'on needs somewhere to send');
    const token = ['Bearer', 'sk', 'abcdefghijklmnopqrstuvwxyz'].join(' ');
    const saved = await c.save({ on: true, url: 'http://127.0.0.1:5077/v1/traces', headers: [{ name: 'x-mlflow-experiment-id', value: '1' }, { name: 'Authorization', value: token }] });
    assert.equal(saved.status, 200);
    const text = await saved.text();
    assert.ok(!text.includes('sk-abc') && !text.includes('"1"'), 'no value comes back');
    const v = JSON.parse(text) as TracingView;
    assert.deepEqual(v.headers, [{ name: 'x-mlflow-experiment-id', hint: '' }, { name: 'Authorization', hint: 'wxyz' }], 'only the last characters, and none of a short value');
    assert.equal(v.on, true);
    const file = await readFile(join(home, 'settings.json'), 'utf8');
    assert.deepEqual(JSON.parse(file).tracing, { on: true, url: 'http://127.0.0.1:5077/v1/traces', text: false });
    assert.ok(!file.includes('sk-abc'), 'no value in settings.json');
    assert.deepEqual(JSON.parse(Buffer.from(secrets.values.get('tracing.headers')!, 'base64url').toString()), { 'x-mlflow-experiment-id': '1', Authorization: token });
    // A header named without its value keeps the saved one; one left out goes.
    assert.equal((await c.save({ headers: [{ name: 'authorization' }] })).status, 200);
    assert.deepEqual(JSON.parse(Buffer.from(secrets.values.get('tracing.headers')!, 'base64url').toString()), { authorization: token });
    for (const [headers, error] of [[[{ name: 'Host', value: 'x' }], 'header-name'], [[{ name: 'nuevo' }], 'header-value'], [[{ name: 'a', value: '1' }, { name: 'A', value: '2' }], 'header-repeated']] as const) {
      const r = await c.save({ headers });
      assert.equal(((await r.json()) as { error: string }).error, error);
    }
    assert.equal((await c.save({ headers: [{ name: 'x', value: 'a\r\nb' }] })).status, 400, 'no line break in a value');
    assert.equal((await c.save({ headers: [{ name: 'x', value: 'clave-ñ' }] })).status, 400, 'printable ASCII only');
    assert.equal((await c.save({ headers: [] })).status, 200);
    assert.equal(secrets.values.has('tracing.headers'), false, 'no headers, no secret');
    assert.equal((await c.save({ on: false, url: '' })).status, 200);
    assert.deepEqual((await c.view()).url, null);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('on: a session\'s turn reaches the address as a trace, with the headers; «Probar» sends one now; while off nothing went', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const work = join(dir, 'mi-proyecto');
  await mkdir(work, { recursive: true });
  const d = await destination();
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets: memorySecrets() });
  try {
    const c = await signIn(app);
    // A turn while off: nothing waits for later.
    const { id: before } = (await (await c.post('/api/sessions', { cwd: work, text: 'antes', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await c.get<{ summary: { state: string } }>(`/api/sessions/${before}`)).summary.state === 'idle', 'the first turn');
    assert.equal((await c.save({ on: true, url: d.url, headers: [{ name: 'x-mlflow-experiment-id', value: '1' }] })).status, 200);
    const tested = (await (await c.test()).json()) as { ok: boolean };
    assert.deepEqual(tested, { ok: true });
    assert.equal(attr(d.got[0]!.body.resourceSpans[0]!.resource.attributes, 'battuta.test'), true);
    const { id } = (await (await c.post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    const got = await until(() => d.got.find((g) => g.body.resourceSpans.some((rs) => attr(rs.resource.attributes, 'battuta.test') === undefined)), 'the trace of the turn');
    assert.equal(got.headers['x-mlflow-experiment-id'], '1');
    const turns = d.got.flatMap((g) => g.body.resourceSpans).filter((rs) => attr(rs.resource.attributes, 'battuta.test') === undefined);
    assert.equal(turns.length, 1, 'only the turn sent while on');
    const rs = turns[0]!;
    assert.equal(attr(rs.resource.attributes, 'battuta.project'), basename(work));
    assert.equal(attr(rs.resource.attributes, 'battuta.assistant'), 'claude-code');
    const spans = rs.scopeSpans[0]!.spans;
    const root = spans.find((s) => !s.parentSpanId)!;
    assert.equal(root.name, 'invoke_agent claude-code');
    assert.equal(attr(root.attributes, 'gen_ai.conversation.id'), id);
    // The engine's result names no source: the trace has the one the session gave its figure.
    assert.equal(attr(root.attributes, 'battuta.cost_source'), 'claude', 'the cost as Battuta priced it');
    const all = JSON.stringify(d.got.map((g) => g.body));
    assert.ok(!all.includes('hola') && !all.includes(dir), 'no text and no path without the text option');
    const v = await c.view();
    assert.equal(v.last?.ok, true, 'the last send, said in Ajustes');
  } finally {
    await app.close();
    await d.close();
    await cleanup();
  }
});

test('a routine\'s run reaches the destination as one tree: the run\'s root with its turn inside', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const work = join(dir, 'mi-proyecto');
  await mkdir(work, { recursive: true });
  const d = await destination();
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets: memorySecrets() });
  try {
    const c = await signIn(app);
    assert.equal((await c.save({ on: true, url: d.url })).status, 200);
    const routine = await app.routines.add({ name: 'Resumen', kind: 'ai', prompt: 'resume', schedule: '0 3 * * *', projectPath: work, notify: 'problems', missed: 'skip' });
    const started = await c.post(`/api/routines/${routine.id}/run`, {});
    assert.equal(started.status, 200);
    const run = (await started.json()) as { id: string; sessionId: string };
    await until(async () => {
      const v = await c.get<{ routines: { id: string; runs: { id: string; status: string }[] }[] }>('/api/routines');
      return v.routines.find((r) => r.id === routine.id)?.runs.find((r) => r.id === run.id)?.status === 'ok';
    }, 'the run ends');
    const got = await until(() => d.got.find((g) => g.body.resourceSpans.some((rs) => rs.scopeSpans[0]!.spans.some((s) => s.name.startsWith('invoke_agent routine')))), 'the run\'s trace');
    const rs = got.body.resourceSpans.find((x) => x.scopeSpans[0]!.spans.some((s) => s.name.startsWith('invoke_agent routine')))!;
    const spans = rs.scopeSpans[0]!.spans;
    const runRoot = spans.find((s) => s.name.startsWith('invoke_agent routine'))!;
    const turn = spans.find((s) => s.name === 'invoke_agent claude-code')!;
    assert.equal(runRoot.name, 'invoke_agent routine Resumen');
    assert.equal(runRoot.parentSpanId, undefined, 'the run is the root');
    assert.equal(attr(runRoot.attributes, 'battuta.routine.run'), run.id);
    assert.equal(attr(runRoot.attributes, 'battuta.routine.name'), 'Resumen');
    assert.equal(attr(runRoot.attributes, 'gen_ai.conversation.id'), run.sessionId);
    assert.equal(turn.parentSpanId, runRoot.spanId, 'the turn is inside the run');
    assert.equal(attr(rs.resource.attributes, 'battuta.trace.kind'), 'routine');
    assert.equal(attr(rs.resource.attributes, 'battuta.routine.id'), routine.id);
  } finally {
    await app.close();
    await d.close();
    await cleanup();
  }
});

test('a daughter links to the turn of its mother and the whole team is one session', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const work = join(dir, 'mi-proyecto');
  await mkdir(work, { recursive: true });
  const d = await destination();
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets: memorySecrets() });
  const turnsOf = (id: string) => d.got.flatMap((g) => g.body.resourceSpans)
    .filter((rs) => attr(rs.resource.attributes, 'battuta.test') === undefined)
    .map((rs) => ({ rs, root: rs.scopeSpans[0]!.spans.find((s) => !s.parentSpanId) }))
    .filter((x) => x.root && attr(x.root.attributes, 'gen_ai.conversation.id') === id);
  try {
    const c = await signIn(app);
    await c.save({ on: true, url: d.url });
    const mother = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'madre' });
    const [motherTurn = null] = await until(() => { const t = turnsOf(mother); return t.length ? t : null; }, 'the mother\'s trace');
    assert.ok(motherTurn);
    const link = { traceId: motherTurn.root!.traceId!, spanId: motherTurn.root!.spanId! };
    // A daughter created in the mother's turn: the team's coordinator and its turn, as Team passes them.
    const daughter = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'hija', parentId: mother, spawnedIn: link });
    await until(() => app.sessions.view(daughter)?.summary.state === 'idle', 'the daughter\'s turn');
    const [childTurn = null] = await until(() => { const t = turnsOf(daughter); return t.length ? t : null; }, 'the daughter\'s trace');
    assert.ok(childTurn);
    assert.deepEqual(childTurn.root!.links, [{ traceId: link.traceId, spanId: link.spanId, attributes: [{ key: 'battuta.link.kind', value: { stringValue: 'spawned' } }] }]);
    assert.equal(childTurn.root!.parentSpanId, undefined, 'a link, not a parent: spans cannot hang from another trace');
    assert.equal(attr(childTurn.root!.attributes, 'session.id'), mother, 'the team is one session in the destination');
    assert.equal(attr(childTurn.root!.attributes, 'gen_ai.conversation.id'), daughter, 'and the trace still says which session it is');
    assert.equal(attr(childTurn.rs.resource.attributes, 'battuta.parent_session.id'), mother);
    assert.equal(attr(motherTurn.root!.attributes, 'session.id'), mother, 'the coordinator is that session');
    // A second daughter: one session, three traces, each with its own conversation.
    const second = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'otra hija', parentId: mother, spawnedIn: link });
    await until(() => turnsOf(second).length > 0, 'the second daughter\'s trace');
    assert.deepEqual(new Set([mother, daughter, second].map((id) => attr(turnsOf(id)[0]!.root!.attributes, 'session.id'))), new Set([mother]));
  } finally {
    await app.close();
    await d.close();
    await cleanup();
  }
});

test('the wait for an answer is a span in the turn, measured by the card Battuta shows', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const work = join(dir, 'mi-proyecto');
  await mkdir(work, { recursive: true });
  const d = await destination();
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets: memorySecrets() });
  try {
    const c = await signIn(app);
    assert.equal((await c.save({ on: true, url: d.url })).status, 200);
    const { id } = (await (await c.post('/api/sessions', { cwd: work, text: 'ask', permissionMode: 'default' })).json()) as { id: string };
    const ask = await until(async () => (await c.get<{ summary: { asks: { id: string }[] } }>(`/api/sessions/${id}`)).summary.asks[0], 'the card');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal((await c.post(`/api/sessions/${id}/asks/${ask.id}`, { kind: 'permission', decision: 'allow' })).status, 200);
    await until(async () => (await c.get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state === 'idle', 'the turn');
    const got = await until(() => d.got.find((g) => g.body.resourceSpans.some((rs) => attr(rs.resource.attributes, 'battuta.test') === undefined)), 'the trace');
    const spans = got.body.resourceSpans.find((rs) => attr(rs.resource.attributes, 'battuta.test') === undefined)!.scopeSpans[0]!.spans;
    const root = spans.find((s) => !s.parentSpanId)!;
    const wait = spans.find((s) => s.name === 'wait answer');
    assert.ok(wait, 'a wait');
    assert.equal(wait.parentSpanId, root.spanId, 'inside the turn');
    assert.ok(Number(attr(wait.attributes, 'battuta.wait.ms')) >= 20, 'the time the person takes to answer');
  } finally {
    await app.close();
    await d.close();
    await cleanup();
  }
});

test('with several people, only whom the layer says administers changes Trazas or sends a test', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'ext.mjs');
    await writeFile(file, `export function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return { contract: 7, tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: async () => {} } },
    auth: { people: async () => me, onePersonSignIn: true, administers: async () => false } };
}`);
    const people = join(dir, 'people', 'p1');
    await mkdir(people, { recursive: true });
    const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_EXTENSION: file, EXT_HOME: people }, port: 0, webRoot: dir, engine: new FakeEngine(), secrets: memorySecrets() });
    try {
      const c = await signIn(app);
      assert.equal((await c.view()).administers, false);
      const r = await c.save({ on: true, url: 'http://127.0.0.1:5077/v1/traces' });
      assert.equal(r.status, 403);
      assert.equal(((await r.json()) as { error: string }).error, 'admin-only');
      assert.equal((await c.test()).status, 403);
      assert.equal((await c.view()).on, false);
    } finally { await app.close(); }
  } finally { await cleanup(); }
});
