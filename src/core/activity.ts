import { createHash } from 'node:crypto';
import type { Conversation, ConversationReader, SubagentConversation } from './conversation-reader.ts';
import { activeChain } from '../engine/transcript.ts';
import { byTimeThenId } from '../shared/activity-delta.ts';
import { peerNoticeFrom } from '../shared/peer-notice.ts';
import { toolErrorKind } from './tool-error-kind.ts';
import type {
  ActivityActor, ActivityChanges, ActivityCoverage, ActivityDelta, ActivityEvent, ActivityHighlight, ActivityStatus,
  ActivitySignal, ActivityTokenCounts, ActivityTurn, ActivityView, HookOwner, SubagentMeta,
} from '../shared/activity.ts';

/**
 * Activity's model: raw transcript lines in, one read-only view out. No chat pipeline
 * changes and no disk here except in `ActivityStore`. Hooks are read from `attachment` entries; the
 * six shapes are the ones Claude Code writes. Everything here is pure (except
 * the store) and tested with synthetic lines.
 */

type Line = Record<string, any>;

const HOUR = 60 * 60_000;
const MIN = 60_000;

export interface ActivityCaps { maxEvents: number; maxString: number; maxSubagents: number }
export const ACTIVITY_CAPS: ActivityCaps = { maxEvents: 20_000, maxString: 2_000, maxSubagents: 200 };

/** A transcript line as written, or already parsed (the store keeps parsed lines between reads). */
export type ActivityLine = string | Record<string, unknown>;

export interface ActivityInput {
  sessionId: string;
  sessionRunning: boolean;
  main: {
    key: string;
    lines: ActivityLine[];
    headSample?: ActivityLine[];
    missing?: ActivityCoverage['missing'];
  };
  subagents: { agentId: string; key: string; meta: SubagentMeta | null; lines: ActivityLine[]; missing?: ActivityCoverage['missing'] }[];
  subagentsOmitted?: number;
  caps?: Partial<ActivityCaps>;
  revision?: string;
  /** Battuta's own events, merged with those read from the transcript (spec 6, phase 3). */
  extra?: ActivityEvent[];
}

const zero = (): ActivityTokenCounts => ({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0 });
const SEVERITY_RANK: Record<ActivitySignal['severity'], number> = { bad: 0, warn: 1, info: 2 };
const addTokens = (a: ActivityTokenCounts, b: ActivityTokenCounts): ActivityTokenCounts => ({
  input: a.input + b.input, output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead, cacheCreation: a.cacheCreation + b.cacheCreation,
});
const tokensOf = (u: any): ActivityTokenCounts | null => {
  if (!u || typeof u !== 'object') return null;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  const t = { input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheCreation: n(u.cache_creation_input_tokens) };
  return t.input || t.output || t.cacheRead || t.cacheCreation ? t : null;
};
const totalTokens = (t: ActivityTokenCounts) => t.input + t.output + t.cacheRead + t.cacheCreation;

