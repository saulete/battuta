/**
 * A session's events become one trace per turn, in OpenTelemetry's GenAI names (spec 5, «Trazas»):
 * `invoke_agent <assistant>` with a `chat <model>` for each answer of the model and an
 * `execute_tool <name>` for each tool call, the same for every assistant (Battuta's own events,
 * never an assistant's telemetry). This file is the only one that knows the `gen_ai.*` names, so a
 * change of the conventions touches only it, as the one name of a destination's own (MLflow's cost,
 * where the conventions have none). It does no input or output: the time comes with each event and
 * the ids from the caller.
 *
 * What may be filtered goes in the trace's resource (assistant, project, origin, routine, mother
 * session, whether a tool failed): a destination keeps it for the whole trace (MLflow turns it into
 * the trace's tags), where a search is fast; a search by a span's attribute reads every span.
 *
 * Never sent: a path (the project goes by its folder's name), the engine's own words for a failure,
 * a tool's input or output. The person's message and the answers only with the text option, cut.
 */
import { createHash } from 'node:crypto';
import type { EngineEvent } from '../../shared/events.ts';
import type { GatewayCall } from '../../shared/tracing.ts';
import { CLAUDE, parseRef } from '../../shared/models.ts';

export type { GatewayCall, GatewayConnector } from '../../shared/tracing.ts';

export type Attr = string | number | boolean;
export type Attributes = Record<string, Attr>;

/** A span of another trace this one points to: never a parent, which cannot cross a trace. */
export interface TraceLink { traceId: string; spanId: string; attributes?: Attributes }

export interface TraceSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  /** `client`: a call out of Battuta (the model, a tool); `internal`: the turn. */
  kind: 'internal' | 'client';
  /** Milliseconds since the epoch. */
  start: number;
  end: number;
  attributes: Attributes;
  /** It failed; absent when it did not. */
  error?: true;
  /** Turns of another trace it comes from (a daughter from the mother's turn), with why. */
  links?: TraceLink[];
}

/** One finished turn: what describes it as a whole, and its spans. */
export interface Trace { resource: Attributes; spans: TraceSpan[] }

/** The tool name the assistant uses for a Battuta tool, without its transport prefix. */
export function gatewayToolName(name: string): string {
  for (const prefix of ['mcp__battuta__', 'battuta_']) if (name.startsWith(prefix)) return name.slice(prefix.length);
  return name;
}

/** The session a turn belongs to, from its record: the project by its folder's name, never its path. */
export interface TurnContext {
  sessionId: string;
  /** The session's own name: a routine's, for the root of its run. */
  sessionName?: string | undefined;
  assistant: string;
  /** Battuta's reference of its model (`provider/model`, or Claude's bare model). */
  model?: string | undefined;
  project: string;
  origin: string;
  parentId?: string | undefined;
  /** The coordinator at the top of its team (its own session when alone), for the destination's session. */
  teamRootId?: string | undefined;
  routineId?: string | undefined;
  /** The run of its routine this session is, for its turns to hang from the run's tree. */
  routineRunId?: string | undefined;
  /** The turn of the session that created it (trace and root span), a link of its first turn. */
  spawnedIn?: { traceId: string; spanId: string } | undefined;
  /** When its last finished turn ended (from the record): absent during the session's first turn. */
  lastTurnAt?: number | undefined;
}

/** The text sent of each message, at most: a turn's message is read, not archived. */
export const TEXT_MAX = 4_000;
/** The spans of one turn, at most; a turn beyond it says how many went. */
export const SPANS_MAX = 1_000;
/** Gateway calls waiting for their tool event, at most; beyond it they are dropped and counted. */
export const PENDING_GATEWAY_MAX = 200;
const MAIN = '';

