/**
 * Questions and permissions (spec 5): what a session's process asks and Battuta approves without
 * asking (a read of what Battuta attached, Battuta's own tools by exact name, the gateway's tools,
 * the «Permitir siempre» rules), the cards for the rest, a connector's card, and the answer to one.
 */
import { resolve } from 'node:path';
import type { PermissionAnswer, QuestionAnswer, PermissionRequest, QuestionRequest } from '../../engine/engine.ts';
import type { ToolCallView } from '../../shared/events.ts';
import type { AskKind, AskOutcome, PageSourceGroup } from '../../shared/chat.ts';
import type { AskView } from '../../shared/api.ts';
import { checkedEditPaths, outsidePaths } from '../accept-edits.ts';
import type { Trusted } from '../access.ts';
import { acpRuleFor, ruleFor, shellLine, shellRule } from '../permissions.ts';
import { BATTUTA_FREE_TOOLS } from '../../shared/mcp-tools.ts';
import { limitsRefusalText, type LimitsRefused } from '../../shared/limits-refusal.ts';
import type { SessionIo } from './core.ts';
import { SessionError, type AskAnswer } from './deps.ts';
import { insideFlowDraft } from './flow-draft.ts';
import type { Live, ConnectorDecision } from './live.ts';

/** What questions and permissions use of the session manager. */
export type AsksIo = Pick<SessionIo, 'd' | 'now' | 'live' | 'get' | 'assistants' | 'apply' | 'publishSummary' | 'setMode'>;

/**
 * The rule this call would match or save, in the syntax of the session's engine; or a command Battuta
 * would run itself (`command`), as the shell line the session would type for it in its own folder.
 */
function ruleOf(io: AsksIo, l: Live, call: { toolName: string; input: Record<string, unknown>; toolCall: ToolCallView } | { command: string }): string | null {
  const syntax = io.assistants.traits(l).rulesSyntax;
  if (syntax === 'claude-code') return 'command' in call ? shellRule(call.command) : ruleFor(call.toolName, call.input);
  if (syntax === 'acp') return 'command' in call ? acpRuleFor({ kind: 'execute' }, { command: call.command }, l.record.cwd) : acpRuleFor(call.toolCall, call.input, l.record.cwd);
  return null;
}

const ruleSaved = (io: AsksIo, l: Live, rule: string): boolean =>
  io.d.rules.has(l.record.projectPath, rule, l.record.assistant) || io.d.rules.hasArgsForRule(l.record.projectPath, rule, l.record.assistant);

/**
 * A project its app holds without the web: a fetch, or a command that could download, is refused,
 * whichever assistant asks and in every mode; each engine already takes them away (SessionLimits).
 * Its limits unknown (its app not ready, or unable to read them now): refused as well, never let
 * through. What the session is told, or null.
 */
async function limitsRefuse(io: AsksIo, l: Live, kind: ToolCallView['kind']): Promise<string | null> {
  if (kind !== 'fetch' && kind !== 'execute') return null;
  let refused: LimitsRefused = { error: 'app-unknown' };
  const limits = await (io.d.projectLimits?.(l.record.projectPath) ?? null)?.catch((e: unknown) => {
    if (e instanceof SessionError && e.code === 'app-unknown') refused = { ...(e.extra as Omit<LimitsRefused, 'error'>), error: e.code };
    return 'unknown' as const;
  });
  if (limits === 'unknown') return limitsRefusalText(io.d.t, refused, 'ask');
  return limits?.web === false ? io.d.t('engine.limitsNoWeb') : null;
}

/**
 * Whether this session could run a command itself now with no card (spec 6, «Páginas»), decided as a
 * command of its own would be: never in plan mode, where it runs nothing, nor where its project's limits
 * refuse commands (onPermission's own check, which holds in bypass too); then in bypass, or with a
 * «Permitir siempre» rule of its assistant that covers it, exact or with other arguments. By the mode,
 * the limits and the rules Battuta keeps for each session, the same for every assistant.
 */
export async function couldRun(io: AsksIo, sessionId: string, command: readonly string[]): Promise<boolean> {
  const l = io.live.get(sessionId);
  if (!l || !command.length || l.record.permissionMode === 'plan') return false;
  if (await limitsRefuse(io, l, 'execute')) return false;
  if (l.record.permissionMode === 'bypassPermissions') return true;
  const rule = ruleOf(io, l, { command: shellLine(command) });
  return rule !== null && ruleSaved(io, l, rule);
}