const parse = (lines: ActivityLine[]): Line[] => {
  const out: Line[] = [];
  for (const l of lines) {
    if (typeof l !== 'string') { out.push(l); continue; }
    try { const v = JSON.parse(l); if (v && typeof v === 'object') out.push(v); } catch { /* a cut line */ }
  }
  return out;
};
const MIN_TS = Date.UTC(2000, 0, 1);
const MAX_TS = Date.now() + 366 * 24 * 60 * 60_000;
const ms = (s: unknown): number | null => {
  const n = typeof s === 'number' ? s : Date.parse(String(s ?? ''));
  return Number.isFinite(n) && n >= MIN_TS && n <= MAX_TS ? n : null;
};
// `"api_key": "sk-…"`, `'token': '…'`, `token=…`, `Authorization: Bearer …`: the quotes between
// the key and the colon must not hide the secret.
const REDACT = /((?:"|')?(?:token|secret|password|api[_-]?key|authorization|bearer|cookie)(?:"|')?\s*[:=]\s*)((?:"[^"]*"|'[^']*'|Bearer\s+[^\s,;}\]]+|[^\s,;}\]]+))/gi;
const redact = (text: string): string => text.replace(REDACT, (_m, prefix: string, value: string) => {
  if (/^\s*"/.test(value)) return `${prefix}"[redacted]"`;
  if (/^\s*'/.test(value)) return `${prefix}'[redacted]'`;
  if (/^Bearer\s/i.test(value)) return `${prefix}Bearer [redacted]`;
  return `${prefix}[redacted]`;
});
const clean = (s: unknown, max: number): string => {
  if (s === undefined || s === null) return '';
  const text = typeof s === 'string' ? s : JSON.stringify(s);
  return redact(text).slice(0, max);
};
const baseName = (s: string): string => s.split(/[\\/]/).pop() || s;
const statusRank = (s: ActivityStatus | undefined): number => ({
  blocked: 5, timeout: 4, cancelled: 3, error: 2, running: 1, ok: 0, unknown: 0,
} as Record<string, number>)[String(s)] ?? 0;

/** The active branch of a main transcript, keeping attachments and tool results. */
function activeLines(entries: Line[], headSample: Line[]): { lines: Line[]; extra: Line[] } {
  const all = new Map<string, Line>();
  for (const e of [...headSample, ...entries]) {
    const id = typeof e.uuid === 'string' ? e.uuid
      : `${e.type}:${e.timestamp}:${e.prNumber ?? ''}:${JSON.stringify(e.attachment ?? e.message ?? '').slice(0, 80)}`;
    if (!all.has(id)) all.set(id, e);
  }
  const unique = [...all.values()];
  const keep = (e: Line) => !e.isSidechain && !e.isMeta && ms(e.timestamp) !== null;
  const chain = activeChain(unique, keep);
  const lines = chain.length ? chain : unique.filter(keep);
  const seen = new Set(lines.map((e) => e.uuid).filter((x): x is string => typeof x === 'string'));
  // What the chain cannot reach: pr-link has no uuid, SessionStart has no parent.
  const extra = unique.filter((e) => !seen.has(typeof e.uuid === 'string' ? e.uuid : '') && (
    e.type === 'pr-link' || (e.type === 'attachment' && typeof e.attachment?.type === 'string' && e.attachment.type.startsWith('hook_'))
  ) && !e.isSidechain);
  return { lines: [...lines, ...extra], extra: [] };
}

interface RawHook {
  at: number;
  type: string;
  hookEvent: string;
  hookName: string;
  toolUseID?: string;
  command?: string;
  durationMs?: number;
  exitCode?: number;
  decision?: string;
  output?: string;
  timedOut?: boolean;
  timeoutMs?: number;
  blockingError?: string;
}

/** Battuta's Stop callback, a plugin's hook (`stop.js`), or one the project installs. */
function hookOwner(command: string | undefined, hookName: string, hookEvent: string): HookOwner {
  const cmd = command ?? '';
  // A project may also call a hook `callback`; only Battuta's Stop one is Battuta's.
  if (hookEvent === 'Stop' && hookName === 'callback' && (!cmd || cmd === 'callback')) return 'battuta';
  if (/CLAUDE_PLUGIN_ROOT|(^|[\\/])plugins?[\\/]|\.claude-plugin/i.test(cmd) || /\bstop\.js\b/i.test(hookName)) return 'plugin';
  return 'project';
}

function hookStatus(h: RawHook): ActivityStatus {
  if (h.type === 'hook_blocking_error') return 'blocked';
  if (h.type === 'hook_cancelled') return h.timedOut ? 'timeout' : 'cancelled';
  if (h.type === 'hook_permission_decision' && h.decision === 'deny') return 'blocked';
  if (h.type === 'hook_success' && typeof h.exitCode === 'number' && h.exitCode !== 0) return 'error';
  return 'ok';
}

function hooksFrom(entries: Line[], actorId: string): ActivityEvent[] {
  const raw: RawHook[] = [];
  for (const e of entries) {
    const at = ms(e.timestamp);
    if (at === null) continue;
    if (e.type === 'attachment' && e.attachment && String(e.attachment.type).startsWith('hook_')) {
      const a = e.attachment;
      raw.push({
        at, type: String(a.type), hookEvent: String(a.hookEvent ?? ''), hookName: String(a.hookName ?? ''),
        toolUseID: typeof a.toolUseID === 'string' ? a.toolUseID : undefined,
        command: typeof a.command === 'string' ? a.command : undefined,
        durationMs: typeof a.durationMs === 'number' ? a.durationMs : undefined,
        exitCode: typeof a.exitCode === 'number' ? a.exitCode : undefined,
        decision: typeof a.decision === 'string' ? a.decision : undefined,
        output: clean(a.stdout || a.stderr || a.content || '', 400) || (a.blockingError ? clean(a.blockingError.blockingError ?? a.blockingError, 400) : undefined),
        timedOut: a.timedOut === true, timeoutMs: typeof a.timeoutMs === 'number' ? a.timeoutMs : undefined,
        blockingError: a.blockingError ? clean(a.blockingError.blockingError ?? a.blockingError, 400) : undefined,
      });
    }
    if (e.type === 'system' && e.subtype === 'stop_hook_summary') {
      const infos: any[] = Array.isArray(e.hookInfos) ? e.hookInfos : [];
      const blocked = e.preventedContinuation === true;
      const failed = Array.isArray(e.hookErrors) && e.hookErrors.length > 0;
      for (const [i, info] of infos.entries()) {
        raw.push({
          at, type: blocked || failed ? 'hook_blocking_error' : 'hook_success', hookEvent: 'Stop',
          hookName: baseName(String(info?.command ?? `stop-${i}`)), toolUseID: typeof e.toolUseID === 'string' ? e.toolUseID : undefined,
          command: typeof info?.command === 'string' ? info.command : undefined,
          durationMs: typeof info?.durationMs === 'number' ? info.durationMs : undefined,
          output: failed ? clean(e.hookErrors, 400) : undefined,
        });
      }
    }
  }
  // Two entries of the same hook (success + additional context) are one event.
  const groups: { key: string; items: RawHook[] }[] = [];
  for (const h of raw.sort((a, b) => a.at - b.at)) {
    const key = `${h.toolUseID ?? ''}|${h.hookEvent}|${h.hookName}`;
    const g = groups.find((x) => x.key === key && Math.abs(x.items[0]!.at - h.at) <= 1000);
    if (g) g.items.push(h); else groups.push({ key, items: [h] });
  }
  return groups.map((g) => {
    const items = g.items;
    const worst = items.reduce((a, b) => (statusRank(hookStatus(b)) > statusRank(hookStatus(a)) ? b : a), items[0]!);
    const durationMs = Math.max(...items.map((x) => x.durationMs ?? 0)) || undefined;
    const command = items.find((x) => x.command)?.command;
    const output = items.find((x) => x.output)?.output;
    const id = `hook:${g.key}:${items[0]!.at}`;
    return {
      id, kind: 'hook', actorId, at: items[0]!.at,
      hookEvent: worst.hookEvent, hookName: worst.hookName,
      owner: hookOwner(command, worst.hookName, worst.hookEvent),
      ...(command ? { command: clean(command, 200) } : {}),
      ...(worst.decision ? { decision: worst.decision } : {}),
      ...(typeof worst.exitCode === 'number' ? { exitCode: worst.exitCode } : {}),
      ...(output ? { output: clean(output, 400) } : {}),
      ...(worst.timedOut ? { timedOut: true } : {}),
      ...(worst.blockingError ? { blockingError: clean(worst.blockingError, 400) } : {}),
      status: hookStatus(worst), ...(durationMs ? { durationMs } : {}),
      ...(g.items[0]!.toolUseID ? { toolUseId: g.items[0]!.toolUseID } : {}),
      turn: null,
    } as ActivityEvent;
  });
}

interface ParseState {
  events: ActivityEvent[];
  hooks: ActivityEvent[];
  tools: Map<string, { at: number; name: string; command?: string; endAt?: number; isError?: boolean; errorKind?: 'tool' | 'blocked' | 'benign'; result?: string }>;
  usage: Map<string, { tokens: ActivityTokenCounts; at: number; actorId: string }>;
  humans: { at: number; messageId: string; text: string; origin: ActivityTurn['origin'] }[];
  /** Notices Battuta forwards from a session that answers to this one: messages, never turns. */
  notices: { at: number; messageId: string; text: string }[];
  agents: { at: number; toolUseId: string; agentType: string; description: string; prompt?: string; actorId: string }[];
  compact: ActivityEvent[];
  prs: ActivityEvent[];
  errors: ActivityEvent[];
}

/** The two shapes Battuta sends when a child session answers (`engine.childAnswered`). */
const isPeerNotice = (text: string): boolean => peerNoticeFrom(text) !== null;

function parseFile(lines: Line[], actorId: string, caps: ActivityCaps, humanMessages: boolean): ParseState {
  const s: ParseState = { events: [], hooks: [], tools: new Map(), usage: new Map(), humans: [], notices: [], agents: [], compact: [], prs: [], errors: [] };
  for (const e of lines) {
    const at = ms(e.timestamp);
    if (at === null) continue;
    if (e.type === 'user') {
      const content = e.message?.content;
      if (Array.isArray(content)) {
        for (const c of content as Line[]) {
          if (c?.type !== 'tool_result' || typeof c.tool_use_id !== 'string') continue;
          const call = s.tools.get(c.tool_use_id);
          const raw = typeof c.content === 'string' ? c.content : JSON.stringify(c.content ?? '');
          // A blocked call is the harness saying no; a plain `Exit code 1` is often a grep that
          // found nothing. The page paints them differently, and only real failures mark an agent.
          const errorKind = toolErrorKind(raw, call?.command);
          if (call) {
            call.endAt = at; call.isError = c.is_error === true; call.errorKind = errorKind;
            // Only what is shown: an Agent's result and an error's text.
            if (c.is_error === true || call.name === 'Agent' || call.name === 'Task') call.result = clean(c.content, 400);
          }
          if (c.is_error === true && call) {
            s.errors.push({
              id: `error:${c.tool_use_id}`, kind: 'error', actorId, at, toolUseId: c.tool_use_id,
              message: clean(c.content, 400), source: 'tool', errorKind, turn: null,
            } as ActivityEvent);
          }
        }
      }
      if (!humanMessages) continue;
      if (e.isMeta || e.isVisibleInTranscriptOnly || e.queueTranscriptOnly || e.isCompactSummary || (typeof content === 'string' && (/^<local-command-/.test(content) || /^<command-name>\s*\/compact(\s|<)/.test(content)))) continue;
      const text = typeof content === 'string' ? content
        : Array.isArray(content) ? content.map((c: Line) => (c?.type === 'text' ? String(c.text ?? '') : '')).join('\n') : '';
      if (!text.trim() || text.startsWith('<task-notification')) continue;
      const origin = (e.origin?.kind === 'peer' || e.origin?.kind === 'scheduled' || e.origin?.kind === 'channel') ? e.origin.kind : 'human';
      const messageId = String(e.message?.id ?? e.uuid ?? '');
      // A forwarded answer from a child session is a message, not something the person wrote:
      // it opens no turn and gets its own icon.
      if (origin === 'peer' || isPeerNotice(text)) {
        s.notices.push({ at, messageId, text: clean(text, caps.maxString) });
        continue;
      }
      s.humans.push({ at, messageId, text: clean(text, caps.maxString), origin });
      continue;
    }
    if (e.type === 'assistant') {
      const messageId = String(e.message?.id ?? e.uuid ?? '');
      const usage = tokensOf(e.message?.usage);
      if (usage && !s.usage.has(messageId)) s.usage.set(messageId, { tokens: usage, at, actorId });
      const blocks = Array.isArray(e.message?.content) ? e.message.content as Line[] : [];
      for (const b of blocks) {
        if (b?.type !== 'tool_use' || typeof b.id !== 'string' || typeof b.name !== 'string') continue;
        const input = b.input && typeof b.input === 'object' ? b.input as Line : {};
        s.tools.set(b.id, {
          at, name: b.name,
          ...(typeof input.command === 'string' && input.command ? { command: clean(input.command, caps.maxString) } : {}),
        });
        if (b.name === 'Skill') {
          const full = String(input.skill ?? '');
          const name = full.includes(':') ? full.slice(full.lastIndexOf(':') + 1) : full;
          s.events.push({
            id: `skill:${b.id}`, kind: 'skill', actorId, at, toolUseId: b.id,
            name: name || full || 'skill', fullName: full || name,
            ...(typeof input.args === 'string' && input.args ? { args: clean(input.args, 200) } : {}),
            ...(usage ? { tokens: usage, tokensScope: 'message' as const } : {}),
            turn: null,
          } as ActivityEvent);
        } else if (b.name === 'Agent' || b.name === 'Task') {
          const agentType = String(input.subagent_type ?? 'general-purpose');
          const description = clean(input.description ?? agentType, 200);
          s.agents.push({ at, toolUseId: b.id, agentType, description, ...(input.prompt ? { prompt: clean(input.prompt, 200) } : {}), actorId });
          s.events.push({
            id: `agent:${b.id}`, kind: 'agent', actorId, at, toolUseId: b.id,
            agentType, description, ...(input.prompt ? { prompt: clean(input.prompt, 200) } : {}),
            ...(usage ? { tokens: usage, tokensScope: 'message' as const } : {}),
            turn: null,
          } as ActivityEvent);
        }
      }
      continue;
    }
    if (e.type === 'system' && e.subtype === 'compact_boundary') {
      s.compact.push({
        id: `compact:${at}`, kind: 'compact', actorId, at, turn: null,
        ...(typeof e.compactMetadata?.preTokens === 'number' ? { preTokens: e.compactMetadata.preTokens } : {}),
      } as ActivityEvent);
    }
    if (e.type === 'pr-link') {
      s.prs.push({
        id: `pr:${at}:${e.prNumber ?? ''}`, kind: 'milestone', actorId, at, milestone: 'pr', turn: null, count: 1,
        ...(typeof e.prNumber === 'number' ? { prNumber: e.prNumber } : {}),
        ...(typeof e.prUrl === 'string' ? { url: e.prUrl } : {}),
      } as ActivityEvent);
    }
  }
  // Claude Code writes one `pr-link` line every time the link appears; the page paints one
  // milestone per PR and says how many lines announced it.
  const prs = new Map<string, ActivityEvent>();
  for (const e of s.prs) {
    const key = e.kind === 'milestone' ? String(e.prNumber ?? e.url ?? e.id) : e.id;
    const seen = prs.get(key);
    if (!seen) prs.set(key, e);
    else if (seen.kind === 'milestone') seen.count = (seen.count ?? 1) + 1;
  }
  s.prs = [...prs.values()];
  s.hooks = hooksFrom(lines, actorId);
  // "Ver en el chat" only when the call exists in this same actor; a loose uuid is no anchor.
  const toolIds = new Set(s.tools.keys());
  for (const h of s.hooks) if (h.kind === 'hook' && h.toolUseId && !toolIds.has(h.toolUseId)) delete h.toolUseId;
  return s;
}

function emptyView(sessionId: string, reason: ActivityCoverage['reason'], revision = ''): ActivityView {
  return {
    sessionId, revision, generatedAt: Date.now(), range: { from: 0, to: 0 },
    coverage: { complete: false, reason, sources: 0 },
    totals: { skills: 0, subagents: 0, hooks: 0, messages: 0, durationMs: 0, tokens: zero(), errors: 0, permissions: 0, battutaHooks: 0 },
    actors: [], events: [], turns: [], signals: [], highlights: [],
    refresh: { mode: 'manual', afterMs: 0 },
  };
}

export function buildActivity(input: ActivityInput): ActivityView {
  const caps = { ...ACTIVITY_CAPS, ...input.caps };
  const mainEntries = parse(input.main.lines);
  const headEntries = parse(input.main.headSample ?? []);
  const { lines: chain, extra } = activeLines(mainEntries, headEntries);
  const mainLines = [...chain, ...extra];
  const main = parseFile(mainLines, 'session', caps, true);

  // The skill that launched a fork: the promptId on its tool_result is the fork's promptId; if
  // that fails, the innermost skill call that was running when the fork started.
  const skillByTool = new Map<string, { name: string; at: number; actorId: string }>();
  for (const e of main.events) if (e.kind === 'skill' && e.toolUseId) skillByTool.set(e.toolUseId, { name: e.name, at: e.at, actorId: e.actorId });
  const promptSkill = new Map<string, { name: string; actorId: string }>();
  for (const e of mainLines) {
    const pid = typeof e.promptId === 'string' ? e.promptId : null;
    if (!pid) continue;
    const content = e.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content as Line[]) {
      if (c?.type !== 'tool_result' || typeof c.tool_use_id !== 'string') continue;
      const skill = skillByTool.get(c.tool_use_id);
      if (skill) promptSkill.set(pid, { name: skill.name, actorId: skill.actorId });
    }
  }
  const skillSpans = [...skillByTool.entries()].map(([toolUseId, s]) => ({ ...s, end: main.tools.get(toolUseId)?.endAt ?? Infinity }));

  type SubState = { actorId: string; meta: SubagentMeta | null; state: ParseState; lines: Line[]; missing?: ActivityCoverage['missing']; firstAt: number; lastAt: number; link?: { skill: string; actorId: string } };
  const subStates = new Map<string, SubState>();
  const subLines = new Map<string, Line[]>();
  for (const sub of input.subagents.slice(0, caps.maxSubagents)) {
    const actorId = sub.meta?.toolUseId ? `agent:${sub.meta.toolUseId}` : `agent:${sub.agentId}`;
    const entries = parse(sub.lines);
    subLines.set(actorId, entries);
    const stamps = entries.map((e) => ms(e.timestamp)).filter((x): x is number => x !== null);
    const firstAt = stamps.length ? Math.min(...stamps) : 0;
    const promptId = entries.find((e) => typeof e.promptId === 'string')?.promptId as string | undefined;
    const byPrompt = promptId ? promptSkill.get(promptId) : undefined;
    const byTime = byPrompt ? undefined : skillSpans.filter((s) => s.at <= firstAt && firstAt <= s.end).sort((a, b) => b.at - a.at)[0];
    const link = byPrompt ?? (byTime ? { name: byTime.name, actorId: byTime.actorId } : undefined);
    subStates.set(actorId, {
      actorId, meta: sub.meta, state: parseFile(entries, actorId, caps, false), lines: entries,
      ...(sub.missing ? { missing: sub.missing } : {}),
      firstAt, lastAt: stamps.length ? Math.max(...stamps) : 0,
      ...(link ? { link: { skill: link.name, actorId: link.actorId } } : {}),
    });
  }

  // A subagent's Agent call belongs to its parent's actor; find the actor that emitted it.
  const actorOfTool = new Map<string, string>();
  for (const a of main.agents) actorOfTool.set(a.toolUseId, a.actorId);
  for (const sub of subStates.values()) for (const a of sub.state.agents) actorOfTool.set(a.toolUseId, sub.actorId);

  const events: ActivityEvent[] = [...main.events, ...main.hooks, ...main.compact, ...main.prs, ...main.errors, ...(input.extra ?? [])];
  const allUsage = new Map<string, { tokens: ActivityTokenCounts; at: number; actorId: string }>();
  for (const [id, u] of main.usage) allUsage.set(`session:${id}`, u);
  for (const sub of subStates.values()) for (const [id, u] of sub.state.usage) allUsage.set(`${sub.actorId}:${id}`, u);

  // Subagent events, and the Agent call's result (the tool_result text).
  for (const sub of subStates.values()) {
    events.push(...sub.state.events, ...sub.state.hooks, ...sub.state.compact, ...sub.state.prs, ...sub.state.errors);
    const meta = sub.meta;
    if (!meta?.toolUseId) continue;
    for (const e of events) if (e.actorId === sub.actorId) e.parentToolUseId = meta.toolUseId;
    const call = (main.events as ActivityEvent[]).find((e) => e.kind === 'agent' && e.toolUseId === meta.toolUseId);
    if (call && call.kind === 'agent') {
      const result = main.tools.get(meta.toolUseId)?.result;
      if (result) call.result = clean(result, 400);
    }
  }

  // Turns: human messages from the main conversation.
  const humans = [...main.humans].sort((a, b) => a.at - b.at);
  const turns: ActivityTurn[] = humans.map((h, i) => ({
    index: i + 1, start: h.at, end: (humans[i + 1]?.at ?? Number.MAX_SAFE_INTEGER),
    messageId: h.messageId, text: h.text, origin: h.origin, actorId: 'you', tokens: zero(),
  }));
  const turnAt = (t: number): number | null => {
    let found: number | null = null;
    for (const turn of turns) if (t >= turn.start) found = turn.index; else break;
    return found;
  };
  for (const e of events) e.turn = turnAt(e.at);

  // A subagent's events belong to the turn of the Agent call that launched it.
  for (const sub of subStates.values()) {
    const call = sub.meta?.toolUseId ? events.find((e) => e.kind === 'agent' && e.toolUseId === sub.meta!.toolUseId) : undefined;
    const turn = call?.turn ?? turnAt(sub.firstAt) ?? null;
    for (const e of events) if (e.actorId === sub.actorId) e.turn = turn;
  }

  // The human messages themselves are events on the "you" lane.
  for (const h of humans) {
    events.push({
      id: `message:${h.messageId || h.at}`, kind: 'message', actorId: 'you', at: h.at,
      text: h.text, origin: h.origin, messageId: h.messageId, turn: turnAt(h.at),
    } as ActivityEvent);
  }
  // Forwarded answers from child sessions: messages with their own icon, no numbered band.
  for (const n of main.notices) {
    events.push({
      id: `message:${n.messageId || n.at}`, kind: 'message', actorId: 'you', at: n.at,
      text: n.text, origin: 'peer', messageId: n.messageId, turn: null,
    } as ActivityEvent);
  }

  // Tokens: one assistant message once, by message.id; turns get the messages inside them.
  const allTokens = zero();
  for (const u of allUsage.values()) {
    addTokensInPlace(allTokens, u.tokens);
    const turn = turns.find((t) => u.at >= t.start && u.at < t.end);
    if (turn) addTokensInPlace(turn.tokens, u.tokens);
  }

  // Actors.
  const first = events.length ? events.reduce((m, e) => Math.min(m, e.at), Number.MAX_SAFE_INTEGER) : 0;
  const last = events.length ? events.reduce((m, e) => Math.max(m, e.at), 0) : 0;
  const from = first;
  const to = last || from;
  const humanMessages = humans.length + main.notices.length;
  const you: ActivityActor = {
    id: 'you', kind: 'you', name: 'you', depth: 0, from: humans[0]?.at ?? main.notices[0]?.at ?? from, to,
    durationMs: humans.length ? to - (humans[0]?.at ?? from) : 0, status: 'done',
    counts: { skills: 0, hooks: 0, tools: 0, messages: humanMessages }, tokens: zero(),
  };
  const session: ActivityActor = {
    id: 'session', kind: 'session', name: 'session', depth: 1, from, to, durationMs: to - from,
    status: input.sessionRunning ? 'running' : 'done',
    counts: {
      skills: events.filter((e) => e.kind === 'skill' && e.actorId === 'session').length,
      hooks: events.filter((e) => e.kind === 'hook' && e.actorId === 'session').length,
      tools: main.tools.size,
      messages: humanMessages,
    },
    tokens: zero(),
  };
  const actorMap = new Map<string, ActivityActor>([['you', you], ['session', session]]);
  for (const [actorId, sub] of subStates) {
    const own = events.filter((e) => e.actorId === actorId);
    const f = own.reduce((m, e) => Math.min(m, e.at), Number.MAX_SAFE_INTEGER);
    const t = own.reduce((m, e) => Math.max(m, e.at), 0);
    const agentType = sub.meta?.agentType ?? 'agent';
    const parentCall = sub.meta?.toolUseId ? events.find((e) => e.kind === 'agent' && e.toolUseId === sub.meta!.toolUseId) : undefined;
    // The meta.json of an internal fork has no description; the Agent call that launched it does.
    const description = sub.meta?.description?.trim() || (parentCall?.kind === 'agent' ? parentCall.description.trim() : '');
    const link = sub.meta?.toolUseId ? undefined : sub.link;
    const name = description || link?.skill || agentType;
    // Evidence only: the last result that ended with an error, or the Agent call itself failing.
    // A grep that exits 1 halfway through says nothing about how the subagent ended.
    const lastTool = [...sub.state.tools.values()].filter((t) => t.endAt !== undefined).sort((a, b) => (b.endAt ?? 0) - (a.endAt ?? 0))[0];
    const failed = (!!lastTool?.isError && lastTool.errorKind !== 'benign')
      || (!!sub.meta?.toolUseId && main.tools.get(sub.meta.toolUseId)?.isError === true);
    const linkedBy = sub.meta?.toolUseId ? 'agent' as const : link ? 'time' as const : undefined;
    const status: ActivityActor['status'] = input.sessionRunning && !sub.meta?.finished ? 'running' : failed ? 'failed' : own.length ? 'done' : 'unknown';
    actorMap.set(actorId, {
      id: actorId, kind: 'agent', name, agentType, ...(sub.meta?.model ? { model: sub.meta.model } : {}),
      parentId: link?.actorId ?? parentCall?.actorId ?? 'session', depth: 2,
      ...(linkedBy ? { linkedBy } : {}),
      from: sub.firstAt || (Number.isFinite(f) ? f : from),
      to: sub.lastAt || t || (Number.isFinite(f) ? f : from),
      durationMs: Math.max(0, (sub.lastAt || t || 0) - (sub.firstAt || (Number.isFinite(f) ? f : from))),
      status, counts: {
        skills: own.filter((e) => e.kind === 'skill').length,
        hooks: own.filter((e) => e.kind === 'hook').length,
        tools: sub.state.tools.size,
        messages: 0,
      },
      tokens: zero(),
      ...(linkedBy ? {} : { orphan: true as const }),
      ...(own.length ? {} : { empty: true as const }),
    });
  }
  // Two actors that would read the same are told apart by a number («general-purpose · 2»).
  const byName = new Map<string, ActivityActor[]>();
  for (const a of actorMap.values()) if (a.kind === 'agent') {
    const list = byName.get(a.name) ?? [];
    list.push(a);
    byName.set(a.name, list);
  }
  for (const [base, list] of byName) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.from - b.from || a.id.localeCompare(b.id));
    for (const [i, a] of list.entries()) a.name = `${base} · ${i + 1}`;
  }
  for (const u of allUsage.values()) actorMap.get(u.actorId)?.tokens && addTokensInPlace(actorMap.get(u.actorId)!.tokens, u.tokens);
  session.tokens = zero();
  for (const u of allUsage.values()) if (u.actorId === 'session') addTokensInPlace(session.tokens, u.tokens);
  you.tokens = zero();

  const actors = [...actorMap.values()].filter((a) => a.kind !== 'you' || humans.length || main.notices.length).sort((a, b) => a.from - b.from || a.depth - b.depth);

  // Subagents with no Agent call: when a skill launched them (by promptId or time) that is a fact
  // worth one info card, not a permanent red mark; only a fork with no link at all is an anomaly.
  const linkedByTime = [...subStates.values()].filter((sub) => !sub.meta?.toolUseId && sub.link);
  const orphanSignals: ActivitySignal[] = [];
  if (linkedByTime.length) orphanSignals.push({
    id: 'agent-linked-by-time', kind: 'agent-linked-by-time', severity: 'info',
    at: linkedByTime.reduce((m, sub) => Math.min(m, actorMap.get(sub.actorId)?.from ?? from), Number.MAX_SAFE_INTEGER),
    titleKey: 'activity.signals.agentLinkedByTime.title', detailKey: 'activity.signals.agentLinkedByTime.detail',
    params: { count: linkedByTime.length }, eventIds: [],
    action: { kind: 'filter', actorIds: linkedByTime.map((sub) => sub.actorId) },
  });
  const orphans = [...subStates.values()].filter((sub) => !sub.meta?.toolUseId && !sub.link && !actorMap.get(sub.actorId)?.empty);
  if (orphans.length) orphanSignals.push({
    id: 'agent-orphan', kind: 'agent-orphan', severity: 'bad',
    at: orphans.reduce((m, sub) => Math.min(m, actorMap.get(sub.actorId)?.from ?? from), Number.MAX_SAFE_INTEGER),
    titleKey: 'activity.signals.agentOrphan.title', detailKey: 'activity.signals.agentOrphan.detail',
    params: { count: orphans.length, name: actorMap.get(orphans[0]!.actorId)?.name ?? orphans[0]!.actorId },
    // No ids to suppress: they would swallow the highlights that live in these same lanes.
    eventIds: [],
    actorId: orphans[0]!.actorId,
    action: { kind: 'filter', actorIds: orphans.map((sub) => sub.actorId) },
  });

  // Sort events and apply the cap (keep the tail; the head sample is small).
  events.sort(byTimeThenId);
  uniqueIds(events);
  const subMissing = [...subStates.values()].find((s) => s.missing)?.missing;
  // The hard ceiling protects I/O (200 forks = 200 files); the bytes cap still applies first.
  const omitted = (input.subagentsOmitted ?? 0) + Math.max(0, input.subagents.length - caps.maxSubagents);
  const coverage: ActivityCoverage = {
    complete: !input.main.missing && !subMissing && !omitted && events.length <= caps.maxEvents,
    ...(input.main.missing ? { missing: input.main.missing } : subMissing ? { missing: subMissing } : {}),
    ...(omitted ? { subagentsOmitted: omitted } : {}),
    sources: 1 + subStates.size,
  };
  if (events.length > caps.maxEvents) {
    const cut = events.splice(0, events.length - caps.maxEvents);
    coverage.complete = false;
    coverage.missing = { where: 'start', bytes: 0, ...(cut.length ? { from: cut[0]!.at, to: cut[cut.length - 1]!.at } : {}) };
  }

  const skills = events.filter((e) => e.kind === 'skill');
  const hooks = events.filter((e) => e.kind === 'hook');
  const messages = events.filter((e) => e.kind === 'message');
  const errors = events.filter((e) => e.kind === 'error' || (e.kind === 'tool' && e.isError));
  const permissions = hooks.filter((h) => h.kind === 'hook' && (h.hookEvent === 'PermissionRequest' || h.decision)).length + (input.extra ?? []).filter((e) => e.kind === 'team' && e.action === 'permission').length;
  // A subagent's span can end after its last painted event (its final text): include it.
  const actorFrom = Math.min(rangeFromFrom(events, from), ...actors.map((a) => a.from));
  const actorTo = Math.max(events.length ? events[events.length - 1]!.at : to, ...actors.map((a) => a.to ?? 0));
  const rangeFrom = actorFrom;
  const rangeTo = actorTo;
  for (const t of turns) if (t.end === Number.MAX_SAFE_INTEGER) t.end = rangeTo;
  const durationMs = Math.max(0, rangeTo - rangeFrom);

  const { signals, highlights } = signalsOf({ events, actors, turns, rangeFrom, rangeTo, durationMs, totalsTokens: allTokens, permissions, errors });

  return {
    sessionId: input.sessionId,
    revision: input.revision ?? '',
    generatedAt: Date.now(),
    range: { from: rangeFrom, to: rangeTo },
    coverage,
    totals: {
      skills: skills.length,
      // Every subagent transcript counts, linked or not: the header and the lanes tell one story.
      subagents: subStates.size,
      hooks: hooks.length,
      messages: messages.length,
      durationMs,
      tokens: allTokens,
      errors: errors.length,
      permissions,
      battutaHooks: hooks.filter((h) => h.kind === 'hook' && h.owner === 'battuta').length,
    },
    actors,
    events,
    turns,
    signals: [...orphanSignals, ...signals].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.at - b.at),
    highlights,
    refresh: refreshOf(input.sessionRunning, events.length),
  };
}