interface Chat { spanId: string; parent: string; start: number; end: number; model?: string; texts: string[]; tools: boolean; tokens?: number }
interface Tool {
  span: TraceSpan;
  key: string;
  /** The assistant's own name for it, as its event gave it: the gateway's name is matched on this. */
  rawName: string;
  /** The gateway measured it: its time and error are exact and are not touched again. */
  exact?: boolean;
  /** Whether it already counts as failed (a gateway error and a tool-result may both say it). */
  counted?: boolean;
  /** A wrapper whose own tool calls are traced: OpenCode's `execute`, once a card carries the name. */
  wrapper?: true;
}
interface Turn {
  traceId: string;
  rootId: string;
  start: number;
  said?: { text: string; origin: string };
  /** The answer being written in each conversation: the main one, or a subagent's (its tool call's id). */
  chats: Map<string, Chat>;
  /** When each conversation's model got its input last: the turn's start, then each tool result. */
  inputAt: Map<string, number>;
  tools: Map<string, Tool>;
  spans: TraceSpan[];
  dropped: number;
  failed: number;
  /** The session's model as Battuta launched it: what was asked for. */
  ref: { provider: string; model: string } | null;
  /** The model the agent said it uses now: what answered. */
  model?: string;
  lastText?: string;
  engineError?: string;
  /** Gateway calls that arrived before their tool event: they wait for it, never a duplicate. */
  pendingGateway: GatewayCall[];
  /** Wrapper call ids whose card already carries the tool's name (OpenCode's `execute`). */
  wrapped: Set<string>;
  /** The run of its routine this turn is inside: the run's root span. */
  runRootId?: string;
  /** The wait for an answer under way: its span id and when it began, from a card to its answer. */
  wait?: { spanId: string; start: number };
  /** The session's first turn: its link to the mother's turn, and the run's root, go with it. */
  first?: true;
}

const cut = (text: string): string => (text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text);
const provider = (p: string): string => (p === CLAUDE ? 'anthropic' : p);
/** A name or a code, never words: an agent may title a call by what it reads, an engine say a sentence. */
const TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;
const code = (s: string | undefined): string | undefined => (s && TOKEN.test(s) ? s : undefined);
const toolName = (name: string, kind: string | undefined): string => code(name) ?? code(kind) ?? 'tool';
/** The cost Battuta priced in dollars: none for a flat rate, an unknown price or another currency. */
const dollars = (r: Extract<EngineEvent, { type: 'result' }>): number | null =>
  r.turnCostUsd !== null && !r.costCurrency && (r.costSource === 'provider' || r.costSource === 'claude') ? r.turnCostUsd : null;

/**
 * The trace and root span of a routine's run, from its id alone: the same in the turns that hang from
 * it and in its root, and the same after a restart. Two ids derived from one hash, never random.
 */
export function routineSpan(runId: string): { traceId: string; spanId: string } {
  const digest = createHash('sha256').update(`battuta:routine-run:${runId}`).digest('hex');
  return { traceId: digest.slice(0, 32), spanId: digest.slice(32, 48) };
}

export class TurnRecorder {
  private readonly turns = new Map<string, Turn>();
  /** What the person wrote before the turn opened (an assistant tells it before its start, or after). */
  private readonly pending = new Map<string, { text: string; origin: string }>();
  /** The model each session's agent said it uses now (its start, a change of model). */
  private readonly models = new Map<string, string>();
  /** The runs of routines whose root already left: a later message of that session is no part of it. */
  private readonly runClosed = new Set<string>();
  private readonly id: (bytes: 8 | 16) => string;
  private readonly version: string;

  constructor(o: { id: (bytes: 8 | 16) => string; version: string }) {
    this.id = o.id;
    this.version = o.version;
  }

  /** The turns open now. */
  get size(): number { return this.turns.size; }

  /** The sessions it keeps anything of: a turn, a message, a model. */
  get held(): number { return new Set([...this.turns.keys(), ...this.pending.keys(), ...this.models.keys()]).size; }

  /** The turn of a session open now, as the link another session's trace takes: never its parent. */
  currentTurn(sessionId: string): { traceId: string; spanId: string } | null {
    const t = this.turns.get(sessionId);
    return t ? { traceId: t.traceId, spanId: t.rootId } : null;
  }

  /**
   * The person's wait for a card (a permission, a question, a plan), which Battuta shows the same
   * for every assistant: it begins when a card appears and ends when it is answered. A card that
   * arrives with no turn open is no span: there is no turn to put it inside.
   */
  waiting(sessionId: string, at: number, waiting: boolean): void {
    const t = this.turns.get(sessionId);
    if (!t) return;
    if (waiting) this.startWait(t, at);
    else this.endWait(t, at);
  }

  /** A session removed, or its process gone: nothing of it stays. */
  forget(sessionId: string): void {
    this.turns.delete(sessionId);
    this.pending.delete(sessionId);
    this.models.delete(sessionId);
  }

  /** Trazas off: every session's turn goes unsent. */
  clear(): void {
    this.turns.clear();
    this.pending.clear();
    this.models.clear();
  }

