import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { trustRepo } from './trust-repo.ts';
import { addInvoices, writeStateFlow } from './support/flows-state.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import type { AutomationView, RoutinesView, SessionSummary } from '../src/shared/api.ts';

/** OpenCode turned on by a fake program, for the session that creates a recipe with it. */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
const zip = zipOf([{ name: 'opencode', data: exe }]);
const release: BinaryRelease = {
  id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
  assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
};
const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
const claudeLoggedOut = process.platform === 'win32'
  ? '@echo off\r\nif "%1"=="--version" goto version\r\nif "%1"=="auth" goto auth\r\nexit /b 1\r\n:version\r\necho ' + CLAUDE_MIN + ' (Claude Code)\r\nexit /b 0\r\n:auth\r\nexit /b 1\r\n'
  : `#!/bin/sh
if [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then exit 1; fi
exit 1
`;

/**
 * «✦ Nueva …» (4B, task 6): a session created with `automate` says what it will create in its first
 * message and has that draft before the first turn, so the assistant's proposal lands in it. The
 * session's name comes from the person's words, not the phrase. With the folder untrusted, nothing is
 * made until the person answers.
 */
async function open(dir: string, files: Record<string, string> = {}, opencode?: FakeEngine) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(join(home, name), text);
  const engine = new FakeEngine();
  // A fake Claude Code, logged out, so OpenCode is the one that can run.
  let claudePath: string | undefined;
  if (opencode) {
    claudePath = join(dir, 'claude-cli');
    await writeFile(claudePath, claudeLoggedOut);
    await chmod(claudePath, 0o755);
  }
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...(claudePath ? { BATTUTA_CLAUDE_PATH: claudePath } : {}) },
    port: 0, webRoot: dir, engine,
    ...(opencode ? {
      secrets, opencodeEngine: opencode,
      opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    } : {}),
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return { app, engine, post, get, dir };
}
type App = Awaited<ReturnType<typeof open>>;

const draftOf = (c: App, id: string) => c.get<AutomationView>(`/api/sessions/${id}/automation`).then((v) => v.draft);
const received = (c: App, id: string) => c.engine.sessions.find((s) => s.opts.sessionId === id)?.received ?? [];