/**
 * While the session works the open tab asks again at most once a second; a big view (its rebuild
 * and its delta cost more) is asked less often. Once it stops, only when the person asks.
 */
function refreshOf(running: boolean, events: number): ActivityView['refresh'] {
  if (!running) return { mode: 'manual', afterMs: 0 };
  if (events > 10_000) return { mode: 'slow', afterMs: 5000 };
  if (events > 3000) return { mode: 'slow', afterMs: 2500 };
  return { mode: 'auto', afterMs: 1000 };
}

/**
 * Two events with one id (a compaction or a message without its own id, at the same millisecond in
 * two actors) get «#2», «#3»… in their sorted order, which is the same on every rebuild: the page
 * tells them apart and a delta can still be sent.
 */
function uniqueIds(events: ActivityEvent[]): void {
  const seen = new Map<string, number>();
  for (const e of events) {
    const n = (seen.get(e.id) ?? 0) + 1;
    seen.set(e.id, n);
    if (n > 1) e.id = `${e.id}#${n}`;
  }
}

function rangeFromFrom(events: ActivityEvent[], fallback: number): number {
  return events.length ? events[0]!.at : fallback;
}

function addTokensInPlace(a: ActivityTokenCounts, b: ActivityTokenCounts): void {
  a.input += b.input; a.output += b.output; a.cacheRead += b.cacheRead; a.cacheCreation += b.cacheCreation;
}