export async function onPermission(io: AsksIo, l: Live, r: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
  const refused = await limitsRefuse(io, l, r.toolCall.kind);
  if (refused) return { behavior: 'deny', message: refused };
  // A read of only what Battuta attached to this session: no card, by the neutral view, so
  // the same with any assistant. Every file it names must be one; anything that fails asks.
  if (r.toolCall.kind === 'read' && await readsAttached(io, l, r.toolCall)) return { behavior: 'allow' };
  return permissionAsk(io, l, r, signal);
}

/**
 * What «Confiar en lo que hago en mi ordenador» is asked about a session's call, by the neutral view
 * (the same for every assistant): a read or a change of files inside its folders (its own folder and
 * its project's), by the same checks as «Aceptar ediciones»; a command, with where it runs; a read
 * from the web. Anything else (another server's tool, leaving plan mode) has no answer here and asks.
 * In plan mode only what reads passes: a plan changes nothing.
 */
async function trustAsk(io: AsksIo, l: Live, view: ToolCallView): Promise<Trusted | null> {
  const roots = [...new Set([l.record.cwd, l.record.projectPath])];
  const reads = view.kind === 'read' || view.kind === 'search' || view.kind === 'fetch';
  if (l.record.permissionMode === 'plan' && !reads) return null;
  const said = (more?: string) => `${view.title}${more ? ` · ${more}` : ''}`.slice(0, 300);
  if (view.kind === 'read' || view.kind === 'search') {
    const named = [...(view.locations ?? []).map((x) => x.path), ...(view.detail?.searchPath ? [view.detail.searchPath] : [])].filter((p) => typeof p === 'string' && p);
    // None named: it reads where it runs.
    const paths = named.some((p) => p.includes('\0')) ? null : (named.length ? named : ['.']).map((p) => resolve(l.record.cwd, p));
    return { kind: 'files', write: false, paths, roots, said: said(named[0]) };
  }
  if (view.kind === 'edit' || view.kind === 'delete' || view.kind === 'move') {
    if (view.detail?.command !== undefined) return null;
    const paths = await checkedEditPaths(view, l.record.cwd, io.d.forbidden ?? []).catch(() => null);
    return { kind: 'files', write: true, paths, roots, said: said(view.locations?.[0]?.path) };
  }
  if (view.kind === 'execute') {
    const command = view.detail?.command;
    if (!command) return null;
    const cwd = view.detail?.workdir ? resolve(l.record.cwd, view.detail.workdir) : l.record.cwd;
    return { kind: 'command', command, cwd, roots, said: said(command) };
  }
  if (view.kind === 'fetch') return { kind: 'web', method: 'GET', said: said(view.detail?.url) };
  return null;
}

/** Whether the person lets this call through without a card (spec 6, «Confiar en lo que hago en mi ordenador»). */
async function trustedCall(io: AsksIo, l: Live, view: ToolCallView): Promise<boolean> {
  if (!io.d.trusted) return false;
  const what = await trustAsk(io, l, view).catch(() => null);
  return !!what && io.d.trusted(l.record.id, what);
}

/** Every file a read names is one Battuta attached to the session; none named, or any check failing, is no. */
async function readsAttached(io: AsksIo, l: Live, view: ToolCallView): Promise<boolean> {
  const check = io.d.attachedFile;
  const paths = (view.locations ?? []).map((x) => x.path).filter((p) => typeof p === 'string' && p);
  if (!check || !paths.length) return false;
  for (const p of paths) if (!await check(l.record.id, l.record.cwd, resolve(l.record.cwd, p)).catch(() => false)) return false;
  return true;
}