test('a session for a recipe, a routine or a skill: the phrase of its kind, its draft before the first turn, its name from the person', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await open(t.dir);
    try {
      for (const [automate, phrase, kind] of [
        ['recipe', 'una receta nueva en Battuta', 'recipe'],
        ['routine', 'una rutina nueva en Battuta', 'routine'],
        ['skill', 'una skill nueva en Battuta', 'skill'],
      ] as const) {
        const made = await c.post('/api/sessions', { cwd, text: `un acta semanal (${automate})`, permissionMode: 'default', automate });
        assert.equal(made.status, 201, await made.clone().text());
        const { id } = (await made.json()) as { id: string };
        // The draft is there when the POST answers: it was made before the first turn.
        const draft = await draftOf(c, id);
        assert.equal(draft?.kind, kind, `${automate}: its draft`);
        await until(() => received(c, id).length > 0, `${automate}: the turn`);
        assert.match(received(c, id)[0]!, new RegExp(phrase), 'the phrase, before the person\'s words');
        assert.match(received(c, id)[0]!, /un acta semanal/, 'the person\'s words too');
        const s = (await c.get<SessionSummary[]>('/api/sessions')).find((x) => x.id === id)!;
        assert.equal(s.name, `un acta semanal (${automate})`, 'the name, from the person, never the phrase');
      }
      // Without it, as before: the person's words alone, and no draft of yours.
      const plain = (await (await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      await until(() => received(c, plain.id).length > 0, 'the turn, without automate');
      assert.deepEqual(received(c, plain.id), ['hola']);
      assert.equal(await draftOf(c, plain.id), null);
      // An unknown value is a bad request, never a session that does not know what it is.
      assert.equal((await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default', automate: 'algo' })).status, 400);
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('«any», from the box of Automatizar: no draft, and each proposal reaches the person the usual way', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    await writeStateFlow(cwd);
    await addInvoices(cwd, [1]);
    const c = await open(t.dir);
    try {
      const start = async (text: string) => {
        const made = await c.post('/api/sessions', { cwd, text, permissionMode: 'default', automate: 'any' });
        assert.equal(made.status, 201, await made.clone().text());
        const { id } = (await made.json()) as { id: string };
        assert.equal(await draftOf(c, id), null, 'no draft');
        await until(() => received(c, id).length > 0, 'the turn');
        const summary = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)!;
        assert.deepEqual([summary.name, summary.flowsAtStart, summary.permissionMode], [text, undefined, 'default'], 'the person\'s name, no flow being drawn, no other permission');
        const run = async (tool: string, args: Record<string, unknown>) => {
          const r = await c.engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools!.find((x) => x.name === tool)!.run(args);
          assert.equal(typeof r, 'string', JSON.stringify(r));
          return c.get<{ items: ChatItem[] }>(`/api/sessions/${id}`).then((v) => v.items.map((i) => i.kind));
        };
        return { id, run };
      };
      // A routine and a recipe: their card in the chat, and the tab's form with them.
      const r = await start('cada lunes, un resumen');
      assert.ok((await r.run('propose_routine', { name: 'Resumen', kind: 'ai', schedule: '0 9 * * 1', prompt: 'Resume' })).includes('proposal'));
      assert.equal((await draftOf(c, r.id))?.proposal?.draft.name, 'Resumen');
      const p = await start('revisar un contrato');
      assert.ok((await p.run('propose_recipe', { name: 'contrato', description: 'Revisa un contrato', instructions: '# C', title: 'Revisar un contrato' })).includes('skill-proposal'));
      assert.equal((await draftOf(c, p.id))?.pieceProposal?.kind, 'recipe');
      // A flow: its own card, with its «Crear»; the tab has no flows.
      const f = await start('facturas contra pedidos');
      assert.ok((await f.run('propose_routine', { name: 'Facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *', model: 'fake/flash' })).includes('proposal'));
      assert.equal(await draftOf(c, f.id), null);
      assert.deepEqual((await c.get<RoutinesView>('/api/routines')).proposals.map((x) => [x.sessionId, x.draft.kind]), [[f.id, 'flow']]);
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('«any» does not name recipes with Recetas off, and with Rutinas off it is refused', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await open(t.dir);
    try {
      const said = async () => {
        const made = await c.post('/api/sessions', { cwd, text: 'un informe', permissionMode: 'default', automate: 'any' });
        assert.equal(made.status, 201, await made.clone().text());
        const { id } = (await made.json()) as { id: string };
        await until(() => received(c, id).length > 0, 'the turn');
        const text = received(c, id)[0]!;
        assert.match(text, /un informe/);
        return [/propose_routine/.test(text), /propose_recipe/.test(text)];
      };
      assert.deepEqual(await said(), [true, true]);
      await c.post('/api/modules', { id: 'recipes', on: false });
      assert.deepEqual(await said(), [true, false], 'Recetas off');
      await c.post('/api/modules', { id: 'recipes', on: true });
      await c.post('/api/modules', { id: 'routines', on: false });
      const before = c.engine.sessions.length;
      const refused = await c.post('/api/sessions', { cwd, text: 'un informe', permissionMode: 'default', automate: 'any' });
      assert.deepEqual([refused.status, ((await refused.json()) as { error: string }).error], [409, 'module_disabled']);
      assert.equal(c.engine.sessions.length, before, 'nothing started');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('with the folder untrusted: no draft until it is answered, then the session says what it is for', async () => {
  const t = await tempDir();
  try {
    const repo = await trustRepo(join(t.dir, 'repo'));
    const c = await open(t.dir);
    try {
      const refused = await c.post('/api/sessions', { cwd: repo, text: 'un informe semanal', permissionMode: 'default', automate: 'routine' });
      assert.equal(refused.status, 409);
      assert.equal(((await refused.json()) as { error: string }).error, 'folder-trust');
      assert.equal(c.engine.sessions.length, 0, 'nothing started, no draft');
      const made = await c.post('/api/sessions', { cwd: repo, text: 'un informe semanal', permissionMode: 'default', automate: 'routine', folderTrust: 'without' });
      assert.equal(made.status, 201, await made.clone().text());
      const { id } = (await made.json()) as { id: string };
      assert.equal((await draftOf(c, id))?.kind, 'routine');
      await until(() => received(c, id).length > 0, 'the turn, once trusted without its settings');
      assert.match(received(c, id)[0]!, /una rutina nueva en Battuta/);
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('if the session never starts, the box gets the person\'s words back, without the phrase', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await open(t.dir);
    try {
      c.engine.launchFails = true;
      const made = await c.post('/api/sessions', { cwd, text: 'un acta semanal', permissionMode: 'default', automate: 'recipe' });
      assert.equal(made.status, 201, await made.clone().text());
      const { id } = (await made.json()) as { id: string };
      await until(async () => !!(await c.get<Record<string, string>>('/api/drafts'))[id], 'the text back in its box');
      assert.equal((await c.get<Record<string, string>>('/api/drafts'))[id], 'un acta semanal', 'the words, not the phrase');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('with OpenCode: the session is its, the phrase goes to it and the recipe draft exists before its turn', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const opencode = new FakeEngine();
    const c = await open(t.dir, {}, opencode);
    try {
      assert.equal((await c.post('/api/assistants/opencode/try')).status, 202);
      await until(async () => (await c.get<{ ready?: string[] }>('/api/state')).ready?.includes('opencode') === true, 'OpenCode ready');
      const made = await c.post('/api/sessions', { cwd, text: 'un acta', permissionMode: 'default', assistant: 'opencode', automate: 'recipe' });
      assert.equal(made.status, 201, await made.clone().text());
      const { id } = (await made.json()) as { id: string };
      assert.equal((await draftOf(c, id))?.kind, 'recipe');
      await until(() => (opencode.sessions.find((s) => s.opts.sessionId === id)?.received.length ?? 0) > 0, 'OpenCode\'s turn');
      const text = opencode.sessions.find((s) => s.opts.sessionId === id)!.received[0]!;
      assert.match(text, /una receta nueva en Battuta/);
      assert.match(text, /un acta/);
      assert.equal(c.engine.sessions.length, 0, 'never Claude Code');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('if the draft cannot be made, no turn is spent: the error goes to the page', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    // A builders.json this Battuta does not read: the draft cannot be made.
    const c = await open(t.dir, { 'builders.json': JSON.stringify({ version: 1, links: [], broken: [] }) });
    try {
      const made = await c.post('/api/sessions', { cwd, text: 'un acta', permissionMode: 'default', automate: 'recipe' });
      assert.equal(made.status, 409);
      assert.equal(((await made.json()) as { error: string }).error, 'automation-unread');
      assert.equal(c.engine.sessions.length, 0, 'no turn started');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});

test('with its module off: 409 module_disabled, before a session or a turn', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await open(t.dir);
    try {
      await c.post('/api/modules', { id: 'recipes', on: false });
      const made = await c.post('/api/sessions', { cwd, text: 'un acta', permissionMode: 'default', automate: 'recipe' });
      assert.equal(made.status, 409);
      assert.equal(((await made.json()) as { error: string }).error, 'module_disabled');
      assert.equal(c.engine.sessions.length, 0, 'nothing started: no session and no turn');
      assert.equal((await c.get<SessionSummary[]>('/api/sessions')).length, 0, 'no session either');
    } finally { await c.app.close(); }
  } finally { await t.cleanup(); }
});
