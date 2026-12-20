import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { lastAnswerFromHistory, type ParentIo, type Live } from '../src/core/session-runtime/index.ts';
import { ChatLog } from '../src/system/chat-log.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { Engine, LaunchOptions } from '../src/engine/engine.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * An OpenCode session's chat kept by Battuta: a sleeping one shows it without starting
 * anything; resumed, nothing twice; one from before the record says so and does not fail; a record a
 * previous Battuta left behind is not trusted; «Borrar» takes it; Claude Code never writes one.
 */
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const ID = '00000000-0000-4000-8000-0000000000c1';

/**
 * An ACP-like engine: answers each message; on a resume without the chat (`chatKept` false) it tells
 * the conversation again as a replay, as `session/load` does; with it, it tells nothing.
 */
function acp(past: { user: string; answer: string }[] = [], autoSummary = false) {
  const launched: LaunchOptions[] = [];
  const engine: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: async (opts, cb) => {
      launched.push(opts);
      let alive = true;
      let n = 0;
      queueMicrotask(() => {
        cb.onEvent({ type: 'init', sessionId: 'oc-1', model: 'opencode/big-pickle', cwd: opts.cwd, permissionMode: opts.permissionMode });
        if (opts.resume && !opts.chatKept) {
          past.forEach((p, i) => {
            cb.onEvent({ type: 'user', messageId: null, text: p.user, origin: 'human', replay: true });
            cb.onEvent({ type: 'assistant', messageId: `replay-${i}`, parentToolUseId: null, blocks: [{ kind: 'text', text: p.answer }] });
          });
        }
        cb.onEvent({ type: 'state', state: 'idle' });
      });
      return {
        send: (text) => queueMicrotask(() => {
          const k = `${launched.length}-${++n}`;
          cb.onEvent({ type: 'user', messageId: null, text, origin: 'human', replay: false });
          cb.onEvent({ type: 'state', state: 'running' });
          cb.onEvent({ type: 'assistant', messageId: `a-${k}`, parentToolUseId: null, blocks: [{ kind: 'text', text: `respuesta a ${text}` }, { kind: 'tool_use', id: `t-${k}`, name: 'read', input: { path: 'a.txt' }, toolCall: { kind: 'read', title: 'Read a.txt', locations: [{ path: '/w/a.txt' }] } }] });
          cb.onEvent({ type: 'tool-result', toolUseId: `t-${k}`, text: 'hola', isError: false });
          // A summary, as the ACP engine's translator gives it: its notice is all the chat shows of it.
          if (text.startsWith('/compact')) cb.onEvent({ type: 'compact', preTokens: 231_640, ...(autoSummary ? { auto: true as const } : {}) });
          cb.onEvent({ type: 'result', ok: true, subtype: 'end_turn', text: `respuesta a ${text}`, durationMs: 1, turnCostUsd: 0, usage: null, costSource: 'provider' });
          cb.onEvent({ type: 'state', state: 'idle' });
        }),
        interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, stopTask: async () => {},
        contextUsage: async () => ({ used: 400_000, max: 500_000, percent: 80 }),
        close: async () => { alive = false; cb.onEvent({ type: 'closed', code: 0 } as never); },
        get alive() { return alive; },
      };
    },
    rename: async () => {},
  };
  return { engine, launched };
}