async function permissionAsk(io: AsksIo, l: Live, r: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
  // Battuta's own tools only propose (what they propose is confirmed by the user in the page), or, as
  // export_file, write new files only inside the session's folder under their own rules. The ones that
  // only read or try without effects (BATTUTA_FREE_TOOLS) pass without a card, the same for every
  // assistant. By exact name, so another MCP server that calls itself «battuta» gets no free pass.
  // Only where the engine says nothing else can take that name (its traits); otherwise they ask.
  const traits = io.assistants.traits(l);
  const own = traits.battutaToolPrefix;
  if (own) {
    if ([...BATTUTA_FREE_TOOLS, ...(io.d.freeTools?.() ?? [])].some((tool) => r.toolName === `${own}${tool}`)) return Promise.resolve({ behavior: 'allow' });
    // The gateway's two connector tools: the engine lets them through, and Battuta asks inside them
    // with the person's permission for the tool they name (one card, never two). With OpenCode 2.3,
    // who lets the code mode (`execute`) through is OPENCODE_ALLOWED; the gateway asks for the
    // connector tool inside it. The name alone is not enough: an MCP tool's call is `other`, never
    // a shell or an edit that merely carries that title (the title is text the model writes).
    const gateway = io.d.gatewayTools ?? [];
    if (r.toolCall?.kind === 'other' && gateway.some((n) => r.toolName === `${own}${n}`)) return Promise.resolve({ behavior: 'allow' });
    const given = io.d.tools?.(l.record.id) ?? [];
    if (given.some((t) => r.toolName === `${own}${t.name}`)) return Promise.resolve({ behavior: 'allow' });
    // Any other name in that namespace keeps asking: it need not be Battuta's (another server may use it).
  }
  // The session writing a flow reads and writes that flow's draft (`.battuta-project/flujos/`) without
  // a card: it is the one thing this session was opened for. Commands and every other place still ask.
  if (l.record.flowDraft && insideFlowDraft(r.toolCall, l.record.cwd, l.record.flowDraft.name)) return Promise.resolve({ behavior: 'allow' });
  // Leaving plan mode is a plan to approve, never a rule (ACP's `switch_mode` kind): only for Claude
  // Code, whose kinds Battuta sets itself; another engine's declared kind never makes a plan card.
  const leavesPlan = r.toolCall.kind === 'switch_mode' && traits.rulesSyntax === 'claude-code';
  // «Permitir siempre» rules: each assistant's own, in its engine's syntax. In plan mode an ACP
  // engine asks for every change and command, and a rule does not answer for the person.
  const planAsks = traits.rulesSyntax === 'acp' && l.record.permissionMode === 'plan';
  const rule = leavesPlan || planAsks ? null : ruleOf(io, l, { toolName: r.toolName, input: r.input, toolCall: r.toolCall });
  if (rule && ruleSaved(io, l, rule)) return Promise.resolve({ behavior: 'allow' });
  const kind: AskKind = leavesPlan ? 'plan' : 'permission';
  if (kind === 'permission' && await trustedCall(io, l, r.toolCall)) return { behavior: 'allow' };
  return ask<PermissionAnswer>(io, l, kind, r.toolName, r.input, r.toolCall, signal, { behavior: 'deny', message: io.d.t('engine.denied') }, r.toolUseId);
}

