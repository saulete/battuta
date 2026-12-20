import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import type { Secrets } from '../src/system/secrets.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';
import { zipOf } from './archive-fixtures.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import type { AutomationView, BuilderTrialView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Probar» a recipe or skill without saving it (spec 6, phases 2 and 3): a hidden trial in the draft's
 * project, with its card in the tab. Its draft's piece is written for it alone, in the person's run
 * folder; no other session sees it, «Tuya» is untouched, and it goes when the trial ends — however it
 * ends — and at start. It runs with the permissions the person chose, Manual unless said.
 */
type Row = Record<string, unknown>;
type Trial = BuilderTrialView;

async function start(dir: string, engine = new FakeEngine(), env: Record<string, string | undefined> = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const a = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...env }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}, extra: Record<string, string> = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { ...h, ...extra }, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  for (const id of ['library', 'recipes', 'routines']) await post('/api/modules', { id, on: true });
  return { a, engine, home, post, get };
}
type App = Awaited<ReturnType<typeof start>>;

const skillForm = (over: Row = {}): Row => ({ piece: 'skill', name: 'resumen', description: 'Resume un texto', instructions: 'La del borrador.', ...over });
const recipeForm = (over: Row = {}): Row => ({ piece: 'recipe', name: 'revisar', description: 'Revisa un contrato', instructions: 'Lee el contrato del borrador.', title: 'Revisar', fields: [{ id: 'contrato', title: 'Contrato' }], ...over });
const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;
const summaryOf = async (c: App, id: string) => (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id);
const viewOf = (c: App, sid: string) => c.get<AutomationView>(`/api/sessions/${sid}/automation`);
const done = (t: Trial | undefined) => !!t?.endedAt && ['ok', 'failed', 'denied', 'interrupted', 'cancelled'].includes(t.status);
async function trialEnd(c: App, sid: string, trialId: string): Promise<Trial> {
  let t: Trial | undefined;
  await until(async () => { t = (await viewOf(c, sid)).draft?.trials.find((x) => x.id === trialId); return done(t); }, `trial ${trialId}`);
  return t!;
}
const trialsDir = (c: App) => join(c.home, 'run', 'trial-pieces');
const onDisk = async (c: App) => (await readdir(trialsDir(c)).catch(() => [] as string[])).sort();
/** The SKILL.md a session's Claude Code package holds for a skill, or null without one. */
/**
 * Read while the trial runs: its piece goes when the trial ends (`releaseTrialPiece`), which a fake
 * turn reaches at once on a fast machine. So the trials whose piece is read hold their turn
 * (`hold`) until the test lets it go (`release`), and then end as before.
 */
async function packaged(c: App, sessionId: string, name: string): Promise<string | null> {
  const launched = c.engine.sessions.find((s) => s.opts.sessionId === sessionId);
  const dir = launched?.opts.plugins?.[0];
  if (!dir) return null;
  return readFile(join(dir, 'skills', name, 'SKILL.md'), 'utf8').catch(() => null);
}
async function own(c: App, name: string, instructions: string) {
  const r = await c.post('/api/library/save', { mode: 'new', kind: 'skill', name, description: `La ${name}`, instructions });
  assert.equal(r.status, 200, await r.clone().text());
}
const tuyaText = (c: App, name: string) => readFile(join(c.home, 'library', 'user-local', 'skills', name, 'SKILL.md'), 'utf8');
/** A normal session of the project, idle, with an empty draft of this kind in its tab. */
async function session(c: App, cwd: string, kind: 'skill' | 'recipe' | null = 'skill'): Promise<string> {
  const made = await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' });
  assert.equal(made.status, 201, await made.clone().text());
  const { id } = (await made.json()) as { id: string };
  await until(async () => (await summaryOf(c, id))?.state === 'idle', `idle ${id}`);
  if (kind) assert.equal((await c.post(`/api/sessions/${id}/automation/draft`, { kind })).status, 200);
  return id;
}

