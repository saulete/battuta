import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { Engine, SessionHandle } from '../src/engine/engine.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * An assistant turned off during each wait of a session's start (spec 5), while the person's own
 * message wakes it, and then another message comes: the person's again, another session's «now», an
 * «Al acabar», Battuta's, or «Enviar ahora» on a held one. Claude Code does exactly what it did before
 * (the table below was taken from main). OpenCode never loses one nor lets one into a process of an
 * assistant that is off: the person's own are refused, the rest wait and go once it is on.
 * The engines send «init» only with the first message, as the real Claude Code CLI does.
 */

type Point = 'registry' | 'onStart' | 'pathPrefix' | 'trust' | 'spawn';
type Kind = 'persona' | 'peerNow' | 'after' | 'battuta' | 'held';
const KINDS: Kind[] = ['persona', 'peerNow', 'after', 'battuta', 'held'];
// The registry and folder trust are only asked for Claude Code's sessions.
const POINTS: Record<'claude-code' | 'opencode', Point[]> = { 'claude-code': ['registry', 'onStart', 'pathPrefix', 'trust', 'spawn'], opencode: ['onStart', 'pathPrefix', 'spawn'] };

/** A wait a test holds: `reached` once something waits on it. */
function hold() {
  let open = () => {};
  const p = new Promise<void>((r) => { open = r; });
  const g = { armed: false, reached: false, open, wait: async () => { if (!g.armed) return; g.reached = true; await p; } };
  return g;
}

/** An engine whose start may be held, sending «init» only with the first message. */
function engineOf(inner: Engine, spawn: { wait(): Promise<void> }): Engine {
  return {
    ...(inner.traits ? { traits: inner.traits } : {}),
    rename: (id, title) => inner.rename(id, title),
    launch: async (opts, cb) => {
      await spawn.wait();
      let held: EngineEvent[] | null = [];
      const h = await inner.launch(opts, { ...cb, onEvent: (e) => { if (held && e.type === 'init') held.push(e); else cb.onEvent(e); } });
      const flush = () => { const x = held ?? []; held = null; for (const e of x) cb.onEvent(e); };
      return new Proxy(h, { get: (t, k) => (k === 'send' ? (...a: Parameters<SessionHandle['send']>) => { flush(); return t.send(...a); } : (typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as (...x: unknown[]) => unknown).bind(t) : Reflect.get(t, k))) });
    },
  };
}

const TEXT: Record<Kind, string> = { persona: 'persona-2', peerNow: 'peer-now', after: 'al-acabar', battuta: 'de-battuta', held: 'retenido' };

interface Outcome { wake: string; sent: string; queue: string[]; before: string[]; after: string[]; status: string; state: string }