  /** One event of a session at `at`; the trace of the turn it ends, if it ends one. */
  observe(ctx: TurnContext, e: EngineEvent, at: number, o: { text: boolean }): Trace | null {
    const id = ctx.sessionId;
    switch (e.type) {
      case 'init': {
        if (!e.model) return null;
        this.models.set(id, e.model);
        // An assistant may say its model once the turn is under way (Claude Code).
        const t = this.turns.get(id);
        if (t && !t.ref) { t.ref = parseRef(ctx.model ?? e.model); t.model ??= e.model; }
        return null;
      }
      case 'model': this.models.set(id, e.model); { const t = this.turns.get(id); if (t) t.model = e.model; } return null;
      case 'user': {
        // The person's message, another session's or a routine's; never the system's own lines. A
        // `replay` one is kept for now: it is also an assistant's echo of the message just sent (Claude
        // Code's); one of a loaded conversation goes with the answer told again after it (below).
        if (e.origin === 'system' || e.localCommand || e.parentToolUseId || !e.text.trim()) return null;
        const said = { text: o.text ? cut(e.text) : '', origin: e.origin };
        const t = this.turns.get(id);
        if (t && !t.said) t.said = said; else this.pending.set(id, said);
        return null;
      }
      case 'state': {
        // A card, not this state, is what says the person is waited for (OpenCode says no
        // requires_action): `waiting` below starts and ends the wait, the same for every assistant.
        if (e.state === 'requires_action') return null;
        const t = e.state === 'running' ? this.open(ctx, at) : this.turns.get(id);
        if (t) this.endWait(t, at);
        return null;
      }
      case 'text-delta': this.open(ctx, at); return null;
      // An answer told again (a loaded conversation): the message told before it was of then too.
      case 'assistant': if (e.replay) { if (!this.turns.has(id)) this.pending.delete(id); } else this.answer(this.open(ctx, at), e, at, o.text); return null;
      case 'message-usage': {
        const chat = this.turns.get(id)?.chats.get(MAIN);
        if (chat) chat.tokens = (chat.tokens ?? 0) + e.tokens;
        return null;
      }
      case 'tool-update': {
        const tool = this.turns.get(id)?.tools.get(e.toolUseId);
        const name = e.name && code(e.name);
        if (tool && name) { tool.span.name = `execute_tool ${name}`; tool.span.attributes['gen_ai.tool.name'] = name; }
        return null;
      }
      case 'tool-result': this.toolDone(id, e, at); return null;
      case 'error': { const t = this.turns.get(id); if (t) t.engineError = code(e.reason) ?? 'error'; return null; }
      case 'result': return this.close(ctx, at, e, o.text);
      case 'closed': {
        const trace = this.turns.has(id) ? this.close(ctx, at, null, o.text) : null;
        this.forget(id);
        return trace;
      }
      default: return null;
    }
  }

  /**
   * One call through the connector gateway, measured there. It rides only on an open `execute_tool`
   * span of the turn it belongs to: it compares the assistant's raw name, without its transport
   * prefix, and never a name already changed in the span. If the tool event has not arrived yet, it
   * waits for it; if it never does, it becomes a span of its own at the end of the turn. A call that
   * arrives after its tool already closed does not look for another closed span: it waits too, and
   * leaves its own unmatched span; pairing two closes could give it another tool's time.
   */
  gateway(call: GatewayCall): void {
    const t = this.turns.get(call.sessionId);
    if (!t) return;
    const name = gatewayToolName(call.tool);
    const open = [...t.tools.values()]
      .filter((x) => !x.exact && gatewayToolName(x.rawName) === name)
      .sort((a, b) => a.span.start - b.span.start)[0];
    if (open) {
      this.applyGateway(open, call);
      // OpenCode's `execute` is the wrapper of that card: its name is already on the card's span.
      if (name !== 'execute') for (const x of t.tools.values()) if (!x.exact && gatewayToolName(x.rawName) === 'execute') x.wrapper = true;
      this.hideCardWrapper(t, String(open.span.attributes['gen_ai.tool.call.id'] ?? ''));
      return;
    }
    // OpenCode reaches Battuta's tools through its own `execute` (Code Mode) and does not always tell
    // the tool's own name: one open `execute` is the call. Only when it is the only one, so a second
    // call in the same wrapper is never given the first one's time.
    if (name === 'run_tool' || name === 'find_tools') {
      const wrapped = [...t.tools.values()].filter((x) => !x.exact && gatewayToolName(x.rawName) === 'execute');
      if (wrapped.length === 1) { this.applyGateway(wrapped[0]!, call); return; }
    }
    if (t.pendingGateway.length >= PENDING_GATEWAY_MAX) { t.dropped++; return; }
    t.pendingGateway.push(call);
  }