test('a skill\'s trial runs hidden with the draft\'s skill; no other session sees it and «Tuya» stays as it was', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir, new FakeEngine({ turns: { '/battuta:resumen resume este texto en breve': [{ hold: true }, { text: 'Hecho.' }] } }));
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'resumen', 'La original.');
      const other = await session(c, t.dir, null);
      const owner = await session(c, t.dir);
      const r = await c.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task: 'resume este texto\nen breve', choice: {} });
      assert.equal(r.status, 200, await r.clone().text());
      const { trialId, sessionId } = (await r.json()) as { trialId: string; sessionId: string };
      await until(() => c.engine.sessions.some((s) => s.opts.sessionId === sessionId));
      const launched = c.engine.sessions.find((s) => s.opts.sessionId === sessionId)!;
      assert.deepEqual(launched.received, ['/battuta:resumen resume este texto en breve'], 'its one-line task, after the skill');
      assert.equal(launched.opts.permissionMode, 'default', 'Manual unless the person chose another');
      assert.equal(launched.opts.cwd, t.dir);
      assert.match((await packaged(c, sessionId, 'resumen'))!, /La del borrador/, 'the trial gets the draft\'s skill');
      assert.match((await packaged(c, other, 'resumen'))!, /La original/, 'a normal session gets «Tuya»\'s');
      assert.deepEqual((await summaryOf(c, sessionId))?.automation, { kind: 'routine', role: 'trial', sessionId: owner, trialId });
      launched.release();
      const end = await trialEnd(c, owner, trialId);
      assert.equal(end.status, 'ok');
      await until(async () => (await onDisk(c)).length === 0, 'its piece is gone with its ending');
      assert.match(await tuyaText(c, 'resumen'), /La original/, '«Tuya» was never written');
      // A session started after it gets «Tuya»'s, never the draft's.
      const later = await session(c, t.dir, null);
      assert.match((await packaged(c, later, 'resumen'))!, /La original/);
      const chat = c.engine.sessions.find((s) => s.opts.sessionId === owner)!;
      assert.equal(chat.received.some((x) => x.includes('battuta-trial')), false, 'a good trial tells the chat nothing');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a recipe\'s trial launches with the person\'s example values and the draft\'s form, checked before anything starts', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const owner = await session(c, t.dir, 'recipe');
      const before = c.engine.sessions.length;
      const missing = await c.post(`/api/sessions/${owner}/automation/try`, { form: recipeForm(), values: {}, choice: {} });
      assert.equal(missing.status, 400);
      assert.match(await errorOf(missing), /missing-values/);
      const files = await c.post(`/api/sessions/${owner}/automation/try`, { form: recipeForm({ needsFiles: true }), values: { contrato: 'alquiler' }, choice: {} });
      assert.match(await errorOf(files), /missing-files/);
      const bad = await c.post(`/api/sessions/${owner}/automation/try`, { form: recipeForm({ name: 'Mal Nombre' }), values: { contrato: 'x' }, choice: {} });
      assert.equal(await errorOf(bad), 'bad-name');
      assert.equal(c.engine.sessions.length, before, 'nothing started');
      assert.deepEqual(await onDisk(c), [], 'nothing written');
      // «hold» keeps the fake's turn running until `release`, so its piece is read while the trial runs.
      const ok = await c.post(`/api/sessions/${owner}/automation/try`, { form: recipeForm(), values: { contrato: 'alquiler del local' }, indications: 'sé breve (hold)', choice: { permissionMode: 'acceptEdits' } });
      assert.equal(ok.status, 200, await ok.clone().text());
      const { trialId, sessionId } = (await ok.json()) as { trialId: string; sessionId: string };
      await until(() => c.engine.sessions.some((s) => s.opts.sessionId === sessionId));
      const launched = c.engine.sessions.find((s) => s.opts.sessionId === sessionId)!;
      assert.match(launched.received[0]!, /^\/battuta:revisar Contrato: alquiler del local/);
      assert.match(launched.received[0]!, /sé breve/);
      assert.equal(launched.opts.permissionMode, 'acceptEdits', 'the permissions the person chose');
      const md = (await packaged(c, sessionId, 'revisar'))!;
      assert.match(md, /Lee el contrato del borrador/);
      assert.match(md, /disable-model-invocation: true/, 'a recipe, as Claude Code gets one');
      launched.release();
      await trialEnd(c, owner, trialId);
      await until(async () => (await onDisk(c)).length === 0);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('the same checks as a routine\'s trial: a model its assistant does not serve, a project no longer listed', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const made = (await (await c.post('/api/projects', { path: t.dir })).json()) as { id: string };
      const owner = await session(c, t.dir);
      const before = c.engine.sessions.length;
      const model = await c.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task: 'x', choice: { model: 'opencode/gratis' } });
      assert.equal(model.status, 400);
      assert.equal(await errorOf(model), 'assistant-model');
      assert.equal((await c.post(`/api/projects/${made.id}`, { hidden: true })).status, 204);
      const hidden = await c.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task: 'x', choice: {} });
      assert.equal(hidden.status, 400);
      assert.equal(await errorOf(hidden), 'not-a-project');
      assert.equal(c.engine.sessions.length, before, 'nothing started');
      assert.deepEqual(await onDisk(c), [], 'nothing written');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Saltarse los permisos» is never a default, and only when Ajustes allows it', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const owner = await session(c, t.dir);
      const r = await c.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task: 'x', choice: { permissionMode: 'bypassPermissions' } });
      assert.equal(r.status, 409);
      assert.equal(await errorOf(r), 'bypass-off');
      const plan = await c.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task: 'x', choice: { permissionMode: 'plan' } });
      assert.equal(plan.status, 400, 'never in plan mode');
      const noTask = await c.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), choice: {} });
      assert.equal(await errorOf(noTask), 'task-required');
      assert.deepEqual(await onDisk(c), []);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('its piece goes however the trial ends: cancelled, failed (told to the chat), its draft discarded or saved', async () => {
  const t = await tempDir();
  try {
    // «falla» holds too until let go: its piece is looked at on disk while it runs, before it fails.
    const engine = new FakeEngine({ turns: { '/battuta:resumen espera': [{ hold: true }], '/battuta:resumen falla': [{ hold: true }, { fail: true }] } });
    const c = await start(t.dir, engine);
    try {
      await c.post('/api/projects', { path: t.dir });
      const owner = await session(c, t.dir);
      const go = async (task: string) => {
        const r = await c.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task, choice: {} });
        assert.equal(r.status, 200, await r.clone().text());
        const x = (await r.json()) as { trialId: string; sessionId: string };
        await until(() => engine.sessions.some((s) => s.opts.sessionId === x.sessionId));
        assert.deepEqual(await onDisk(c), [x.trialId]);
        return x;
      };
      // Cancelled.
      const one = await go('espera');
      assert.equal((await c.post(`/api/sessions/${owner}/automation/trials/${one.trialId}/cancel`, {})).status, 200);
      assert.equal((await trialEnd(c, owner, one.trialId)).status, 'cancelled');
      await until(async () => (await onDisk(c)).length === 0, 'cancelled');
      // Failed: told to the chat as data.
      const two = await go('falla');
      engine.sessions.find((s) => s.opts.sessionId === two.sessionId)!.release();
      assert.equal((await trialEnd(c, owner, two.trialId)).status, 'failed');
      await until(async () => (await onDisk(c)).length === 0, 'failed');
      const chat = engine.sessions.find((s) => s.opts.sessionId === owner)!;
      await until(() => chat.received.some((x) => x.includes('battuta-trial')));
      // Discarded while it runs.
      await go('espera');
      assert.equal((await c.post(`/api/sessions/${owner}/automation/discard`)).status, 200);
      await until(async () => (await onDisk(c)).length === 0, 'discarded');
      // Saved while it runs: the piece is in «Tuya» now, the trial's copy goes.
      await c.post(`/api/sessions/${owner}/automation/draft`, { kind: 'skill' });
      await go('espera');
      assert.equal((await c.post(`/api/sessions/${owner}/automation/save`, { form: skillForm() })).status, 200);
      await until(async () => (await onDisk(c)).length === 0, 'saved');
      assert.match(await tuyaText(c, 'resumen'), /La del borrador/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a change of the Library while it runs: the trial keeps its draft\'s piece, a normal session gets the change', async () => {
  const t = await tempDir();
  try {
    const engine = new FakeEngine({ turns: { '/battuta:resumen espera': [{ hold: true }] } });
    const c = await start(t.dir, engine);
    try {
      await c.post('/api/projects', { path: t.dir });
      await own(c, 'resumen', 'La original.');
      const other = await session(c, t.dir, null);
      const owner = await session(c, t.dir);
      const r = await c.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task: 'espera', choice: {} });
      const { sessionId } = (await r.json()) as { sessionId: string };
      await until(() => engine.sessions.some((s) => s.opts.sessionId === sessionId));
      const etag = (await c.get<{ etag: string }>('/api/library/edit?name=resumen')).etag;
      assert.equal((await c.post('/api/library/save', { mode: 'change', kind: 'skill', name: 'resumen', description: 'La resumen', instructions: 'La cambiada.', etag })).status, 200);
      await until(async () => /La cambiada/.test((await packaged(c, other, 'resumen')) ?? ''), 'the normal session gets the change');
      // On a loaded machine the trial's piece may not be written yet: wait for it to be there (were it
      // the changed one, this still fails).
      await until(async () => (await packaged(c, sessionId, 'resumen')) != null, 'the trial\'s piece');
      assert.match((await packaged(c, sessionId, 'resumen'))!, /La del borrador/, 'the trial keeps the draft\'s');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a restart in the middle: the trial is marked interrupted before its piece goes; strays go too', async () => {
  const t = await tempDir();
  try {
    const engine = new FakeEngine({ turns: { '/battuta:resumen pide': [{ permission: { toolName: 'Bash', input: { command: 'ls' } } }] } });
    const one = await start(t.dir, engine);
    let owner = '';
    let trial = { trialId: '', sessionId: '' };
    try {
      await one.post('/api/projects', { path: t.dir });
      owner = await session(one, t.dir);
      const r = await one.post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task: 'pide', choice: {} });
      trial = (await r.json()) as typeof trial;
      await until(async () => (await summaryOf(one, trial.sessionId))?.state === 'requires_action');
      assert.deepEqual(await onDisk(one), [trial.trialId]);
    } finally { await one.a.close(); }
    // What else a cut could leave there: a folder of a trial no draft knows, and a name no trial has.
    await mkdir(join(t.dir, 'home', 'run', 'trial-pieces', '99999999-8888-4777-8666-555555555555', 'skills'), { recursive: true });
    await writeFile(join(t.dir, 'home', 'run', 'trial-pieces', 'otra-cosa'), 'x');
    const two = await start(t.dir, new FakeEngine());
    try {
      const v = await viewOf(two, owner);
      assert.equal(v.draft?.trials.find((x) => x.id === trial.trialId)?.status, 'interrupted');
      assert.equal((await summaryOf(two, trial.sessionId))?.status, 'closed');
      assert.deepEqual(await readdir(join(two.home, 'run', 'trial-pieces')), [], 'nothing left of any trial');
      assert.equal(two.engine.sessions.length, 0, 'neither session resumed');
    } finally { await two.a.close(); }
  } finally { await t.cleanup(); }
});