async function setup(o: { past?: { user: string; answer: string }[]; now?: () => number; contextLimit?: boolean; autoSummary?: boolean } = {}) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const oc = acp(o.past, o.autoSummary);
  const claude = new FakeEngine();
  const chats = join(dir, 'chats');
  // Each manager's record: the one before is flushed at a restart, as Battuta's own stop does.
  const logs: ChatLog[] = [];
  // `gone`: OpenCode's engine not here (no longer allowed on this server).
  const make = (gone = false) => new SessionManager({
    engine: claude, engines: { 'claude-code': claude, ...(gone ? {} : { opencode: oc.engine }) }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => ID, t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
    // A compatible provider for Claude Code: its address and key in the environment, nothing more.
    providerEnv: async () => ({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' }),
    chatLog: (() => { const log = new ChatLog({ dir: chats }); logs.push(log); return log; })(),
    ...(o.contextLimit ? { contextLimit: { size: () => 500_000 } } : {}),
    ...(o.now ? { now: o.now } : {}),
  });
  const mgr = make();
  await mgr.load();
  return { dir, chats, mgr, make, logs, oc, claude, rules, cleanup: async () => { await rules.flush(); await cleanup(); } };
}

const texts = (items: ChatItem[]) => items.filter((i) => i.kind === 'user' || i.kind === 'assistant').map((i) => (i as { text: string }).text);
/** Battuta stops and starts again: its record written whole first, as its own stop does. */
const restart = async (s: Awaited<ReturnType<typeof setup>>, mgr: SessionManager) => { await mgr.flush(); for (const log of s.logs) await log.flush(); const again = s.make(); await again.load(); return again; };
/**
 * The turn that answers `text` is over: its answer is in the chat and the session is
 * idle again. A fixed pause was too short on a busy machine.
 */
const answered = (mgr: SessionManager, id: string, text: string) =>
  until(() => { const v = mgr.view(id); return !!v && v.summary.state === 'idle' && texts(v.items).includes(`respuesta a ${text}`); }, `the answer to «${text}»`);

test('a sleeping OpenCode session shows its chat, tools too, without starting anything; resumed, nothing twice', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.send(id, 'sigue', 'now');
    await answered(s.mgr, id, 'sigue');
    await s.mgr.close(id);
    const again = await restart(s, s.mgr);
    const view = (await again.viewWithHistory(id))!;
    assert.deepEqual(texts(view.items), ['hola', 'respuesta a hola', 'sigue', 'respuesta a sigue']);
    assert.ok(view.items.some((i) => i.kind === 'tool' && i.toolCall?.title === 'Read a.txt' && i.result?.text === 'hola'), 'its tool card, with its result');
    assert.equal(s.oc.launched.length, 1, 'nothing started to show it');
    await again.send(id, 'otra', 'now');
    await answered(again, id, 'otra');
    assert.equal(s.oc.launched[1]!.chatKept, true, 'the agent is told Battuta has the chat: no replay drawn');
    assert.deepEqual(texts(again.view(id)!.items), ['hola', 'respuesta a hola', 'sigue', 'respuesta a sigue', 'otra', 'respuesta a otra'], 'nothing twice');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a session from before the record says so and does not fail; resumed, its replay is kept from then on', async () => {
  const s = await setup({ past: [{ user: 'pregunta de ayer', answer: 'respuesta de ayer' }] });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.close(id);
    await s.mgr.flush();
    // As it was before stage 6: no record at all.
    await (await import('node:fs/promises')).rm(join(s.chats, `${ID}.jsonl`));
    const again = await restart(s, s.mgr);
    const view = (await again.viewWithHistory(id))!;
    assert.ok(view.items.some((i) => i.kind === 'notice' && /antes de que Battuta guardara/.test(i.text ?? '') && /Si OpenCode conserva su copia/.test(i.text ?? '')), 'said, and without promising');
    await again.send(id, 'sigue', 'now');
    await answered(again, id, 'sigue');
    assert.equal(s.oc.launched[1]!.chatKept, undefined, 'no record: the agent tells it again');
    const third = await restart(s, again);
    assert.deepEqual(texts((await third.viewWithHistory(id))!.items), ['pregunta de ayer', 'respuesta de ayer', 'sigue', 'respuesta a sigue'], 'kept since the replay');
    await third.flush();
  } finally { await s.cleanup(); }
});