  /** The gateway's exact time and what it saw, on the tool span the events had opened. */
  private applyGateway(tool: Tool, call: GatewayCall): void {
    tool.exact = true;
    delete tool.wrapper;
    this.applyGatewaySpan(tool.span, call);
  }

  /** A card's id is its wrapper's plus `:card:<n>`: the wrapper goes, open or already closed. */
  private hideCardWrapper(t: Turn, id: string): void {
    const card = id.indexOf(':card:');
    if (card <= 0) return;
    const wrapperId = id.slice(0, card);
    t.wrapped.add(wrapperId);
    for (const x of t.tools.values()) if (String(x.span.attributes['gen_ai.tool.call.id'] ?? '') === wrapperId) x.wrapper = true;
    const pushed = t.spans.findIndex((s) => String(s.attributes['gen_ai.tool.call.id'] ?? '') === wrapperId);
    if (pushed >= 0) t.spans.splice(pushed, 1);
  }

  private applyGatewaySpan(span: TraceSpan, call: GatewayCall): void {
    const connector = call.connector;
    const attributes: Attributes = {
      'gen_ai.operation.name': 'execute_tool',
      // The MCP conventions: a tool call, over the gateway's HTTP on this machine. They ask not to
      // make another span when the tool call is already traced, only to add what MCP knows.
      'mcp.method.name': 'tools/call',
      'network.transport': 'tcp',
      'battuta.time.exact': true,
      'battuta.gateway.ms': Math.max(0, Math.round(call.end - call.start)),
      ...(connector ? {
        'battuta.connector.name': connector.name,
        'battuta.connector.tool': connector.tool,
        ...(connector.callMs !== undefined ? { 'battuta.connector.ms': Math.max(0, Math.round(connector.callMs)) } : {}),
        ...(connector.permissionMs !== undefined ? { 'battuta.permission.ms': Math.max(0, Math.round(connector.permissionMs)) } : {}),
        ...(connector.transport ? { 'battuta.connector.transport': connector.transport } : {}),
      } : {}),
    };
    span.name = `execute_tool ${gatewayToolName(call.tool)}`;
    span.attributes['gen_ai.tool.name'] = gatewayToolName(call.tool);
    span.start = call.start;
    span.end = call.end;
    Object.assign(span.attributes, attributes);
    if (call.error) {
      span.error = true;
      span.attributes['error.type'] = call.error;
      // Whether the failure was the connector's own call or Battuta's (its tools, a card, a check).
      span.attributes['battuta.error.origin'] = connector && connector.callMs !== undefined ? 'connector' : 'battuta';
    }
  }

  private open(ctx: TurnContext, at: number): Turn {
    const id = ctx.sessionId;
    let t = this.turns.get(id);
    if (t) return t;
    const said = this.pending.get(id);
    this.pending.delete(id);
    const model = this.models.get(id);
    // A session launched with the default model has none in its record: the one its agent named,
    // read as any model reference of Battuta (`provider/model`; a bare name is Claude's).
    const named = ctx.model ?? model;
    const ref = named ? parseRef(named) : null;
    // A routine's run: its first turn goes inside the run's tree, under the run's root. A later turn
    // of that session is a turn of its own (the run is over), and the record's lastTurnAt says so
    // across restarts; runClosed covers a close that never finished a turn.
    const run = ctx.routineRunId && ctx.lastTurnAt === undefined && !this.runClosed.has(ctx.routineRunId) ? routineSpan(ctx.routineRunId) : null;
    t = {
      traceId: run?.traceId ?? this.id(16), rootId: this.id(8), start: at, chats: new Map(), inputAt: new Map([[MAIN, at]]), tools: new Map(), spans: [], dropped: 0, failed: 0, ref,
      pendingGateway: [], wrapped: new Set(),
      ...(ctx.lastTurnAt === undefined ? { first: true as const } : {}),
      ...(run ? { runRootId: run.spanId } : {}), ...(said ? { said } : {}), ...(model ? { model } : {}),
    };
    this.turns.set(id, t);
    return t;
  }

