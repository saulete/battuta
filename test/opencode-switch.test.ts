import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { AssistantSettings, opencodeView } from '../src/core/assistant-settings.ts';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { Engine } from '../src/engine/engine.ts';
import { tempDir } from './helpers.ts';

/**
 * OpenCode turned on by the person: on a desktop, theirs to decide; on a server, only
 * when whoever runs it allows it (BATTUTA_OPENCODE=allow), and then each person for themselves; on a
 * system with no program of OpenCode, never. Off unless chosen.
 */
test('who may turn it on', () => {
  assert.deepEqual(opencodeView({ server: false, env: {}, supported: true, chosen: false }), { on: false, allowed: true, why: 'allowed' });
  assert.deepEqual(opencodeView({ server: false, env: {}, supported: true, chosen: true }), { on: true, allowed: true, why: 'allowed' });
  assert.deepEqual(opencodeView({ server: true, env: {}, supported: true, chosen: true }), { on: false, allowed: false, why: 'server' }, 'a server without permission: off, chosen or not');
  assert.deepEqual(opencodeView({ server: true, env: { BATTUTA_OPENCODE: 'yes' }, supported: true, chosen: true }), { on: false, allowed: false, why: 'server' }, 'only «allow» allows');
  assert.deepEqual(opencodeView({ server: true, env: { BATTUTA_OPENCODE: 'allow' }, supported: true, chosen: true }), { on: true, allowed: true, why: 'allowed' });
  assert.deepEqual(opencodeView({ server: false, env: {}, supported: false, chosen: true }), { on: false, allowed: false, why: 'unsupported' }, 'no program for this system');
  // The variable of the trials is gone: it turns nothing on.
  assert.deepEqual(opencodeView({ server: false, env: { BATTUTA_EXPERIMENTAL_OPENCODE: '1' }, supported: true, chosen: false }), { on: false, allowed: true, why: 'allowed' });
  assert.equal(opencodeView({ server: true, env: { BATTUTA_EXPERIMENTAL_OPENCODE: '1' }, supported: true, chosen: true }).allowed, false);
});

test('the choice is each person\'s, kept in their own file beside the free models, off when never chosen', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'assistant-settings.json');
    // A file from before: only the free models.
    await writeFile(file, JSON.stringify({ version: 1, opencode: { freeModels: true } }));
    const a = new AssistantSettings(file);
    await a.load();
    assert.equal(a.opencodeOn, false, 'never chosen: off');
    assert.equal(a.freeModels, true, 'the free models as they were');
    await a.setOpencodeOn(true);
    const b = new AssistantSettings(file);
    await b.load();
    assert.equal(b.opencodeOn, true);
    assert.equal(b.freeModels, true, 'untouched');
    await b.setOpencodeOn(false);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).opencode.on, false);
  } finally { await cleanup(); }
});


const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

/** OpenCode's engine as the manager sees it: a fake one with ACP's traits. */
function acpLike() {
  const inner = new FakeEngine();
  let launches = 0;
  const engine: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: (opts, cb) => { launches++; return inner.launch(opts, { ...cb, onEvent: (e) => cb.onEvent(e.type === 'init' ? { ...e, sessionId: `oc-${opts.sessionId}` } : e) }); },
    rename: async () => {},
  };
  return { engine, inner, launches: () => launches };
}