test('a record a previous Battuta left behind is not trusted: dropped, and the conversation asked for again', async () => {
  const s = await setup({ past: [{ user: 'hola', answer: 'respuesta a hola' }, { user: 'desde la versión anterior', answer: 'sí' }] });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.close(id);
    await s.mgr.flush();
    // A previous version went on with it: a turn after the record's last line.
    const file = join(s.dir, 'sessions.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const rec = data.sessions.find((r: { id: string }) => r.id === id);
    rec.lastTurnAt = Date.now() + 60_000;
    await writeFile(file, JSON.stringify(data));
    const again = await restart(s, s.mgr);
    const view = (await again.viewWithHistory(id))!;
    assert.ok(view.items.some((i) => i.kind === 'notice'), 'not shown with a gap: said as without a record');
    await again.send(id, 'sigue', 'now');
    await answered(again, id, 'sigue');
    assert.equal(s.oc.launched[1]!.chatKept, undefined, 'asked for again');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a line older than the last turn\'s end (a clock gone back) makes the record untrusted; a turn running at the restart never does', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.close(id);
    await s.mgr.flush();
    const rec = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')).sessions.find((r: { id: string }) => r.id === id);
    const log = new ChatLog({ dir: s.chats });
    // A message written while a turn ran when Battuta stopped: after the last end, trusted.
    log.append(id, rec.lastTurnAt + 1_000, { type: 'local-user', id: 'local-x', text: 'a medias', delivered: true });
    await log.flush();
    let again = await restart(s, s.mgr);
    assert.deepEqual(texts((await again.viewWithHistory(id))!.items), ['hola', 'respuesta a hola', 'a medias']);
    await again.flush();
    // The clock went back after that end: the last line is older than it. Dropped, the safe side.
    log.append(id, rec.lastTurnAt - 3_600_000, { type: 'notice', text: 'tarde' });
    await log.flush();
    again = await restart(s, again);
    const view = (await again.viewWithHistory(id))!;
    assert.ok(!texts(view.items).includes('hola'), 'not shown');
    assert.ok(view.items.some((i) => i.kind === 'notice' && /antes de que Battuta guardara/.test(i.text ?? '')));
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a summary\'s notice is kept in its record: once, after a restart, another tab and reopening the session', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.send(id, '/compact', 'now');
    await answered(s.mgr, id, '/compact');
    const noticeOf = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { kind: 'notice' }> => i.kind === 'notice' && i.notice === 'compact');
    assert.equal(noticeOf(s.mgr.view(id)!.items).length, 1, 'in the live chat');
    assert.equal(noticeOf(s.mgr.view(id)!.items)[0]!.text, '231640', 'what the conversation had');
    await s.mgr.close(id);
    const again = await restart(s, s.mgr);
    const first = (await again.viewWithHistory(id))!;
    assert.equal(noticeOf(first.items).length, 1, 'once after the restart');
    assert.equal(noticeOf((await again.viewWithHistory(id))!.items).length, 1, 'another tab: still once');
    assert.equal(noticeOf(again.view(id)!.items).length, 1, 'and once in the session');
    await again.send(id, 'sigue', 'now');
    await answered(again, id, 'sigue');
    assert.equal(s.oc.launched[1]!.chatKept, true, 'reopened without telling the conversation again');
    assert.equal(noticeOf(again.view(id)!.items).length, 1, 'reopened: still once');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a summary Battuta asked for keeps who asked when the chat is read again from the record', async () => {
  const s = await setup({ contextLimit: true });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    const noticeOf = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { kind: 'notice' }> => i.kind === 'notice' && i.notice === 'compact');
    await until(() => noticeOf(s.mgr.view(id)!.items).length === 1 && s.mgr.view(id)!.summary.state === 'idle', 'the summary notice');
    assert.equal(noticeOf(s.mgr.view(id)!.items)[0]!.by, 'battuta', 'in the live chat');
    await s.mgr.close(id);
    const again = await restart(s, s.mgr);
    const view = (await again.viewWithHistory(id))!;
    assert.equal(noticeOf(view.items).length, 1);
    assert.equal(noticeOf(view.items)[0]!.by, 'battuta', 'and read again from the record');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('a summary OpenCode did on its own keeps its automatic notice when read again from the record', async () => {
  const s = await setup({ autoSummary: true });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.send(id, '/compact', 'now');
    await answered(s.mgr, id, '/compact');
    const noticeOf = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { kind: 'notice' }> => i.kind === 'notice' && i.notice === 'compact');
    assert.equal(noticeOf(s.mgr.view(id)!.items)[0]!.auto, true, 'in the live chat');
    await s.mgr.close(id);
    const again = await restart(s, s.mgr);
    const view = (await again.viewWithHistory(id))!;
    assert.equal(noticeOf(view.items)[0]!.auto, true, 'and read again from the record');
    await again.flush();
  } finally { await s.cleanup(); }
});

