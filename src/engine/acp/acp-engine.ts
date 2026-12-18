import type * as Acp from '@agentclientprotocol/sdk';
import { LOST, formAnswer, formQuestions } from './elicitation.ts';
import { randomUUID } from 'node:crypto';
import type { Engine, EngineCallbacks, EngineTraits, LaunchOptions, SessionHandle } from '../engine.ts';
import type { Effort, EngineEvent, PermissionMode, ToolCallView } from '../../shared/events.ts';
import type { Catalog } from '../../shared/api.ts';
import type { AcpDescriptor } from './descriptor.ts';
import { AcpTranslator, currentValue, optionList, optionValues } from './translate.ts';
import { AcpEffort } from './effort.ts';
import { RepeatedAsks, decisionOf } from './repeated-asks.ts';
import { historyNotice } from '../history-notice.ts';

/**
 * A second engine behind engine/ (spec 5): a client of ACP v1, the Agent Client Protocol, that
 * speaks with one agent process per session. The SDK is loaded the first time a session uses it.
 *
 * What it adds to what ACP says: Battuta applies its permission modes itself (the agent stays in a
 * mode that asks, and is only ever answered «once»); a message written while a turn runs waits for
 * the end of the turn (ACP has no second prompt in flight) unless its descriptor names a steering
 * extension and the agent announces it; and the client never offers file or terminal access (it
 * registers no such handlers).
 */

/** How one session reaches its agent: an ACP stream (a process) or, in tests, an agent app in the same process. */
export interface AcpLink {
  target: Acp.Stream | Acp.AgentApp;
  /** Ends the agent (its whole process tree); always resolves. */
  kill(graceMs?: number): Promise<void>;
  /** Resolves when the agent is gone. */
  exited: Promise<unknown>;
  /** Its last error output, for «Detalle». */
  stderrTail(): string;
}

export interface AcpEngineDeps {
  descriptor: AcpDescriptor;
  /** Starts the agent for one session (src/system's spawnAgent behind it). */
  connect(opts: LaunchOptions): Promise<AcpLink>;
  /** Battuta's version, told to the agent in `initialize`. */
  version: string;
  /** How long `initialize` and `session/new` may take (default 30 s each). */
  startMs?: number;
  /** How long `session/load` may take to tell a conversation again (default 120 s). */
  loadMs?: number;
}

const CLAUDE_ONLY: (keyof LaunchOptions)[] = ['plugins', 'worktree', 'ultracode'];
/** How long an agent may take to end its turn after a cancel before it is ended. */
const CANCEL_MS = 10_000;

export class AcpEngine implements Engine {
  readonly traits: EngineTraits;
  private readonly d: AcpEngineDeps;

  constructor(d: AcpEngineDeps) {
    this.d = d;
    // OpenCode, the one ACP agent, says its model as `<provider>/<model>`, starts without its project's
    // settings and gets its environment from its own launch.
    this.traits = { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: d.descriptor.battutaToolPrefix, modelRefs: true, projectSettings: false, providerEnv: false };
  }

  /** The agent names its conversations in its own files: nothing of Battuta's to write there. */
  async rename(): Promise<void> {}