  private startWait(t: Turn, at: number): void {
    if (!t.wait) t.wait = { spanId: this.id(8), start: at };
  }

  /** The wait ends when the session goes on; cut by a close, it says it did not finish. */
  private endWait(t: Turn, at: number, cut = false): void {
    const w = t.wait;
    if (!w) return;
    t.wait = undefined;
    this.push(t, {
      traceId: t.traceId, spanId: w.spanId, parentSpanId: t.rootId, name: 'wait answer', kind: 'internal',
      start: w.start, end: Math.max(at, w.start),
      attributes: { 'battuta.wait': 'answer', 'battuta.wait.ms': Math.max(0, at - w.start), ...(cut ? { 'battuta.wait.unfinished': true } : {}) },
    });
  }

  private push(t: Turn, span: TraceSpan): void {
    if (t.spans.length >= SPANS_MAX) t.dropped++;
    else t.spans.push(span);
  }

  /** The span a conversation hangs from: the turn, or the tool call that started a subagent. */
  private parentOf(t: Turn, key: string): string {
    return key === MAIN ? t.rootId : t.tools.get(key)?.span.spanId ?? t.spans.find((s) => s.attributes['gen_ai.tool.call.id'] === key)?.spanId ?? t.rootId;
  }

  private answer(t: Turn, e: Extract<EngineEvent, { type: 'assistant' }>, at: number, text: boolean): void {
    const key = e.parentToolUseId ?? MAIN;
    let chat = t.chats.get(key);
    if (!chat) {
      chat = { spanId: this.id(8), parent: this.parentOf(t, key), start: t.inputAt.get(key) ?? t.tools.get(key)?.span.start ?? t.start, end: at, texts: [], tools: false };
      t.chats.set(key, chat);
    }
    chat.end = at;
    if (e.model) chat.model = e.model;
    for (const b of e.blocks) {
      if (b.kind === 'text' && b.text.trim()) {
        if (key === MAIN && text) { chat.texts.push(b.text); t.lastText = b.text; }
      } else if (b.kind === 'tool_use') {
        chat.tools = true;
        if (t.tools.size >= SPANS_MAX) { t.dropped++; continue; }
        const name = toolName(b.name, b.toolCall?.kind);
        const tool: Tool = { key, rawName: b.name, span: {
          traceId: t.traceId, spanId: this.id(8), parentSpanId: chat.parent, name: `execute_tool ${name}`, kind: 'client', start: at, end: at,
          attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': name, 'gen_ai.tool.call.id': b.id, ...(b.toolCall?.kind ? { 'battuta.tool.kind': b.toolCall.kind } : {}) },
        } };
        t.tools.set(b.id, tool);
        if (t.wrapped.has(b.id)) tool.wrapper = true;
        // A gateway call that arrived before this block (a fast call, an event told late) takes it now.
        const pending = t.pendingGateway.findIndex((c) => gatewayToolName(c.tool) === gatewayToolName(b.name));
        if (pending >= 0) {
          const call = t.pendingGateway.splice(pending, 1)[0]!;
          this.applyGateway(tool, call);
          this.hideCardWrapper(t, String(tool.span.attributes['gen_ai.tool.call.id'] ?? ''));
        }
      }
    }
  }

  private toolDone(id: string, e: Extract<EngineEvent, { type: 'tool-result' }>, at: number): void {
    const t = this.turns.get(id);
    const tool = t?.tools.get(e.toolUseId);
    if (!t || !tool) return;
    t.tools.delete(e.toolUseId);
    // A wrapper whose calls are already on their own card spans adds nothing to the tree.
    if (tool.wrapper) return;
    // The gateway's exact time wins over the one the events give; the result adds nothing to it.
    if (!tool.exact) tool.span.end = at;
    if (e.isError || tool.span.error) {
      if (!tool.span.error) {
        tool.span.error = true;
        tool.span.attributes['error.type'] = 'tool_error';
      }
      if (!tool.counted) { tool.counted = true; t.failed++; }
    }
    this.push(t, tool.span);
    // The model of that conversation has its input again: its next answer starts here.
    this.endChat(t, tool.key);
    t.inputAt.set(tool.key, at);
  }