test('with its engine gone here, a sleeping OpenCode session still shows its own chat, never Claude Code\'s files; «Borrar» takes its record', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.close(id);
    await s.mgr.flush();
    for (const log of s.logs) await log.flush();
    const again = s.make(true);
    await again.load();
    assert.deepEqual(texts((await again.viewWithHistory(id))!.items), ['hola', 'respuesta a hola']);
    await again.remove(id);
    await again.flush();
    await until(async () => (await readdir(s.chats).catch(() => [])).every((f) => !f.endsWith('.jsonl')), 'the record gone');
  } finally { await s.cleanup(); }
});

test('«Borrar» takes the record with the session', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.close(id);
    await s.mgr.remove(id);
    await s.mgr.flush();
    await until(async () => (await readdir(s.chats).catch(() => [])).every((f) => !f.endsWith('.jsonl')), 'the record gone');
    assert.deepEqual((await readdir(s.chats).catch(() => [])).filter((f) => f.endsWith('.jsonl')), []);
  } finally { await s.cleanup(); }
});

test('Claude Code writes no record, on Claude or on a compatible provider', async () => {
  const s = await setup();
  try {
    const a = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'claude-code' });
    await until(() => s.mgr.view(a)!.summary.state === 'idle', 'its turn over');
    await s.mgr.close(a);
    await mkdir(s.chats, { recursive: true });
    const b = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'claude-code', model: 'openrouter/qwen/qwen3' });
    await until(() => s.mgr.view(b)!.summary.state === 'idle' && s.mgr.view(b)!.items.length > 0, 'its turn over');
    assert.equal(s.mgr.view(b)!.summary.provider, 'openrouter', 'it ran on the compatible provider');
    assert.ok(s.mgr.view(b)!.items.length > 0, 'and has a chat');
    await s.mgr.flush();
    assert.deepEqual(await readdir(s.chats), [], 'nothing in chats/');
  } finally { await s.cleanup(); }
});

async function staleSession(s: Awaited<ReturnType<typeof setup>>) {
  const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
  await answered(s.mgr, id, 'hola');
  await s.mgr.close(id);
  await s.mgr.flush();
  const file = join(s.dir, 'sessions.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  // A turn ended after the record's last line, in the past: what an older Battuta leaves.
  data.sessions.find((r: { id: string }) => r.id === id).lastTurnAt = Date.now();
  await writeFile(file, JSON.stringify(data));
  await settle(10);
  return id;
}

test('an entry that reaches a sleeping session before its record is read neither makes a stale record pass nor shows twice', async () => {
  const s = await setup({ past: [{ user: 'hola', answer: 'respuesta a hola' }, { user: 'de la versión anterior', answer: 'sí' }] });
  try {
    const id = await staleSession(s);
    const again = await restart(s, s.mgr);
    again.note(id, { type: 'notice', text: 'AVISO' });
    const view = (await again.viewWithHistory(id))!;
    assert.equal(view.items.filter((i) => i.kind === 'notice' && i.text === 'AVISO').length, 1, 'once');
    await again.send(id, 'sigue', 'now');
    await answered(again, id, 'sigue');
    assert.equal(s.oc.launched[1]!.chatKept, undefined, 'still asked for again: the late line did not make it fresh');
    const third = await restart(s, again);
    const texts3 = texts((await third.viewWithHistory(id))!.items);
    assert.deepEqual(texts3, ['hola', 'respuesta a hola', 'de la versión anterior', 'sí', 'sigue', 'respuesta a sigue'], 'the replay, whole, and what came after');
    await third.flush();
  } finally { await s.cleanup(); }
});

test('a stale record is not dropped by a mere look: only when the conversation is asked for again', async () => {
  const s = await setup();
  try {
    const id = await staleSession(s);
    const again = await restart(s, s.mgr);
    await again.viewWithHistory(id);
    await again.flush();
    assert.ok((await readdir(s.chats)).includes(`${id}.jsonl`), 'still on disk after a look');
  } finally { await s.cleanup(); }
});

test('a record read first without a look (a coordinator asking for the last answer) still says, on the first look, that there is none', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.close(id);
    await s.mgr.flush();
    await (await import('node:fs/promises')).rm(join(s.chats, `${id}.jsonl`));
    const again = await restart(s, s.mgr);
    await lastAnswerFromHistory((again as unknown as { io: ParentIo }).io, (again as unknown as { live: Map<string, Live> }).live.get(id)!);
    const view = (await again.viewWithHistory(id))!;
    assert.ok(view.items.some((i) => i.kind === 'notice' && /antes de que Battuta guardara/.test(i.text ?? '')));
    await again.flush();
  } finally { await s.cleanup(); }
});