async function run(assistant: 'claude-code' | 'opencode', point: Point, kind: Kind): Promise<Outcome> {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const oc = new FakeEngine();
  const gates: Record<Point, ReturnType<typeof hold>> = { registry: hold(), onStart: hold(), pathPrefix: hold(), trust: hold(), spawn: hold() };
  const on = { 'claude-code': true, opencode: true };
  let n = 0;
  const acp = { ...engineOf(oc, gates.spawn), traits: { rulesSyntax: 'acp' as const, transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false } };
  const mgr = new SessionManager({
    engine: engineOf(claude, gates.spawn), engines: { 'claude-code': engineOf(claude, gates.spawn), opencode: acp }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000003${String(++n).padStart(2, '0')}`, t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }), assistantServes: () => true,
    assistantOn: (a) => on[a as keyof typeof on] ?? false,
    assistantOffWhere: () => 'settings',
    registry: async () => { await gates.registry.wait(); return []; },
    onStart: async () => { await gates.onStart.wait(); },
    pathPrefix: async () => { await gates.pathPrefix.wait(); return null; },
    folderTrust: {
      check: async () => { await gates.trust.wait(); return { trusted: true, fingerprint: 'f', instructions: null }; },
      fingerprint: async () => 'f',
      instructions: async () => null,
    },
  });
  await mgr.load();
  const fake = assistant === 'claude-code' ? claude : oc;
  const said = (id: string, from = 0) => fake.sessions.slice(from).filter((x) => x.opts.sessionId === id).flatMap((x) => x.received);
  const settled = (p: Promise<unknown>) => p.then((r) => ((r as { peerNow?: string } | undefined)?.peerNow ? `ok:${(r as { peerNow: string }).peerNow}` : 'ok'), (e: unknown) => (e instanceof Error ? e.message : String(e)));
  try {
    const id = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'hold', assistant });
    await until(() => mgr.view(id)!.summary.state === 'running', 'running');
    if (kind === 'held') {
      // One held after «Detener»: what «Enviar ahora» is for.
      await mgr.send(id, TEXT.held, 'after', 'Otra');
      await mgr.interrupt(id);
      await until(() => mgr.view(id)!.summary.queue.some((q) => q.held), 'held');
    } else {
      fake.sessions.find((x) => x.opts.sessionId === id)!.release();
      await until(() => mgr.view(id)!.summary.state === 'idle', 'idle');
    }
    // Asleep with its assistant on.
    on[assistant] = false;
    await mgr.assistantOff(assistant);
    await until(() => mgr.view(id)!.summary.state === 'dormant', 'asleep');
    on[assistant] = true;
    mgr.assistantBackOn(assistant);
    const from = fake.sessions.length;
    // The person's message wakes it; its start waits at the point; the assistant goes off there.
    gates[point].armed = true;
    const wake = settled(mgr.send(id, 'hold', 'now'));
    await until(() => gates[point].reached, `the start waiting at ${point}`);
    on[assistant] = false;
    await mgr.assistantOff(assistant);
    const q = mgr.view(id)!.summary.queue.find((x) => x.held);
    const sent = settled(
      kind === 'persona' ? mgr.send(id, TEXT.persona, 'now')
        : kind === 'peerNow' ? mgr.send(id, TEXT.peerNow, 'now', 'Otra', { peerNow: true })
          : kind === 'after' ? mgr.send(id, TEXT.after, 'after')
            : kind === 'battuta' ? mgr.send(id, TEXT.battuta, 'after', undefined, { battuta: true })
              : mgr.sendQueued(id, q!.id),
    );
    gates[point].open();
    const out: Outcome = { wake: await wake, sent: await sent, queue: [], before: [], after: [], status: '', state: '' };
    // A turn that started runs to its end; then the session sleeps.
    const busy = () => ['running', 'starting', 'requires_action'].includes(mgr.view(id)!.summary.state) || !!mgr.view(id)!.summary.busySince;
    await until(() => { for (const x of fake.sessions.slice(from)) if (x.opts.sessionId === id) x.release(); return !busy() && mgr.view(id)!.summary.state !== 'idle'; }, 'its turn over and let go');
    out.state = mgr.view(id)!.summary.state;
    out.before = said(id, from);
    out.queue = mgr.view(id)!.summary.queue.map((x) => `${x.held ? 'held:' : ''}${x.text}`);
    out.status = mgr.view(id)!.summary.status;
    // On again: what waited goes.
    const again = fake.sessions.length;
    on[assistant] = true;
    mgr.assistantBackOn(assistant);
    const waits = mgr.view(id)!.summary.queue.filter((x) => !x.held).length;
    if (waits) await until(() => said(id, again).length > 0, 'what waited, sent');
    out.after = said(id, again);
    return out;
  } finally { await mgr.flush(); await rules.flush(); await cleanup(); }
}

/**
 * What Claude Code did in main, recorded with this same run (RECORD_OFF_TABLE=1), the same at every
 * wait: the person's second message joins the turn its first one started; another session's «now»,
 * «Al acabar» and Battuta's wait in the queue and go once it is on; «Enviar ahora» on a held one goes
 * into that turn. Every session stays open and sleeps after its turn.
 */
const ran = (before: string[], queue: string[] = [], after: string[] = []): Outcome => ({ wake: 'ok', sent: 'ok', queue, before, after, status: 'open', state: 'dormant' });
const CLAUDE_MAIN: Record<Kind, Outcome> = {
  persona: ran(['hold', 'persona-2']),
  peerNow: ran(['hold'], ['peer-now'], ['peer-now']),
  after: ran(['hold'], ['al-acabar'], ['al-acabar']),
  battuta: ran(['hold'], ['de-battuta'], ['de-battuta']),
  held: ran(['hold', 'retenido']),
};

if (process.env.RECORD_OFF_TABLE) {
  test('record', async () => {
    const rows: Record<string, Outcome> = {};
    for (const p of POINTS['claude-code']) for (const k of KINDS) rows[`${p}/${k}`] = await run('claude-code', p, k).catch((e: unknown) => ({ error: String(e) }) as never);
    console.log(`TABLE ${JSON.stringify(rows)}`);
  });
} else {
  for (const p of POINTS['claude-code']) {
    for (const k of KINDS) {
      test(`Claude Code off at ${p}, then «${k}»: exactly as before`, async () => {
        assert.deepEqual(await run('claude-code', p, k), CLAUDE_MAIN[k]);
      });
    }
  }
  for (const p of POINTS.opencode) {
    for (const k of KINDS) {
      test(`OpenCode off at ${p}, then «${k}»: nothing lost, nothing into a process of an assistant that is off`, async () => {
        const o = await run('opencode', p, k);
        assert.equal(o.status, 'open', 'never closed');
        assert.equal(o.state, 'dormant');
        assert.deepEqual(o.before, [], 'nothing written while off');
        assert.equal(o.wake, 'assistant-unavailable', 'the person\'s own message is refused');
        if (k === 'persona') assert.equal(o.sent, 'assistant-unavailable');
        else if (k === 'held') { assert.equal(o.sent, 'assistant-unavailable'); assert.deepEqual(o.queue, [`held:${TEXT.held}`], 'where it was, still held'); }
        else { assert.equal(o.sent, 'ok'); assert.deepEqual(o.queue, [TEXT[k]], 'kept in the queue'); assert.ok(o.after.join('\n').includes(TEXT[k]), 'and it goes once on'); }
      });
    }
  }
}