function signalsOf(o: {
  events: ActivityEvent[]; actors: ActivityActor[]; turns: ActivityTurn[];
  rangeFrom: number; rangeTo: number; durationMs: number; totalsTokens: ActivityTokenCounts;
  permissions: number; errors: ActivityEvent[];
}): { signals: ActivitySignal[]; highlights: ActivityHighlight[] } {
  const signals: ActivitySignal[] = [];
  const highlights: ActivityHighlight[] = [];
  const hooks = o.events.filter((e) => e.kind === 'hook') as Extract<ActivityEvent, { kind: 'hook' }>[];
  const skills = o.events.filter((e) => e.kind === 'skill') as Extract<ActivityEvent, { kind: 'skill' }>[];
  const agents = o.actors.filter((a) => a.kind === 'agent');

  // Slowest hook.
  const slow = [...hooks].sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))[0];
  if (slow) highlights.push({
    id: 'slowest-hook', kind: 'slowest-hook', at: slow.at,
    titleKey: 'activity.highlights.slowestHook.title', detailKey: 'activity.highlights.slowestHook.detail',
    params: { event: slow.hookEvent, name: slow.hookName, duration: slow.durationMs ?? 0 },
    eventIds: [slow.id], actorId: slow.actorId,
  });

  // Top skill by actor + name.
  const groups = new Map<string, { name: string; actorId: string; list: typeof skills }>();
  for (const s of skills) {
    const key = `${s.actorId}|${s.name}`;
    const g = groups.get(key) ?? { name: s.name, actorId: s.actorId, list: [] };
    g.list.push(s); groups.set(key, g);
  }
  const top = [...groups.values()].sort((a, b) => b.list.length - a.list.length)[0];
  if (top) highlights.push({
    id: 'top-skill', kind: 'top-skill', at: top.list[0]!.at,
    titleKey: 'activity.highlights.topSkill.title', detailKey: 'activity.highlights.topSkill.detail',
    params: { name: top.name, count: top.list.length }, eventIds: top.list.map((s) => s.id), actorId: top.actorId,
  });

  // Longest agent.
  const longest = [...agents].filter((a) => a.durationMs !== null).sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))[0];
  if (longest) highlights.push({
    id: 'longest-agent', kind: 'longest-agent', at: longest.from,
    titleKey: 'activity.highlights.longestAgent.title', detailKey: 'activity.highlights.longestAgent.detail',
    params: { name: longest.name, duration: longest.durationMs ?? 0, total: o.durationMs },
    eventIds: o.events.filter((e) => e.actorId === longest.id).map((e) => e.id), actorId: longest.id,
  });

  // Longest gap between consecutive events.
  const times = o.events.map((e) => e.at).sort((a, b) => a - b);
  let gap = 0; let gapAt = 0;
  for (let i = 1; i < times.length; i++) if (times[i]! - times[i - 1]! > gap) { gap = times[i]! - times[i - 1]!; gapAt = times[i - 1]!; }
  if (gap >= 10 * MIN && o.durationMs >= 20 * MIN) {
    highlights.push({
      id: 'longest-gap', kind: 'longest-gap', at: gapAt,
      titleKey: 'activity.highlights.longestGap.title', detailKey: 'activity.highlights.longestGap.detail',
      params: { duration: gap }, eventIds: [], action: { kind: 'filter', from: gapAt, to: gapAt + gap },
    });
    signals.push({
      id: `idle-gap:${gapAt}`, kind: 'idle-gap', severity: 'info', at: gapAt,
      titleKey: 'activity.signals.idleGap.title', detailKey: 'activity.signals.idleGap.detail',
      params: { duration: gap }, eventIds: [], action: { kind: 'filter', from: gapAt, to: gapAt + gap },
    });
  }

  // Top turn by tokens.
  const topTurn = [...o.turns].sort((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens))[0];
  if (topTurn && totalTokens(topTurn.tokens) > 0) highlights.push({
    id: 'top-turn', kind: 'top-turn', at: topTurn.start,
    titleKey: 'activity.highlights.topTurn.title', detailKey: 'activity.highlights.topTurn.detail',
    params: { turn: topTurn.index, tokens: totalTokens(topTurn.tokens) }, eventIds: [],
    action: { kind: 'filter', from: topTurn.start, to: topTurn.end },
  });

  // One signal per (event, name, status), never one per hook: 62 Stop callbacks are one card.
  const slowGroups = new Map<string, { event: string; name: string; status: ActivityStatus; items: typeof hooks }>();
  for (const h of hooks) {
    const slow = (h.durationMs ?? 0) >= 1000 || h.status === 'timeout' || h.status === 'cancelled' || h.status === 'blocked' || h.status === 'error';
    if (!slow) continue;
    const key = `${h.hookEvent}|${h.hookName}|${h.status ?? 'ok'}`;
    const g = slowGroups.get(key) ?? { event: h.hookEvent, name: h.hookName, status: h.status ?? 'ok', items: [] };
    g.items.push(h); slowGroups.set(key, g);
  }
  for (const g of slowGroups.values()) {
    const status = g.status;
    // A cancelled hook is not slow: the title says what happened, not «tardó 0 s».
    const titleKey = status === 'cancelled' ? 'activity.signals.hookCancelled.title'
      : status === 'blocked' ? 'activity.signals.hookBlocked.title'
      : status === 'timeout' ? 'activity.signals.hookTimeout.title'
      : 'activity.signals.slowHook.title';
    const first = g.items[0]!;
    const last = g.items[g.items.length - 1]!;
    signals.push({
      id: `slow-hook:${g.event}:${g.name}:${status}`, kind: 'slow-hook',
      severity: status === 'timeout' || status === 'blocked' ? 'bad' : 'warn',
      at: first.at, titleKey, detailKey: 'activity.signals.hookGroup.detail',
      params: {
        event: g.event, name: g.name, status, count: g.items.length,
        duration: Math.max(...g.items.map((h) => h.durationMs ?? 0)),
      },
      eventIds: g.items.map((h) => h.id), actorId: first.actorId,
      action: { kind: 'filter', types: ['hook'], actorId: first.actorId, from: first.at - 60_000, to: last.at + 60_000 },
    });
  }

  // Repeated skills.
  for (const g of groups.values()) if (g.list.length >= 3) {
    signals.push({
      id: `repeated-skill:${g.actorId}:${g.name}`, kind: 'repeated-skill', severity: 'info', at: g.list[0]!.at,
      titleKey: 'activity.signals.repeatedSkill.title', detailKey: 'activity.signals.repeatedSkill.detail',
      params: { name: g.name, count: g.list.length }, eventIds: g.list.map((s) => s.id), actorId: g.actorId,
      action: { kind: 'filter', types: ['skill'], actorId: g.actorId },
    });
  }

  // An agent that takes the session.
  for (const a of agents) {
    const share = o.durationMs ? (a.durationMs ?? 0) / o.durationMs : 0;
    const tokenShare = totalTokens(o.totalsTokens) ? totalTokens(a.tokens) / totalTokens(o.totalsTokens) : 0;
    if (share >= 0.4 || tokenShare >= 0.5) signals.push({
      id: `agent-share:${a.id}`, kind: 'agent-share', severity: 'info', at: a.from,
      titleKey: 'activity.signals.agentShare.title', detailKey: 'activity.signals.agentShare.detail',
      params: { name: a.name, duration: a.durationMs ?? 0, total: o.durationMs }, eventIds: [], actorId: a.id,
      action: { kind: 'filter', actorId: a.id },
    });
  }

  // Many permissions.
  if (o.permissions >= 3) signals.push({
    id: 'permission-friction', kind: 'permission-friction', severity: 'warn', at: o.rangeFrom,
    titleKey: 'activity.signals.permissionFriction.title', detailKey: 'activity.signals.permissionFriction.detail',
    params: { count: o.permissions }, eventIds: hooks.filter((h) => h.hookEvent === 'PermissionRequest' || h.decision).map((h) => h.id),
    action: { kind: 'filter', types: ['hook'] },
  });

  // Real tool failures; a bare `exit 1` from a grep is painted but not counted as an anomaly.
  const failedCalls = o.errors.filter((e) => e.kind === 'error' && e.errorKind !== 'benign');
  if (failedCalls.length) signals.push({
    id: 'tool-error', kind: 'tool-error', severity: 'bad', at: failedCalls[0]!.at,
    titleKey: 'activity.signals.toolError.title', detailKey: 'activity.signals.toolError.detail',
    params: { count: failedCalls.length }, eventIds: failedCalls.map((e) => e.id),
    action: { kind: 'filter', from: failedCalls[0]!.at - 5 * MIN, to: failedCalls[0]!.at + 5 * MIN },
  });

  return { signals, highlights };
}