test('resumed without having been looked at: its record is read, and nothing is told twice', async () => {
  const s = await setup({ past: [{ user: 'hola', answer: 'respuesta a hola' }] });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(s.mgr, id, 'hola');
    await s.mgr.close(id);
    const again = await restart(s, s.mgr);
    await again.send(id, 'sigue', 'now');
    await answered(again, id, 'sigue');
    assert.equal(s.oc.launched[1]!.chatKept, true);
    assert.deepEqual(texts(again.view(id)!.items), ['hola', 'respuesta a hola', 'sigue', 'respuesta a sigue']);
    await again.flush();
  } finally { await s.cleanup(); }
});

test('«Borrar de verdad» erases the assistant\'s conversation and Battuta\'s record now, nothing to the trash; an open one is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const oc = acp();
  const claude = new FakeEngine();
  const chats = join(dir, 'chats');
  const erased: { id: string; assistant: string; assistantSessionId: string | null; cwd: string }[] = [];
  const moved: string[] = [];
  const published: [string, unknown][] = [];
  const log = new ChatLog({ dir: chats });
  const mgr = new SessionManager({
    engine: claude, engines: { 'claude-code': claude, opencode: oc.engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: (k, v) => { published.push([k, v]); }, newId: () => ID, t: makeT('es'), assistantLaunch: async () => ({ env: {} }), assistantServes: () => true, chatLog: log,
    trash: { move: async (id) => { moved.push(id); } },
    eraseConversation: async (r) => { erased.push({ id: r.id, assistant: r.assistant, assistantSessionId: r.assistantSessionId ?? null, cwd: r.cwd }); return r.assistant === 'opencode' ? [] : ['claude:history']; },
  });
  await mgr.load();
  try {
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hola', assistant: 'opencode' });
    await answered(mgr, id, 'hola');
    await assert.rejects(mgr.erase(id), /still-open/);
    await mgr.close(id);
    assert.deepEqual(await mgr.erase(id), []);
    assert.deepEqual(moved, [], 'nothing to the trash');
    assert.deepEqual(erased, [{ id, assistant: 'opencode', assistantSessionId: 'oc-1', cwd: dir }]);
    assert.equal(mgr.view(id) ?? null, null);
    assert.ok(published.some(([k, v]) => k === 'session-removed' && (v as { id: string; erased?: boolean }).id === id && (v as { erased?: boolean }).erased === true));
    await mgr.flush();
    await log.flush();
    assert.deepEqual((await readdir(chats).catch(() => [])).filter((f) => f.endsWith('.jsonl')), []);
    assert.equal((await readFile(join(dir, 'sessions.json'), 'utf8')).includes(id), false);
  } finally { await rules.flush(); await cleanup(); }
});