async function managed(where: 'settings' | 'server' = 'settings', defaultAssistant?: () => 'claude-code' | 'opencode') {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const oc = acpLike();
  const state = { on: true };
  let n = 0;
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { 'claude-code': new FakeEngine(), opencode: oc.engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}`, t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
    assistantOn: (a) => a !== 'opencode' || state.on,
    assistantOffWhere: () => where,
    ...(defaultAssistant ? { defaultAssistant } : {}),
  });
  await mgr.load();
  return { dir, mgr, oc, state, cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); } };
}

test('a session asked for without an assistant gets the first one ready, not always Claude Code', async () => {
  let first: 'claude-code' | 'opencode' = 'opencode';
  const s = await managed('settings', () => first);
  try {
    const a = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    assert.equal(s.mgr.view(a)!.summary.assistant, 'opencode', 'only OpenCode ready');
    first = 'claude-code';
    const b = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    assert.equal(s.mgr.view(b)!.summary.assistant, 'claude-code', 'Claude Code ready: as before');
    first = 'opencode';
    const c = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'claude-code' });
    assert.equal(s.mgr.view(c)!.summary.assistant, 'claude-code', 'one asked for by name is kept');
  } finally { await s.cleanup(); }
});

test('off: no new OpenCode session, and Claude Code\'s are untouched', async () => {
  const s = await managed();
  try {
    s.state.on = false;
    await assert.rejects(s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' }), /assistant-unavailable/);
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'claude-code' });
  } finally { await s.cleanup(); }
});

test('turned off: one waiting for the person lets go at once (its card withdrawn), an idle one too, a running one after its turn; each says so', async () => {
  const s = await managed();
  try {
    const waiting = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask', assistant: 'opencode' });
    const idle = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    const running = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold', assistant: 'opencode' });
    await settle(120);
    assert.ok(s.mgr.view(waiting)!.items.some((i) => i.kind === 'ask' && i.status === 'waiting'), 'a permission card waits');
    assert.equal(s.mgr.assistantRunning('opencode'), 3);
    s.state.on = false;
    await s.mgr.assistantOff('opencode');
    await settle();
    const off = (id: string) => s.mgr.view(id)!.items.some((i) => i.kind === 'notice' && /OpenCode está apagado/.test(i.text ?? ''));
    assert.ok(!s.mgr.view(waiting)!.items.some((i) => i.kind === 'ask' && i.status === 'waiting'), 'its card no longer waits');
    assert.ok(off(waiting) && off(idle), 'said');
    assert.equal(s.mgr.view(waiting)!.summary.state, 'dormant');
    assert.equal(s.mgr.view(idle)!.summary.state, 'dormant');
    assert.equal(s.mgr.view(running)!.summary.state, 'running', 'its turn goes on');
    s.oc.inner.sessions.find((x) => x.opts.sessionId === running)!.release();
    await settle(120);
    assert.equal(s.mgr.view(running)!.summary.state, 'dormant', 'and its process goes when it ends');
    assert.ok(off(running));
    assert.equal(s.mgr.assistantRunning('opencode'), 0);
  } finally { await s.cleanup(); }
});

test('off: a sleeping OpenCode session does not start, says why, and never runs as Claude Code', async () => {
  const s = await managed();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await settle();
    s.state.on = false;
    await s.mgr.assistantOff('opencode');
    const before = s.oc.launches();
    await s.mgr.send(id, 'sigue', 'now').catch(() => {});
    await settle();
    assert.equal(s.oc.launches(), before, 'not started');
    assert.ok(JSON.stringify(s.mgr.view(id)!.items).includes('Ajustes'), 'it says where to turn it on');
  } finally { await s.cleanup(); }
});

test('off because the server no longer allows it: the session says who decides, not Ajustes', async () => {
  const s = await managed('server');
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await settle();
    s.state.on = false;
    await s.mgr.assistantOff('opencode');
    await s.mgr.send(id, 'sigue', 'now').catch(() => {});
    await settle();
    assert.ok(JSON.stringify(s.mgr.view(id)!.items).includes('quien lo administra'));
  } finally { await s.cleanup(); }
});

test('turned off twice during one turn: said once, its process let go once', async () => {
  const s = await managed();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold', assistant: 'opencode' });
    await settle(120);
    s.state.on = false;
    await s.mgr.assistantOff('opencode');
    s.state.on = true;
    s.state.on = false;
    await s.mgr.assistantOff('opencode');
    s.oc.inner.sessions.find((x) => x.opts.sessionId === id)!.release();
    await settle(120);
    assert.equal(s.mgr.view(id)!.items.filter((i) => i.kind === 'notice' && /está apagado/.test(i.text ?? '')).length, 1);
  } finally { await s.cleanup(); }
});

test('a start stopped because its model is gone: the chat says it, and the summary keeps why (for a routine\'s run)', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const gone: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: async () => { throw Object.assign(new Error('OpenCode ya no ofrece el modelo opencode/gone-free: elige otro.'), { localized: true, modelGone: true }); },
    rename: async () => {},
  };
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { 'claude-code': new FakeEngine(), opencode: gone }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-0000000002aa', t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
  });
  try {
    await mgr.load();
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'opencode/gone-free' });
    await settle(80);
    const v = mgr.view(id)!;
    assert.equal(v.summary.startError, 'model-gone');
    assert.ok(JSON.stringify(v.items).includes('ya no ofrece el modelo'));
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});

test('an OpenCode session that opens hands its model list over, never as Claude Code\'s catalog', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const oc = acpLike();
  const seen: { assistant: string; models: number }[] = [];
  const claudeSeen: unknown[] = [];
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { 'claude-code': new FakeEngine(), opencode: oc.engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-0000000003aa', t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
    onAssistantCatalog: (assistant, c) => seen.push({ assistant, models: c.models.length }),
    onCatalog: (c) => claudeSeen.push(c),
  });
  try {
    await mgr.load();
    await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await settle(150);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.assistant, 'opencode');
    assert.equal(claudeSeen.length, 0, 'Claude Code\'s catalog untouched');
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});

test('a start that succeeds after a model was gone no longer says it was gone', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const inner = new FakeEngine();
  let fail = true;
  const engine: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: async (opts, cb) => {
      if (fail) throw Object.assign(new Error('OpenCode no ofrece el modelo opencode/gone-free: elige otro.'), { localized: true, modelGone: true });
      return inner.launch(opts, { ...cb, onEvent: (e) => cb.onEvent(e.type === 'init' ? { ...e, sessionId: 'oc-ok' } : e) });
    },
    rename: async () => {},
  };
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { 'claude-code': new FakeEngine(), opencode: engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => '00000000-0000-4000-8000-0000000004aa', t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
  });
  try {
    await mgr.load();
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola', assistant: 'opencode', model: 'opencode/gone-free' });
    await settle(80);
    assert.equal(mgr.view(id)!.summary.startError, 'model-gone');
    fail = false;
    await mgr.setModel(id, 'opencode/big-pickle').catch(() => {});
    await mgr.send(id, 'sigue', 'now').catch(() => {});
    await settle(120);
    assert.equal(mgr.view(id)!.summary.startError, undefined);
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
});