/** The parts of a view a delta leaves out when they did not change (the cards carry long id lists). */
const PARTS = ['actors', 'turns', 'signals', 'highlights'] as const;
type Part = typeof PARTS[number];

/** A short hash per event (by id) and per part of a view: what a delta compares. */
export interface ActivityPrints { events: Map<string, string>; parts: Record<Part, string> }

const print = (v: unknown): string => createHash('sha1').update(JSON.stringify(v)).digest('base64').slice(0, 16);

/** The prints of a view. Null when two events share an id: they cannot be told apart, so whole view. */
export function activityPrints(view: ActivityView): ActivityPrints | null {
  const events = new Map<string, string>();
  for (const e of view.events) {
    if (events.has(e.id)) return null;
    events.set(e.id, print(e));
  }
  const parts = Object.fromEntries(PARTS.map((k) => [k, print(view[k])])) as Record<Part, string>;
  return { events, parts };
}

/** What changed from a view (its revision and prints) to the next one; null when it cannot be said. */
export function diffActivity(
  base: { revision: string; prints: ActivityPrints | null },
  next: ActivityView,
  nextPrints: ActivityPrints | null,
): ActivityDelta | null {
  const before = base.prints;
  if (!before || !nextPrints) return null;
  const upsert = next.events.filter((e) => before.events.get(e.id) !== nextPrints.events.get(e.id));
  const remove = [...before.events.keys()].filter((id) => !nextPrints.events.has(id));
  const { events: _events, actors, turns, signals, highlights, ...rest } = next;
  const changed = (k: Part) => before.parts[k] !== nextPrints.parts[k];
  return {
    ...rest, delta: true, base: base.revision, upsert, remove,
    ...(changed('actors') ? { actors } : {}),
    ...(changed('turns') ? { turns } : {}),
    ...(changed('signals') ? { signals } : {}),
    ...(changed('highlights') ? { highlights } : {}),
  };
}

