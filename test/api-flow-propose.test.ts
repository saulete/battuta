import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import type { FlowProposalView } from '../src/shared/api.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { fakePython } from './support/flows.ts';
import { addInvoices, stateAi, stateScripts, writeStateFlow } from './support/flows-state.ts';

/**
 * propose_routine with `flujo` as a session calls it (plan of Flujos, P8a): the same tool for a
 * Claude Code session and an OpenCode one, in a project with no git. The proposal keeps the
 * fingerprint read then, its card is the server's, what is wrong with the flow is told to the
 * session instead of leaving a card, and «Crear» follows. Python and the model are played.
 */

const MODEL = 'fake/flash';
const flowTest = { coverage: async () => 'full' as const, recentMs: 0, ports: () => ({ python: fakePython(stateScripts), ai: stateAi() }) };

async function project(dir: string): Promise<string> {
  const root = join(dir, 'oficina');
  await mkdir(root, { recursive: true });
  await writeStateFlow(root);
  await addInvoices(root, [1, 2, 3]);
  return realpath(root);
}

async function login(app: { port: number; token: string }) {
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    post: (p: string, b: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) }),
    get: (p: string) => fetch(`${base}${p}`, { headers: h }),
  };
}
type Client = Awaited<ReturnType<typeof login>>;

/** A session of `engine` in `cwd`, launched, and its propose_routine as the gateway serves it. */
async function proposer(c: Client, engine: FakeEngine, cwd: string, body: Record<string, unknown> = {}) {
  const made = await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default', ...body });
  assert.equal(made.status, 201, await made.clone().text());
  const { id } = (await made.json()) as { id: string };
  await until(() => engine.sessions.some((s) => s.opts.sessionId === id), `launch ${id}`);
  const tool = engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools?.find((x) => x.name === 'propose_routine');
  assert.ok(tool, 'propose_routine is among the session\'s tools');
  const run = async (input: Record<string, unknown>) => {
    const r = await tool.run(input);
    return typeof r === 'string' ? { ok: true, text: r } : { ok: false, text: r.text };
  };
  return { id, run };
}

const proposals = async (c: Client) => ((await (await c.get('/api/routines')).json()) as { proposals: { id: string; sessionId: string; draft: { kind: string; flujo?: string; model?: string; answers?: string } }[] }).proposals;
const FLOW = { name: 'Auditoría de facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *' };

/** What every assistant's session gets from the tool, whichever engine runs it. */
async function proposesAFlow(c: Client, engine: FakeEngine, root: string, body: Record<string, unknown> = {}) {
  const s = await proposer(c, engine, root, body);
  // Without its folder, with something of another kind, or with a flow that is not there: told to the session, no card.
  const noFolder = await s.run({ name: 'Sin carpeta', kind: 'flow', schedule: '0 8 * * *' });
  assert.deepEqual([noFolder.ok, /needs `flujo`/.test(noFolder.text)], [false, true], noFolder.text);
  assert.equal((await s.run({ ...FLOW, command: ['ls'] })).ok, false);
  const gone = await s.run({ ...FLOW, flujo: 'no-esta' });
  assert.deepEqual([gone.ok, /is not valid/.test(gone.text)], [false, true], gone.text);
  assert.deepEqual(await proposals(c), [], 'nothing proposed yet');

  const said = await s.run({ ...FLOW, model: MODEL, answers: 'user' });
  assert.equal(said.ok, true, said.text);
  assert.match(said.text, /waiting for their yes/);
  const [p] = await proposals(c);
  assert.deepEqual([p?.sessionId, p?.draft.kind, p?.draft.flujo, p?.draft.model, p?.draft.answers], [s.id, 'flow', 'facturas', MODEL, 'user'], 'who wrote the examples\' answers is kept with the proposal');

  // Its card is the server's, read now: the same flow the session proposed.
  const card = (await (await c.get(`/api/routines/proposals/${p!.id}/flow`)).json()) as FlowProposalView;
  assert.match(card.print, /^[0-9a-f]{64}$/);
  assert.deepEqual([card.flow, card.changedSinceProposed, card.steps[0]!.ai?.model], ['facturas', false, MODEL]);

  // The draft changes after the proposal: the card says so, and «Crear» with what it showed before is refused.
  await writeFile(join(root, '.battuta-project', 'flujos', 'facturas', 'comparar.py'), 'print("otra cuenta")\n');
  const now = (await (await c.get(`/api/routines/proposals/${p!.id}/flow`)).json()) as FlowProposalView;
  assert.equal(now.changedSinceProposed, true);
  assert.notEqual(now.print, card.print);
  assert.equal((await c.post(`/api/routines/proposals/${p!.id}/accept`, { flowPrint: card.print })).status, 409);
  const made = await c.post(`/api/routines/proposals/${p!.id}/accept`, { flowPrint: now.print });
  assert.equal(made.status, 200, await made.clone().text());
  const r = (await made.json()) as { kind: string; flow: { name: string; version: string }; projectPath: string };
  assert.deepEqual([r.kind, r.flow, r.projectPath], ['flow', { name: 'facturas', version: now.print }, root]);
  return s;
}

test('Claude Code, a project with no git: propose_routine with a flow leaves its proposal, its card and «Crear»; gone with Rutinas off', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  await mkdir(join(dir, 'home'), { recursive: true });
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine, flowTest });
  try {
    const c = await login(app);
    const root = await project(dir);
    await c.post('/api/projects', { path: root });
    const s = await proposesAFlow(c, engine, root);
    // Rutinas off: the session that already has the tool is told so, and a new one does not get it.
    assert.equal((await c.post('/api/modules', { id: 'routines', on: false })).status, 200);
    const off = await s.run({ ...FLOW, name: 'Otra' });
    assert.deepEqual([off.ok, /turned off/.test(off.text)], [false, true], off.text);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('OpenCode: the same tool with a flow, the same proposal, card and «Crear»', async () => {
  const { dir, cleanup } = await tempDir();
  const claude = join(dir, 'claude-cli');
  await writeFile(claude, `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi\nif [ "$1" = "auth" ]; then printf '%s\\n' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'; exit 1; fi\nexit 1\n`);
  await chmod(claude, 0o755);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
  const zip = zipOf([{ name: 'opencode', data: exe }]);
  const release: BinaryRelease = {
    id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
    assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
  };
  const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
  const opencode = new FakeEngine();
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), BATTUTA_CLAUDE_PATH: claude, PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets, flowTest,
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: opencode,
  });
  try {
    const c = await login(app);
    assert.equal((await c.post('/api/assistants/opencode/try')).status, 202);
    await until(async () => ((await (await c.get('/api/state')).json()) as { ready?: string[] }).ready?.includes('opencode') === true, 'OpenCode ready');
    const root = await project(dir);
    await c.post('/api/projects', { path: root });
    await proposesAFlow(c, opencode, root, { assistant: 'opencode' });
  } finally {
    await app.close();
    await cleanup();
  }
});