  async launch(opts: LaunchOptions, cb: EngineCallbacks): Promise<SessionHandle> {
    if (opts.service && (opts.resume || opts.mcp || (opts.tools?.length ?? 0) > 0 || (opts.plugins?.length ?? 0) > 0 || opts.startContext || opts.projectSettings || opts.projectInstructions)) {
      throw new Error(`${this.d.descriptor.id} service sessions take no resume, MCP, tools, plugins or project context`);
    }
    const claudeOnly = CLAUDE_ONLY.filter((k) => opts[k] !== undefined && opts[k] !== false && !(Array.isArray(opts[k]) && !(opts[k] as unknown[]).length));
    if (claudeOnly.length) throw new Error(`${this.d.descriptor.id} cannot do what only Claude Code does: ${claudeOnly.join(', ')}`);
    const sdk = await import('@agentclientprotocol/sdk');
    const link = await this.d.connect(opts);
    const startMs = this.d.startMs ?? 30_000;
    // Telling a long conversation again takes longer than starting.
    const loadMs = this.d.loadMs ?? 120_000;
    // Its message ids are this launch's own: a session woken with its chat in memory never takes a new
    // answer for an old one.
    const translator = new AcpTranslator((e) => cb.onEvent(e), Date.now, randomUUID(), this.d.descriptor.battutaCards, this.d.descriptor.subagentOf, this.d.descriptor.compactionOf);
    let mode: PermissionMode = opts.permissionMode;
    let sessionId = '';
    let alive = true;
    let closing = false;
    let started = false;
    let busy = false;
    let turn = 0;
    /** The agent is gone or going (closed, dead, its stream ended): nothing of a turn is said after it. */
    let gone = false;
    let turnAbort: AbortController | null = null;
    /**
     * Battuta answered a permission of this turn «reject»: OpenCode then ends the turn
     * with «cancelled», which is the denial, not a failure. Reset at each turn.
     */
    let deniedInTurn = false;
    /**
     * Battuta declined a question of this turn because the person wrote instead (the card closed with
     * the message): the agent then ends the turn with «cancelled», and the message runs next. Only for
     * that cancel: anything the agent says or does after the question clears it.
     */
    let supersededInTurn = false;
    const queue: { text: string; uuid?: string }[] = [];
    /** This session's permission decisions by call, for the copies of a request. */
    const repeats = new RepeatedAsks<{ kinds: string; decision: 'allow' | 'reject' }>();
    // ACP delivers updates without waiting for an async handler: they are applied one after another.
    let updates = Promise.resolve();

    const app = sdk.client()
      .onNotification('session/update', ({ params: n }) => {
        updates = updates.then(() => {
          if (n.sessionId !== sessionId) return;
          // The agent went on after the declined question: a later cancel is its own, not that question's.
          const kind = (n.update as { sessionUpdate?: string }).sessionUpdate;
          if (supersededInTurn && (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk' || kind === 'tool_call')) supersededInTurn = false;
          translator.update(n.update);
        }).catch(() => {});
      })
      .onRequest('session/request_permission', async ({ params: r, signal: requestSignal }) => {
        await updates;
        // Only for this session's conversation, and only while it lives.
        if (r.sessionId !== sessionId || gone) return { outcome: { outcome: 'cancelled' } } as Acp.RequestPermissionResponse;
        // What the request says of the call brings its card up to date too.
        const tool = translator.refresh(r.toolCall);
        const view = tool.view;
        // Stopping the turn or the agent withdrawing its request both cancel the card.
        const signal = AbortSignal.any([requestSignal, turnAbort?.signal ?? new AbortController().signal]);
        // A copy of a request already asked (OpenCode 2.3 asks each permission twice): the same
        // decision, given with the copy's own options, and no card, no Historial and no notice again.
        const id = r.toolCall.toolCallId;
        const kinds = r.options.map((o) => o.kind).sort().join(',');
        const earlier = repeats.get(id);
        let answer: Acp.RequestPermissionResponse;
        if (earlier) {
          const was = await earlier;
          if (was && was.kinds !== kinds) console.error(`${this.d.descriptor.id}: a repeated permission request for ${id} came with other options (${was.kinds} → ${kinds})`);
          answer = !was || signal.aborted ? { outcome: { outcome: 'cancelled' } } : pickOnce(r, was.decision);
        } else {
          const asked = this.decide(r, view, tool, mode, opts, cb, signal);
          // What it decided, by kind: a «cancelled» that was no stop is a denial, never an allow.
          repeats.set(id, asked.then((a) => {
            const decision = decisionOf(r.options, a, signal.aborted);
            return decision && { kinds, decision };
          }, () => null));
          answer = await asked;
        }
        if (answer.outcome.outcome === 'selected' && r.options.find((o) => o.optionId === (answer.outcome as { optionId: string }).optionId)?.kind === 'reject_once') deniedInTurn = true;
        // Answered «cancelled» when it was no stop of the turn (an agent that offers no «once» option):
        // the agent takes that as not allowed, so its stop is a denial too.
        if (answer.outcome.outcome === 'cancelled' && !signal.aborted) deniedInTurn = true;
        return answer;
      })
      // A question to the person: the agent's form as the same card as Claude Code's questions,
      // the answer back by field. One Battuta cannot show is said in the chat and never a card.
      .onRequest('elicitation/create', async ({ params, signal: requestSignal }) => {
        await updates;
        const r = params as { mode?: string; sessionId?: string; toolCallId?: string; message?: string; requestedSchema?: unknown };
        if ((r.sessionId !== undefined && r.sessionId !== sessionId) || gone) return { action: 'cancel' } as Acp.CreateElicitationResponse;
        // A service session has no person to ask: nothing it tries may run or wait.
        if (opts.service) return { action: 'decline' } as Acp.CreateElicitationResponse;
        // A link to open elsewhere (mode «url»): not something Battuta shows.
        if (r.mode !== 'form') return { action: 'decline' } as Acp.CreateElicitationResponse;
        const say = opts.say ?? ((k: string) => k);
        const form = formQuestions(r, { yes: say('engine.formYes'), no: say('engine.formNo') });
        if (!form) {
          cb.onEvent({ type: 'notice', text: say('engine.formUnsupported') });
          return { action: 'cancel' } as Acp.CreateElicitationResponse;
        }
        // Its card under the call that asked, when the agent said which.
        const tool = r.toolCallId ? translator.refresh({ toolCallId: r.toolCallId }) : null;
        const view: ToolCallView = tool?.view ?? { kind: 'other', title: String(r.message ?? '') };
        const signal = AbortSignal.any([requestSignal, turnAbort?.signal ?? new AbortController().signal]);
        const a = await cb.onQuestion({ toolUseId: r.toolCallId ?? `form-${randomUUID()}`, toolName: tool?.name ?? 'question', input: form.input, toolCall: view }, signal);
        if (signal.aborted) return { action: 'cancel' } as Acp.CreateElicitationResponse;
        if ('deny' in a) { supersededInTurn = true; return { action: 'decline' } as Acp.CreateElicitationResponse; }
        const content = formAnswer(form, a);
        if (content[LOST]) cb.onEvent({ type: 'notice', text: say('engine.formLost') });
        return { action: 'accept', content: { ...content } } as Acp.CreateElicitationResponse;
      });
    const conn = app.connect(link.target as never);

    let goneEarly = false;
    const end = async (reason: 'ended' | 'error' | 'closed', message?: string) => {
      // Before the session started, a failure is the launch's: it throws, nothing is closed.
      if (!started) { goneEarly = true; return; }
      if (!alive) return;
      alive = false;
      turnAbort?.abort();
      // A turn waiting for its answer ends now (its result is not given after the close).
      conn.close();
      // Its process goes too (a broken stream or an oversized message leaves it running otherwise).
      if (reason !== 'closed') void link.kill();
      if (message) cb.onEvent({ type: 'error', message, detail: link.stderrTail() || undefined });
      cb.onEvent({ type: 'closed', reason });
    };
    // The agent's process ended or its stream closed, whichever comes first: the session ends once,
    // as an error when a turn was running (with its error output).
    const lost = () => {
      if (gone) return;
      gone = true;
      const during = busy;
      void end(closing ? 'closed' : during ? 'error' : 'ended', !closing && during ? `${this.d.descriptor.id} stopped during the turn` : undefined);
    };
    void link.exited.then(lost);
    void conn.closed.then(lost, lost);

    const timed = <T>(p: Promise<T>, what: string, ms = startMs): Promise<T> => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${this.d.descriptor.id} did not answer ${what} in ${Math.round(ms / 1000)} s`)), ms); });
      return Promise.race([p, late]).finally(() => clearTimeout(timer));
    };
    let init: Acp.InitializeResponse;
    let created!: Acp.NewSessionResponse;
    try {
      init = await timed(conn.agent.request('initialize', {
        protocolVersion: 1,
        // Never file or terminal access: the agent works in its own folder with its own tools. Its
        // questions to the person come as forms (OpenCode's `question` tool): shown as a card.
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
        clientInfo: { name: 'battuta', version: this.d.version },
      }), 'initialize');
      if (init.protocolVersion !== 1) throw new Error(`${this.d.descriptor.id} speaks ACP version ${String(init.protocolVersion)}, not 1`);
      const caps0 = init.agentCapabilities ?? {};
      // Battuta's connector, `battuta`, over HTTP with this launch's credential in a header (never in
      // the arguments), when the agent takes HTTP servers; each session has its own process, so its
      // credential is never another's.
      const mcpServers: Acp.McpServer[] = opts.mcp && caps0.mcpCapabilities?.http
        ? [{ type: 'http', name: 'battuta', url: `${opts.mcp.url}/mcp/${encodeURIComponent(opts.sessionId)}`, headers: [{ name: 'authorization', value: `Bearer ${opts.mcp.keyFor(opts.sessionId)}` }] }]
        : [];
      const own = opts.resume ? opts.assistantSessionId : undefined;
      const fresh = async (why?: unknown) => {
        // A conversation that cannot be resumed (the agent cannot, or it no longer has it) starts anew,
        // and it is said.
        if (own) cb.onEvent({ type: 'notice', text: opts.say?.('engine.acpNewConversation', { assistant: this.d.descriptor.id }) ?? `${this.d.descriptor.id} could not resume the conversation: a new one starts.` });
        if (why) console.error(`${this.d.descriptor.id}: could not resume ${own}:`, why instanceof Error ? why.message : String(why));
        return timed(conn.agent.request('session/new', { cwd: opts.cwd, mcpServers }), 'session/new');
      };
      if (own && opts.chatKept && caps0.sessionCapabilities?.resume) {
        // Battuta still has the chat: the conversation goes on without being told again.
        try {
          const r = await timed(conn.agent.request('session/resume', { sessionId: own, cwd: opts.cwd, mcpServers }), 'session/resume');
          created = { sessionId: own, configOptions: r.configOptions ?? null } as Acp.NewSessionResponse;
          translator.resumedAt(opts.costSoFar ?? null);
        } catch (e) { created = await fresh(e); }
      } else if (own && caps0.loadSession) {
        // The agent tells the conversation again: it fills the chat as a replay, unless Battuta has it
        // already (an agent that can only load: told, but not drawn twice).
        sessionId = own;
        translator.replaying = true;
        translator.muted = !!opts.chatKept;
        try {
          const r = await timed(conn.agent.request('session/load', { sessionId: own, cwd: opts.cwd, mcpServers }), 'session/load', loadMs);
          await updates;
          created = { sessionId: own, configOptions: r.configOptions ?? null } as Acp.NewSessionResponse;
          translator.resumedAt(opts.costSoFar ?? null);
        } catch (e) {
          await updates;
          sessionId = '';
          created = await fresh(e);
        } finally {
          translator.endReplay();
        }
      } else {
        created = await fresh();
      }
    } catch (e) {
      conn.close();
      await link.kill();
      const detail = link.stderrTail();
      throw new Error(`${e instanceof Error ? e.message : String(e)}${detail ? `\n${detail}` : ''}`, { cause: e });
    }
    sessionId = created.sessionId;
    translator.configOptions = created.configOptions ?? [];
    const steering = this.d.descriptor.steering?.announced(init._meta) ? this.d.descriptor.steering.method : null;
    const caps = init.agentCapabilities ?? {};

    const setOption = async (category: string, value: string) => {
      const o = translator.configOptions.find((x) => x.category === category);
      if (!o) return false;
      const r = await conn.agent.request('session/set_config_option', { sessionId, configId: o.id, value } as Acp.SetSessionConfigOptionRequest);
      translator.configOptions = r.configOptions ?? translator.configOptions;
      return true;
    };

    /** Whether the agent offers that value for that option. */
    const offers = (category: string, value: string) => {
      const o = translator.configOptions.find((x) => x.category === category);
      return !!o && optionValues(o).includes(value);
    };

    const effort = new AcpEffort({
      category: this.d.descriptor.effortCategory, chosen: opts.effort ?? null, model: opts.model,
      options: () => translator.configOptions, set: setOption, say: (e) => cb.onEvent(e),
    });
    let configChain: Promise<unknown> = Promise.resolve();
    const inOrder = <T>(f: () => Promise<T>): Promise<T> => {
      const p = configChain.then(f, f);
      configChain = p.catch(() => {});
      return p;
    };
    // The agent's own value for a model: as given, else the descriptor's (`modelValue`); never one it does not offer.
    const modelValue = (model: string): string | null => {
      const o = translator.configOptions.find((x) => x.category === 'model');
      const values = o ? optionValues(o) : [];
      if (values.includes(model)) return model;
      const v = this.d.descriptor.modelValue?.(model, { values, startedWith: opts.model ?? null });
      return v && values.includes(v) ? v : null;
    };
    // The agent's own mode before Battuta put it in plan: it goes back to that one, never to another
    // that might not ask.
    let beforePlan: string | null = null;
    /**
     * Battuta's permission mode: applied by Battuta itself; plan also uses the agent's own plan mode
     * when it has one. «auto» is Claude Code's: here it asks, as «default».
     */
    const applyMode = async (m: PermissionMode) => {
      mode = m === 'auto' ? 'default' : m;
      const current = currentValue(translator.configOptions, 'mode');
      if (m === 'plan' && offers('mode', 'plan') && current !== 'plan') {
        beforePlan = current;
        await setOption('mode', 'plan');
      } else if (m !== 'plan' && current === 'plan' && beforePlan) {
        await setOption('mode', beforePlan);
        beforePlan = null;
      }
    };
    // A model the agent no longer offers (a free one gone from its list): the start stops and says
    // so; never another model in its place. An agent that names no models has nothing to check it against.
    const modelOption = translator.configOptions.find((x) => x.category === 'model');
    if (opts.model && modelOption && !modelValue(opts.model)) {
      alive = false;
      conn.close();
      await link.kill();
      const text = opts.say?.('engine.acpModelGone', { assistant: this.d.descriptor.id, model: opts.model }) ?? `${this.d.descriptor.id} does not offer the model ${opts.model}: choose another.`;
      throw Object.assign(new Error(text), { localized: true, modelGone: true });
    }
    let launchDropped: Effort | undefined;
    // What the session was launched with: its mode, and the model and effort when the agent offers them.
    // One time limit for the three, not one each.
    await timed((async () => {
      if (opts.permissionMode === 'plan' || opts.permissionMode === 'auto') await applyMode(opts.permissionMode).catch(() => {});
      const m = opts.model ? modelValue(opts.model) : null;
      if (m) await setOption('model', m).catch(() => false);
      launchDropped = await effort.start();
    })(), 'session/set_config_option').catch(() => {});
    // The session starts only now: gone before (right after answering, or while its options were set),
    // the launch fails and nothing is said closed, rather than give back a dead session.
    if (goneEarly || gone) { alive = false; conn.close(); await link.kill(); throw new Error(`${this.d.descriptor.id} stopped as it started`); }
    started = true;
    cb.onEvent({ type: 'init', sessionId, model: currentValue(translator.configOptions, 'model') ?? opts.model ?? '', cwd: opts.cwd, permissionMode: mode });
    // After init: the session is started when its effort is read.
    effort.report(launchDropped);
    cb.onEvent({ type: 'state', state: 'idle' });

    const runTurn = async (text: string, uuid?: string) => {
      busy = true;
      turn++;
      turnAbort = new AbortController();
      deniedInTurn = false;
      supersededInTurn = false;
      cb.onEvent({ type: 'user', messageId: uuid ?? null, text, origin: 'human', replay: false });
      cb.onEvent({ type: 'state', state: 'running' });
      translator.startTurn();
      try {
        const r = await conn.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
        await updates;
        if (gone) { busy = false; turnAbort = null; return; }
        // Ended because a permission was denied, not stopped by Battuta: said in the chat,
        // and the turn reads «denied», never a failure to start.
        const cut = r.stopReason === 'cancelled' && !turnAbort?.signal.aborted;
        const denied = cut && deniedInTurn;
        // A question closed by the person's message (and no permission denied): that message runs next.
        // Taken over only when a message really waits behind it; else the question's cut reads as a stop.
        const declined = cut && !deniedInTurn && supersededInTurn;
        const superseded = declined && queue.length > 0;
        if (denied) cb.onEvent({ type: 'notice', text: opts.say?.('engine.acpDeniedStop', { assistant: this.d.descriptor.id }) ?? `${this.d.descriptor.id} stopped the turn because a permission was denied. Write to it to go on.` });
        translator.endTurn(denied ? 'denied' : superseded ? 'superseded' : declined ? 'stopped' : r.stopReason, (r as { usage?: unknown }).usage);
      } catch (e) {
        await updates;
        // Gone or going (closed, dead, its stream ended): nothing of the turn after it, and what waits
        // in the queue is not sent nor said delivered.
        if (gone || !alive) { busy = false; turnAbort = null; return; }
        const message = e instanceof Error ? e.message : String(e);
        cb.onEvent({ type: 'error', message });
        // The result carries the same words: the session says that failure once, never the answer as one.
        translator.endTurn('cancelled', undefined, message);
      }
      busy = false;
      turnAbort = null;
      if (!alive || gone) return;
      // What waited goes next, before anyone hears the session is idle (no second prompt in flight).
      const next = queue.shift();
      if (next) { void runTurn(next.text, next.uuid); return; }
      cb.onEvent({ type: 'state', state: 'idle' });
    };

    const handle: SessionHandle = {
      get alive() { return alive; },
      send: (text, uuid, when) => {
        if (!alive) return;
        if (!busy) { void runTurn(text, uuid); return; }
        // What must wait for the turn never joins it: it goes as the next prompt.
        if (steering && when !== 'after') {
          // The descriptor's extension: the message joins the turn that runs.
          cb.onEvent({ type: 'user', messageId: uuid ?? null, text, origin: 'human', replay: false });
          void conn.agent.request(steering, { sessionId, prompt: [{ type: 'text', text }] }).catch((e: unknown) => cb.onEvent({ type: 'error', message: e instanceof Error ? e.message : String(e) }));
          return;
        }
        queue.push({ text, ...(uuid ? { uuid } : {}) });
      },
      // A message still waiting for the end of the turn can be taken back; one sent cannot.
      cancel: async (uuid) => {
        const i = queue.findIndex((q) => q.uuid === uuid);
        if (i < 0) return false;
        queue.splice(i, 1);
        return true;
      },
      // What waits in the queue stays: it goes after the cut turn, as it would have gone after this one.
      interrupt: async () => {
        turnAbort?.abort();
        if (!busy || gone) return;
        await conn.agent.notify('session/cancel', { sessionId });
        // An agent that does not end its turn after a cancel is ended itself: no turn hangs for ever.
        const cut = turn;
        const t = setTimeout(() => { if (busy && turn === cut && !gone) void link.kill(); }, CANCEL_MS);
        t.unref?.();
      },
      // One change of model or effort at a time: each reads the options the one before left.
      setModel: (model) => inOrder(async () => {
        // An explicit change is always answered, even when nothing in force moved.
        effort.sayAgain();
        const m = model ? modelValue(model) : null;
        if (!m) { effort.report(); return; }
        await setOption('model', m);
        await effort.afterModel();
      }),
      // The mode it works in: «auto» is Claude Code's, here it asks as «default».
      setPermissionMode: async (m) => { await applyMode(m); cb.onEvent({ type: 'mode', permissionMode: mode }); },
      // Translated to the model's levels; null puts its default back. Ultracode is Claude Code's.
      setEffort: (e: Effort | null) => inOrder(() => effort.choose(e)),
      stopTask: async () => {},
      close: async (graceMs = 10_000) => {
        closing = true;
        gone = true;
        if (alive && caps.sessionCapabilities?.close) {
          let timer: NodeJS.Timeout | undefined;
          await Promise.race([conn.agent.request('session/close', { sessionId }).catch(() => {}), new Promise((r) => { timer = setTimeout(r, Math.min(graceMs, 3000)); })]);
          clearTimeout(timer);
        }
        conn.close();
        await link.kill(graceMs);
        await end('closed');
      },
      contextUsage: async () => translator.measure(),
      catalog: async (): Promise<Catalog> => {
        const models = translator.configOptions.find((x) => x.category === 'model');
        return {
          models: models ? optionList(models).map((o) => ({ value: o.value, displayName: o.name, description: o.description ?? '', efforts: [] })) : [],
          commands: translator.commands.map((c) => ({ name: c.name, description: c.description, argumentHint: '' })),
          account: null,
        };
      },
    };
    return handle;
  }

  /** One permission request: Battuta's modes, the person when they ask, and always a «once» answer. */
  private async decide(r: Acp.RequestPermissionRequest, view: ToolCallView, tool: { name: string; toolName: string; input: unknown }, mode: PermissionMode, opts: LaunchOptions, cb: EngineCallbacks, signal: AbortSignal): Promise<Acp.RequestPermissionResponse> {
    // Only ever «once» (decision 5): an agent that offers no such option gets the request cancelled,
    // which it takes as not allowed, never an «always» it would remember.
    const pick = (kind: 'allow' | 'reject') => pickOnce(r, kind);
    // A service session: no tool, no question, no card. A tool the agent still tries is refused.
    if (opts.service) return signal.aborted ? { outcome: { outcome: 'cancelled' } } : pick('reject');
    // A case without the web (SessionLimits): a fetch or a command (which could download) is refused before any mode.
    if (opts.limits && !opts.limits.web && (view.kind === 'fetch' || view.kind === 'execute')) return signal.aborted ? { outcome: { outcome: 'cancelled' } } : pick('reject');
    // A read or a search Battuta finds inside the session's folder: answered here, before any
    // card, with no event and nothing in the chat. A check that fails is a card.
    if (mode !== 'bypassPermissions' && opts.readsInside && await opts.readsInside(tool.name, tool.input).catch(() => false)) {
      return signal.aborted ? { outcome: { outcome: 'cancelled' } } : pick('allow');
    }
    const changes = view.kind === 'edit' || view.kind === 'delete' || view.kind === 'move';
    let allow: boolean;
    if (mode === 'bypassPermissions') allow = true;
    else if (mode === 'plan' && (changes || view.kind === 'execute')) allow = await this.ask(view, tool, r, cb, signal);
    // «Aceptar ediciones»: an edit Battuta checks, or a command that plainly only reads inside the folder.
    else if (mode === 'acceptEdits' && (view.kind === 'edit' || view.kind === 'execute') && opts.acceptEdits && await opts.acceptEdits(view, tool.input).catch(() => false)) allow = true;
    else allow = await this.ask(view, tool, r, cb, signal);
    if (signal.aborted) return { outcome: { outcome: 'cancelled' } };
    // Historial: the version there was, before the agent changes it; only of files that pass the same
    // checks as «Aceptar ediciones» (none if one does not), at most EDIT_PATHS_MAX. A failure (a full
    // disk) never stops the answer: the change goes on, as with Claude Code.
    if (allow && changes && opts.beforeTool) {
      const named = [...new Set([...(view.locations ?? []).map((l) => l.path), ...(view.content ?? []).map((c) => c.path)])].filter(Boolean);
      const paths = opts.checkedPaths ? await opts.checkedPaths(view).catch(() => null) ?? [] : [];
      // Asked even with no file that passes: it says whether Historial is on (nothing back: off).
      const base = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
      const keptNames = new Set(paths.map(base));
      // The files the checks left out go to Historial too, never read: it decides which are worth saying.
      const notKept = named.filter((p) => !keptNames.has(base(p)));
      const dropped = named.length <= paths.length ? [] : notKept.length ? notKept : [named[0]!];
      const r = await opts.beforeTool(tool.name, {}, { kind: view.kind, title: view.title, locations: paths.map((path) => ({ path })) }, dropped).catch(() => ({ missed: [...paths, ...dropped].map((path) => ({ path, why: 'failed' as const })) }));
      // A file Historial keeps no version of and says is worth it is said, by name and reason: undoing
      // that change from Historial will not be possible. Nothing when Historial is off.
      const miss = r?.missed[0];
      if (miss) cb.onEvent({ type: 'notice', text: historyNotice(opts.say, miss) });
    }
    return pick(allow ? 'allow' : 'reject');
  }

  private async ask(view: ToolCallView, tool: { name: string; toolName: string; input: unknown }, r: Acp.RequestPermissionRequest, cb: EngineCallbacks, signal: AbortSignal): Promise<boolean> {
    const a = await cb.onPermission({ toolName: tool.toolName || 'tool', input: (tool.input && typeof tool.input === 'object' ? tool.input : {}) as Record<string, unknown>, toolCall: view, toolUseId: r.toolCall.toolCallId }, signal);
    return a.behavior === 'allow';
  }
}

/** The agent's «once» option of that kind; with none, the request is cancelled (taken as not allowed). */
function pickOnce(r: Acp.RequestPermissionRequest, kind: 'allow' | 'reject'): Acp.RequestPermissionResponse {
  const o = r.options.find((x) => x.kind === `${kind}_once`);
  return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } };
}

export type { EngineEvent };

/** What an agent process gives (src/system/agent-process.ts): its pipes, its end and its error output. */
export interface AgentPipes {
  stdin: import('node:stream').Writable;
  stdout: import('node:stream').Readable;
  kill(graceMs?: number): Promise<void>;
  exited: Promise<unknown>;
  stderrTail(): string;
}

/** The most one ACP message may weigh: a longer line closes the connection with an error. */
export const ACP_MAX_MESSAGE_BYTES = 8 * 1024 * 1024;

/** An ACP link over a process's input and output, one JSON message per line, with a size limit. */
export async function pipesLink(p: AgentPipes): Promise<AcpLink> {
  const { Readable, Writable } = await import('node:stream');
  const sdk = await import('@agentclientprotocol/sdk');
  const target = sdk.ndJsonStream(Writable.toWeb(p.stdin) as WritableStream<Uint8Array>, Readable.toWeb(p.stdout) as ReadableStream<Uint8Array>, { maxMessageBytes: ACP_MAX_MESSAGE_BYTES });
  return { target, kill: (g) => p.kill(g), exited: p.exited, stderrTail: () => p.stderrTail() };
}