/**
 * The store: finds the files, reads at most the caps, and caches the model by size, mtime and
 * whether the session works. While it works and the tab asks again, it reads only the bytes
 * appended since its last read and keeps the lines already parsed; the model is rebuilt from them
 * and the page gets only what changed (`changes`). It never touches settings or credentials.
 */
export interface ActivityStoreCaps { mainBytes: number; headBytes: number; subBytes: number; totalSubBytes: number; maxSubagents: number }
export const ACTIVITY_BYTES: ActivityStoreCaps = { mainBytes: 64 * 1024 * 1024, headBytes: 1024 * 1024, subBytes: 16 * 1024 * 1024, totalSubBytes: 64 * 1024 * 1024, maxSubagents: 200 };
/**
 * Parsed lines are kept between reads only for working sessions someone is watching, within a
 * budget of transcript bytes for all of them (the least recently asked go first), and only while
 * the tab keeps asking: a minute without asks, or the session stopping, lets them go.
 */
export const ACTIVITY_LIVE = { bytes: 256 * 1024 * 1024, idleMs: 60_000 };
/** Models kept, as before: a tab that comes back to a session that did not change reads nothing. */
const MODELS = 8;

/** One transcript file as last read: where the read ended and the parsed lines kept from it. */
interface FileState {
  key: string;
  id: string;
  end: number;
  entries: Line[];
  sizes: number[];
  bytes: number;
  /** Bytes before the first kept line: the start of the window, plus the lines dropped since. */
  dropped: number;
  head?: Line[];
}