  private endChat(t: Turn, key: string): void {
    const c = t.chats.get(key);
    if (!c) return;
    t.chats.delete(key);
    // By the model's own name, as the request says it: an agent may name it with its provider.
    const said = c.model ?? t.model;
    const answered = said ? parseRef(said).model : undefined;
    const asked = t.ref?.model ?? answered;
    const first = key === MAIN && !t.spans.some((s) => s.parentSpanId === t.rootId && s.attributes['gen_ai.operation.name'] === 'chat');
    const attributes: Attributes = { 'gen_ai.operation.name': 'chat', ...(asked ? { 'gen_ai.request.model': asked } : {}), ...(answered ? { 'gen_ai.response.model': answered } : {}) };
    if (c.tokens !== undefined) attributes['battuta.usage.total_tokens'] = c.tokens;
    if (first && t.said?.text) attributes['gen_ai.input.messages'] = JSON.stringify([{ role: 'user', parts: [{ type: 'text', content: t.said.text }] }]);
    if (c.texts.length) attributes['gen_ai.output.messages'] = JSON.stringify([{ role: 'assistant', parts: [{ type: 'text', content: cut(c.texts.join('\n')) }], finish_reason: c.tools ? 'tool_call' : 'stop' }]);
    this.push(t, { traceId: t.traceId, spanId: c.spanId, parentSpanId: c.parent, name: `chat ${answered ?? asked ?? 'model'}`, kind: 'client', start: c.start, end: c.end, attributes });
  }

  private close(ctx: TurnContext, at: number, r: Extract<EngineEvent, { type: 'result' }> | null, text: boolean): Trace {
    const t = this.open(ctx, at);
    this.turns.delete(ctx.sessionId);
    this.endWait(t, at, true);
    for (const key of [...t.chats.keys()].reverse()) this.endChat(t, key);
    for (const tool of t.tools.values()) {
      if (tool.wrapper) continue;
      // A call the gateway measured keeps its own end: only the ones it did not see end with the turn.
      if (!tool.exact) { tool.span.end = at; tool.span.attributes['battuta.tool.unfinished'] = true; }
      if (tool.span.error && !tool.counted) { tool.counted = true; t.failed++; }
      this.push(t, tool.span);
    }
    // A gateway call whose tool event never came (a ping, an event lost with an assistant): its own
    // span, never a duplicate, so nothing the gateway saw goes untold.
    for (const call of t.pendingGateway) {
      const span: TraceSpan = {
        traceId: t.traceId, spanId: this.id(8), parentSpanId: t.rootId, name: `execute_tool ${gatewayToolName(call.tool)}`, kind: 'client',
        start: call.start, end: call.end, attributes: {},
      };
      this.applyGatewaySpan(span, call);
      span.attributes['battuta.gateway.unmatched'] = true;
      if (call.error) t.failed++;
      this.push(t, span);
    }
    const ref = t.ref;
    // The turn is the session's first when it opened with no finished turn before it (the record
    // already has this one's by the time it closes, so it is read when the turn opens): its link and,
    // for a routine's run, the run's root go only then, so a later message of the session is not the run.
    const first = t.first === true;
    const attributes: Attributes = {
      'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': ctx.assistant, 'gen_ai.conversation.id': ctx.sessionId,
      'session.id': ctx.teamRootId ?? ctx.sessionId,
      ...(ref ? { 'gen_ai.provider.name': provider(ref.provider), 'gen_ai.request.model': ref.model } : {}),
      'battuta.tools.failed': t.failed,
    };
    const u = r?.usage;
    if (u) {
      attributes['gen_ai.usage.input_tokens'] = u.inputTokens + u.cacheReadTokens + u.cacheCreationTokens;
      attributes['gen_ai.usage.output_tokens'] = u.outputTokens;
      attributes['gen_ai.usage.cache_read.input_tokens'] = u.cacheReadTokens;
      attributes['gen_ai.usage.cache_creation.input_tokens'] = u.cacheCreationTokens;
      if (u.estimated) attributes['battuta.usage.estimated'] = true;
    }
    // The result as the session priced it (the runtime tells observers after its own figure).
    const cost = r ? dollars(r) : null;
    if (cost !== null) {
      attributes['battuta.cost_usd'] = cost;
      // The conventions have no cost: this is MLflow's own name, the only way its cost column shows
      // Battuta's real one instead of none (it prices only model calls with their tokens, from its table).
      attributes['mlflow.llm.cost'] = JSON.stringify({ total_cost: cost });
    }
    if (r?.costSource) attributes['battuta.cost_source'] = r.costSource;
    if (r?.costCurrency && /^[A-Z]{3}$/.test(r.costCurrency)) attributes['battuta.cost_currency'] = r.costCurrency;
    if (r?.apiStatus !== undefined) attributes['battuta.api_status'] = r.apiStatus;
    if (r?.end) attributes['battuta.turn.end'] = r.end;
    const failed = r ? !r.ok && !r.end : true;
    const errorType = failed ? (r ? code(r.subtype) ?? t.engineError ?? 'error' : 'closed') : undefined;
    if (errorType) attributes['error.type'] = errorType;
    if (t.dropped) attributes['battuta.spans_dropped'] = t.dropped;
    if (text && t.said?.text) { attributes['input.value'] = JSON.stringify({ messages: [{ role: 'user', content: t.said.text }] }); attributes['input.mime_type'] = 'application/json'; }
    const answer = text ? (r?.text?.trim() ? r.text : t.lastText) : undefined;
    if (answer) { attributes['output.value'] = JSON.stringify({ messages: [{ role: 'assistant', content: cut(answer) }] }); attributes['output.mime_type'] = 'application/json'; }
    const links = first && ctx.spawnedIn ? [{ traceId: ctx.spawnedIn.traceId, spanId: ctx.spawnedIn.spanId, attributes: { 'battuta.link.kind': 'spawned' } }] : undefined;
    const root: TraceSpan = {
      traceId: t.traceId, spanId: t.rootId, ...(t.runRootId ? { parentSpanId: t.runRootId } : {}), name: `invoke_agent ${ctx.assistant}`, kind: 'internal',
      start: t.start, end: at, attributes, ...(links ? { links } : {}), ...(failed ? { error: true as const } : {}),
    };
    const resource: Attributes = {
      'service.name': 'battuta', 'service.version': this.version, 'battuta.assistant': ctx.assistant, 'battuta.project': ctx.project,
      'battuta.session.origin': ctx.origin, 'battuta.tool_failed': t.failed > 0,
      ...(t.said ? { 'battuta.turn.origin': t.said.origin } : {}),
      ...(ctx.routineId ? { 'battuta.routine.id': ctx.routineId } : {}),
      ...(ctx.parentId ? { 'battuta.parent_session.id': ctx.parentId } : {}),
    };
    // A routine's run: its root closes the tree the first turn (or the one that went on after a
    // restart) opened. Its cost is the sum the turns carry, so the root names none.
    if (t.runRootId && ctx.routineRunId) {
      this.runClosed.add(ctx.routineRunId);
      return {
        resource: { ...resource, 'battuta.trace.kind': 'routine', 'battuta.routine.run': ctx.routineRunId },
        spans: [routineRoot(ctx, t, at, failed ? errorType : undefined), root, ...t.spans],
      };
    }
    return { resource, spans: [root, ...t.spans] };
  }
}

