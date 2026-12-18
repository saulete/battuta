import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { SessionError } from '../src/core/session-runtime/deps.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { HeldLimits } from '../src/shared/session-limits.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A project's sessions held to its limits by the session manager, the same for every assistant (spec
 * 6, «Los límites de un proyecto»): the model checked when the session is made, at every launch and when it
 * is changed; the engine given the limits; a fetch or a command refused by Battuta without a card;
 * a change of the limits lets the processes go so the next start keeps the new limits. A model the
 * assistant cannot run: no start, never a pretended one.
 */

async function setup(limits: HeldLimits | null | 'unknown', serves: (assistant: string, provider: string) => boolean = () => true) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const oc = new FakeEngine();
  const acp = Object.assign(oc, { traits: { rulesSyntax: 'acp' as const, transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false } });
  const box = { limits, reads: 0, downAfter: Infinity, why: 'unreadable' as 'not-ready' | 'unreadable' };
  let n = 0;
  const launched: { model?: string | undefined; limits?: unknown }[] = [];
  const mgr = new SessionManager({
    engine: claude, engines: { 'claude-code': claude, opencode: acp }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000004${String(++n).padStart(2, '0')}`, t: makeT('es'),
    assistantLaunch: async (_a, s) => { launched.push({ model: s.model, limits: s.limits }); return { env: {}, ...(s.model ? { model: s.model } : {}) }; },
    assistantServes: serves, assistantOn: () => true, assistantOffWhere: () => 'settings',
    projectLimits: async (path) => {
      if (path !== dir) return null;
      // Its app (`ejemplo`, not installed in this test) cannot read them, or is not ready.
      if (box.limits === 'unknown' || ++box.reads > box.downAfter) throw new SessionError('app-unknown', { app: 'ejemplo', why: box.why });
      return box.limits;
    },
  });
  await mgr.load();
  return { dir, mgr, claude, oc, box, launched, done: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

const refusal = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e instanceof SessionError ? { code: e.code, extra: e.extra } : String(e); } };

test('made with a model the limits do not allow: refused, with the models it allows', async () => {
  const s = await setup({ web: true, models: ['claude/claude-opus-5', 'mistral/mistral-large'] });
  try {
    const r = await refusal(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', model: 'claude/claude-sonnet-5' }));
    assert.deepEqual(r, { code: 'limits-model', extra: { allowed: ['claude/claude-opus-5', 'mistral/mistral-large'] } });
    assert.equal(s.mgr.list().length, 0, 'nothing made');
  } finally { await s.done(); }
});

test('made with no model named: the first the limits allow that its assistant runs; the engine gets the limits', async () => {
  const s = await setup({ web: false, models: ['ollama/llama-4', 'claude/claude-opus-5'] }, (a, p) => !(a === 'claude-code' && p === 'ollama'));
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'bypassPermissions', text: 'hola' });
    assert.equal(s.mgr.view(id)!.summary.model, 'claude/claude-opus-5');
    const run = await until(() => s.claude.sessions.find((x) => x.opts.sessionId === id), 'its launch');
    assert.deepEqual(run.opts.limits, { web: false, model: 'claude-opus-5' }, 'the engine\'s own name for the model');
  } finally { await s.done(); }
});

test('opened to wait for its first message («Nuevo panel», an app): the first model the limits allow, never Ajustes\' default', async () => {
  const s = await setup({ web: true, models: ['ollama/llama-4', 'claude/claude-opus-5'] }, (a, p) => !(a === 'claude-code' && p === 'ollama'));
  try {
    const id = await s.mgr.createWaiting({ cwd: s.dir, permissionMode: 'default', name: 'Informe' });
    assert.equal(s.mgr.view(id)!.summary.model, 'claude/claude-opus-5');
    await s.mgr.sendFirst(id, 'hola');
    const run = await until(() => s.claude.sessions.find((x) => x.opts.sessionId === id), 'its launch');
    assert.deepEqual(run.opts.limits, { web: true, model: 'claude-opus-5' });
    // Its limits unknown (the app's store down): it is made all the same, and its launch says why.
    s.box.limits = 'unknown';
    const later = await s.mgr.createWaiting({ cwd: s.dir, permissionMode: 'default', name: 'Otro' });
    assert.equal(s.mgr.view(later)!.summary.model ?? null, null);
  } finally { await s.done(); }
});

test('a session of a project no app holds: no limits, as before', async () => {
  const s = await setup(null);
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', model: 'claude/claude-sonnet-5' });
    const run = await until(() => s.claude.sessions.find((x) => x.opts.sessionId === id), 'its launch');
    assert.equal('limits' in run.opts, false);
  } finally { await s.done(); }
});

test('OpenCode where the limits allow only a model it cannot run (local Ollama): no start, and it says which assistant', async () => {
  const s = await setup({ web: true, models: ['ollama/llama-4'] }, (a, p) => !(a === 'opencode' && p === 'ollama'));
  try {
    const r = await refusal(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'ollama/llama-4' }));
    assert.deepEqual(r, { code: 'limits-assistant', extra: { allowed: ['ollama/llama-4'], assistant: 'opencode' } });
    const none = await refusal(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' }));
    assert.equal((none as { code: string }).code, 'limits-assistant', 'none named: none of those allowed is its');
    assert.equal(s.launched.length, 0);
  } finally { await s.done(); }
});

test('OpenCode with a model the limits allow: its launch gets the limits too', async () => {
  const s = await setup({ web: false, models: ['mistral/mistral-large'] });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'mistral/mistral-large' });
    await until(() => s.launched.length === 1, 'its launch');
    assert.deepEqual(s.launched[0], { model: 'mistral/mistral-large', limits: { web: false, model: 'mistral/mistral-large' } });
  } finally { await s.done(); }
});

test('changing to a model the limits do not allow is refused; to one it allows goes', async () => {
  const s = await setup({ web: true, models: ['claude/claude-opus-5', 'claude/claude-haiku-5'] });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', model: 'claude/claude-opus-5' });
    assert.equal(((await refusal(s.mgr.setModel(id, 'claude/claude-sonnet-5'))) as { code: string }).code, 'limits-model');
    assert.match(s.mgr.view(id)!.summary.model ?? '', /claude-opus-5$/);
    await s.mgr.setModel(id, 'claude/claude-haiku-5');
    assert.match(s.mgr.view(id)!.summary.model ?? '', /claude-haiku-5$/);
  } finally { await s.done(); }
});

test('«Sin web»: a command the engine still asks for is refused by Battuta, with no card, whatever the mode', async () => {
  const s = await setup({ web: false, models: null });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask' });
    const run = await until(() => s.claude.sessions.find((x) => x.opts.sessionId === id && x.answers.length), 'the answer');
    const answer = run.answers[0] as { behavior: string; message: string };
    assert.equal(answer.behavior, 'deny');
    assert.match(answer.message, /no permite la web/);
    assert.equal(s.mgr.view(id)!.summary.asks?.length ?? 0, 0, 'no card');
  } finally { await s.done(); }
});

test('its app changes the limits: an idle process goes, and the next start keeps the new ones; a model no longer allowed does not start', async () => {
  const s = await setup({ web: true, models: null });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', model: 'claude/claude-opus-5' });
    const first = await until(() => s.claude.sessions.find((x) => x.opts.sessionId === id), 'its launch');
    first.release();
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
    s.box.limits = { web: false, models: null };
    s.mgr.projectLimitsChanged(s.dir);
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'its process let go');
    await s.mgr.send(id, 'otra', 'now');
    const second = await until(() => s.claude.sessions.filter((x) => x.opts.sessionId === id)[1], 'started again');
    assert.deepEqual(second.opts.limits, { web: false, model: null });
    second.release();
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle again');
    s.box.limits = { web: false, models: ['claude/claude-haiku-5'] };
    s.mgr.projectLimitsChanged(s.dir);
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'let go again');
    await s.mgr.send(id, 'y otra', 'now').catch(() => {});
    await until(() => s.mgr.view(id)!.items.some((i) => JSON.stringify(i).includes('solo permite estos modelos')), 'the reason, in the chat');
    assert.equal(s.claude.sessions.filter((x) => x.opts.sessionId === id).length, 2, 'never started with it');
  } finally { await s.done(); }
});

test('its app cannot read the limits now (its store down): the session does not start, neither new nor resumed, and says so without calling the app not ready', async () => {
  const s = await setup({ web: true, models: null });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', model: 'claude/claude-opus-5' });
    const first = await until(() => s.claude.sessions.find((x) => x.opts.sessionId === id), 'its launch');
    first.release();
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
    s.box.limits = 'unknown';
    const made = await refusal(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'otra', model: 'claude/claude-opus-5' }));
    assert.deepEqual(made, { code: 'app-unknown', extra: { app: 'ejemplo', why: 'unreadable' } }, 'a new one: refused');
    s.mgr.projectLimitsChanged(s.dir);
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'its process let go');
    await s.mgr.send(id, 'sigue', 'now').catch(() => {});
    await until(() => s.mgr.view(id)!.items.some((i) => JSON.stringify(i).includes('ejemplo no puede leer ahora los límites de este proyecto')), 'the reason, in the chat');
    assert.ok(!s.mgr.view(id)!.items.some((i) => JSON.stringify(i).includes('no está lista')), 'never «not ready»');
    assert.equal(s.claude.sessions.filter((x) => x.opts.sessionId === id).length, 1, 'resumed: never started without its limits');
  } finally { await s.done(); }
});

test('its app cannot read the limits while a session runs: a command it asks for is refused, with no card', async () => {
  const s = await setup({ web: true, models: null });
  try {
    // Read when it is made and when it starts; down by the time it asks.
    s.box.downAfter = 2;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask' });
    const run = await until(() => s.claude.sessions.find((x) => x.opts.sessionId === id && x.answers.length), 'the answer');
    const answer = run.answers[0] as { behavior: string; message: string };
    assert.equal(answer.behavior, 'deny');
    assert.match(answer.message, /ejemplo no puede leer ahora los límites de este proyecto: no se descarga nada/);
    assert.equal(s.mgr.view(id)!.summary.asks?.length ?? 0, 0, 'no card');
  } finally { await s.done(); }
});

test('an app that is not ready (docs/spec.md, «Aplicaciones»): writing to a session of its project is refused, and so is a command it asks for, naming the app', async () => {
  const s = await setup({ web: true, models: null });
  try {
    s.box.why = 'not-ready';
    // Ready when it is made and starts; not by the time it asks.
    s.box.downAfter = 2;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask' });
    const run = await until(() => s.claude.sessions.find((x) => x.opts.sessionId === id && x.answers.length), 'the answer');
    const answer = run.answers[0] as { behavior: string; message: string };
    assert.equal(answer.behavior, 'deny');
    assert.match(answer.message, /aplicación ejemplo, que no está lista/);
    assert.equal(s.mgr.view(id)!.summary.asks?.length ?? 0, 0, 'no card');
    run.release();
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'idle');
    // Its process let go; the next message does not start it, and says why.
    s.mgr.projectLimitsChanged(s.dir);
    await until(() => s.mgr.view(id)!.summary.state === 'dormant', 'its process let go');
    await s.mgr.send(id, 'sigue', 'now').catch(() => {});
    await until(() => s.mgr.view(id)!.items.some((i) => JSON.stringify(i).includes('es de la aplicación ejemplo')), 'the reason, in the chat');
    assert.equal(s.claude.sessions.filter((x) => x.opts.sessionId === id).length, 1, 'never started without its limits');
  } finally { await s.done(); }
});