interface SessionState {
  sig: string;
  model: ActivityView;
  prints: ActivityPrints | null;
  /** The revision before this one: a page that holds it gets a delta. */
  prev: { revision: string; prints: ActivityPrints | null } | null;
  delta: { base: string; d: ActivityDelta | null } | null;
  files: Map<string, FileState> | null;
}

function heldBytes(st: SessionState): number {
  let total = 0;
  for (const f of st.files?.values() ?? []) total += f.bytes;
  return total;
}

function parseInto(st: FileState, lines: string[]): void {
  for (const l of lines) {
    if (!l) continue;
    const size = Buffer.byteLength(l) + 1;
    let v: unknown;
    try { v = JSON.parse(l); } catch { v = null; }
    if (!v || typeof v !== 'object') { if (!st.entries.length) st.dropped += size; continue; }
    st.entries.push(v as Line); st.sizes.push(size); st.bytes += size;
  }
}

/** Drops the oldest lines past `cap`: what grows past the window keeps its newest bytes. */
function trim(st: FileState, cap: number): void {
  let n = 0;
  let gone = 0;
  while (st.bytes - gone > cap && n < st.entries.length) gone += st.sizes[n++]!;
  if (!n) return;
  st.entries.splice(0, n); st.sizes.splice(0, n);
  st.bytes -= gone; st.dropped += gone;
}

/** A session without a transcript still has Battuta's own events (team answers). */
function withExtra(v: ActivityView, extra: ActivityEvent[]): ActivityView {
  if (!extra.length) return v;
  return { ...v, events: [...v.events, ...extra].sort(byTimeThenId), totals: { ...v.totals, permissions: v.totals.permissions + extra.filter((e) => e.kind === 'team' && e.action === 'permission').length } };
}

export class ActivityStore {
  private readonly reader: ConversationReader;
  private readonly extraOf?: (sessionId: string) => ActivityEvent[];
  private readonly bytes: ActivityStoreCaps;
  private readonly cache = new Map<string, SessionState>();
  /** One build at a time per session: two tabs asking at once must not read the same bytes twice. */
  private readonly queue = new Map<string, Promise<unknown>>();
  private readonly live: { bytes: number; idleMs: number };
  /** When each session's kept lines go if nobody asks again. */
  private readonly idle = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(opts: { reader: ConversationReader; bytes?: Partial<ActivityStoreCaps>; live?: Partial<typeof ACTIVITY_LIVE>; extra?: (sessionId: string) => ActivityEvent[] }) {
    this.extraOf = opts.extra;
    this.reader = opts.reader;
    this.bytes = { ...ACTIVITY_BYTES, ...opts.bytes };
    this.live = { ...ACTIVITY_LIVE, ...opts.live };
  }