test('with OpenCode: a recipe\'s trial gets the draft\'s body in its message; a skill\'s trial alone has it in its own copy, which goes with it', async () => {
  const t = await tempDir();
  try {
    const workDir = join(t.dir, 'work');
    await mkdir(workDir);
    const work = await realpath(workDir);
    const claude = join(t.dir, 'claude-cli');
    await writeFile(claude, `#!/bin/sh
if [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then printf '%s\\n' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'; exit 1; fi
exit 1
`);
    await chmod(claude, 0o755);
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
    const zip = zipOf([{ name: 'opencode', data: exe }]);
    const release: BinaryRelease = {
      id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
      assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
    };
    const secrets: Secrets = { kind: 'env', get: async () => null, set: async () => {}, delete: async () => {}, check: async () => ({ ok: true }) };
    const opencode = new FakeEngine({ turns: { '/battuta:resumen espera': [{ hold: true }] } });
    await mkdir(join(t.dir, 'claude', 'sessions'), { recursive: true });
    const home = join(t.dir, 'open-home');
    const app = await createApp({
      env: { HOME: join(t.dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), BATTUTA_CLAUDE_PATH: claude, PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
      port: 0, webRoot: t.dir, engine: new FakeEngine(), secrets,
      opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
      opencodeEngine: opencode,
    });
    const base = `http://127.0.0.1:${app.port}`;
    try {
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session: s } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const h = { 'x-battuta-session': s, 'content-type': 'application/json' };
      const post = (path: string, b: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(b) });
      for (const id of ['library', 'recipes']) await post('/api/modules', { id, on: true });
      assert.equal((await post('/api/assistants/opencode/try')).status, 202);
      await until(async () => ((await (await fetch(`${base}/api/state`, { headers: h })).json()) as { ready?: string[] }).ready?.includes('opencode') === true, 'OpenCode ready');
      await post('/api/projects', { path: work });
      const { id: owner } = (await (await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      await until(() => opencode.sessions.some((x) => x.opts.sessionId === owner));
      assert.equal((await post(`/api/sessions/${owner}/automation/draft`, { kind: 'recipe' })).status, 200);
      const r = await post(`/api/sessions/${owner}/automation/try`, { form: recipeForm(), values: { contrato: 'alquiler' }, choice: {} });
      assert.equal(r.status, 200, await r.clone().text());
      const { sessionId } = (await r.json()) as { sessionId: string };
      await until(() => (opencode.sessions.find((x) => x.opts.sessionId === sessionId)?.received.length ?? 0) > 0, 'its message');
      const sent = opencode.sessions.find((x) => x.opts.sessionId === sessionId)!.received[0]!;
      assert.match(sent, /Lee el contrato del borrador/, 'the draft\'s body, not the Library\'s');
      assert.match(sent, /Contrato: alquiler/);
      // A skill's trial: OpenCode's own copy for that session has the draft's skill; another session's
      // copy never does; it goes when the trial ends.
      const copyOf = (sid: string) => join(home, 'run', 'opencode-library', sid, 'skills', 'resumen', 'SKILL.md');
      await until(async () => !(await readdir(join(home, 'run', 'trial-pieces')).catch(() => [] as string[])).length, 'the recipe\'s trial ended');
      assert.equal((await post(`/api/sessions/${owner}/automation/discard`)).status, 200);
      assert.equal((await post(`/api/sessions/${owner}/automation/draft`, { kind: 'skill' })).status, 200);
      const tried = await post(`/api/sessions/${owner}/automation/try`, { form: skillForm(), task: 'espera', choice: {} });
      assert.equal(tried.status, 200, await tried.clone().text());
      const skillTrial = (await tried.json()) as { trialId: string; sessionId: string };
      await until(() => !!opencode.sessions.find((x) => x.opts.sessionId === skillTrial.sessionId), 'its OpenCode session');
      assert.match(await readFile(copyOf(skillTrial.sessionId), 'utf8'), /La del borrador/, 'the trial\'s copy has the draft\'s skill');
      const other = (await (await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      await until(() => !!opencode.sessions.find((x) => x.opts.sessionId === other.id), 'another OpenCode session');
      assert.equal(await readFile(copyOf(other.id), 'utf8').catch(() => null), null, 'another session\'s copy never has it');
      assert.equal(await readFile(copyOf(owner), 'utf8').catch(() => null), null);
      assert.equal((await post(`/api/sessions/${owner}/automation/trials/${skillTrial.trialId}/cancel`)).status, 200);
      await until(async () => (await readFile(copyOf(skillTrial.sessionId), 'utf8').catch(() => null)) === null, 'its copy goes with the trial');
    } finally { await app.close(); }
  } finally { await t.cleanup(); }
});

test('at start, a trials\' folder that is a link is removed itself: what it points to is never emptied', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const t = await tempDir();
  try {
    const outside = join(t.dir, 'outside');
    await mkdir(join(outside, '99999999-8888-4777-8666-555555555555'), { recursive: true });
    await writeFile(join(outside, 'mio.txt'), 'keep');
    await mkdir(join(t.dir, 'home', 'run'), { recursive: true });
    await symlink(outside, join(t.dir, 'home', 'run', 'trial-pieces'));
    const c = await start(t.dir);
    try {
      assert.deepEqual((await readdir(outside)).sort(), ['99999999-8888-4777-8666-555555555555', 'mio.txt']);
      assert.equal(await readFile(join(outside, 'mio.txt'), 'utf8'), 'keep');
      assert.equal(await lstat(join(c.home, 'run', 'trial-pieces')).then((x) => x.isSymbolicLink(), () => false), false, 'the link is gone');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('each kind follows its module; another person gets a 404 and nothing is written', async () => {
  const t = await tempDir();
  try {
    const file = join(t.dir, 'extension.mjs');
    await writeFile(file, `
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: () => {} },
    },
    // The core's own person administers it (contract 7): its modules are switched here.
    auth: { people: async (req) => (req.headers['x-person'] === 'p2' ? { id: 'p2', name: 'Luis' } : me), onePersonSignIn: true, administers: async (p) => p.id === 'p1' },
  };
}`);
    const c = await start(t.dir, new FakeEngine(), { BATTUTA_EXTENSION: file, EXT_HOME: join(t.dir, 'people', 'p1') });
    try {
      await c.post('/api/projects', { path: t.dir });
      const owner = await session(c, t.dir, 'recipe');
      const count = c.engine.sessions.length;
      const theirs = await c.post(`/api/sessions/${owner}/automation/try`, { form: recipeForm(), values: { contrato: 'x' }, choice: {} }, { 'x-person': 'p2' });
      assert.equal(theirs.status, 404);
      await c.post('/api/modules', { id: 'recipes', on: false });
      const off = await c.post(`/api/sessions/${owner}/automation/try`, { form: recipeForm(), values: { contrato: 'x' }, choice: {} });
      assert.equal(off.status, 404);
      assert.equal(await errorOf(off), 'module_disabled');
      assert.equal(c.engine.sessions.length, count, 'nothing started for them');
      assert.deepEqual(await readdir(join(t.dir, 'people', 'p1', 'run', 'trial-pieces')).catch(() => []), []);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