/** The root of a routine's run: the tree a run's first turn hangs from, named after the routine. */
function routineRoot(ctx: TurnContext, t: Turn, at: number, errorType: string | undefined): TraceSpan {
  const runId = ctx.routineRunId!;
  const ids = routineSpan(runId);
  const name = ctx.sessionName ?? ctx.routineId ?? 'run';
  return {
    traceId: ids.traceId, spanId: ids.spanId, name: `invoke_agent routine ${name}`, kind: 'internal',
    start: t.start, end: Math.max(at, t.start),
    attributes: {
      'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'battuta-routine',
      'gen_ai.conversation.id': ctx.sessionId, 'session.id': ctx.teamRootId ?? ctx.sessionId,
      'battuta.trace.kind': 'routine', 'battuta.routine.id': ctx.routineId ?? runId, 'battuta.routine.name': name,
      'battuta.routine.run': runId, 'battuta.routine.status': errorType ? 'failed' : 'ok',
      ...(errorType ? { 'error.type': errorType } : {}),
    },
    ...(errorType ? { error: true as const } : {}),
  };
}

/** The trace «Probar» sends: one turn of Battuta's own, marked as a test. */
export function testTrace(id: (bytes: 8 | 16) => string, version: string, at: number): Trace {
  return {
    resource: { 'service.name': 'battuta', 'service.version': version, 'battuta.test': true },
    spans: [{ traceId: id(16), spanId: id(8), name: 'invoke_agent battuta', kind: 'internal', start: at, end: at + 1, attributes: { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'battuta', 'battuta.test': true } }],
  };
}