  /** Transcript bytes whose parsed lines are kept now, over every session. */
  retainedBytes(): number {
    let total = 0;
    for (const st of this.cache.values()) total += heldBytes(st);
    return total;
  }

  async view(sessionId: string, opts: { running?: boolean; revision?: string } = {}): Promise<ActivityView> {
    const st = await this.serial(sessionId, () => this.refresh(sessionId, opts.running === true));
    return 'model' in st ? st.model : st;
  }

  /** What changed since `since`: nothing, a delta from it, or the whole view when it is not known. */
  async changes(sessionId: string, opts: { running?: boolean; since: string }): Promise<ActivityChanges> {
    return this.serial(sessionId, async (): Promise<ActivityChanges> => {
      const st = await this.refresh(sessionId, opts.running === true);
      const model = 'model' in st ? st.model : st;
      if (model.revision === opts.since) return { unchanged: true, revision: model.revision };
      if ('model' in st && st.prev && st.prev.revision === opts.since) {
        if (st.delta?.base !== opts.since) st.delta = { base: opts.since, d: diffActivity(st.prev, st.model, st.prints) };
        if (st.delta.d) return st.delta.d;
      }
      return model;
    });
  }

  private serial<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const before = this.queue.get(sessionId) ?? Promise.resolve();
    const run = before.then(fn, fn);
    const done = run.then(() => {}, () => {});
    this.queue.set(sessionId, done);
    void done.then(() => { if (this.queue.get(sessionId) === done) this.queue.delete(sessionId); });
    return run;
  }

  private async refresh(sessionId: string, running: boolean): Promise<SessionState | ActivityView> {
    const extra = this.extraOf?.(sessionId) ?? [];
    let main;
    try { main = await this.reader.find(sessionId); } catch { return withExtra(emptyView(sessionId, 'unreadable'), extra); }
    if (!main) return withExtra(emptyView(sessionId, 'no-transcript'), extra);
    let subs: SubagentConversation[] = [];
    try { subs = await this.reader.subagentsOf(sessionId); } catch { /* no subagents */ }
    // Whether it works is part of the signature: a session that stops changes the view (its lane
    // and its subagents stop «running») without writing a line.
    const sig = `${running ? 'live' : 'still'}|${main.key}:${main.size}:${main.mtimeMs}:${subs.map((s) => `${s.key}:${s.size}:${s.mtimeMs}:${s.finished}:${s.toolUseId}:${s.description}:${s.model}`).join(',')}|${extra.map((e) => e.id).join(',')}`;
    const hit = this.cache.get(sessionId);
    if (hit && hit.sig === sig) {
      this.cache.delete(sessionId); this.cache.set(sessionId, hit);
      this.keepAlive(sessionId, hit);
      return hit;
    }
    const files = hit?.files ?? new Map<string, FileState>();
    const kept = new Map<string, FileState>();
    const mainState = await this.readFile(files.get(main.key), main, this.bytes.mainBytes);
    kept.set(main.key, mainState);
    if (mainState.dropped && !mainState.head) mainState.head = parse(await this.reader.head(main, this.bytes.headBytes));
    const subInput: ActivityInput['subagents'] = [];
    let used = 0;
    let omitted = 0;
    for (const [i, s] of subs.entries()) {
      const room = Math.min(this.bytes.subBytes, this.bytes.totalSubBytes - used);
      if (subInput.length >= this.bytes.maxSubagents || room <= 0) { omitted = subs.length - i; break; }
      const f = await this.readFile(files.get(s.key), s, room);
      kept.set(s.key, f);
      used += Math.min(room, s.size);
      subInput.push({
        agentId: s.agentId, key: s.key,
        meta: { agentId: s.agentId, agentType: s.agentType, description: s.description ?? null, toolUseId: s.toolUseId ?? null, spawnDepth: s.spawnDepth ?? null, model: s.model ?? null, finished: s.finished === true },
        lines: f.entries,
        ...(f.dropped ? { missing: { where: 'start' as const, bytes: f.dropped } } : {}),
      });
    }
    const revision = createHash('sha1').update(sig).digest('hex').slice(0, 16);
    const model = buildActivity({
      sessionId, sessionRunning: running,
      main: { key: main.key, lines: mainState.entries, headSample: mainState.head ?? [], ...(mainState.dropped ? { missing: { where: 'start' as const, bytes: mainState.dropped } } : {}) },
      subagents: subInput,
      ...(omitted ? { subagentsOmitted: omitted } : {}),
      ...(extra.length ? { extra } : {}),
      revision,
    });
    const st: SessionState = {
      sig, model, prints: activityPrints(model),
      prev: hit ? { revision: hit.model.revision, prints: hit.prints } : null,
      delta: null,
      // Only a working session keeps its parsed lines for the next read.
      files: running ? kept : null,
    };
    this.cache.delete(sessionId);
    this.cache.set(sessionId, st);
    this.keepAlive(sessionId, st);
    this.evict(sessionId);
    return st;
  }

  /** Kept lines live as long as the tab keeps asking; a quiet minute lets them go. */
  private keepAlive(sessionId: string, st: SessionState): void {
    const before = this.idle.get(sessionId);
    if (before) clearTimeout(before);
    this.idle.delete(sessionId);
    if (!st.files) return;
    const timer = setTimeout(() => {
      this.idle.delete(sessionId);
      const now = this.cache.get(sessionId);
      if (now) now.files = null;
    }, this.live.idleMs);
    timer.unref?.();
    this.idle.set(sessionId, timer);
  }

  private release(sessionId: string, st: SessionState): void {
    st.files = null;
    const timer = this.idle.get(sessionId);
    if (timer) clearTimeout(timer);
    this.idle.delete(sessionId);
  }

  /** Over the byte budget, the least recently asked sessions drop their lines; never `current`. */
  private evict(current: string): void {
    let total = this.retainedBytes();
    for (const [id, st] of this.cache) {
      if (total <= this.live.bytes) break;
      if (id === current || !st.files) continue;
      total -= heldBytes(st);
      this.release(id, st);
    }
    while (this.cache.size > MODELS) {
      const oldest = this.cache.keys().next().value as string;
      this.release(oldest, this.cache.get(oldest)!);
      this.cache.delete(oldest);
    }
  }

  /**
   * The file from where the last read ended, when it is the same file and has not shrunk; from the
   * start of its window otherwise. A first read from the middle starts on a cut line: it is left out.
   */
  private async readFile(prev: FileState | undefined, c: Conversation, cap: number): Promise<FileState> {
    if (prev && prev.key === c.key && c.size >= prev.end) {
      const r = await this.reader.readFrom(c, prev.end, Math.max(64 * 1024, c.size - prev.end + 64 * 1024));
      if (r.id === prev.id && r.size >= prev.end) {
        parseInto(prev, r.lines);
        prev.end = r.end;
        trim(prev, cap);
        return prev;
      }
    }
    const start = Math.max(0, c.size - cap);
    const r = await this.reader.readFrom(c, start, cap);
    const st: FileState = { key: c.key, id: r.id, end: r.end, entries: [], sizes: [], bytes: 0, dropped: start };
    if (start > 0 && r.lines.length) st.dropped += Buffer.byteLength(r.lines[0]!) + 1;
    parseInto(st, start > 0 ? r.lines.slice(1) : r.lines);
    trim(st, cap);
    return st;
  }
}