export function onQuestion(io: AsksIo, l: Live, r: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer> {
  return ask<QuestionAnswer>(io, l, 'question', r.toolName, r.input, r.toolCall, signal, { deny: io.d.t('engine.denied') });
}

/**
 * A connector's tool waiting for the person: the same card as a permission, in Te toca or in the
 * chat. The gateway's call waits inside it, with no time limit; stopping the turn or closing the
 * session cancels it. Each call has its own card: one answer never releases another call, and
 * stopping one never cancels another's.
 */
export function connectorAsk(io: AsksIo, sessionId: string, r: {
  connector: string;
  tool: string;
  input: Record<string, unknown>;
  fingerprints: { connector: string; tool: string };
  signal?: AbortSignal;
}): Promise<ConnectorDecision> {
  return waitingAsk(io, sessionId, {
    toolName: `mcp__${r.connector}__${r.tool}`, input: r.input,
    toolCall: { kind: 'other', title: `${r.connector} · ${r.tool}` },
    rule: `${r.connector} · ${r.tool}`,
    connector: { name: r.connector, tool: r.tool, fingerprint: r.fingerprints.tool },
  }, r.signal);
}

/**
 * One of Battuta's own tools waiting for the person, with «Permitir» and «Denegar» only: try_flow when
 * it cannot enclose a flow's code (the card of a command), and create_page when a page's new sources
 * ask for approval (`sources`: what each reads first, in the person's words, and the call folded as
 * its technical detail). No rule is offered: what try_flow runs changes with every edit of the flow,
 * and a source's approval is Battuta's own, bound to how it is read.
 */
export function battutaToolAsk(io: AsksIo, sessionId: string, r: {
  tool: string;
  input: Record<string, unknown>;
  toolCall: ToolCallView;
  sources?: PageSourceGroup[];
  signal?: AbortSignal;
}): Promise<ConnectorDecision> {
  const own = io.live.get(sessionId);
  const prefix = (own ? io.assistants.traits(own).battutaToolPrefix : null) ?? 'mcp__battuta__';
  return waitingAsk(io, sessionId, { toolName: `${prefix}${r.tool}`, input: r.input, toolCall: r.toolCall, rule: null, ...(r.sources ? { sources: r.sources } : {}) }, r.signal);
}

/**
 * A card a call of the gateway waits inside, with no time limit; stopping the turn or closing the
 * session cancels it. Each call has its own card: one answer never releases another call, and
 * stopping one never cancels another's.
 */
function waitingAsk(io: AsksIo, sessionId: string, c: {
  toolName: string;
  input: Record<string, unknown>;
  toolCall: ToolCallView;
  rule: string | null;
  connector?: NonNullable<AskView['connector']>;
  sources?: PageSourceGroup[];
}, signal?: AbortSignal): Promise<ConnectorDecision> {
  const l = io.live.get(sessionId);
  if (!l) return Promise.resolve('cancelled');
  // One card per call, even for two identical calls: each has its own answer and its own abort.
  let resolve!: (a: ConnectorDecision) => void;
  const wait = new Promise<ConnectorDecision>((res) => { resolve = res; });
  const id = io.d.newId();
  const view: AskView = {
    id, ask: 'permission', toolName: c.toolName, input: c.input, toolCall: c.toolCall,
    rule: c.rule, acceptEdits: false, createdAt: io.now(), ...(c.connector ? { connector: c.connector } : {}), ...(c.sources ? { sources: c.sources } : {}),
  };
  let done = false;
  const settle = (outcome: AskOutcome, answer: PermissionAnswer | QuestionAnswer) => {
    if (done) return;
    done = true;
    l.pending.delete(id);
    signal?.removeEventListener('abort', onAbort);
    io.apply(l, { type: 'ask-done', id, outcome });
    io.publishSummary(l);
    resolve(outcome === 'denied' ? 'deny' : outcome === 'allowed-always' ? 'always' : outcome === 'cancelled' ? 'cancelled' : 'allow');
  };
  const onAbort = () => settle('cancelled', { behavior: 'deny', message: io.d.t('engine.denied') });
  if (signal?.aborted) { onAbort(); return wait; }
  signal?.addEventListener('abort', onAbort, { once: true });
  l.pending.set(id, { ...view, settle, connectorWait: { wait, resolve }, ...(signal ? { connectorAbort: signal } : {}) });
  io.apply(l, { type: 'ask', id, ask: 'permission', toolName: view.toolName, input: c.input, toolCall: view.toolCall, rule: view.rule, acceptEdits: false, ...(c.sources ? { sources: c.sources } : {}) });
  io.publishSummary(l);
  io.d.notify({ sessionId: l.record.id, askId: id, title: l.record.name, body: io.d.t('notify.permission', { tool: c.toolCall.title }) });
  return wait;
}

/** Creates a card and waits without a time limit (spec 5); stopping the turn cancels it. */
function ask<A extends PermissionAnswer | QuestionAnswer>(io: AsksIo, l: Live, kind: AskKind, toolName: string, input: Record<string, unknown>, toolCall: ToolCallView, signal: AbortSignal, onCancel: A, toolUseId?: string): Promise<A> {
  return new Promise<A>((resolve) => {
    const id = io.d.newId();
    const view: AskView = {
      id, ask: kind, toolName, input, toolCall,
      // The rule «Permitir siempre» would save, in the engine's syntax; none: only «una vez».
      rule: kind === 'permission' ? ruleOf(io, l, { toolName, input, toolCall }) : null,
      // A change to files offers «Aceptar ediciones en esta sesión» instead of a rule.
      acceptEdits: kind === 'permission' && toolCall.kind === 'edit',
      createdAt: io.now(),
    };
    // A change outside the session's folder: the card says Historial cannot undo it.
    const outside = kind === 'permission' ? outsidePaths(toolCall, l.record.cwd) : [];
    if (outside.length) view.outside = outside;
    let done = false;
    const settle = (outcome: AskOutcome, answer: PermissionAnswer | QuestionAnswer, note?: string) => {
      if (done) return;
      done = true;
      l.pending.delete(id);
      signal.removeEventListener('abort', onAbort);
      // Battuta's refusal: its error result is not a tool failure for the session's signals.
      const denied = ('behavior' in answer && answer.behavior === 'deny') || 'deny' in answer;
      if (denied && toolUseId) (l.deniedToolUses ??= new Set()).add(toolUseId);
      io.apply(l, { type: 'ask-done', id, outcome, ...(note !== undefined ? { note } : {}) });
      io.publishSummary(l);
      resolve(answer as A);
    };
    const onAbort = () => settle('cancelled', onCancel);
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort);
    l.pending.set(id, { ...view, settle, ...(toolUseId ? { toolUseId } : {}) });
    io.apply(l, { type: 'ask', id, ask: kind, toolName, input, toolCall, rule: view.rule, acceptEdits: view.acceptEdits, ...(view.outside ? { outside: view.outside } : {}) });
    io.publishSummary(l);
    io.d.notify({ sessionId: l.record.id, askId: id, title: l.record.name, body: io.d.t(kind === 'question' ? 'notify.question' : kind === 'plan' ? 'notify.plan' : 'notify.permission', { tool: toolCall.title }) });
    io.d.onAsk?.(l.record.id, view);
  });
}


/** Answers a card. Returns the id of the rule saved by «Permitir siempre», for Deshacer. */
export async function answer(io: AsksIo, id: string, pid: string, a: AskAnswer): Promise<{ ruleId?: string }> {
  const l = io.get(id);
  const p = l.pending.get(pid);
  if (!p || p.ask !== a.kind) throw new SessionError('not-found');
  // An answer the card does not offer is refused before the request is taken: it keeps waiting
  // for one it does (a coordinator may send «Permitir siempre» to a card with no rule).
  if (a.kind === 'permission' && ((a.decision === 'always' && !p.rule) || (a.decision === 'always-any' && !(p.rule && io.d.rules.argsPossible(p.rule))) || (a.decision === 'accept-edits' && !p.acceptEdits))) throw new SessionError('no-rule');
  // Taken now, before any await: a second answer (double click, another tab, Stop) finds nothing.
  l.pending.delete(pid);
  if (a.kind === 'permission') {
    if (p.connector) {
      // A connector's tool: no engine rule; the gateway saves the project's approval when it is «always».
      if (a.decision === 'deny') { p.settle('denied', { behavior: 'deny', message: io.d.t('engine.denied') }); return {}; }
      p.settle(a.decision === 'always' ? 'allowed-always' : 'allowed', { behavior: 'allow' });
      return {};
    }
    if (a.decision === 'deny') {
      p.settle('denied', { behavior: 'deny', message: a.message?.trim() ? io.d.t('engine.deniedWithReason', { message: a.message }) : io.d.t('engine.denied') }, a.message);
      return {};
    }
    if (a.decision === 'always' || a.decision === 'always-any') {
      // Whatever happens saving the rule, the call that waits is answered.
      try {
        const r = await (a.decision === 'always-any' ? io.d.rules.addArgs(l.record.projectPath, p.rule!, l.record.assistant) : io.d.rules.add(l.record.projectPath, p.rule!, l.record.assistant));
        p.settle('allowed-always', { behavior: 'allow' });
        return { ruleId: r.id };
      } catch (e) {
        p.settle('allowed', { behavior: 'allow' });
        throw e;
      }
    }
    if (a.decision === 'accept-edits') {
      await io.setMode(id, 'acceptEdits').catch(() => {});
      p.settle('accepted-edits', { behavior: 'allow' });
      return {};
    }
    p.settle('allowed', { behavior: 'allow' });
    // Allowed once, and with a rule the card offered: a routine's trial keeps it to offer as a rule
    // when it ends. The page never asks with a rule's text, only with the id of this ask.
    if (p.rule) io.d.onAllowedOnce?.(l.record.id, { id: pid, rule: p.rule, ...(p.toolName ? { tool: p.toolName } : {}) });
    return {};
  }
  if (a.kind === 'question') {
    const answers: Record<string, string> = {};
    const questions = Array.isArray(p.input.questions) ? (p.input.questions as { question?: unknown }[]) : [];
    for (const q of questions) {
      const key = String(q.question ?? '');
      const parts = [...(a.answers[key] ?? []), ...(a.other?.[key]?.trim() ? [a.other[key]!.trim()] : [])];
      if (parts.length) answers[key] = parts.join(', ');
    }
    // The same answer as chosen, for an engine that gives it back by field (an ACP agent's form).
    p.settle('answered', { answers, picked: a.answers, other: a.other ?? {} });
    return {};
  }
  if (a.decision === 'revise') {
    p.settle('revised', { behavior: 'deny', message: a.message?.trim() ? io.d.t('engine.planRevise', { message: a.message }) : io.d.t('engine.denied') }, a.message);
    return {};
  }
  p.settle(a.decision === 'build-accept' ? 'built-accepting' : 'built', { behavior: 'allow' });
  if (a.decision === 'build-accept') {
    // Now, and again once ExitPlanMode has run: leaving plan mode could otherwise reset it.
    await io.setMode(id, 'acceptEdits');
    if (p.toolUseId) l.modeAfterTool = { toolUseId: p.toolUseId, mode: 'acceptEdits' };
  }
  return {};
}

